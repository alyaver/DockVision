// Importing this entry point must not load the API, database, or execution store.
async function startExecutionService({
  preflight = () => require("./preflight").checkLocalPrerequisites(),
  createExecution = () => require("./localExecution").createLocalExecution(),
  claimOwnership = () => require("./ownership").claimExecutionOwnership(),
} = {}) {
  const report = await preflight();
  if (report?.ok !== true) {
    const error = new Error("Local execution prerequisites failed. Run the preflight command for details.");
    error.code = "PREFLIGHT_FAILED";
    throw error;
  }

  await claimOwnership();
  const execution = createExecution();
  let closing;
  const runtime = {
    close() {
      if (!closing) closing = Promise.resolve().then(() => execution.stop());
      return closing;
    },
  };
  try {
    await execution.start();
  } catch (error) {
    try {
      await runtime.close();
    } catch {
      // Keep the startup error authoritative if rollback also fails.
    }
    throw error;
  }
  return runtime;
}

async function runExecutionService({
  start = startExecutionService,
  processRef = process,
  log = (message) => console.log(message),
  onError = (message) => console.error(message),
} = {}) {
  let stopping;
  // Register before startup so signals received during preflight are not lost.
  const starting = Promise.resolve().then(start);
  function removeSignals() {
    processRef.removeListener("SIGINT", shutdown);
    processRef.removeListener("SIGTERM", shutdown);
  }
  function shutdown() {
    if (!stopping) {
      stopping = (async () => {
        try {
          const runtime = await starting;
          await runtime.close();
          removeSignals();
          // The existing supervisor has no drain/abort API. Terminate only this
          // process; never cancel the guest or clear its durable active pointer.
          processRef.exit(0);
        } catch {
          removeSignals();
          onError("Local execution service shutdown failed.");
          processRef.exit(1);
        }
      })();
    }
    return stopping;
  }
  processRef.on("SIGINT", shutdown);
  processRef.on("SIGTERM", shutdown);
  try {
    await starting;
    if (!stopping) log("Local execution service started. No command listener or cloud transport is configured.");
  } catch (error) {
    removeSignals();
    onError(["PREFLIGHT_FAILED", "EXECUTION_ALREADY_OWNED", "EXECUTION_OWNERSHIP_FAILED"].includes(error?.code)
      ? error.message : "Local execution service startup failed.");
    processRef.exitCode = 1;
  }
}

if (require.main === module) {
  const path = require("node:path");
  require("dotenv").config({ path: path.resolve(__dirname, "..", ".env"), quiet: true });
  void runExecutionService();
}

module.exports = { startExecutionService, runExecutionService };