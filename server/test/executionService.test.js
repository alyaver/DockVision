const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const { startExecutionService: startService, runExecutionService } = require("../execution/service");
// Most tests exercise lifecycle with no filesystem access. Ownership itself is
// verified separately against disposable directories and real child processes.
const startExecutionService = (options) => startService({ claimOwnership() {}, ...options });

test("execution entry point imports without loading runtime dependencies or opening resources", () => {
  const result = spawnSync(process.execPath, ["-e", `
    const Module = require('node:module');
    const load = Module._load;
    Module._load = function(request, parent, ...rest) {
      const resolved = Module._resolveFilename(request, parent);
      if (resolved !== require.resolve('./execution/service') &&
          /[/\\\\]server[/\\\\]/.test(resolved)) throw new Error('Unexpected dependency: ' + resolved);
      return load.call(this, request, parent, ...rest);
    };
    global.setInterval = () => { throw new Error('Unexpected timer'); };
    require('node:net').Server.prototype.listen = () => { throw new Error('Unexpected listener'); };
    require('./execution/service');
  `], { cwd: path.resolve(__dirname, ".."), encoding: "utf8", timeout: 5000 });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
});

test("preflight must pass before constructing or starting execution", async () => {
  for (const report of [undefined, {}, { ok: false }, { ok: "true" }]) {
    await assert.rejects(startExecutionService({
      preflight: async () => report,
      claimOwnership() { assert.fail("Ownership claimed after failed preflight"); },
      createExecution() { assert.fail("Execution constructed after failed preflight"); },
    }), { code: "PREFLIGHT_FAILED" });
  }
  const failure = new Error("probe failed");
  await assert.rejects(startExecutionService({
    preflight: async () => { throw failure; },
    claimOwnership() { assert.fail("Ownership claimed after probe error"); },
    createExecution() { assert.fail("Execution constructed after probe error"); },
  }), failure);
});

test("the real execution adapter composes without PostgreSQL, SMTP, or an HTTP app", () => {
  const result = spawnSync(process.execPath, ["-e", `
    const assert = require('node:assert/strict');
    const Module = require('node:module');
    const load = Module._load;
    let recovered = 0;
    let scheduled = 0;
    let cleared = 0;
    Module._load = function(request, parent, ...rest) {
      const resolved = Module._resolveFilename(request, parent);
      if (['pg', 'nodemailer', 'express'].includes(request) ||
          /[/\\\\]server[/\\\\](db[/\\\\]|app\\.js|index\\.js|startup\\.js|routes[/\\\\])/.test(resolved)) {
        throw new Error('Unexpected web dependency: ' + resolved);
      }
      const value = load.call(this, request, parent, ...rest);
      if (resolved === require.resolve('./execution/localExecution')) {
        return { createLocalExecution: () => value.createLocalExecution({
          recover: async () => { recovered++; },
          scheduler: { start() { scheduled++; return 42; } },
          clearIntervalFn(timer) { assert.equal(timer, 42); cleared++; },
        }) };
      }
      return value;
    };
    global.setInterval = () => { throw new Error('Unexpected real timer'); };
    require('node:net').Server.prototype.listen = () => { throw new Error('Unexpected listener'); };
    (async () => {
      const { startExecutionService } = require('./execution/service');
      const runtime = await startExecutionService({ preflight: async () => ({ ok: true }), claimOwnership() {} });
      assert.equal(recovered, 1);
      assert.equal(scheduled, 1);
      await runtime.close();
      assert.equal(cleared, 1);
    })().catch((error) => { console.error(error); process.exitCode = 1; });
  `], { cwd: path.resolve(__dirname, ".."), encoding: "utf8", timeout: 5000 });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
});

test("standalone service starts execution once and closes once even with concurrent calls", async () => {
  const events = [];
  const runtime = await startExecutionService({
    preflight: async () => { events.push("preflight"); return { ok: true }; },
    createExecution: () => {
      events.push("construct");
      return { start: () => events.push("start"), stop: async () => events.push("stop") };
    },
  });
  assert.deepEqual(events, ["preflight", "construct", "start"]);
  assert.equal(runtime.close(), runtime.close());
  await runtime.close();
  assert.deepEqual(events, ["preflight", "construct", "start", "stop"]);
});

test("failed start rolls back maintenance and preserves the original error", async () => {
  for (const rollbackFails of [false, true]) {
    const failure = new Error("start failed");
    let stopped = 0;
    await assert.rejects(startExecutionService({
      preflight: async () => ({ ok: true }),
      createExecution: () => ({
        start: async () => { throw failure; },
        stop() { stopped++; if (rollbackFails) throw new Error("rollback failed"); },
      }),
    }), failure);
    assert.equal(stopped, 1);
  }
});

function processFixture() {
  const processRef = new EventEmitter();
  const exits = [];
  let exited;
  const finished = new Promise((resolve) => { exited = resolve; });
  processRef.exit = (code) => { exits.push(code); exited(); };
  return { processRef, exits, finished };
}

test("signals close the service once before exit, including signals during startup", async () => {
  for (const earlySignal of [false, true]) {
    const f = processFixture();
    const events = [];
    let release;
    const ready = new Promise((resolve) => { release = resolve; });
    const running = runExecutionService({
      processRef: f.processRef,
      start: async () => { await ready; return { close: async () => events.push("close") }; },
      log: () => events.push("started"),
      onError: (message) => assert.fail(message),
    });
    if (earlySignal) f.processRef.emit("SIGTERM");
    release();
    await running;
    if (!earlySignal) f.processRef.emit("SIGINT");
    f.processRef.emit("SIGTERM");
    await f.finished;
    assert.deepEqual(f.exits, [0]);
    assert.deepEqual(events, earlySignal ? ["close"] : ["started", "close"]);
    assert.equal(f.processRef.listenerCount("SIGINT"), 0);
    assert.equal(f.processRef.listenerCount("SIGTERM"), 0);
  }
});

test("CLI reports sanitized startup failure and removes signal handlers", async () => {
  const f = processFixture();
  const messages = [];
  await runExecutionService({
    processRef: f.processRef,
    start: async () => { throw new Error("private diagnostic"); },
    log: () => assert.fail("Reported successful startup"),
    onError: (message) => messages.push(message),
  });
  assert.equal(f.processRef.exitCode, 1);
  assert.deepEqual(messages, ["Local execution service startup failed."]);
  assert.equal(f.processRef.listenerCount("SIGINT"), 0);
  assert.equal(f.processRef.listenerCount("SIGTERM"), 0);
});

test("shutdown failure exits unsuccessfully without retrying stop or exposing diagnostics", async () => {
  const f = processFixture();
  const messages = [];
  let closed = 0;
  await runExecutionService({
    processRef: f.processRef,
    start: async () => ({ close: async () => { closed++; throw new Error("private diagnostic"); } }),
    log() {}, onError: (message) => messages.push(message),
  });
  f.processRef.emit("SIGTERM");
  f.processRef.emit("SIGINT");
  await f.finished;
  assert.equal(closed, 1);
  assert.deepEqual(f.exits, [1]);
  assert.deepEqual(messages, ["Local execution service shutdown failed."]);
});