const crypto = require("crypto");

const TERMINAL_JOB_STATUSES = new Set(["completed"]);

function createAccountDeletionService({ db, cleanupAccountRuns } = {}) {
  if (!db || typeof db.query !== "function") throw new Error("Deletion service requires a database.");
  if (typeof cleanupAccountRuns !== "function") throw new TypeError("Account deletion requires execution cleanup.");

  async function getJob(userId) {
    const result = await db.query(
      `SELECT deletion_job_id, user_id, status, step, last_error, accepted_at, updated_at, completed_at
       FROM account_deletion_jobs WHERE user_id = $1`,
      [userId]
    );
    return result.rows[0] || null;
  }

  async function accept(userId) {
    const existing = await getJob(userId);
    if (existing) return existing;
    const jobId = crypto.randomUUID();
    await db.query(
      `INSERT INTO account_deletion_jobs (deletion_job_id, user_id, status, step)
       VALUES ($1, $2, 'pending', 'cancelling')`,
      [jobId, userId]
    );
    await db.query(
      `UPDATE users SET deletion_status = 'pending', updated_at = CURRENT_TIMESTAMP WHERE user_id = $1`,
      [userId]
    );
    return getJob(userId);
  }

  async function updateJob(userId, status, step, lastError = null) {
    const result = await db.query(
      `UPDATE account_deletion_jobs
       SET status = $2::varchar, step = $3, last_error = $4, updated_at = CURRENT_TIMESTAMP,
           completed_at = CASE WHEN $2::varchar = 'completed' THEN CURRENT_TIMESTAMP ELSE completed_at END
       WHERE user_id = $1
       RETURNING deletion_job_id, user_id, status, step, last_error, accepted_at, updated_at, completed_at`,
      [userId, status, step, lastError]
    );
    return result.rows[0] || null;
  }
  async function resume(userId) {
    const job = await getJob(userId);
    if (!job) return null;
    if (TERMINAL_JOB_STATUSES.has(job.status)) return job;
    try {
      await updateJob(userId, "pending", "cancelling", null);
      const { remainingRunIds: remaining } = await cleanupAccountRuns(userId);
      if (!Array.isArray(remaining)) throw new Error("Execution cleanup did not confirm its result.");
      if (remaining.length > 0) {
        return updateJob(userId, "pending", "cancelling", `Waiting for ${remaining.length} owned run(s) to reach a terminal state.`);
      }

      await updateJob(userId, "pending", "removing-account", null);
      const client = await db.connect();
      try {
        await client.query("BEGIN");
        await client.query("DELETE FROM sessions WHERE user_id = $1", [userId]);
        await client.query("DELETE FROM password_reset_tokens WHERE user_id = $1", [userId]);
        await client.query("DELETE FROM users WHERE user_id = $1", [userId]);
        const completedJob = await client.query(
          `UPDATE account_deletion_jobs
           SET status = 'completed', step = 'complete', last_error = NULL,
               updated_at = CURRENT_TIMESTAMP, completed_at = CURRENT_TIMESTAMP
           WHERE deletion_job_id = $1
           RETURNING deletion_job_id, user_id, status, step, last_error, accepted_at, updated_at, completed_at`,
          [job.deletion_job_id]
        );
        await client.query("COMMIT");
        return completedJob.rows[0] || {
          ...job,
          status: "completed",
          step: "complete",
          last_error: null,
        };
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    } catch (error) {
      return updateJob(userId, "failed", job.step || "cancelling", error.message || "Deletion step failed.");
    }
  }

  return { getJob, accept, resume };
}

module.exports = { createAccountDeletionService };
