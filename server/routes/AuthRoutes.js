const express = require("express");
const bcrypt = require("bcrypt");
const crypto = require("crypto");
const { createRequireAuthenticatedUser } = require("../middleware/requireAuthenticatedUser");

const SALT_ROUNDS = 12;
const MAX_FAILED_ATTEMPTS = 5;
const MAX_EMAIL_LENGTH = 50;
const MAX_PASSWORD_LENGTH = 64;
const SESSION_COOKIE_MAX_AGE_MS = 2 * 60 * 60 * 1000;

//logs stable failure metadata without exposing reset tokens, passwords, or database messages.
function logSafeFailure(label, error) {
  //keeps server diagnostics useful while excluding potentially sensitive error-message content.
  console.error(label, {
    code: typeof error?.code === "string" ? error.code : undefined,
    name: typeof error?.name === "string" ? error.name : "Error",
  });
}

// Normalize name input so the database receives a clean value.
function normalizeName(value) {
  return typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
}

// Normalize email input so lookups are consistent.
function normalizeEmail(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

/**
 * Basic name validation for the current project rules.
 */
function isValidName(value) {
  return value.length >= 2 && value.length <= 30 && /^[A-Za-z][A-Za-z\s'-]*$/.test(value);
}

/**
 * Basic email validation for the current project rules.
 */
function isValidEmail(value) {
  if (value.length > MAX_EMAIL_LENGTH || /\s/.test(value)) return false;
  const parts = value.split("@");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return false;
  if (parts[0].startsWith(".") || parts[0].endsWith(".")) return false;
  return /\.(com|gov|edu|net|org|mil)$/i.test(parts[1]);
}

/**
 * Strong password rule used by registration.
 */
function isStrongPassword(value) {
  return /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[!@#$%^&*])[A-Za-z\d!@#$%^&*]{8,64}$/.test(
    value
  );
}

/**
 * Keep the browser cookie lifetime aligned with the server-side session window.
 * Session-only cookies intentionally omit maxAge so browsers discard them when
 * the browser session ends.
 */
function setSessionCookie(res, sessionToken, isPersistent, secure = false) {
  const options = {
    httpOnly: true,
    secure,
    sameSite: "lax",
  };

  if (isPersistent) {
    options.maxAge = SESSION_COOKIE_MAX_AGE_MS;
  }

  res.cookie("session_token", sessionToken, options);
}

/**
 * Build the auth router against the shared database connection used by the
 * main backend entry point.
 */
module.exports = function authRoutes(db, { deletionService, secureCookies = false } = {}) {
  if (!db || typeof db.query !== "function") {
    throw new Error(
      "AuthRoutes requires a database pool/client object with a query() method."
    );
  }

  const router = express.Router();
  const requireDeletionAccess = createRequireAuthenticatedUser({
    db,
    allowDeletionStatus: true,
  });

  /**
   * Return the authenticated user for the current session token.
   *
   * This endpoint also performs lightweight session maintenance so the browser
   * cookie and the backing session record expire on the same timeline.
   */
  router.get("/me", async (req, res) => {
    try {
      const token = req.cookies.session_token;

      if (!token) {
        return res.status(401).json({ message: "Not authenticated" });
      }

      // Remove expired rows eagerly so a stale cookie produces a clean 401
      // instead of appearing authenticated against dead session state.
      await db.query(
        `DELETE FROM sessions
         WHERE session_token = $1
           AND expires_at <= CURRENT_TIMESTAMP`,
        [token]
      );

      // Only reissue the cookie when the backing session record is renewed.
      // That keeps the browser expiry aligned with the DB expiry window.
      const sessionExtensionResult = await db.query(
        `UPDATE sessions
        SET expires_at = CURRENT_TIMESTAMP + INTERVAL '2 hours'
        WHERE session_token = $1
          AND expires_at > CURRENT_TIMESTAMP
          AND expires_at <= CURRENT_TIMESTAMP + INTERVAL '1 hour'
        RETURNING is_persistent`,
        [token]
      );

      if (sessionExtensionResult.rowCount > 0) {
        setSessionCookie(res, token, sessionExtensionResult.rows[0].is_persistent, secureCookies);
      }

      // Read the current authenticated user after any cleanup or renewal.
      const result = await db.query(
        `SELECT
           u.user_id,
           u.name,
           u.email,
           u.deletion_status
         FROM sessions s
         JOIN users u ON u.user_id = s.user_id
         WHERE s.session_token = $1
           AND s.expires_at > CURRENT_TIMESTAMP`,
        [token]
      );

      if (result.rows.length === 0) {
        return res.status(401).json({ message: "Not authenticated" });
      }

      return res.json({ user: result.rows[0] });
    } catch (error) {
      console.error("ME SERVER ERROR:", error);
      return res.status(500).json({ message: "Server error" });
    }
  });

  /**
   * Register a new user and immediately establish an authenticated session.
   */
  router.post("/register", async (req, res) => {
    try {
      const name = normalizeName(req.body.name);
      const email = normalizeEmail(req.body.email);
      const password =
        typeof req.body.password === "string" ? req.body.password : "";
      const confirmPassword =
        typeof req.body.confirmPassword === "string"
          ? req.body.confirmPassword
          : "";

      if (!name || !email || !password || !confirmPassword) {
        return res.status(400).json({
          message:
            "Name, email, password, and confirm password are required",
        });
      }

      if (!isValidName(name)) {
        return res.status(400).json({
          message:
            "Name must be 2 to 30 characters and contain only letters, spaces, apostrophes, or hyphens",
        });
      }

      if (email.length > MAX_EMAIL_LENGTH || !isValidEmail(email)) {
        return res.status(400).json({
          message:
            "Email must be valid, be at most 50 characters, and end in .com, .gov, .edu, .net, .org, or .mil",
        });
      }

      if (password.length > MAX_PASSWORD_LENGTH || !isStrongPassword(password)) {
        return res.status(400).json({
          message:
            "Password must be at least 8 characters and include uppercase, lowercase, number, and symbol",
        });
      }

      if (password !== confirmPassword) {
        return res.status(400).json({
          message: "Passwords do not match",
        });
      }

      const existingUser = await db.query(
        "SELECT user_id FROM users WHERE email = $1",
        [email]
      );

      if (existingUser.rows.length > 0) {
        return res.status(409).json({ message: "Email already exists" });
      }

      const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);
      const client = await db.connect();

      try {
        await client.query("BEGIN");

        const insertedUser = await client.query(
          `INSERT INTO users (
            name,
            email,
            password_hash,
            created_at,
            updated_at,
            failed_login_count,
            lock_until
          )
          VALUES ($1, $2, $3, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, 0, NULL)
          RETURNING user_id, name, email, created_at`,
          [name, email, passwordHash]
        );

        const user = insertedUser.rows[0];
        const sessionToken = crypto.randomBytes(32).toString("hex");

        await client.query(
          `INSERT INTO sessions (
            user_id,
            session_token,
            created_at,
            expires_at,
            is_persistent
          )
          VALUES ($1, $2, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP + INTERVAL '2 hours', TRUE)`,
          [user.user_id, sessionToken]
        );

        await client.query("COMMIT");
        setSessionCookie(res, sessionToken, true, secureCookies);
        return res.status(201).json({ user });
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    } catch (error) {
      if (error.code === "23505") { // Unique violation error code from PostgreSQL
        return res.status(409).json({ message: "Email already exists" });
      }

      console.error("REGISTER SERVER ERROR:", error);
      return res.status(500).json({ message: "Server error" });
    }
  });

  /**
   * Log in an existing user and create a fresh session record.
   */
  router.post("/login", async (req, res) => {
    try {
      const email = normalizeEmail(req.body.email);
      const password =
        typeof req.body.password === "string" ? req.body.password : "";
      const rememberMe = req.body.rememberMe === true;

      if (!email || !password) {
        return res
          .status(400)
          .json({ message: "Email and password are required" });
      }

      if (email.length > MAX_EMAIL_LENGTH || !isValidEmail(email)) {
        return res.status(400).json({
          message:
            "Email must be valid, be at most 50 characters, and end in .com, .gov, .edu, .net, .org, or .mil",
        });
      }

      if (password.length > MAX_PASSWORD_LENGTH) {
        return res.status(400).json({ message: "Invalid password" });
      }

      const result = await db.query(
        `SELECT
          user_id,
          name,
          email,
          password_hash,
          failed_login_count,
          lock_until
        FROM users
        WHERE email = $1`,
        [email]
      );

      if (result.rows.length === 0) {
        return res.status(401).json({ message: "Invalid email or password" });
      }

      const user = result.rows[0];

      // Clear expired lock state before we evaluate whether the account is
      // currently blocked. That prevents old lockouts from persisting forever.
      if (user.lock_until && new Date(user.lock_until) <= new Date()) {
        await db.query(
          `UPDATE users
          SET
            failed_login_count = 0,
            lock_until = NULL,
            updated_at = CURRENT_TIMESTAMP
          WHERE user_id = $1`,
          [user.user_id]
        );

        user.failed_login_count = 0;
        user.lock_until = null;
      }

      if (user.lock_until && new Date(user.lock_until) > new Date()) {
        return res
          .status(423)
          .json({ message: "Account is temporarily locked. Try again later." });
      }

      const passwordMatches = await bcrypt.compare(password, user.password_hash);

      if (!passwordMatches) {
        const newFailedCount = user.failed_login_count + 1;

        if (newFailedCount >= MAX_FAILED_ATTEMPTS) {
          await db.query(
            `UPDATE users
             SET
               failed_login_count = $1,
               lock_until = CURRENT_TIMESTAMP + INTERVAL '15 minutes',
               updated_at = CURRENT_TIMESTAMP
             WHERE user_id = $2`,
            [newFailedCount, user.user_id]
          );

          return res
            .status(423)
            .json({ message: "Account locked due to too many failed attempts" });
        }

        await db.query(
          `UPDATE users
           SET
             failed_login_count = $1,
             updated_at = CURRENT_TIMESTAMP
           WHERE user_id = $2`,
          [newFailedCount, user.user_id]
        );

        return res.status(401).json({ message: "Invalid email or password" });
      }

      await db.query(
        `UPDATE users
         SET
           failed_login_count = 0,
           lock_until = NULL,
           updated_at = CURRENT_TIMESTAMP
         WHERE user_id = $1`,
        [user.user_id]
      );

      const sessionToken = crypto.randomBytes(32).toString("hex");

      await db.query(
        `INSERT INTO sessions (
          user_id,
          session_token,
          created_at,
          expires_at,
          is_persistent
        )
        VALUES ($1, $2, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP + INTERVAL '2 hours', $3)`,
        [user.user_id, sessionToken, rememberMe]
      );

      setSessionCookie(res, sessionToken, rememberMe, secureCookies);

      return res.json({
        user: {
          user_id: user.user_id,
          name: user.name,
          email: user.email,
        },
      });
    } catch (error) {
      console.error("LOGIN SERVER ERROR:", error);
      return res.status(500).json({ message: "Server error" });
    }
  });

  /**
   * Log out the current user by deleting the session and clearing the cookie.
   */
  router.post("/logout", async (req, res) => {
    try {
      const token = req.cookies.session_token;

      if (token) {
        await db.query("DELETE FROM sessions WHERE session_token = $1", [token]);
      }

      res.clearCookie("session_token", { httpOnly: true, secure: secureCookies, sameSite: "lax" });
      return res.status(204).send();
    } catch (error) {
      console.error("LOGOUT SERVER ERROR:", error);
      return res.status(500).json({ message: "Server error" });
    }
  });

  router.get("/deletion-status", requireDeletionAccess, async (req, res, next) => {
    try {
      if (!deletionService) {
        return res.status(503).json({ success: false, message: "Account deletion is not configured." });
      }
      const job = await deletionService.getJob(req.auth.userId);
      return res.json({ success: true, job });
    } catch (error) {
      return next(error);
    }
  });

  router.post("/delete-account", requireDeletionAccess, async (req, res, next) => {
    try {
      if (!deletionService) {
        return res.status(503).json({ success: false, message: "Account deletion is not configured." });
      }
      const password = typeof req.body?.password === "string" ? req.body.password : "";
      const confirmation = typeof req.body?.confirmation === "string" ? req.body.confirmation : "";
      if (confirmation !== "CONFIRM") {
        return res.status(400).json({ success: false, code: "CONFIRMATION_REQUIRED", message: "Type CONFIRM exactly to continue." });
      }
      const result = await db.query("SELECT password_hash FROM users WHERE user_id = $1", [req.auth.userId]);
      if (result.rows.length === 0) {
        return res.status(401).json({ success: false, code: "NOT_AUTHENTICATED", message: "Authentication is required." });
      }
      if (!(await bcrypt.compare(password, result.rows[0].password_hash))) {
        return res.status(401).json({ success: false, code: "INVALID_PASSWORD", message: "The current password is incorrect." });
      }
      await deletionService.accept(req.auth.userId);
      const job = await deletionService.resume(req.auth.userId);
      return res.status(job?.status === "completed" ? 200 : 202).json({ success: true, job });
    } catch (error) {
      return next(error);
    }
  });

  router.post("/delete-account/resume", requireDeletionAccess, async (req, res, next) => {
    try {
      if (!deletionService) {
        return res.status(503).json({ success: false, message: "Account deletion is not configured." });
      }
      const job = await deletionService.resume(req.auth.userId);
      return res.status(job?.status === "completed" ? 200 : 202).json({ success: true, job });
    } catch (error) {
      return next(error);
    }
  });
  //completes a single-use reset inside one transaction so password, session, and token state change together.
  router.post("/reset-password", async (req, res) => {
    const { token, newPassword } = req.body;

    //rejects malformed input before acquiring a connection or changing durable authentication state.
    if (!token || typeof token !== "string") {
      return res.status(400).json({ message: "Invalid or expired token" });
    }

    if (!newPassword || !isStrongPassword(newPassword)) {
      return res.status(400).json({
        message:
          "Password must be at least 8 characters and include uppercase, lowercase, number, and symbol",
      });
    }

    //hashes the submitted secret before lookup so raw reset tokens never become a database comparison value.
    const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
    let client;
    let transactionStarted = false;

    try {
      //uses one database client so the row lock and all dependent mutations share one transaction.
      client = await db.connect();
      await client.query("BEGIN");
      transactionStarted = true;

      const { rows } = await client.query(
        `SELECT password_reset_token_id, user_id, expires_at
         FROM password_reset_tokens
         WHERE token_hash = $1
           AND expires_at > CURRENT_TIMESTAMP
         FOR UPDATE`,
        [tokenHash]
      );

      const record = rows[0];

      //treats the exact expiry instant as invalid because only timestamps strictly after the database clock are selected.
      if (!record) {
        await client.query("ROLLBACK");
        transactionStarted = false;
        return res.status(400).json({ message: "Invalid or expired token" });
      }

      //compares against the stored hash so the reset cannot preserve the user's current password.
      const currentPasswordResult = await client.query(
        `SELECT password_hash
         FROM users
         WHERE user_id = $1`,
        [record.user_id]
      );

      //fails closed because a token without a current user cannot safely complete a reset.
      if (currentPasswordResult.rows.length === 0) {
        await client.query("ROLLBACK");
        transactionStarted = false;
        return res.status(400).json({ message: "Invalid or expired token" });
      }

      //uses bcrypt against the stored hash so the raw current password never leaves server storage.
      if (await bcrypt.compare(newPassword, currentPasswordResult.rows[0].password_hash)) {
        await client.query("ROLLBACK");
        transactionStarted = false;
        return res.status(400).json({
          message: "New password must be different from your current password",
        });
      }

      const passwordHash = await bcrypt.hash(newPassword, SALT_ROUNDS);

      await client.query(
        `UPDATE users
         SET password_hash = $1, updated_at = CURRENT_TIMESTAMP
         WHERE user_id = $2`,
        [passwordHash, record.user_id]
      );

      //invalidates every session before consuming the token so the successful commit revokes existing authenticated access.
      await client.query(
        `DELETE FROM sessions WHERE user_id = $1`,
        [record.user_id]
      );

      //consumes the locked token so a later request cannot use the same reset secret after this commit.
      await client.query(
        `DELETE FROM password_reset_tokens WHERE password_reset_token_id = $1`,
        [record.password_reset_token_id]
      );

      await client.query("COMMIT");
      transactionStarted = false;

      return res.status(200).json({ message: "Password reset successful" });

    } catch (error) {
      //rolls back partial password, session, or token work so an infrastructure failure cannot leave a partial reset.
      if (transactionStarted) {
        try {
          await client.query("ROLLBACK");
        } catch (rollbackError) {
          logSafeFailure("RESET PASSWORD ROLLBACK ERROR", rollbackError);
        }
      }
      logSafeFailure("RESET PASSWORD SERVER ERROR", error);
      return res.status(500).json({ message: "Server error" });
    } finally {
      //releases the checked-out client after commit, explicit rejection rollback, or an unexpected failure.
      client?.release();
    }
  });


  return router;
};
