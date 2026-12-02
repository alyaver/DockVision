const { test } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { createSessionMaintenance, startServer } = require("../startup");
const { createLocalExecution } = require("../execution/localExecution");

test("default admission retains owner-scoped cleanup before publication", async () => {
  const { spawnSync } = require("node:child_process");
  const path = require("node:path");
  const result = spawnSync(process.execPath, ["-e", `
    const assert = require('node:assert/strict');
    const runStore = require('./lib/runStore');
    const launchService = require('./lib/launchService');
    let called = false;
    launchService.createLaunchService = ({ beforePublish }) => {
      assert.equal(beforePublish, runStore.pruneOwnedCompletedRuns);
      called = true;
      return async () => ({ runId: 'fixture' });
    };
    require('./execution/localExecution').createLocalExecution();
    assert.equal(called, true);
  `], { cwd: path.resolve(__dirname, ".."), encoding: "utf8", timeout: 5000 });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
});

test("local execution construction is inert and start schedules recovery/cleanup only once", async () => {
  const events = [];
  const execution = createLocalExecution({
    recover: async () => events.push("recover"),
    scheduler: { start() { events.push("cleanup"); return 42; } },
    clearIntervalFn: (timer) => events.push(["clear", timer]),
  });
  assert.deepEqual(events, []);
  execution.start();
  execution.start();
  await Promise.resolve();
  assert.deepEqual(events, ["cleanup", "recover"]);
  execution.stop();
  execution.stop();
  assert.deepEqual(events, ["cleanup", "recover", ["clear", 42]]);
});

test("execution supervises an admitted run and does not supervise rejected admission", async () => {
  const supervised = [];
  let reject = false;
  const failure = new Error("Guest is not ready");
  const execution = createLocalExecution({
    admit: async (body, context) => {
      assert.deepEqual(context, { ownerUserId: 17 });
      if (reject) throw failure;
      return { runId: "run-admitted" };
    },
    supervise: async (runId) => supervised.push(runId),
  });
  assert.deepEqual(await execution.launch({}, { ownerUserId: 17 }), { runId: "run-admitted" });
  assert.deepEqual(supervised, ["run-admitted"]);
  reject = true;
  await assert.rejects(execution.launch({}, { ownerUserId: 17 }), failure);
  assert.deepEqual(supervised, ["run-admitted"]);
});

test("a supervisor failure is reported without changing an already accepted launch", async () => {
  const errors = [];
  const execution = createLocalExecution({
    admit: async () => ({ runId: "run-accepted" }),
    supervise() { throw new Error("monitoring failure"); },
    onError: (...args) => errors.push(args),
  });
  assert.deepEqual(await execution.launch({}, { ownerUserId: 17 }), { runId: "run-accepted" });
  await Promise.resolve();
  assert.equal(errors.length, 1);
  assert.match(errors[0][1].message, /monitoring failure/);
});

test("local deletion enforces ownership even without an HTTP router", async () => {
  const deleted = [];
  const execution = createLocalExecution({ store: {
    readRunForOwner: async (runId, userId) => userId === 17 ? { runId } : null,
    deleteCompletedRun: async (...args) => { deleted.push(args); return { deleted: true }; },
  } });
  await assert.rejects(execution.deleteRun("run-owned", "CONFIRM", 18), { status: 404 });
  assert.deepEqual(deleted, []);
  assert.deepEqual(await execution.deleteRun("run-owned", "CONFIRM", 17), { deleted: true });
  assert.deepEqual(deleted, [["run-owned", "CONFIRM"]]);
});

test("session maintenance starts once independently of execution", async () => {
  const queries = [];
  const timers = [];
  const cleared = [];
  const maintenance = createSessionMaintenance({
    db: { query: async (sql) => queries.push(sql) },
    setIntervalFn: (fn, ms) => { timers.push({ fn, ms }); return 7; },
    clearIntervalFn: (id) => cleared.push(id),
  });
  assert.equal(queries.length, 0);
  maintenance.start();
  maintenance.start();
  assert.equal(queries.length, 1);
  assert.match(queries[0], /DELETE FROM sessions/);
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 60000);
  timers[0].fn();
  assert.equal(queries.length, 2);
  maintenance.stop();
  maintenance.stop();
  assert.deepEqual(cleared, [7]);
});

test("listener starts background components once and closes them once", async (t) => {
  const events = [];
  const app = express();
  app.get("/health", (req, res) => res.sendStatus(200));
  const runtime = await startServer({
    app, port: 0, host: "127.0.0.1",
    execution: { start: () => events.push("execution"), stop: () => events.push("stop execution") },
    maintenance: { start: () => events.push("sessions"), stop: () => events.push("stop sessions") },
  });
  t.after(() => runtime.close());
  assert.deepEqual(events, ["execution", "sessions"]);
  const response = await fetch(`http://127.0.0.1:${runtime.server.address().port}/health`);
  assert.equal(response.status, 200);
  await response.text();
  await Promise.all([runtime.close(), runtime.close()]);
  assert.deepEqual(events, ["execution", "sessions", "stop sessions", "stop execution"]);
});

test("a failed listener bind does not start execution or maintenance", async (t) => {
  const app = express();
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const forbidden = { start() { assert.fail("Background work started before bind"); }, stop() {} };
  await assert.rejects(startServer({
    app, port: server.address().port, host: "127.0.0.1", execution: forbidden, maintenance: forbidden,
  }), { code: "EADDRINUSE" });
});
