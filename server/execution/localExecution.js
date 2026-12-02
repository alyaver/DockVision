const { exec } = require("child_process");
const path = require("path");
const checkDiskSpace = require("check-disk-space").default;
const runStore = require("../lib/runStore");
const windowsVm = require("../lib/windowsVm");
const { createLaunchService } = require("../lib/launchService");
const { superviseRun } = require("../lib/runSupervisior");
const { resumeActiveRun } = require("../lib/runRecovery");
const { createRunCleanupScheduler } = require("../lib/runCleanupScheduler");
const { createLocalAccountCleanup } = require("./localAccountCleanup");
const { createLocalArtifactAccess } = require("./localArtifacts");

// Stage 1 uses one local execution instance per process/shared root. Construction
// only wires dependencies; Docker, recovery, and cleanup run on explicit calls.
function createLocalExecution({
  store = runStore,
  vm = windowsVm,
  admit = createLaunchService({ beforePublish: store.pruneOwnedCompletedRuns }),
  supervise = superviseRun,
  recover = resumeActiveRun,
  scheduler = createRunCleanupScheduler(),
  cleanupAccountRuns = createLocalAccountCleanup(),
  execute = exec,
  diskSpace = checkDiskSpace,
  clearIntervalFn = clearInterval,
  onError = (label, error) => console.error(label, error),
} = {}) {
  let started = false;
  let cleanupTimer;
  const getArtifact = createLocalArtifactAccess(store.resolveRunFilePathForOwner);

  return {
    async launch(input, { ownerUserId } = {}) {
      const accepted = await admit(input, { ownerUserId });
      // Admission is durable before supervision begins. A monitoring failure must
      // not turn an accepted request into an apparent failed/duplicatable launch.
      void Promise.resolve().then(() => supervise(accepted.runId)).catch((error) => {
        onError("RUN SUPERVISOR ERROR:", error);
      });
      return accepted;
    },
    list: (options) => store.listRuns(options),
    readOwned: (runId, userId) => store.readRunForOwner(runId, userId),
    cancelOwned: (runId, userId) => store.requestRunCancellationForOwner(runId, userId),
    cancelOwned2: (runId, userId) => store.requestRunCancellation2ForOwner(runId, userId),
    async deleteRun(runId, confirmation, userId) {
      // Keep ownership enforcement at the execution boundary as well as the API.
      if (!(await store.readRunForOwner(runId, userId))) {
        const error = new Error("Run not found");
        error.status = 404;
        throw error;
      }
      return store.deleteCompletedRun(runId, confirmation);
    },
    getArtifact,
    cleanupAccountRuns,
    pingDocker() {
      return new Promise((resolve, reject) => {
        execute("docker ps", (error, stdout, stderr) => {
          if (error) {
            const failure = new Error(stderr || error.message);
            reject(failure);
          } else {
            resolve(stdout);
          }
        });
      });
    },
    getWindowsVmStatus: () => vm.getWindowsVmStatus(),
    ensureWindowsVmRunning: () => vm.ensureWindowsVmRunning(),
    async hasStorageSpace() {
      const space = await diskSpace(path.resolve(__dirname, ".."));
      return space.free / 1024 ** 3 >= 10;
    },
    start() {
      if (started) return;
      started = true;
      void Promise.resolve().then(() => recover()).catch((error) => {
        onError("RUN RECOVERY STARTUP ERROR:", error);
      });
      cleanupTimer = scheduler.start();
    },
    stop() {
      if (!started) return;
      started = false;
      if (cleanupTimer !== undefined) clearIntervalFn(cleanupTimer);
      cleanupTimer = undefined;
      // Stopping maintenance does not cancel guest work or replay historical runs.
    },
  };
}

module.exports = { createLocalExecution };
