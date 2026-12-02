const fs = require("fs/promises");
const path = require("path");

// Content delivery stays with the execution implementation. Routes never receive disk paths.
function createLocalArtifactAccess(resolveOwnedFile) {
  // Converts the json's "name" field into a safe "name.json" filename so that
  // it can be displayed clearly on the profile page's run artifacts sections.
  function sanitizeDownloadName(value) {
    const normalized = String(value || "")
      .replace(/[\u0000-\u001f\u007f]/g, "")
      .replace(/[<>:"/\\|?*]/g, "-")
      .replace(/[. ]+$/g, "")
      .trim()
      .slice(0, 120);
    const safeName = normalized || "uploaded-task-plan";
    const reservedName = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i.test(safeName)
      ? `download-${safeName}`
      : safeName;

    return `${reservedName}.json`;
  }

  // Gets the "name" field from the task plan .json file
  async function getTaskPlanDownloadName(filePath) {
    try {
      const parsed = JSON.parse((await fs.readFile(filePath, "utf8")).replace(/^\uFEFF/, ""));
      return sanitizeDownloadName(parsed?.name);
    } catch {
      return "uploaded-task-plan.json";
    }
  }
  return async function getArtifact(runId, relativePath, ownerUserId, { download = false } = {}) {
    const filePath = await resolveOwnedFile(runId, relativePath, ownerUserId);
    if (!filePath) return null;
    const basename = path.posix.basename(String(relativePath).replace(/\\/g, "/"));
    const downloadName = download && ["uploaded-task-plan.json", "task-plan.json"].includes(basename)
      ? await getTaskPlanDownloadName(filePath)
      : null;
    // Use Express's existing file transport to preserve ranges, validators, HEAD, and MIME handling.
    return {
      downloadName,
      send(res, onError) {
        return downloadName ? res.download(filePath, downloadName, onError) : res.sendFile(filePath, onError);
      },
    };
  };
}

module.exports = { createLocalArtifactAccess };
