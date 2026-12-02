const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const { createApp } = require("../app");

function substituteExecution(overrides = {}) {
  return {
    launch: async () => ({ runId: "run-substitute", containerId: "substitute" }),
    list: async () => [], readOwned: async () => null,
    cancelOwned: async () => null, cancelOwned2: async () => null,
    deleteRun: async () => { throw new Error("Unexpected deletion"); },
    getArtifact: async () => null,
    cleanupAccountRuns: async () => ({ remainingRunIds: [] }),
    pingDocker: async () => "substitute docker output",
    getWindowsVmStatus: async () => ({ available: true, running: true }),
    ensureWindowsVmRunning: async () => ({ available: true, running: true }),
    hasStorageSpace: async () => true,
    ...overrides,
  };
}

async function serve(t, app) {
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  return `http://127.0.0.1:${server.address().port}`;
}

test("importing the API and entry point does not load local execution or start resources", () => {
  // A separate process proves this without relying on another test's require cache.
  const result = spawnSync(process.execPath, ["-e", `
    const assert = require('node:assert/strict');
    const Module = require('node:module');
    const load = Module._load;
    Module._load = function(request, parent, ...rest) {
      const resolved = Module._resolveFilename(request, parent);
      if (/[/\\\\]server[/\\\\](execution[/\\\\]|db[/\\\\]|lib[/\\\\](runStore|windowsVm|runRecovery|runSupervisior|launchStore|launchService))/.test(resolved)) {
        throw new Error('API imported a local dependency: ' + resolved);
      }
      return load.call(this, request, parent, ...rest);
    };
    global.setInterval = () => { throw new Error('Unexpected timer'); };
    require('node:net').Server.prototype.listen = () => { throw new Error('Unexpected listener'); };
    const { createApp } = require('./app');
    require('./index');
    const execution = new Proxy({}, { get: () => () => { throw new Error('Unexpected execution'); } });
    const db = { query() { throw new Error('Unexpected query'); } };
    assert.equal(typeof createApp({ db, execution }), 'function');
  `], { cwd: path.join(__dirname, ".."), encoding: "utf8", timeout: 5000 });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
});

test("application requires an explicit execution implementation", () => {
  assert.throws(() => createApp({ db: { query() {} } }), /execution.launch/);
});

test("the real API runs against a substitute service and preserves readiness responses", async (t) => {
  let calls = 0;
  const execution = substituteExecution({ pingDocker: async () => { calls++; return "fixture"; } });
  const db = { query() { throw new Error("Health checks must not query the database"); } };
  const app = createApp({ db, execution });
  assert.equal(calls, 0);
  const base = await serve(t, app);
  assert.deepEqual(await (await fetch(`${base}/api/health`)).json(), { success: true, message: "Backend is running" });
  assert.deepEqual(await (await fetch(`${base}/api/docker/ping`)).json(), {
    success: true, message: "Docker is reachable", output: "fixture",
  });
  assert.equal(calls, 1);
  assert.deepEqual(await (await fetch(`${base}/api/storage/space`)).json(), {
    success: true, message: "Sufficient storage space",
  });
  assert.equal((await fetch(`${base}/api/windows-vm/start`, { method: "POST" })).status, 200);
  assert.equal((await fetch(`${base}/api/windows-vm/status`)).status, 200);
});

test("all launch aliases authenticate and check account eligibility before execution", async (t) => {
  const calls = [];
  let eligible = true;
  const db = {
    async query(sql, values) {
      if (sql.includes("FROM sessions")) {
        return { rows: values[0] === "valid" ? [{ user_id: 17, deletion_status: "active" }] : [] };
      }
      assert.match(sql, /SELECT deletion_status FROM users/);
      assert.deepEqual(values, [17]);
      return { rows: [{ deletion_status: eligible ? "active" : "pending" }] };
    },
  };
  const execution = substituteExecution({ launch: async (body, context) => {
    calls.push({ body, context });
    return { runId: "run-boundary", containerId: "fixture" };
  } });
  const base = await serve(t, createApp({ db, execution }));
  for (const route of ["/api/runs/start", "/api/runs/start2", "/api/docker/start-smoke"]) {
    const before = calls.length;
    const request = (token, body = '{}') => fetch(`${base}${route}`, {
      method: "POST", headers: { "Content-Type": "application/json", Cookie: `session_token=${token}` }, body,
    });
    assert.equal((await request("expired")).status, 401);
    eligible = false;
    assert.equal((await request("valid")).status, 423);
    eligible = true;
    assert.equal((await request("valid", '{')).status, 400);
    assert.equal(calls.length, before);
    const response = await request("valid", JSON.stringify({ ownerUserId: 999, testName: "Boundary" }));
    assert.equal(response.status, 202);
    assert.deepEqual(await response.json(), { success: true, runId: "run-boundary", containerId: "fixture" });
    assert.deepEqual(calls.at(-1).context, { ownerUserId: 17 });
  }
});

test("the API can deliver an artifact without receiving a filesystem path", async (t) => {
  const calls = [];
  const db = { query: async () => ({ rows: [{ user_id: 17, deletion_status: "active" }] }) };
  const execution = substituteExecution({
    getArtifact: async (...args) => {
      calls.push(args);
      return { downloadName: null, send(res) { res.type("text/plain").send("remote-capable content"); } };
    },
  });
  const base = await serve(t, createApp({ db, execution }));
  const url = `${base}/api/runs/run-boundary/files/logs/task.log`;
  assert.equal((await fetch(url)).status, 401);
  assert.equal(calls.length, 0);
  const response = await fetch(url, { headers: { Cookie: "session_token=valid" } });
  assert.equal(await response.text(), "remote-capable content");
  assert.deepEqual(calls, [["run-boundary", "logs/task.log", 17, { download: false }]]);
});
