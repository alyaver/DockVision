// Run only with disposable shared/disk mounts, never the live VM directories.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawn, spawnSync, execFileSync } = require("node:child_process");

async function main() {
  const root = process.env.DOCKVISION_SHARED_ROOT;
  assert.equal(fs.readFileSync(path.join(root, "packaging-smoke-marker"), "utf8").trim(), "disposable-packaging-fixture");
  assert.equal(fs.existsSync(path.join(root, "active")), false);
  assert.equal(fs.existsSync(path.join(root, "runs")), false);
  const original = fs.readFileSync(path.join(root, "packaging-smoke-marker"));
  for (const name of ["pg", "express", "nodemailer", "react-icons"]) {
    assert.throws(() => require.resolve(name));
  }
  require("./server/execution/localExecution").createLocalExecution();
  execFileSync("docker", ["info", "--format", "{{.OSType}}"], { stdio: "pipe", timeout: 15000 });
  // Test daemon path interpretation from inside the service with an isolated
  // sibling container. This never touches the guest, its image, or its storage.
  const marker = execFileSync("docker", [
    "run", "--rm", "--pull", "never", "--network", "none", "--read-only",
    "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
    "--mount", `type=bind,source=${process.env.DOCKVISION_VM_SHARED_SOURCE},target=/fixture,readonly`,
    "alpine:latest", "cat", "/fixture/packaging-smoke-marker",
  ], { encoding: "utf8", timeout: 30000 });
  assert.equal(marker.trim(), "disposable-packaging-fixture");

  const child = spawn(process.execPath, ["server/execution/service.js"], { stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  let started = false;
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, 30000);
  try {
    const code = await new Promise((resolve, reject) => {
      child.on("error", reject);
      child.stdout.on("data", (chunk) => {
        output += chunk;
        if (!started && output.includes("Local execution service started.")) {
          started = true;
          try {
            const ownership = fs.readFileSync(path.join(root, ".dockvision-execution-owner.json"));
            const contender = spawnSync(process.execPath, ["server/execution/service.js"], {
              encoding: "utf8", timeout: 20000,
            });
            assert.equal(contender.status, 1, contender.stderr || contender.error?.message);
            assert.match(contender.stderr, /Execution ownership already exists/);
            assert.deepEqual(fs.readFileSync(path.join(root, ".dockvision-execution-owner.json")), ownership);
            child.kill("SIGTERM");
          } catch (error) {
            child.kill("SIGKILL");
            reject(error);
          }
        }
      });
      child.stderr.on("data", (chunk) => { output += chunk; });
      child.on("exit", resolve);
    });
    assert.equal(timedOut, false, output);
    assert.equal(started, true, output);
    assert.equal(code, 0, output);
  } finally {
    clearTimeout(timer);
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }
  assert.deepEqual(fs.readFileSync(path.join(root, "packaging-smoke-marker")), original);
  assert.equal(fs.existsSync(path.join(root, ".dockvision-execution-owner.json")), false);
  assert.equal(fs.existsSync(path.join(root, "active", "current-run.json")), false);
  console.log("PASS: database-free image, daemon path mapping, duplicate-start rejection and orderly ownership cleanup");
}

main().catch((error) => { console.error(error); process.exitCode = 1; });