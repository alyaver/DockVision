const fs = require("node:fs");

function readCloudConfiguration(env = process.env) {
  const origin = new URL(env.DOCKVISION_PUBLIC_ORIGIN);
  if (origin.protocol !== "https:" || origin.username || origin.password ||
      origin.pathname !== "/" || origin.search || origin.hash) {
    throw new Error("DOCKVISION_PUBLIC_ORIGIN must be a bare HTTPS origin.");
  }
  if (typeof env.DOCKVISION_STAGING_PASSWORD !== "string" || env.DOCKVISION_STAGING_PASSWORD.length < 24) {
    throw new Error("DOCKVISION_STAGING_PASSWORD must contain at least 24 characters.");
  }
  for (const key of ["DB_HOST", "DB_NAME", "DB_USER", "DB_PASSWORD"]) {
    if (!env[key]?.trim()) throw new Error(`${key} is required for cloud startup.`);
  }
  const port = Number(env.PORT || 8080);
  const databasePort = Number(env.DB_PORT || 5432);
  if (!Number.isInteger(port) || port < 0 || port > 65535 ||
      !Number.isInteger(databasePort) || databasePort < 1 || databasePort > 65535) {
    throw new Error("PORT and DB_PORT must be valid port numbers.");
  }
  return {
    origin: origin.origin,
    stagingPassword: env.DOCKVISION_STAGING_PASSWORD,
    port,
    database: {
      host: env.DB_HOST, database: env.DB_NAME, user: env.DB_USER,
      password: env.DB_PASSWORD, port: databasePort,
      connectionTimeoutMillis: 10000,
      // Never inherit a no-verify SSL mode or a connection-string override.
      ssl: {
        rejectUnauthorized: true,
        ...(env.DB_SSL_CA_FILE ? { ca: fs.readFileSync(env.DB_SSL_CA_FILE, "utf8") } : {}),
      },
    },
  };
}

module.exports = { readCloudConfiguration };