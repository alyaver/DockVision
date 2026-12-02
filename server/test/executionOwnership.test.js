const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter, once } = require("node:events");
const { fork, spawnSync } = require("node:child_process");
const { claimExecutionOwnership, OWNERSHIP_FILE } = require("../execution/ownership");
const { startExecutionService } = require("../execution/service");

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "dockvision-owner-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

test("existing empty, malformed, or stale records are preserved and block startup", async (t) => {
  const root = await fixture(t);
  const file = path.join(root, OWNERSHIP_FILE);
  await fs.mkdir(path.join(root, "active"));
  const pointer = '{"runId":"run-preserved"}';
  await fs.writeFile(path.join(root, "active/current-run.json"), pointer);
  for (const content of ["", "{", '{"pid":99999999,"startedUtc":"2000-01-01"}']) {
    await fs.writeFile(file, content);
    assert.throws(() => claimExecutionOwnership({ sharedRoot: root }), { code: "EXECUTION_ALREADY_OWNED" });
    assert.equal(await fs.readFile(file, "utf8"), content);
    assert.equal(await fs.readFile(path.join(root, "active/current-run.json"), "utf8"), pointer);
  }
});

test("ownership survives maintenance stop, cleans on exit, and never removes a changed record", async (t) => {
  const root = await fixture(t);
  const owner = new EventEmitter();
  owner.pid = 123;
  await startExecutionService({
    preflight: async () => ({ ok: true }),
    claimOwnership: () => claimExecutionOwnership({ sharedRoot: root, processRef: owner }),
    createExecution: () => ({ start() {}, stop() {} }),
  }).then((runtime) => runtime.close());
  assert.throws(() => claimExecutionOwnership({ sharedRoot: root }), { code: "EXECUTION_ALREADY_OWNED" });
  owner.emit("exit");
  await assert.rejects(fs.access(path.join(root, OWNERSHIP_FILE)), { code: "ENOENT" });
  const next = new EventEmitter();
  claimExecutionOwnership({ sharedRoot: root, processRef: next });
  await fs.writeFile(path.join(root, OWNERSHIP_FILE), "changed");
  next.emit("exit");
  assert.equal(await fs.readFile(path.join(root, OWNERSHIP_FILE), "utf8"), "changed");
});

test("ownership rejection precedes execution construction and recovery", async () => {
  await assert.rejects(startExecutionService({
    preflight: async () => ({ ok: true }),
    claimOwnership() { const error = new Error("owned"); error.code = "EXECUTION_ALREADY_OWNED"; throw error; },
    createExecution() { assert.fail("Execution constructed before ownership"); },
  }), { code: "EXECUTION_ALREADY_OWNED" });
});

test("directory aliases cannot create a second owner", async (t) => {
  const root = await fixture(t);
  const real = path.join(root, "real");
  const alias = path.join(root, "alias");
  await fs.mkdir(real);
  await fs.symlink(real, alias, process.platform === "win32" ? "junction" : "dir");
  const owner = new EventEmitter();
  claimExecutionOwnership({ sharedRoot: real, processRef: owner });
  assert.throws(() => claimExecutionOwnership({ sharedRoot: alias }), { code: "EXECUTION_ALREADY_OWNED" });
  owner.emit("exit");
});

test("failed execution construction keeps ownership until the process exits", async (t) => {
  const root = await fixture(t);
  const owner = new EventEmitter();
  await assert.rejects(startExecutionService({
    preflight: async () => ({ ok: true }),
    claimOwnership: () => claimExecutionOwnership({ sharedRoot: root, processRef: owner }),
    createExecution() { throw new Error("construction failed"); },
  }), /construction failed/);
  assert.throws(() => claimExecutionOwnership({ sharedRoot: root }), { code: "EXECUTION_ALREADY_OWNED" });
  owner.emit("exit");
});

