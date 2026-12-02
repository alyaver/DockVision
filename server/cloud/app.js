const express = require("express");
const { createHash, timingSafeEqual } = require("node:crypto");
const { createApp } = require("../app");

const UNAVAILABLE = {
  success: false, code: "EXECUTION_NOT_CONFIGURED",
  message: "PC execution is not connected in this staging release. No command was queued.",
  fieldErrors: [],
};

function createCloudApp({ db, configuration, frontendRoot, mail } = {}) {
  if (!configuration?.origin || !configuration?.stagingPassword) throw new Error("Cloud configuration is required.");
  const app = express();
  app.disable("x-powered-by");
  const digest = (value) => createHash("sha256").update(value).digest();
  const expected = digest(`staging:${configuration.stagingPassword}`);
  app.use((req, res, next) => {
    res.set("Cache-Control", "no-store");
    res.set("X-Content-Type-Options", "nosniff");
    res.set("Referrer-Policy", "no-referrer");
    res.set("X-Frame-Options", "DENY");
    const header = req.get("authorization") || "";
    const credential = /^Basic /i.test(header) ? Buffer.from(header.slice(6), "base64").toString("utf8") : "";
    if (!timingSafeEqual(digest(credential), expected)) {
      res.set("WWW-Authenticate", 'Basic realm="DockVision staging", charset="UTF-8"');
      return res.status(401).json({ success: false, message: "Restricted staging access required." });
    }
    return next();
  });
  app.use("/api", (req, res, next) => {
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method) && req.get("origin") !== configuration.origin) {
      return res.status(403).json({ success: false, code: "ORIGIN_REJECTED", message: "A same-origin request is required." });
    }
    return next();
  });
  // Block before body parsing, authentication changes, or account-deletion jobs.
  // These routes must not appear to operate on an empty cloud-local run store.
  app.use([
    "/api/runs", "/api/docker", "/api/windows-vm", "/api/storage",
    "/api/auth/delete-account", "/api/auth/deletion-status",
  ], (req, res) => res.status(503).json(UNAVAILABLE));
  const unavailable = async () => {
    const error = new Error(UNAVAILABLE.message);
    error.code = UNAVAILABLE.code;
    throw error;
  };
  const execution = Object.fromEntries([
    "launch", "list", "readOwned", "cancelOwned", "cancelOwned2", "deleteRun", "getArtifact",
    "cleanupAccountRuns", "pingDocker", "getWindowsVmStatus", "ensureWindowsVmRunning", "hasStorageSpace",
  ].map((method) => [method, unavailable]));
  app.use(createApp({
    db, execution, mail,
    config: { clientOrigin: configuration.origin, secureCookies: true, frontendRoot },
  }));
  return app;
}

module.exports = { createCloudApp };