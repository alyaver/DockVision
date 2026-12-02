const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

test("launch, history, and VM diagnostics share the configured isolated root", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "dockvision-paths-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const shared = path.join(root, "run files");
  const vm = path.join(root, "configuration");
  const disk = path.join(root, "existing disk");
  const result = execFileSync(process.execPath, ["-e", `
    const assert = require('node:assert/strict');
    const fs = require('node:fs/promises');
    const path = require('node:path');
    (async () => {
      const shared = process.env.DOCKVISION_SHARED_ROOT;
      const { createLaunchStore, DEFAULT_SHARED_ROOT } = require('./lib/launchStore');
      assert.equal(DEFAULT_SHARED_ROOT, shared);
      assert.equal(createLaunchStore().sharedRoot, shared);
      const { listRuns } = require('./lib/runStore');
      assert.deepEqual(await listRuns({ prune: false }), []);
      const vm = require('./lib/windowsVm');
      assert.equal(vm.WINDOWS_VM_COMPOSE_PATH, path.join(process.env.DOCKVISION_VM_ROOT, 'vm.yml'));
      const manifest = await vm.syncWindowsVmRuntimeManifest();
      assert.equal(manifest.sharedRoot, shared);
      assert.equal(JSON.parse(await fs.readFile(path.join(shared, 'dockvision-runtime.json'))).sharedRoot, shared);
      assert.equal((await fs.stat(process.env.DOCKVISION_VM_OS_ROOT)).isDirectory(), true);
    })().catch((error) => { console.error(error); process.exitCode = 1; });
  `], {
    cwd: path.resolve(__dirname, ".."), encoding: "utf8", timeout: 5000,
    env: { ...process.env, DOCKVISION_SHARED_ROOT: shared, DOCKVISION_VM_ROOT: vm,
      DOCKVISION_VM_OS_ROOT: disk, DOCKVISION_VM_COMPOSE_FILE: "vm.yml" },
  });
  assert.equal(result, "");
});