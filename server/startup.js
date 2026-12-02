// Listener/background lifecycle is deliberately separate from app construction.
function createSessionMaintenance({ db, setIntervalFn = setInterval, clearIntervalFn = clearInterval }) {
  let started = false;
  let timer;
  async function cleanup() {
    try {
      await db.query("DELETE FROM sessions WHERE expires_at <= CURRENT_TIMESTAMP");
    } catch (error) {
      console.error("SESSION CLEANUP ERROR:", error);
    }
  }
  return {
    start() {
      if (started) return;
      started = true;
      void cleanup();
      timer = setIntervalFn(() => { void cleanup(); }, 60 * 1000);
    },
    stop() {
      if (!started) return;
      started = false;
      if (timer !== undefined) clearIntervalFn(timer);
      timer = undefined;
    },
  };
}

async function startServer({ app, execution, maintenance, port = 5000, host }) {
  const server = await new Promise((resolve, reject) => {
    const listening = app.listen(port, host);
    listening.once("error", reject);
    listening.once("listening", () => {
      listening.removeListener("error", reject);
      resolve(listening);
    });
  });
  let closed = false;
  function stopBackgroundWork() {
    if (closed) return;
    closed = true;
    maintenance.stop();
    execution.stop();
  }
  server.once("close", stopBackgroundWork);
  try {
    execution.start();
    maintenance.start();
  } catch (error) {
    stopBackgroundWork();
    await new Promise((resolve) => server.close(resolve));
    throw error;
  }
  let closing;
  return {
    server,
    close() {
      if (!closing) {
        stopBackgroundWork();
        closing = new Promise((resolve, reject) => {
          server.close((error) => error ? reject(error) : resolve());
        });
      }
      return closing;
    },
  };
}

module.exports = { createSessionMaintenance, startServer };
