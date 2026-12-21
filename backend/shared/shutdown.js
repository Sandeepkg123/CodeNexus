// Graceful shutdown, shared by every service. Docker and ECS send SIGTERM on
// stop and deploy, Ctrl+C sends SIGINT, and `node --watch` sends SIGTERM and
// waits for the exit before it restarts.
//
//   1. Stop accepting connections (server.close) and run the service's hooks:
//      stop timers, abort AI streams (which refund), kill shells, close Socket.IO.
//   2. Let in-flight requests finish for up to graceMs. Connections without a
//      request in flight (keep-alive, or opened in advance by a browser or a
//      client pool and never used) are closed as soon as they are idle.
//   3. Destroy whatever is still open (upgraded WebSockets included, which
//      server.close() never closes), then run the close steps (MongoDB,
//      Redis) and exit 0.
// A hard timer exits 1 if a step hangs, before Docker's SIGKILL
// (stop_grace_period 10 s in docker-compose.yml). A second signal exits at once.

export const SHUTDOWN_GRACE_MS = 8_000;
export const SHUTDOWN_HARD_TIMEOUT_MS = 9_500;

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const ACTIVE = Symbol("activeRequests");
const UPGRADED = Symbol("upgraded");

/**
 * Install SIGTERM and SIGINT handlers for one HTTP server.
 *   hooks: functions run (in parallel) right after the server stops listening.
 *          Each may return a promise; the drain waits for it, up to graceMs.
 *   close: functions run one after another once the connections are gone.
 * Call it right after creating the server (and after attaching any WebSocket
 * handler), so every connection is tracked.
 */
export function gracefulShutdown({
  name,
  server,
  hooks = [],
  close = [],
  graceMs = SHUTDOWN_GRACE_MS,
  hardTimeoutMs = SHUTDOWN_HARD_TIMEOUT_MS,
}) {
  const sockets = new Set();
  server.on("connection", (socket) => {
    socket[ACTIVE] = 0;
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  // Count requests per connection, so idle ones can be told apart. Node's
  // closeIdleConnections() misses a connection that never sent a request.
  server.on("request", (req, res) => {
    const socket = req.socket;
    socket[ACTIVE] = (socket[ACTIVE] ?? 0) + 1;
    res.once("close", () => {
      socket[ACTIVE]--;
    });
  });
  // WebSockets are closed by the service's hooks (or at the end of the grace
  // period), not as idle connections. Only where a WebSocket handler exists:
  // without one, Node answers an upgrade request like any other request.
  if (server.listenerCount("upgrade") > 0) {
    server.on("upgrade", (req, socket) => {
      socket[UPGRADED] = true;
    });
  }

  function closeIdle() {
    server.closeIdleConnections?.();
    for (const socket of sockets) {
      if (!socket[UPGRADED] && !socket[ACTIVE]) socket.destroy();
    }
  }

  let stopping = false;

  async function shutdown(signal) {
    if (stopping) {
      console.warn(`[${name}] ${signal} again: exiting now`);
      process.exit(1);
    }
    stopping = true;
    const started = Date.now();
    console.log(`[${name}] ${signal} received: shutting down`);

    setTimeout(() => {
      console.error(`[${name}] shutdown took longer than ${hardTimeoutMs} ms: forcing exit`);
      process.exit(1);
    }, hardTimeoutMs).unref();

    // "close" fires once the listener is closed and every connection has ended.
    const closed = new Promise((resolve) => server.once("close", resolve));
    server.close();
    // A response that finishes during the drain leaves an idle keep-alive
    // connection behind; close those as they appear.
    closeIdle();
    const idleCloser = setInterval(closeIdle, 200);

    const hooksDone = Promise.allSettled(hooks.map(async (hook) => hook())).then((results) => {
      for (const result of results) {
        if (result.status === "rejected") console.error(`[${name}] shutdown hook failed:`, result.reason);
      }
    });

    const drained = await Promise.race([
      Promise.all([closed, hooksDone]).then(() => true),
      delay(graceMs).then(() => false),
    ]);
    clearInterval(idleCloser);

    if (!drained) {
      console.warn(`[${name}] ${sockets.size} connection(s) still open after ${graceMs} ms: closing them`);
      server.closeAllConnections?.();
      for (const socket of sockets) socket.destroy();
      await Promise.race([closed, delay(500)]);
    }

    for (const step of close) {
      try {
        await step();
      } catch (err) {
        console.error(`[${name}] shutdown close step failed: ${err.message}`);
      }
    }

    console.log(`[${name}] stopped after ${Date.now() - started} ms`);
    process.exit(0);
  }

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}
