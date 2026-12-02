const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
require("dotenv").config({ path: require("node:path").join(__dirname, "..", ".env") });
const { Client } = require("pg");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawn } = require("node:child_process");
const { once } = require("node:events");

const enabled = process.env.DOCKVISION_POSTGRES_TEST === "1";
const testOrSkip = enabled ? test : test.skip;

function adminConfig() {
  return {
    user: process.env.DB_USER || "postgres",
    host: process.env.DB_HOST || "localhost",
    port: Number(process.env.DB_PORT || 5432),
    password: process.env.DB_PASSWORD,
    database: process.env.DB_ADMIN_DATABASE || "postgres",
  };
}

async function withDisposableDatabase(t, callback) {
  const database = `dockvision_test_${process.pid}_${crypto.randomBytes(6).toString("hex")}`;
  const admin = new Client(adminConfig());
  let client;
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE \"${database}\"`);
    t.after(async () => {
      if (client) await client.end().catch((error) => t.diagnostic(`test connection cleanup failed: ${error.message}`));
      const cleanup = new Client(adminConfig());
      try {
        await cleanup.connect();
        await cleanup.query(`DROP DATABASE IF EXISTS \"${database}\" WITH (FORCE)`);
      } catch (error) {
        t.diagnostic(`database cleanup failed for ${database}: ${error.message}`);
        throw error;
      } finally {
        await cleanup.end().catch((error) => t.diagnostic(`cleanup connection close failed: ${error.message}`));
      }
    });
  } finally {
    await admin.end().catch((error) => t.diagnostic(`admin connection cleanup failed: ${error.message}`));
  }

  client = new Client({ ...adminConfig(), database });
  await client.connect();

  const schema = fs.readFileSync(path.join(__dirname, "..", "db", "schema.sql"), "utf8");
  try {
    await client.query(schema);
  } catch (error) {
    t.diagnostic(`database setup failed for ${database}: ${error.message}`);
    throw error;
  }
  return callback(client);
}

testOrSkip("PostgreSQL schema enforces unique emails and cascades sessions", async (t) => {
  await withDisposableDatabase(t, async (client) => {
    const first = await client.query(
      "INSERT INTO users (email, password_hash, name) VALUES ($1, $2, $3) RETURNING user_id",
      ["first@example.com", "hash", "First User"]
    );
    await assert.rejects(
      client.query(
        "INSERT INTO users (email, password_hash, name) VALUES ($1, $2, $3)",
        ["first@example.com", "hash", "Duplicate User"]
      ),
      (error) => error.code === "23505"
    );
    await client.query("ROLLBACK");

    await client.query(
      "INSERT INTO sessions (user_id, session_token, expires_at) VALUES ($1, $2, CURRENT_TIMESTAMP + INTERVAL '2 hours')",
      [first.rows[0].user_id, "session-to-cascade"]
    );
    await client.query("DELETE FROM users WHERE user_id = $1", [first.rows[0].user_id]);
    const sessions = await client.query("SELECT * FROM sessions WHERE session_token = $1", ["session-to-cascade"]);
    assert.equal(sessions.rowCount, 0);
  });
});

testOrSkip("PostgreSQL transactions roll back partial account changes", async (t) => {
  await withDisposableDatabase(t, async (client) => {
    await client.query("INSERT INTO users (email, password_hash, name) VALUES ($1, $2, $3)", ["rollback@example.com", "hash", "Rollback User"]);
    await assert.rejects((async () => {
      await client.query("BEGIN");
      await client.query("UPDATE users SET name = $1 WHERE email = $2", ["Changed User", "rollback@example.com"]);
      await client.query("INSERT INTO users (email, password_hash, name) VALUES ($1, $2, $3)", ["rollback@example.com", "hash", "Duplicate"]);
    })(), /duplicate key/i);
    await client.query("ROLLBACK");

    const result = await client.query("SELECT name FROM users WHERE email = $1", ["rollback@example.com"]);
    assert.deepEqual(result.rows, [{ name: "Rollback User" }]);
  });
});

testOrSkip("the local entry point starts on PORT with isolated storage and a disposable database", { timeout: 30000 }, async (t) => {
  await withDisposableDatabase(t, async (client) => {
    const sharedRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), "dockvision-startup-integration-"));
    const child = spawn(process.execPath, [path.join(__dirname, "..", "index.js")], {
      cwd: path.join(__dirname, ".."),
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        PORT: "0",
        DB_NAME: client.connectionParameters.database,
        DOCKVISION_SHARED_ROOT: sharedRoot,
        EMAIL_HOST: "",
      },
    });
    let output = "";
    child.stderr.on("data", (data) => { output += data; });
    try {
      const base = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Server startup timed out: ${output}`)), 10000);
        child.once("error", (error) => { clearTimeout(timer); reject(error); });
        child.once("exit", (code) => { clearTimeout(timer); reject(new Error(`Server exited (${code}): ${output}`)); });
        child.stdout.on("data", (data) => {
          output += data;
          const match = output.match(/Backend running on http:\/\/localhost:(\d+)/);
          if (match) {
            clearTimeout(timer);
            resolve(`http://127.0.0.1:${match[1]}`);
          }
        });
      });
      const health = await fetch(`${base}/api/health`);
      assert.equal(health.status, 200);
      assert.equal((await health.json()).success, true);
      const registered = await fetch(`${base}/api/auth/register`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Startup Test", email: "startup@example.com", password: "ValidPass1!", confirmPassword: "ValidPass1!" }),
      });
      assert.equal(registered.status, 201);
      await registered.json();
      const cookie = registered.headers.get("set-cookie").split(";")[0];
      const headers = { Cookie: cookie };
      const profile = await fetch(`${base}/api/profile`, { headers });
      assert.equal(profile.status, 200);
      assert.equal((await profile.json()).user.email, "startup@example.com");
      const history = await fetch(`${base}/api/runs`, { headers });
      assert.equal(history.status, 200);
      assert.deepEqual((await history.json()).runs, []);
      // Invalid input must fail before Docker or guest readiness is consulted.
      const rejected = await fetch(`${base}/api/runs/start`, {
        method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: "{}",
      });
      assert.equal(rejected.status, 400);
      assert.equal((await client.query("SELECT email FROM users")).rows[0].email, "startup@example.com");
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        const exited = once(child, "exit");
        child.kill();
        await exited;
      }
      await fs.promises.rm(sharedRoot, { recursive: true, force: true });
    }
  });
});
