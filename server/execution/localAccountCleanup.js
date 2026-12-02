const fs = require("fs/promises");
const path = require("path");
const { listRuns, isTerminalStatus } = require("../lib/runStore");

// Local filesystem half of account deletion. The account service owns database work.
function createLocalAccountCleanup({ sharedRoot, runs = {} } = {}) {
  const root = path.resolve(sharedRoot || process.env.DOCKVISION_SHARED_ROOT || path.resolve(__dirname, "..", "..", "WindowsVm", "shared"));
  const runApi = {
    listRuns: (options) => listRuns(options),
    readRunForOwner: async (runId, userId) => {
      const metaPath = path.join(root, "runs", runId, "meta.json");
      const resultPath = path.join(root, "runs", runId, "result.json");
      try {
        const meta = JSON.parse(await fs.readFile(metaPath, "utf8"));
        if (String(meta.ownerUserId) !== String(userId)) return null;
        let result = null;
        try { result = JSON.parse(await fs.readFile(resultPath, "utf8")); } catch (error) {
          if (error.code !== "ENOENT") throw error;
        }
        return { ...meta, status: meta.status || result?.status || "queued" };
      } catch (error) {
        if (error.code === "ENOENT") return null;
        throw error;
      }
    },
    requestRunCancellationForOwner: async (runId, userId) => {
      const run = await runApi.readRunForOwner(runId, userId);
      if (!run) return null;
      const requestedUtc = new Date().toISOString();
      const runRoot = path.join(root, "runs", runId);
      await fs.writeFile(path.join(runRoot, "cancel-request.json"), `${JSON.stringify({ runId, requestedUtc, status: "requested" })}\n`);
      const metaPath = path.join(runRoot, "meta.json");
      await fs.writeFile(metaPath, `${JSON.stringify({ ...run, status: "cancelling", cancelRequestedUtc: requestedUtc }, null, 2)}\n`);
      return { ...run, status: "cancelling" };
    },
    isTerminalStatus,
    ...runs,
  };

  async function removeOwnedRun(runId, userId) {
    // A persisted or substituted run list must never turn cleanup into a path traversal.
    if (typeof runId !== "string" || !/^[a-zA-Z0-9_-]+$/.test(runId)) {
      throw new Error("Invalid run ID during account cleanup.");
    }
    const run = await runApi.readRunForOwner(runId, userId);
    if (!run) return false;
    if (!runApi.isTerminalStatus(run.status)) {
      await runApi.requestRunCancellationForOwner(runId, userId);
      return false;
    }
    const pointerPath = path.join(root, "active", "current-run.json");
    try {
      const pointer = JSON.parse(await fs.readFile(pointerPath, "utf8"));
      if (pointer.runId === runId) await fs.rm(pointerPath, { force: true });
    } catch (error) {
      if (error.code !== "ENOENT" && error.name !== "SyntaxError") throw error;
    }
    await fs.rm(path.join(root, "runs", runId), { recursive: true, force: true });
    return true;
  }

  return async function cleanupAccountRuns(userId) {
    const ownedRuns = await runApi.listRuns({ sharedRoot: root, ownerUserId: userId, prune: false });
    const remaining = [];
    for (const run of ownedRuns) {
      if (!(await removeOwnedRun(run.runId, userId))) remaining.push(run.runId);
    }
    return { remainingRunIds: remaining };
  };
}

module.exports = { createLocalAccountCleanup };
