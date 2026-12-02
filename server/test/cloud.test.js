const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { spawnSync } = require("node:child_process");
const { createCloudApp } = require("../cloud/app");
const { readCloudConfiguration } = require("../cloud/config");

const settings = {
  DOCKVISION_PUBLIC_ORIGIN: "https://staging.example.com",
  DOCKVISION_STAGING_PASSWORD: "isolated-test-password-123456789",
  DB_HOST: "db.example.com", DB_NAME: "staging", DB_USER: "fixture", DB_PASSWORD: "fixture-only",
};
const authorization = `Basic ${Buffer.from(`staging:${settings.DOCKVISION_STAGING_PASSWORD}`).toString("base64")}`;

async function serve(t, options = {}) {
  const app = createCloudApp({
    configuration: readCloudConfiguration(settings),
    db: { query() { assert.fail("Unexpected database operation"); } },
    ...options,
  });
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
  });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  return `http://127.0.0.1:${server.address().port}`;
}

test("cloud configuration requires restricted HTTPS staging and verified database TLS", () => {
  const config = readCloudConfiguration(settings);
  assert.equal(config.origin, settings.DOCKVISION_PUBLIC_ORIGIN);
  assert.deepEqual(config.database.ssl, { rejectUnauthorized: true });
  assert.equal(config.port, 8080);
  for (const change of [
    { DOCKVISION_PUBLIC_ORIGIN: "http://staging.example.com" },
    { DOCKVISION_PUBLIC_ORIGIN: "https://user:pass@staging.example.com" },
    { DOCKVISION_PUBLIC_ORIGIN: "https://staging.example.com/path" },
    { DOCKVISION_STAGING_PASSWORD: "short" }, { DB_HOST: "" },
    { PORT: "invalid" }, { DB_PORT: "0" },
  ]) assert.throws(() => readCloudConfiguration({ ...settings, ...change }));
});

test("cloud imports and app construction never load local execution or open resources", () => {
  const result = spawnSync(process.execPath, ["-e", `
    const Module = require('node:module');
    const load = Module._load;
    Module._load = function(request, parent, ...rest) {
      const resolved = Module._resolveFilename(request, parent);
      if (/[/\\\\]server[/\\\\](execution[/\\\\]|db[/\\\\]|lib[/\\\\](runStore|windowsVm|runRecovery|runSupervisior|launchStore|launchService))/.test(resolved)) {
        throw new Error('Unexpected local dependency: ' + resolved);
      }
      return load.call(this, request, parent, ...rest);
    };
    global.setInterval = () => { throw new Error('Unexpected timer'); };
    require('node:net').Server.prototype.listen = () => { throw new Error('Unexpected listener'); };
    require('./cloud/index');
    require('./cloud/app').createCloudApp({
      db: { query() { throw new Error('Unexpected query'); } },
      configuration: { origin: 'https://staging.example.com', stagingPassword: 'fixture' },
    });
  `], { cwd: path.resolve(__dirname, ".."), encoding: "utf8", timeout: 5000 });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
});

test("staging gate protects HTML and APIs; cross-origin writes are rejected", async (t) => {
  const base = await serve(t);
  for (const route of ["/", "/api/health", "/api/runs"]) {
    const response = await fetch(`${base}${route}`);
    assert.equal(response.status, 401);
    assert.match(response.headers.get("www-authenticate"), /Basic/);
  }
  assert.equal((await fetch(`${base}/api/health`, { headers: { authorization } })).status, 200);
  for (const origin of [undefined, "https://evil.example.com", "null"]) {
    const headers = { authorization, ...(origin ? { origin } : {}) };
    assert.equal((await fetch(`${base}/api/auth/logout`, { method: "POST", headers })).status, 403);
  }
});

