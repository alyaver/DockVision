const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const express = require("express");
const { createLocalArtifactAccess } = require("../execution/localArtifacts");
const { createRunAccessRouter } = require("../routes/RunAccessRoutes");

test("local artifact delivery preserves MIME, ranges, validators, HEAD, downloads, and missing files", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "dockvision-artifact-boundary-"));
  const plan = JSON.stringify({ name: "Boundary / Plan", tasks: [] });
  await fs.writeFile(path.join(root, "task-plan.json"), plan);
  const getArtifact = createLocalArtifactAccess(async (runId, relativePath, userId) => {
    if (runId !== "run-own" || userId !== 17) return null;
    // The real store already has traversal/ownership coverage; use two explicitly allowed fixtures.
    return ["task-plan.json", "missing.json"].includes(relativePath) ? path.join(root, relativePath) : null;
  });
  const app = express();
  app.use(createRunAccessRouter({
    requireAuthenticatedUser: (req, res, next) => { req.auth = { userId: 17 }; next(); },
    getArtifact,
  }));
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(root, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const url = `${base}/api/runs/run-own/files/task-plan.json`;
  const preview = await fetch(url);
  assert.equal(preview.status, 200);
  assert.match(preview.headers.get("content-type"), /application\/json/);
  assert.equal(preview.headers.get("content-disposition"), null);
  assert.equal(await preview.text(), plan);
  const etag = preview.headers.get("etag");
  assert.ok(etag);
  // Explicit cache policy prevents Node fetch from adding no-cache to a conditional request.
  assert.equal((await fetch(url, { headers: { "If-None-Match": etag, "Cache-Control": "max-age=0" } })).status, 304);
  const partial = await fetch(url, { headers: { Range: "bytes=0-6" } });
  assert.equal(partial.status, 206);
  assert.equal(await partial.text(), plan.slice(0, 7));
  const head = await fetch(url, { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(Number(head.headers.get("content-length")), Buffer.byteLength(plan));
  assert.equal(await head.text(), "");
  const download = await fetch(`${url}?download=1`);
  assert.match(download.headers.get("content-disposition"), /attachment; filename="Boundary - Plan.json"/);
  assert.equal(await download.text(), plan);
  assert.equal((await fetch(`${base}/api/runs/run-foreign/files/task-plan.json`)).status, 404);
  const missing = await fetch(`${base}/api/runs/run-own/files/missing.json`);
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { success: false, message: "Run file not found" });
});
