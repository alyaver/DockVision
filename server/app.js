const express = require("express");
const cors = require("cors");
const cookieParser = require("cookie-parser");
const crypto = require("crypto");
const path = require("path");
const { createForgotPasswordRouter } = require("./routes/ForgotPasswordRoutes");
const authRoutes = require("./routes/AuthRoutes");
const { createRunLaunchRouter } = require("./routes/RunLaunchRoutes");
const { createRunAccessRouter } = require("./routes/RunAccessRoutes");
const { createProfileRouter } = require("./routes/ProfileRoutes");
const { createContactRouter } = require("./routes/ContactRoutes");
const { createRequireAuthenticatedUser } = require("./middleware/requireAuthenticatedUser");
const { createAccountDeletionService } = require("./lib/accountDeletion");

const EXECUTION_METHODS = [
  "launch", "list", "readOwned", "cancelOwned", "cancelOwned2", "deleteRun", "getArtifact",
  "cleanupAccountRuns", "pingDocker", "getWindowsVmStatus", "ensureWindowsVmRunning", "hasStorageSpace",
];

// Pure composition: no database connections, filesystem work, Docker calls, or background jobs.
function createApp({ db, execution, mail = {}, config = {} } = {}) {
  if (!db || typeof db.query !== "function") throw new TypeError("Application requires a database.");
  for (const method of EXECUTION_METHODS) {
    if (typeof execution?.[method] !== "function") {
      throw new TypeError(`Application requires execution.${method}.`);
    }
  }
  const app = express();
  const requireAuthenticatedUser = createRequireAuthenticatedUser({ db });
  const accountDeletionService = createAccountDeletionService({
    db, cleanupAccountRuns: (userId) => execution.cleanupAccountRuns(userId),
  });
  async function launch(input, { ownerUserId }) {
    const result = await db.query("SELECT deletion_status FROM users WHERE user_id = $1", [ownerUserId]);
    if (result.rows[0]?.deletion_status !== "active") {
      const error = new Error("This account is being deleted and cannot start new work.");
      error.status = 423;
      error.code = "ACCOUNT_DELETION_PENDING";
      throw error;
    }
    return execution.launch(input, { ownerUserId });
  }

  /**
   * Single backend policy:
   * - one Express app
   * - dependencies supplied by the selected runtime
   * - frontend talks to /api through the Vite proxy
   *
   * CORS is still configured for local direct access, but the intended dev flow
   * is the React client calling relative /api URLs through Vite.
   */
  app.use(
    cors({
      origin: config.clientOrigin || "http://localhost:5173",
      credentials: true,
    })
  );

  app.use(cookieParser());
  app.use(createRunLaunchRouter({ requireAuthenticatedUser, launch }));
  app.use(createRunAccessRouter({ ...execution, requireAuthenticatedUser }));
  app.use(express.json({ limit: "8mb" }));
  app.use("/api/profile", createProfileRouter({ db, requireAuthenticatedUser }));
  app.use(
    "/api/contact",
    createContactRouter(
      mail.transporter || null,
      mail.supportEmail,
      mail.sender,
    )
  );

  /**
   * Health check for the dashboard readiness card.
   */
  app.get("/api/health", (req, res) => {
    return res.json({
      success: true,
      message: "Backend is running",
    });
  });

  /**
   * Docker connectivity check used by the readiness card.
   */
  app.get("/api/docker/ping", async (req, res) => {
    try {
      const output = await execution.pingDocker();
      return res.json({ success: true, message: "Docker is reachable", output });
    } catch (error) {
      return res.status(500).json({
        success: false,
        message: "Docker command failed",
        error: error.message,
      });
    }
  });

  /**
   * Report the current Docker-backed Windows guest status without creating a run.
   * The dashboard polls this so users can tell "Docker is down" apart from
   * "Docker is fine, but the Windows guest has not been created yet."
   */
  app.get("/api/windows-vm/status", async (req, res) => {
    try {
      const windowsVm = await execution.getWindowsVmStatus();
      return res.json({
        success: windowsVm.available,
        windowsVm,
      });
    } catch (error) {
      console.error("WINDOWS VM STATUS SERVER ERROR:", error);

      return res.status(500).json({
        success: false,
        message: "Failed to read Windows VM status",
        error: error.message,
      });
    }
  });

  /**
   * Start or resume the Docker-backed Windows guest without creating a run.
   * This gives us a manual recovery path when someone wants the VM up before
   * launching a test or needs to bring it back after deleting the container.
   */
  app.post("/api/windows-vm/start", async (req, res) => {
    try {
      const windowsVm = await execution.ensureWindowsVmRunning();
      return res.json({
        success: true,
        message: "Windows VM service is starting or already running",
        windowsVm,
      });
    } catch (error) {
      console.error("WINDOWS VM START SERVER ERROR:", error);

      return res.status(500).json({
        success: false,
        message: "Failed to start the Windows VM service",
        error: error.message,
      });
    }
  });

  /**
   * Temporary token validation endpoint for the reset-password page.
   *
   * Token validation remains part of the account API.
   */
  app.get("/api/auth/reset/validate", async (req, res) => {
    const { token } = req.query;
    //reject instantly if token is missing or is not a string
    if (!token || typeof token !== "string") {
      return res.status(400).json({ error: "invalid_or_expired" });
    }
    //hash the incoming token so that we can compare it against the stored hash
    const tokenHash = crypto
      .createHash("sha256")
      .update(token)
      .digest("hex");

    try {
      // Look for a matching token hash that has not expired.
      const result = await db.query(
        "SELECT 1 FROM password_reset_tokens WHERE token_hash = $1 AND expires_at > CURRENT_TIMESTAMP LIMIT 1",
        [tokenHash]
      );
      //if no match was found then the token has either expired or is invalid
      if (result.rows.length === 0) {
        return res.status(400).json({ error: "invalid_or_expired" });
      }
      //return 200 if the token is valid and not expired
      return res.status(200).json({ valid: true });
    } catch (error) {
      //server error, log it but dont let client see
      console.error("RESET VALIDATION SERVER ERROR:", error);
      return res.status(400).json({ error: "invalid_or_expired" });
    }
  });

  /**
   * Disk-space readiness check for local launcher workflows.
   */
  app.get("/api/storage/space", async (req, res) => {
    try {
      const sufficient = await execution.hasStorageSpace();

      return res.json({
        success: sufficient,
        message:
          sufficient
            ? "Sufficient storage space"
            : "Insufficient storage space",
      });
    } catch (error) {
      console.error("STORAGE CHECK SERVER ERROR:", error);

      return res.status(500).json({
        success: false,
        message: "Storage check failed",
      });
    }
  });

  //mounts the established public URL without letting request code choose its database, mail transport, or origin.
  app.use("/api/forgot-password", createForgotPasswordRouter({ db, transporter: mail.transporter || null, mailConfiguration: mail.configuration || null }));

  app.use("/api/auth", authRoutes(db, { deletionService: accountDeletionService, secureCookies: config.secureCookies === true }));

  if (config.frontendRoot) {
    const frontend = express.static(config.frontendRoot, { cacheControl: false });
    // Keep unknown API endpoints JSON; only extensionless browser routes use SPA fallback.
    app.use((req, res, next) => {
      if (req.path === "/api" || req.path.startsWith("/api/")) return next();
      return frontend(req, res, next);
    });
    app.get("*", (req, res, next) => {
      if (req.path === "/api" || req.path.startsWith("/api/") ||
          path.extname(req.path) || req.path.split("/").some((part) => part.startsWith("."))) return next();
      return res.sendFile(path.join(config.frontendRoot, "index.html"), { cacheControl: false });
    });
  }

  /**
   * Final 404 for unknown API routes.
   */
  app.use((req, res) => {
    return res.status(404).json({
      success: false,
      message: "Route not found",
    });
  });

  /**
   * Final error handler.
   */
  app.use((err, req, res, next) => {
    console.error("UNHANDLED SERVER ERROR:", err);

    return res.status(500).json({
      success: false,
      message: "Internal server error",
    });
  });

  return app;
}

module.exports = { createApp };
