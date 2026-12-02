const express = require("express");

//creates authenticated owner-scoped run history routes including single-run deletion
function createRunAccessRouter({
  requireAuthenticatedUser,
  list,
  readOwned,
  cancelOwned,
  cancelOwned2,
  getArtifact,
  deleteRun,
} = {}) {
  if (typeof requireAuthenticatedUser !== "function") {
    throw new Error("Run access routes require authenticated-user middleware.");
  }

  const router = express.Router();
  router.use("/api/runs", requireAuthenticatedUser);

  router.get("/api/runs", async (req, res) => {
    try {
      const runs = await list({ ownerUserId: req.auth.userId });
      return res.json({ success: true, runs });
    } catch (error) {
      console.error("RUN LIST SERVER ERROR:", error);
      return res.status(500).json({
        success: false,
        message: "Failed to load run history",
      });
    }
  });

  router.get("/api/runs/:runId", async (req, res) => {
    try {
      const run = await readOwned(req.params.runId, req.auth.userId);

      if (!run) {
        return res.status(404).json({ success: false, message: "Run not found" });
      }

      return res.json({ success: true, run });
    } catch (error) {
      console.error("RUN STATUS SERVER ERROR:", error);
      return res.status(500).json({
        success: false,
        message: "Failed to read run status",
      });
    }
  });

  router.post("/api/runs/:runId/cancel", async (req, res) => {
    try {
      const run = await cancelOwned(req.params.runId, req.auth.userId);

      if (!run) {
        return res.status(404).json({ success: false, message: "Run not found." });
      }

      return res.json({
        success: true,
        message:
          run.status === "cancelling"
            ? "Cancellation requested."
            : `Run is already ${run.status}.`,
        run,
      });
    } catch (error) {
      console.error("RUN CANCELLATION ERROR:", error);
      return res.status(500).json({
        success: false,
        message: "Failed to request run cancellation.",
      });
    }
  });

  router.post("/api/runs/:runId/cancel2", async (req, res) => {
    try {
      const cancellation = await cancelOwned2(req.params.runId, req.auth.userId);

      if (!cancellation) {
        return res.status(404).json({ success: false, message: "Run not found" });
      }

      return res.status(cancellation.terminal ? 200 : 202).json({
        success: true,
        run: cancellation.run,
      });
    } catch (error) {
      console.error("RUN CANCELLATION SERVER ERROR:", error);
      return res.status(500).json({
        success: false,
        message: "Failed to request run cancellation",
      });
    }
  });

  //deletes one authenticated user's selected terminal history entry after exact confirmation
  router.delete("/api/runs/:runId", express.json(), async (req, res) => {
    try {
      //read through the authenticated owner scope so client data cannot authorize a foreign deletion
      const run = await readOwned(req.params.runId, req.auth.userId);
      if (!run) {
        return res.status(404).json({ success: false, message: "Run not found" });
      }

      //delegate lifecycle and artifact checks to the store after route-level ownership is established
      const deletion = await deleteRun(req.params.runId, req.body?.confirmation, req.auth.userId);
      if (!deletion.deleted) {
        const status = deletion.reason === "CONFIRMATION_REQUIRED" ? 400 : 409;
        return res.status(status).json({
          success: false,
          code: deletion.reason,
          message: "Run could not be deleted in its current state",
          runId: deletion.runId,
        });
      }

      return res.json({ success: true, ...deletion });
    } catch (error) {
      console.error("RUN DELETION SERVER ERROR:", error);
      if (error.status === 404) {
        return res.status(404).json({ success: false, message: "Run not found" });
      }
      return res.status(500).json({
        success: false,
        message: "Failed to delete run history",
      });
    }
  });

  router.get("/api/runs/:runId/files/*", async (req, res) => {
    try {
      const artifact = await getArtifact(
        req.params.runId,
        req.params[0] || "",
        req.auth.userId,
        { download: req.query.download === "1" }
      );

      if (!artifact) {
        return res.status(404).json({ success: false, message: "Run file not found" });
      }

      return artifact.send(res, (sendError) => {
        if (sendError && !res.headersSent) {
          res.status(sendError.statusCode || 404).json({
            success: false,
            message: "Run file not found",
          });
        }
      });
    } catch (error) {
      console.error("RUN FILE SERVER ERROR:", error);
      return res.status(404).json({ success: false, message: "Run file not found" });
    }
  });

  return router;
}

module.exports = { createRunAccessRouter };
