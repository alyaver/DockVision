const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { fork } = require("node:child_process");
const { once } = require("node:events");

test("service shutdown preserves an active iteration and restart consumes its result once", { timeout: 20000 }, async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "dockvision-restart-"));
  const children = [];
  t.after(async () => {
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) {
        const exited = once(child, "exit");
        child.kill("SIGKILL");
        await exited;
      }
    }
    await fs.rm(root, { recursive: true, force: true });
  });

  const runId = "run-1234567890-restart";
  const runRoot = path.join(root, "runs", runId);
  const current = path.join(runRoot, "iterations", "2");
  const previous = path.join(runRoot, "iterations", "1");
  const pointerPath = path.join(root, "active", "current-run.json");
  const resultPath = path.join(current, "result.json");
  const options = { iterations: 2, captureIntervalSeconds: 5, iterationTimeoutSeconds: 300 };
  const task = {
    runId, taskId: `${runId}-task`, taskType: "script_runner", status: "queued",
    createdUtc: "2026-11-01T00:00:00.000Z", runOptions: options,
    payload: { runnerPath: "uploaded-runner.py", configPath: "uploaded-task-plan.json" },
  };
  await Promise.all([
    fs.mkdir(path.join(root, "active"), { recursive: true }),
    fs.mkdir(path.join(runRoot, "logs"), { recursive: true }),
    fs.mkdir(current, { recursive: true }),
    fs.mkdir(previous, { recursive: true }),
  ]);
  const preserved = new Map([
    [pointerPath, JSON.stringify({
      runId, iterationNumber: 2, createdUtc: task.createdUtc, updatedUtc: task.createdUtc,
      channel: {
        taskPath: `runs/${runId}/iterations/2/task.json`,
        resultPath: `runs/${runId}/iterations/2/result.json`,
        logsDir: `runs/${runId}/iterations/2/logs`,
        screenshotsDir: `runs/${runId}/iterations/2/screenshots`,
        artifactsDir: `runs/${runId}/iterations/2/artifacts`,
      },
    })],
    [path.join(runRoot, "task.json"), JSON.stringify(task)],
    [path.join(current, "task.json"), JSON.stringify({ ...task, taskId: `${runId}-iteration-2`, iterationNumber: 2, status: "running" })],
    [path.join(previous, "result.json"), JSON.stringify({ status: "completed", artifactsFinalized: true })],
    [path.join(runRoot, "uploaded-runner.py"), "# preserved fixture only; never executed\n"],
    [path.join(runRoot, "uploaded-task-plan.json"), "{\n  \"fixture\": true\n}\n"],
  ]);
  await Promise.all([
    ...Array.from(preserved, ([file, content]) => fs.writeFile(file, content)),
    fs.writeFile(path.join(runRoot, "meta.json"), JSON.stringify({
      runId, taskId: task.taskId, status: "running", createdUtc: task.createdUtc,
      settings: options, iterationState: { total: 2, current: 2, completed: 1, failed: 0 },
    })),
    fs.writeFile(path.join(runRoot, "logs", "task.log"), ""),
  ]);

  const script = path.join(root, "service-fixture.cjs");
  await fs.writeFile(script, `
    const fs = require('node:fs/promises');
    const originalRead = fs.readFile;
    let observed = false;
    fs.readFile = async function(file, ...args) {
      if (file === ${JSON.stringify(resultPath)} && !observed) {
        observed = true;
        process.send('waiting');
      }
      return originalRead.call(this, file, ...args);
    };
    const { startExecutionService, runExecutionService } = require(${JSON.stringify(require.resolve("../execution/service"))});
    const { createLocalExecution } = require(${JSON.stringify(require.resolve("../execution/localExecution"))});
    const { resumeActiveRun } = require(${JSON.stringify(require.resolve("../lib/runRecovery"))});
    const { superviseRun } = require(${JSON.stringify(require.resolve("../lib/runSupervisior"))});
    // Windows does not deliver child.kill('SIGTERM') as a Node signal handler.
    // IPC invokes the real handler; container smoke covers actual Linux SIGTERM.
    process.on('message', () => process.emit('SIGTERM'));
    void runExecutionService({
      start: () => startExecutionService({
        preflight: async () => ({ ok: true }),
        createExecution: () => createLocalExecution({
          scheduler: { start() {} },
          recover: () => resumeActiveRun({
            supervise: async (runId) => {
              await superviseRun(runId, { prune: async () => ({ removedRunIds: [] }) });
              process.send('completed');
            },
            onError: (error) => { console.error(error); process.exit(1); },
          }),
        }),
      }),
      log: () => process.send('started'),
    });
  `);

  function start() {
    const child = fork(script, [], {
      env: { ...process.env, DOCKVISION_SHARED_ROOT: root },
      stdio: ["ignore", "ignore", "pipe", "ipc"],
    });
    children.push(child);
    let diagnostics = "";
    child.stderr.on("data", (chunk) => { diagnostics += chunk; });
    const messages = new Set();
    child.on("message", (message) => messages.add(message));
    const exited = once(child, "exit");
    return {
      child, exited,
      async wait(message) {
        const deadline = Date.now() + 5000;
        while (!messages.has(message)) {
          assert.equal(child.exitCode, null, diagnostics);
          assert.ok(Date.now() < deadline, `Missing ${message}: ${diagnostics}`);
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
      },
    };
  }
  async function stop(service) {
    service.child.send("shutdown");
    assert.deepEqual(await service.exited, [0, null]);
    await assert.rejects(fs.access(path.join(root, ".dockvision-execution-owner.json")), { code: "ENOENT" });
  }
  async function verifyPreserved() {
    for (const [file, content] of preserved) assert.equal(await fs.readFile(file, "utf8"), content);
    await assert.rejects(fs.access(path.join(runRoot, "cancel.json")), { code: "ENOENT" });
    await assert.rejects(fs.access(path.join(runRoot, "cancel-request.json")), { code: "ENOENT" });
    await assert.rejects(fs.access(path.join(runRoot, "iterations", "3")), { code: "ENOENT" });
  }

  const first = start();
  await first.wait("started");
  await first.wait("waiting");
  await stop(first);
  await verifyPreserved();
  await assert.rejects(fs.access(resultPath), { code: "ENOENT" });
  const interrupted = JSON.parse(await fs.readFile(path.join(runRoot, "meta.json"), "utf8"));
  assert.equal(interrupted.status, "running");
  assert.equal(interrupted.iterationState.completed, 1);

  const result = JSON.stringify({ status: "completed", finishedUtc: "2026-11-01T00:02:00.000Z", artifactsFinalized: true });
  await fs.writeFile(resultPath, result);
  const second = start();
  await second.wait("completed");
  await stop(second);
  await verifyPreserved();
  assert.equal(await fs.readFile(resultPath, "utf8"), result);
  const completed = await fs.readFile(path.join(runRoot, "meta.json"), "utf8");
  assert.equal(JSON.parse(completed).status, "completed");
  assert.deepEqual(JSON.parse(completed).iterationState, { total: 2, current: 2, completed: 2, failed: 0 });

  const third = start();
  await third.wait("started");
  await stop(third);
  assert.equal(await fs.readFile(path.join(runRoot, "meta.json"), "utf8"), completed);
  const log = await fs.readFile(path.join(runRoot, "logs", "task.log"), "utf8");
  assert.equal(log.split("Iteration 2 completed successfully.").length - 1, 1);
  await verifyPreserved();
});