test("local API refuses an owned share before loading database or API dependencies", async (t) => {
  const root = await fixture(t);
  await fs.writeFile(path.join(root, OWNERSHIP_FILE), "existing-owner");
  const result = spawnSync(process.execPath, ["-e", `
    const assert = require('node:assert/strict');
    const Module = require('node:module');
    const load = Module._load;
    Module._load = function(request, parent, ...rest) {
      if (request === 'dotenv') return { config() {} };
      if (['nodemailer', './db/db', './app', './execution/localExecution'].includes(request)) {
        throw new Error('Loaded dependency before ownership: ' + request);
      }
      return load.call(this, request, parent, ...rest);
    };
    assert.rejects(require('./index').startLocalServer(), { code: 'EXECUTION_ALREADY_OWNED' })
      .catch((error) => { console.error(error); process.exitCode = 1; });
  `], { cwd: path.resolve(__dirname, ".."), encoding: "utf8", timeout: 5000,
    env: { ...process.env, DOCKVISION_SHARED_ROOT: root } });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  assert.equal(await fs.readFile(path.join(root, OWNERSHIP_FILE), "utf8"), "existing-owner");
});

test("write failure preserves partial ownership and permission errors do not register cleanup", async (t) => {
  const root = await fixture(t);
  const owner = new EventEmitter();
  const io = require("node:fs");
  assert.throws(() => claimExecutionOwnership({ sharedRoot: root, processRef: owner,
    io: { ...io, writeFileSync() { throw new Error("disk write failed"); } },
  }), /disk write failed/);
  owner.emit("exit");
  assert.equal(await fs.readFile(path.join(root, OWNERSHIP_FILE), "utf8"), "");
  const denied = new EventEmitter();
  assert.throws(() => claimExecutionOwnership({ sharedRoot: root, processRef: denied,
    io: { ...io, openSync() { const error = new Error("private path"); error.code = "EACCES"; throw error; } },
  }), { code: "EXECUTION_OWNERSHIP_FAILED" });
  assert.equal(denied.listenerCount("exit"), 0);
});

test("competing processes admit only one owner; normal exit permits restart, crash does not", { timeout: 15000 }, async (t) => {
  const root = await fixture(t);
  const script = path.join(root, "contender.cjs");
  const modulePath = require.resolve("../execution/ownership");
  await fs.writeFile(script, `
    const { claimExecutionOwnership } = require(${JSON.stringify(modulePath)});
    try { claimExecutionOwnership({ sharedRoot: process.argv[2] }); process.send('owned'); }
    catch(error) { process.send(error.code); process.disconnect(); }
    process.on('message', () => process.exit(0));
  `);
  const children = [];
  const spawnOwner = () => {
    const child = fork(script, [root], { stdio: ["ignore", "ignore", "pipe", "ipc"] });
    children.push(child);
    const exited = once(child, "exit");
    return { child, exited, message: once(child, "message").then(([message]) => message) };
  };
  t.after(async () => {
    await Promise.all(children.map(async (child) => {
      if (child.exitCode === null && child.signalCode === null) {
        const exited = once(child, "exit"); child.kill("SIGKILL"); await exited;
      }
    }));
  });
  const contenders = [spawnOwner(), spawnOwner(), spawnOwner()];
  const messages = await Promise.all(contenders.map((item) => item.message));
  assert.equal(messages.filter((value) => value === "owned").length, 1);
  assert.equal(messages.filter((value) => value === "EXECUTION_ALREADY_OWNED").length, 2);
  const winner = contenders[messages.indexOf("owned")];
  winner.child.send("exit");
  await Promise.all(contenders.map((item) => item.exited));
  const restarted = spawnOwner();
  assert.equal(await restarted.message, "owned");
  restarted.child.kill("SIGKILL");
  await restarted.exited;
  const afterCrash = spawnOwner();
  assert.equal(await afterCrash.message, "EXECUTION_ALREADY_OWNED");
  await afterCrash.exited;
});