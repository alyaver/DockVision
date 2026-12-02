const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { prepareCloudPackage, SOURCE_FILES } = require("../../packaging/cloud/package.cjs");

function fixture(t) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "dockvision-cloud-package-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const root = path.join(parent, "repo");
  for (const file of [...SOURCE_FILES, "client/dist/index.html", "client/dist/assets/app.js",
    "server/.env", "node_modules/host.js", "WindowsVm/shared/private.txt",
    "server/lib/windowsVm.js", "server/cloud/.env"]) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), file);
  }
  return { root, destination: path.join(parent, "output") };
}

test("cloud package copies only explicit sources and frontend assets, never host data", (t) => {
  const options = fixture(t);
  prepareCloudPackage(options);
  for (const file of SOURCE_FILES) assert.equal(fs.readFileSync(path.join(options.destination, file), "utf8"), file);
  assert.equal(fs.readFileSync(path.join(options.destination, "client/dist/assets/app.js"), "utf8"), "client/dist/assets/app.js");
  for (const file of ["server/.env", "node_modules", "WindowsVm", "server/execution", "server/lib/windowsVm.js", "server/cloud/.env"]) {
    assert.equal(fs.existsSync(path.join(options.destination, file)), false, file);
  }
});

test("cloud package refuses existing/in-repository targets and invalid assets without overwriting", (t) => {
  const options = fixture(t);
  assert.throws(() => prepareCloudPackage({ ...options, destination: options.root }), /new directory/);
  assert.throws(() => prepareCloudPackage({ ...options, destination: path.join(options.root, "output") }), /outside/);
  fs.writeFileSync(path.join(options.root, "client/dist/.env"), "private");
  assert.throws(() => prepareCloudPackage(options), /Unsafe build asset/);
  assert.equal(fs.existsSync(options.destination), false);
  fs.unlinkSync(path.join(options.root, "client/dist/.env"));
  fs.unlinkSync(path.join(options.root, "client/dist/index.html"));
  assert.throws(() => prepareCloudPackage(options), /Build the frontend/);
  assert.equal(fs.existsSync(options.destination), false);
});

test("PowerShell ZIP uses Linux-compatible entries and refuses archive replacement", { skip: process.platform !== "win32" }, (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "dockvision-cloud-zip-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const script = path.resolve(__dirname, "../../packaging/cloud/package.ps1");
  const archive = path.join(parent, "cloud.zip");
  const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script,
    "-Destination", path.join(parent, "source"), "-ZipPath", archive], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const inspect = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
    `Add-Type -AssemblyName System.IO.Compression.FileSystem; $zip = [IO.Compression.ZipFile]::OpenRead('${archive.replace(/'/g, "''")}'); try { $zip.Entries | ForEach-Object { $_.FullName } } finally { $zip.Dispose() }`], { encoding: "utf8" });
  assert.equal(inspect.status, 0, inspect.stderr);
  assert.match(inspect.stdout, /server\/cloud\/index.js/);
  assert.doesNotMatch(inspect.stdout, /\\|node_modules|WindowsVm|\.env/);
  const before = fs.readFileSync(archive);
  const retry = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script,
    "-Destination", path.join(parent, "second"), "-ZipPath", archive], { encoding: "utf8" });
  assert.notEqual(retry.status, 0);
  assert.deepEqual(fs.readFileSync(archive), before);
});