test("cloud startup closes its pool on failure and closes resources once on shutdown", () => {
  const result = spawnSync(process.execPath, ["-e", `
    const assert = require('node:assert/strict');
    const Module = require('node:module');
    const load = Module._load;
    const settings = ${JSON.stringify(settings)};
    let fail = true;
    let poolsClosed = 0;
    let serversClosed = 0;
    Module._load = function(request, parent, ...rest) {
      if (request === 'node:fs') return { accessSync() {} };
      if (request === 'pg') return { Pool: class {
        async query() { if (fail) throw new Error('fixture connection failure'); }
        async end() { poolsClosed++; }
      } };
      if (request === '../startup') return {
        createSessionMaintenance() { return {}; },
        async startServer({ app, port, host }) {
          assert.equal(typeof app, 'function');
          assert.equal(port, 8080);
          assert.equal(host, '0.0.0.0');
          return { server: {}, async close() { serversClosed++; } };
        },
      };
      return load.call(this, request, parent, ...rest);
    };
    (async () => {
      const { startCloudServer } = require('./cloud/index');
      await assert.rejects(startCloudServer({ env: settings }), /fixture connection failure/);
      assert.equal(poolsClosed, 1);
      fail = false;
      const runtime = await startCloudServer({ env: settings });
      assert.equal(runtime.close(), runtime.close());
      await runtime.close();
      assert.equal(serversClosed, 1);
      assert.equal(poolsClosed, 2);
    })().catch((error) => { console.error(error); process.exitCode = 1; });
  `], { cwd: path.resolve(__dirname, ".."), encoding: "utf8", timeout: 5000 });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
});

test("cloud rejects every execution route and deletion workflow without database or disk work", async (t) => {
  const base = await serve(t);
  for (const [method, route] of [
    ["POST", "/api/runs/start"], ["POST", "/api/runs/start2"], ["POST", "/api/docker/start-smoke"],
    ["GET", "/api/runs"], ["GET", "/api/runs/run-fixture"], ["DELETE", "/api/runs/run-fixture"],
    ["POST", "/api/runs/run-fixture/cancel"], ["POST", "/api/runs/run-fixture/cancel2"],
    ["GET", "/api/runs/run-fixture/files/logs/task.log"], ["GET", "/api/docker/ping"],
    ["GET", "/api/windows-vm/status"], ["POST", "/api/windows-vm/start"], ["GET", "/api/storage/space"],
    ["POST", "/api/auth/delete-account"], ["POST", "/api/auth/delete-account/resume"], ["GET", "/api/auth/deletion-status"],
  ]) {
    const response = await fetch(`${base}${route}`, {
      method, headers: { authorization, origin: settings.DOCKVISION_PUBLIC_ORIGIN },
    });
    assert.equal(response.status, 503, route);
    const body = await response.json();
    assert.equal(body.code, "EXECUTION_NOT_CONFIGURED");
    assert.equal(body.success, false);
    assert.equal(body.runId, undefined);
    assert.deepEqual(body.fieldErrors, []);
  }
});

test("cloud serves SPA routes and assets but never HTML for missing API endpoints", async (t) => {
  const frontendRoot = await fs.mkdtemp(path.join(os.tmpdir(), "dockvision-cloud-ui-"));
  t.after(() => fs.rm(frontendRoot, { recursive: true, force: true }));
  await fs.writeFile(path.join(frontendRoot, "index.html"), "<!doctype html><title>Fixture</title>");
  await fs.writeFile(path.join(frontendRoot, "fixture.js"), "console.log('fixture');");
  const base = await serve(t, { frontendRoot });
  for (const route of ["/", "/dashboard", "/set-new-password"]) {
    const response = await fetch(`${base}${route}`, { headers: { authorization } });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /text\/html/);
    assert.equal(response.headers.get("cache-control"), "no-store");
  }
  assert.equal((await fetch(`${base}/fixture.js`, { headers: { authorization } })).status, 200);
  for (const route of ["/api/unknown", "/api", "/missing.js", "/.env"]) {
    const response = await fetch(`${base}${route}`, { headers: { authorization } });
    assert.equal(response.status, 404, route);
    assert.match(response.headers.get("content-type"), /application\/json/);
  }
});