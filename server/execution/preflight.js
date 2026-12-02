const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");

const executeFile = promisify(execFile);
const defaultVmRoot = path.resolve(__dirname, "..", "..", "WindowsVm");

// Read-only configuration checks. Passing does not prove guest readiness or
// authorize creating containers, changing storage, or starting recovery.
async function checkLocalPrerequisites({
  execute = executeFile,
  vmRoot = process.env.DOCKVISION_VM_ROOT || defaultVmRoot,
  composeFile = process.env.DOCKVISION_VM_COMPOSE_FILE || "docker-compose.yml",
  storageSource = process.env.DOCKVISION_VM_STORAGE_SOURCE || path.resolve(vmRoot, "OS"),
  sharedSource = process.env.DOCKVISION_VM_SHARED_SOURCE || path.resolve(vmRoot, "shared"),
} = {}) {
  const composePath = path.resolve(vmRoot, composeFile);
  const checks = [];
  async function command(args) {
    return execute("docker", args, {
      cwd: vmRoot, windowsHide: true, timeout: 15000, maxBuffer: 1024 * 1024,
    });
  }
  let engine;
  try {
    const { stdout } = await command([
      "info", "--format", '{"os":{{json .OSType}},"architecture":{{json .Architecture}}}',
    ]);
    engine = JSON.parse(stdout);
    const supported = engine.os === "linux" && ["x86_64", "amd64"].includes(engine.architecture);
    checks.push({ name: "docker-engine", ok: supported,
      message: supported ? "Linux x64 engine reachable." : "A Linux x64 Docker engine is required." });
  } catch {
    // Do not echo raw Docker errors: they can contain host paths or credentials.
    checks.push({ name: "docker-engine", ok: false,
      message: "Docker engine check failed. Confirm Docker Desktop is running with Linux containers." });
  }
  try {
    const { stdout } = await command(["compose", "version", "--short"]);
    if (!stdout.trim()) throw new Error("Missing Compose version");
    checks.push({ name: "docker-compose", ok: true, message: "Docker Compose is available." });
  } catch {
    checks.push({ name: "docker-compose", ok: false, message: "Docker Compose is unavailable." });
  }
  let configuration;
  try {
    const { stdout } = await command(["compose", "-f", composePath, "config", "--format", "json"]);
    configuration = JSON.parse(stdout);
    if (!configuration.services?.windows) throw new Error("Missing windows service");
    checks.push({ name: "vm-configuration", ok: true, message: "Windows service configuration resolves." });
  } catch {
    configuration = undefined;
    checks.push({ name: "vm-configuration", ok: false,
      message: "Cannot resolve the selected Windows VM Compose configuration." });
  }
  let softwareEmulation = false;
  if (configuration) {
    const service = configuration.services.windows;
    for (const [target, directory, expected] of [["/storage", "OS", storageSource], ["/shared", "shared", sharedSource]]) {
      const mount = service.volumes?.find((item) => item.target === target);
      // Daemon source paths may be Windows paths even in a Linux service. Never
      // resolve them relative to the service filesystem or silently rewrite them.
      const normalizeSource = (value) => String(value).replace(/\\/g, "/").replace(/\/$/, "");
      const valid = mount?.type === "bind" && mount.read_only !== true &&
        typeof mount.source === "string" && normalizeSource(mount.source) === normalizeSource(expected);
      checks.push({ name: `mount-${directory}`, ok: Boolean(valid),
        message: valid ? `${target} uses the expected persistent host directory.` :
          `${target} must be a writable bind mount to the configured persistent host directory. Do not start against unexpected storage.` });
    }
    softwareEmulation = service.environment?.KVM === "N";
    const fallbackValid = !softwareEmulation || (
      service.environment?.NETWORK === "user" && !(service.devices?.length) && !service.privileged
    );
    checks.push({ name: "software-fallback", ok: Boolean(fallbackValid),
      message: softwareEmulation ? (fallbackValid ?
        "Software emulation selected; live guest networking and performance still require verification." :
        "Software emulation requires user-mode networking without device mappings or privileged mode.") :
        "Hardware mode selected; KVM/TUN availability is not verified by this check." });
  }
  return { ok: checks.every((check) => check.ok), composePath, softwareEmulation, checks };
}

async function main() {
  // Match local startup: load server configuration, never print its contents.
  require("dotenv").config({ path: path.resolve(__dirname, "..", ".env"), quiet: true });
  const report = await checkLocalPrerequisites();
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) process.exitCode = 1;
}

if (require.main === module) {
  main().catch(() => {
    console.error("Local prerequisite check failed; no container operations were requested.");
    process.exitCode = 1;
  });
}

module.exports = { checkLocalPrerequisites };