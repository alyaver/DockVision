const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

const OWNERSHIP_FILE = ".dockvision-execution-owner.json";

// A cooperative, process-lifetime claim on a local shared filesystem. Never
// infer that an old PID/heartbeat is dead across host/container PID namespaces.
function claimExecutionOwnership({
  sharedRoot = process.env.DOCKVISION_SHARED_ROOT || path.resolve(__dirname, "../../WindowsVm/shared"),
  processRef = process,
  io = fs,
} = {}) {
  io.mkdirSync(sharedRoot, { recursive: true });
  const root = io.realpathSync(sharedRoot);
  const file = path.join(root, OWNERSHIP_FILE);
  const record = JSON.stringify({
    schemaVersion: 1, token: randomUUID(), pid: processRef.pid,
    startedUtc: new Date().toISOString(),
  });
  let descriptor;
  try {
    descriptor = io.openSync(file, "wx", 0o600);
  } catch (cause) {
    const error = new Error(cause.code === "EEXIST"
      ? "Execution ownership already exists. Stop all execution processes and review the ownership record before restarting; automatic takeover is disabled."
      : "Cannot claim execution ownership. Check shared-directory permissions and storage availability.");
    error.code = cause.code === "EEXIST" ? "EXECUTION_ALREADY_OWNED" : "EXECUTION_OWNERSHIP_FAILED";
    throw error;
  }
  // Register before writing: partial initialization is preserved, not reclaimed.
  processRef.once("exit", () => {
    try {
      if (io.readFileSync(file, "utf8") === record) io.unlinkSync(file);
    } catch {
      // Uncertain records remain fail-closed for operator review.
    }
  });
  try {
    io.writeFileSync(descriptor, record, "utf8");
  } finally {
    io.closeSync(descriptor);
  }
  // Deliberately no release(): stopping timers does not drain execution writers.
}

module.exports = { claimExecutionOwnership, OWNERSHIP_FILE };