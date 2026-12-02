const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "../..");
const read = (file) => fs.readFileSync(path.join(root, "packaging/execution", file), "utf8");

test("execution image has a dedicated locked dependency set without the web stack", () => {
  const manifest = JSON.parse(read("package.json"));
  const lock = JSON.parse(read("package-lock.json"));
  assert.deepEqual(manifest.dependencies, { "check-disk-space": "3.4.0", dotenv: "17.4.1" });
  assert.deepEqual(lock.packages[""].dependencies, manifest.dependencies);
  assert.deepEqual(Object.keys(lock.packages).sort(), ["", "node_modules/check-disk-space", "node_modules/dotenv"]);
  for (const dependency of Object.values(lock.packages).filter((item) => item.integrity)) {
    assert.match(dependency.integrity, /^sha512-/);
  }
  const dockerfile = read("Dockerfile");
  assert.match(dockerfile, /npm ci --omit=dev --ignore-scripts/);
  assert.equal((dockerfile.match(/@sha256:[a-f0-9]{64}/g) || []).length, 2);
  assert.doesNotMatch(dockerfile, /COPY \. |server\/\.env|node_modules/);
  assert.match(dockerfile, /CMD \["node", "server\/execution\/service.js"\]/);
});

test("build context allowlist excludes host data and credentials by default", () => {
  const rules = read("Dockerfile.dockerignore").split(/\r?\n/).filter((line) => line && !line.startsWith("#"));
  assert.equal(rules[0], "**");
  assert.equal(rules.filter((line) => !line.startsWith("!")).length, 1);
  assert.equal(rules.some((line) => /\.env|WindowsVm|node_modules|reports|artifacts/.test(line)), false);
  assert.ok(rules.includes("!server/execution/*.js"));
  assert.ok(rules.includes("!server/lib/test-script/*.js"));
});

test("packaged VM demands explicit persistent sources and project without creating missing disks", () => {
  const compose = read("windows.yml");
  assert.match(compose, /name: \$\{DOCKVISION_VM_PROJECT:\?/);
  assert.match(compose, /DOCKVISION_VM_STORAGE_SOURCE:\?/);
  assert.match(compose, /DOCKVISION_VM_SHARED_SOURCE:\?/);
  assert.equal((compose.match(/create_host_path: false/g) || []).length, 2);
  assert.match(compose, /KVM: "N"/);
  assert.match(compose, /NETWORK: "user"/);
  assert.doesNotMatch(compose, /^\s*(devices|cap_add|privileged):/m);
  const service = read("compose.yml");
  assert.doesNotMatch(service, /^\s*(ports|privileged|build):/m);
  assert.match(service, /pull_policy: never/);
  assert.match(service, /restart: "no"/);
  assert.match(service, /read_only: true/);
});