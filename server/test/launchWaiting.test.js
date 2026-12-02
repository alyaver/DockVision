const { test } = require("node:test");
const assert = require("node:assert/strict");

const load = () => import("../../client/src/lib/launchWhenReady.mjs");
const notReady = (code) => Object.assign(new Error(code), { status: 409, code });

test("launch API defaults to same-origin requests and surfaces unavailable execution", async (t) => {
  const fs = require("node:fs/promises");
  const path = require("node:path");
  const source = await fs.readFile(path.resolve(__dirname, "../../client/src/lib/api.js"), "utf8");
  // Node has no Vite import.meta.env; substitute only the build-provided environment.
  const api = await import(`data:text/javascript;base64,${Buffer.from(source.replace("import.meta.env", "({})")).toString("base64")}`);
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    requests.push({ url, options });
    return new Response(JSON.stringify({ code: "EXECUTION_NOT_CONFIGURED", message: "PC execution is not connected" }), {
      status: 503, headers: { "Content-Type": "application/json" },
    });
  });
  await assert.rejects(api.startTestRun({ executionMode: "custom" }), {
    status: 503, code: "EXECUTION_NOT_CONFIGURED", message: "PC execution is not connected",
  });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "/api/runs/start");
  assert.equal(requests[0].options.credentials, "include");
});

test("confirmation waits through cold startup and delayed agent, then accepts once", async () => {
  const { launchWhenReady } = await load();
  let calls = 0;
  let clock = 0;
  const messages = [];
  const payload = { executionMode: "custom" };
  const accepted = await launchWhenReady(payload, {
    launch: async (body) => {
      assert.equal(body, payload);
      calls++;
      if (calls === 1) throw notReady("GUEST_STARTING");
      if (calls === 2) throw notReady("GUEST_PREPARING");
      if (calls === 3) throw notReady("AGENT_NOT_READY");
      return { runId: "run-fixture" };
    },
    now: () => clock, sleep: async (ms) => { clock += ms; },
    onProgress: (message) => messages.push(message),
  });
  assert.equal(accepted.runId, "run-fixture");
  assert.equal(calls, 4);
  assert.ok(messages.some((message) => message.includes("Starting Windows")));
  assert.ok(messages.some((message) => message.includes("Preparing the Windows test environment")));
  assert.ok(messages.some((message) => message.includes("test agent")));
});

test("readiness timeout is bounded and provides recovery instructions", async () => {
  const { launchWhenReady } = await load();
  let clock = 0;
  let calls = 0;
  await assert.rejects(launchWhenReady({}, {
    launch: async () => { calls++; throw notReady("AGENT_NOT_READY"); },
    now: () => clock, sleep: async (ms) => { clock += ms; },
    timeoutMs: 9000,
  }), /automatic guest-preparation status and logs/);
  assert.equal(calls, 3);
});

test("conflict, validation, startup failure and uncertain network failures are never retried", async () => {
  const { launchWhenReady } = await load();
  for (const error of [notReady("RUN_ACTIVE"), notReady("GUEST_START_FAILED"), notReady("GUEST_PREPARATION_FAILED"),
    Object.assign(new Error("Invalid"), { status: 400 }),
    Object.assign(new Error("PC execution is not connected"), { status: 503, code: "EXECUTION_NOT_CONFIGURED" }),
    new TypeError("Failed to fetch")]) {
    let calls = 0;
    await assert.rejects(launchWhenReady({}, {
      launch: async () => { calls++; throw error; },
    }), (actual) => actual === error);
    assert.equal(calls, 1);
  }
});

test("leaving confirmation stops further admission attempts", async () => {
  const { launchWhenReady } = await load();
  const controller = new AbortController();
  let calls = 0;
  await assert.rejects(launchWhenReady({}, {
    signal: controller.signal,
    launch: async () => { calls++; throw notReady("AGENT_NOT_READY"); },
    sleep: async () => controller.abort(),
  }), { name: "AbortError" });
  assert.equal(calls, 1);
});