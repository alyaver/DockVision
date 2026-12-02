const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { checkLocalPrerequisites } = require("../execution/preflight");

const vmRoot = path.resolve(__dirname, "fixture-vm");
function fixture({ engine, service, fail } = {}) {
  const calls = [];
  const windows = {
    environment: { KVM: "N", NETWORK: "user" },
    volumes: [
      { type: "bind", source: path.join(vmRoot, "OS"), target: "/storage" },
      { type: "bind", source: path.join(vmRoot, "shared"), target: "/shared" },
    ],
    ...service,
  };
  return { calls, execute: async (command, args, options) => {
    calls.push({ command, args, options });
    const operation = args[0] === "info" ? "engine" : args.includes("version") ? "compose" : "config";
    if (operation === fail) throw new Error("private Docker diagnostic must not appear in report");
    return { stdout: operation === "engine" ? JSON.stringify(engine || { os: "linux", architecture: "x86_64" }) :
      operation === "compose" ? "5.7.1\n" : JSON.stringify({ services: { windows } }) };
  } };
}

test("preflight checks configuration without mutation or live storage access", async () => {
  const f = fixture();
  const report = await checkLocalPrerequisites({ ...f, vmRoot, composeFile: "docker-compose.software.yml" });
  assert.equal(report.ok, true);
  assert.equal(report.softwareEmulation, true);
  assert.equal(report.composePath, path.join(vmRoot, "docker-compose.software.yml"));
  assert.deepEqual(f.calls.map((call) => call.args.slice(0, 2)), [
    ["info", "--format"], ["compose", "version"], ["compose", "-f"],
  ]);
  assert.equal(f.calls[2].args.includes("config"), true);
  for (const call of f.calls) {
    assert.equal(call.command, "docker");
    assert.equal(call.options.cwd, vmRoot);
    assert.equal(call.options.timeout, 15000);
    assert.equal(call.args.some((arg) => ["up", "run", "start", "exec", "rm", "down", "pull"].includes(arg)), false);
  }
});

test("preflight reports independent failures without exposing raw diagnostics", async () => {
  for (const fail of ["engine", "compose", "config"]) {
    const f = fixture({ fail });
    const report = await checkLocalPrerequisites({ ...f, vmRoot });
    assert.equal(report.ok, false);
    assert.equal(f.calls.length, 3);
    assert.equal(JSON.stringify(report).includes("private Docker diagnostic"), false);
  }
});

test("preflight rejects an unsupported engine", async () => {
  for (const engine of [{ os: "windows", architecture: "amd64" }, { os: "linux", architecture: "aarch64" }]) {
    const report = await checkLocalPrerequisites({ ...fixture({ engine }), vmRoot });
    assert.equal(report.checks.find((c) => c.name === "docker-engine").ok, false);
  }
});

test("preflight reports malformed or missing service configuration instead of throwing", async () => {
  for (const stdout of ["{", "null", "{}", '{"services":{}}']) {
    const f = fixture();
    const execute = (command, args, options) => args.includes("config") ?
      Promise.resolve({ stdout }) : f.execute(command, args, options);
    const report = await checkLocalPrerequisites({ execute, vmRoot });
    assert.equal(report.ok, false);
    assert.equal(report.checks.find((c) => c.name === "vm-configuration").ok, false);
  }
});

test("preflight refuses missing, redirected, read-only, or non-bind persistent mounts", async () => {
  for (const volumes of [[], [{ type: "volume", source: "disk", target: "/storage" }],
    [{ type: "bind", source: path.join(vmRoot, "other"), target: "/storage" }],
    [{ type: "bind", source: path.join(vmRoot, "OS"), target: "/storage", read_only: true }]]) {
    const report = await checkLocalPrerequisites({ ...fixture({ service: { volumes } }), vmRoot });
    assert.equal(report.ok, false);
    assert.equal(report.checks.find((c) => c.name === "mount-OS").ok, false);
  }
});

test("preflight rejects a software fallback retaining devices or incompatible networking", async () => {
  for (const service of [{ devices: [{ source: "/dev/kvm" }] }, { privileged: true },
    { environment: { KVM: "N", NETWORK: "Y" } }]) {
    const report = await checkLocalPrerequisites({ ...fixture({ service }), vmRoot });
    assert.equal(report.checks.find((c) => c.name === "software-fallback").ok, false);
  }
});

test("hardware selection does not claim device availability or guest readiness", async () => {
  const report = await checkLocalPrerequisites({ ...fixture({ service: { environment: {} } }), vmRoot });
  assert.equal(report.ok, true);
  assert.equal(report.softwareEmulation, false);
  assert.match(report.checks.find((c) => c.name === "software-fallback").message, /not verified/);
});

test("preflight compares explicit daemon sources independently of service paths", async () => {
  const storageSource = "C:/Users/test/VM Disk";
  const sharedSource = "C:/Users/test/Run Files";
  const f = fixture({ service: { volumes: [
    { type: "bind", source: storageSource.replace(/\//g, "\\"), target: "/storage" },
    { type: "bind", source: sharedSource, target: "/shared" },
  ] } });
  assert.equal((await checkLocalPrerequisites({ ...f, vmRoot, storageSource, sharedSource })).ok, true);
  assert.equal((await checkLocalPrerequisites({ ...f, vmRoot, storageSource: "C:/other", sharedSource })).ok, false);
});