// Cloud-only composition. Never import local execution, ownership, or VM stores.
async function startCloudServer({ env = process.env } = {}) {
  const path = require("node:path");
  const fs = require("node:fs");
  const { readCloudConfiguration } = require("./config");
  const configuration = readCloudConfiguration(env);
  const frontendRoot = path.resolve(__dirname, "../../client/dist");
  fs.accessSync(path.join(frontendRoot, "index.html"));
  const { Pool } = require("pg");
  const db = new Pool(configuration.database);
  let transporter;
  try {
    await db.query("SELECT 1");
    const { createCloudApp } = require("./app");
    const { readMailConfiguration } = require("../lib/mailConfig");
    const mailConfiguration = readMailConfiguration({ ...env, CLIENT_URL: configuration.origin });
    transporter = mailConfiguration ? require("nodemailer").createTransport({
      host: mailConfiguration.host, port: mailConfiguration.port,
      secure: mailConfiguration.port === 465,
      auth: { user: mailConfiguration.user, pass: mailConfiguration.pass },
    }) : null;
    const { createSessionMaintenance, startServer } = require("../startup");
    const runtime = await startServer({
      app: createCloudApp({
        db, configuration, frontendRoot,
        mail: { transporter, configuration: mailConfiguration, sender: env.EMAIL_USER, supportEmail: env.CONTACT_SUPPORT_EMAIL },
      }),
      execution: { start() {}, stop() {} },
      maintenance: createSessionMaintenance({ db }),
      port: configuration.port, host: "0.0.0.0",
    });
    let closing;
    return {
      server: runtime.server,
      close() {
        if (!closing) closing = runtime.close().finally(() => { transporter?.close(); return db.end(); });
        return closing;
      },
    };
  } catch (error) {
    transporter?.close();
    await db.end();
    throw error;
  }
}

if (require.main === module) {
  startCloudServer().then((runtime) => {
    let stopping;
    const shutdown = () => {
      if (!stopping) stopping = runtime.close().catch(() => { process.exitCode = 1; });
    };
    process.once("SIGTERM", shutdown);
    process.once("SIGINT", shutdown);
    console.log("Restricted cloud staging server started; PC execution is disabled.");
  }).catch(() => {
    console.error("Cloud startup failed. Check cloud settings, frontend build, and database connectivity.");
    process.exitCode = 1;
  });
}

module.exports = { startCloudServer };