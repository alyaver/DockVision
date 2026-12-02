/** Local composition root; importing this module never starts the application. */
async function startLocalServer() {
  require("dotenv").config();
  // Claim before loading the database, constructing the API, or starting writers.
  require("./execution/ownership").claimExecutionOwnership();
  const nodemailer = require("nodemailer");
  const db = require("./db/db");
  const { readMailConfiguration } = require("./lib/mailConfig");
  const { createApp } = require("./app");
  const { createLocalExecution } = require("./execution/localExecution");
  const { createSessionMaintenance, startServer } = require("./startup");

  const configuration = readMailConfiguration();
  const transporter = configuration ? nodemailer.createTransport({
    host: configuration.host,
    port: configuration.port,
    secure: configuration.port === 465,
    auth: { user: configuration.user, pass: configuration.pass },
  }) : null;
  if (!transporter) {
    console.warn("Email transporter not initialized. Check EMAIL_* settings and CLIENT_URL.");
  }
  const port = Number(process.env.PORT || 5000);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("PORT must be an integer between 0 and 65535.");
  const execution = createLocalExecution();
  const app = createApp({
    db,
    execution,
    mail: {
      transporter, configuration,
      supportEmail: process.env.CONTACT_SUPPORT_EMAIL,
      sender: process.env.EMAIL_USER,
    },
    config: { clientOrigin: process.env.DOCKVISION_CLIENT_ORIGIN || "http://localhost:5173" },
  });
  const runtime = await startServer({
    app, execution, maintenance: createSessionMaintenance({ db }), port,
  });
  console.log(`Backend running on http://localhost:${runtime.server.address().port}`);
  return runtime;
}

if (require.main === module) {
  startLocalServer().catch((error) => {
    console.error("BACKEND STARTUP ERROR:", error);
    process.exitCode = 1;
  });
}

module.exports = { startLocalServer };
