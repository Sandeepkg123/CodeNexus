import "dotenv/config";
import http from "node:http";
import express from "express";
import morgan from "morgan";
import { Server } from "socket.io";
import pty from "node-pty";

import { health, isValidId, listenHost } from "../../shared/http.js";
import { createMemoryLimiter, limitFromEnv } from "../../shared/rateLimit.js";
import { gracefulShutdown } from "../../shared/shutdown.js";
import { assertProjectAccess } from "./lib/access.js";
import { shellCommand, shellEnv } from "./lib/shell.js";
import {
  WORKSPACE_ROOT,
  WorkspaceError,
  markWorkspaceUsed,
  startWorkspaceSweep,
  syncProject,
} from "./lib/workspace.js";

const PORT = Number(process.env.PORT) || 8005;
const FRONTEND_URLS = (process.env.FRONTEND_URL || "http://localhost:5173")
  .split(",")
  .map((url) => url.trim().replace(/\/$/, ""))
  .filter(Boolean);
const MAX_TERMINALS_PER_USER = Number(process.env.MAX_TERMINALS_PER_USER) || 2;
const IDLE_TIMEOUT_MS = (Number(process.env.TERMINAL_IDLE_MINUTES) || 30) * 60_000;
const MAX_INPUT_CHUNK = 64 * 1024;
const IDLE_SWEEP_MS = Math.max(1_000, Math.min(60_000, IDLE_TIMEOUT_MS));
const SHELL = shellCommand();
// terminal:init starts an ownership check, a full project sync and a shell, so
// it is rate limited per user. In memory, not Redis: this service deliberately
// has no Redis access (a user's shell can read the service's environment, and
// Redis holds every session), and its shells live in this process anyway.
const initLimit = createMemoryLimiter({ limit: limitFromEnv("RATE_LIMIT_TERMINAL_INIT", 10), windowSeconds: 60 });

const RED = (text) => `\r\n\x1b[31m${text}\x1b[0m\r\n`;
const YELLOW = (text) => `\r\n\x1b[33m${text}\x1b[0m\r\n`;

const clamp = (value, min, max, fallback) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
};
const normalizeCols = (cols) => clamp(cols, 20, 500, 80);
const normalizeRows = (rows) => clamp(rows, 5, 200, 30);

// socket.id -> { userId, projectId, pty, lastActivity }
const sessions = new Map();
// socket.id -> { userId, projectId, next } while a terminal:init is checking
// access and syncing (before its shell exists). One per socket at a time.
const starting = new Map();

function send(socket, data) {
  if (!socket.connected) return;
  socket.emit("terminal:data", String(data ?? ""));
}

// Kills on purpose (re-init, idle, disconnect, shutdown) delete the session
// first, so the shell's onExit sees it's no longer current and stays quiet.
function killSession(socketId) {
  const session = sessions.get(socketId);
  if (!session) return;
  sessions.delete(socketId);
  markWorkspaceUsed(session); // the unused-workspace TTL counts from now
  try {
    session.pty.kill();
  } catch {
    // Already exited.
  }
}

/** The user's terminals on other sockets: open shells plus inits still starting. */
function terminalsOf(userId, exceptSocketId) {
  let count = 0;
  for (const [id, s] of sessions) if (s.userId === userId && id !== exceptSocketId) count++;
  for (const [id, s] of starting) if (s.userId === userId && id !== exceptSocketId) count++;
  return count;
}

const limitMessage = () =>
  RED(`You can have at most ${MAX_TERMINALS_PER_USER} terminals open. Close one and retry.`);

const app = express();
app.disable("x-powered-by");
app.use(morgan(process.env.NODE_ENV === "production" ? "combined" : "dev"));
app.get("/health", health("terminal"));
app.use((req, res) => res.status(404).json({ message: "Route not found" }));

const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: FRONTEND_URLS, credentials: true },
  maxHttpBufferSize: 1e6,
});

// Identity comes only from the gateway, which authenticated the WebSocket
// upgrade and set x-user-id. Payload userIds are ignored.
io.use((socket, next) => {
  const userId = socket.handshake.headers["x-user-id"];
  if (!isValidId(userId)) return next(new Error("Unauthorized"));
  socket.data.userId = userId;
  next();
});

io.on("connection", (socket) => {
  const { userId } = socket.data;

  // One init at a time per socket, so two shells can never start for one
  // socket. A repeat for the same project while one is starting is dropped;
  // one for another project runs when the current one finishes.
  socket.on("terminal:init", (payload = {}) => {
    const inProgress = starting.get(socket.id);
    if (inProgress) {
      if (payload?.projectId !== inProgress.projectId) inProgress.next = payload;
      return;
    }
    startTerminal(payload);
  });

  async function startTerminal(payload) {
    const projectId = payload?.projectId;
    if (!isValidId(projectId)) return send(socket, RED("A valid projectId is required"));
    const limited = initLimit(userId);
    if (!limited.allowed) {
      return send(socket, RED(`Too many terminal starts. Wait ${limited.retryAfterSeconds} s, then reopen the terminal.`));
    }
    if (terminalsOf(userId, socket.id) >= MAX_TERMINALS_PER_USER) return send(socket, limitMessage());

    killSession(socket.id);
    // Registered before the first await, so the lock and the per-user count
    // cover the whole access check and sync.
    const pending = { userId, projectId, next: null };
    starting.set(socket.id, pending);
    try {
      const cols = normalizeCols(payload.cols);
      const rows = normalizeRows(payload.rows);

      send(socket, "\x1b[90mSyncing project files…\x1b[0m\r\n");
      await assertProjectAccess({ projectId, userId });
      const { root } = await syncProject({ projectId, userId });
      if (!socket.connected || pending.next) return; // gone, or replaced by an init for another project
      // Re-check after the awaits: other sockets may have opened shells meanwhile.
      if (terminalsOf(userId, socket.id) >= MAX_TERMINALS_PER_USER) return send(socket, limitMessage());

      killSession(socket.id);
      const shell = pty.spawn(SHELL, [], { name: "xterm-256color", cols, rows, cwd: root, env: shellEnv() });
      const session = { userId, projectId, pty: shell, lastActivity: Date.now() };
      sessions.set(socket.id, session);

      shell.onData((data) => {
        // Output counts as activity, so a quiet-keyboard `npm run dev` that's
        // still printing isn't closed by the idle sweep.
        session.lastActivity = Date.now();
        send(socket, data);
      });
      shell.onExit(({ exitCode }) => {
        // Not current: it was killed on purpose (re-init, idle, disconnect), which reports itself.
        if (sessions.get(socket.id) !== session) return;
        sessions.delete(socket.id);
        markWorkspaceUsed(session);
        send(socket, YELLOW(`Shell exited with code ${exitCode}`));
        if (socket.connected) socket.emit("terminal:exit", { exitCode, reason: "exited" });
      });

      socket.emit("terminal:ready", { cols, rows });
    } catch (err) {
      const message =
        err instanceof WorkspaceError
          ? err.message
          : err.response?.status === 404
            ? "Project not found"
            : "Could not start the terminal";
      if (!(err instanceof WorkspaceError)) console.error("[terminal] init failed:", err.message);
      send(socket, RED(message));
    } finally {
      if (starting.get(socket.id) === pending) starting.delete(socket.id);
      if (pending.next && socket.connected) startTerminal(pending.next);
    }
  }

  // The editor changed files (AI run, save, create, rename, delete): copy them
  // into the running shell's workspace. Uses the session's own project and user,
  // never anything from the client. One sync at a time per socket; requests
  // that arrive during a sync are folded into one more pass.
  socket.on("terminal:sync", async () => {
    const session = sessions.get(socket.id);
    if (!session) return;
    if (session.syncing) {
      session.syncAgain = true;
      return;
    }
    session.syncing = true;
    try {
      do {
        session.syncAgain = false;
        await syncProject({ projectId: session.projectId, userId: session.userId });
      } while (session.syncAgain && sessions.get(socket.id) === session);
      socket.emit("terminal:synced", { success: true });
    } catch (err) {
      console.error("[terminal] sync failed:", err.message);
      socket.emit("terminal:synced", { success: false });
    } finally {
      session.syncing = false;
    }
  });

  socket.on("terminal:write", (data) => {
    const session = sessions.get(socket.id);
    if (!session || typeof data !== "string" || data.length > MAX_INPUT_CHUNK) return;
    session.lastActivity = Date.now();
    session.pty.write(data);
  });

  socket.on("terminal:resize", (size = {}) => {
    const session = sessions.get(socket.id);
    if (!session) return;
    const cols = Number(size?.cols);
    const rows = Number(size?.rows);
    if (!Number.isFinite(cols) || !Number.isFinite(rows)) return;
    try {
      session.pty.resize(normalizeCols(cols), normalizeRows(rows));
    } catch {
      // The pty may have just exited.
    }
  });

  socket.on("disconnect", () => {
    starting.delete(socket.id);
    killSession(socket.id);
  });
});

/** True while a shell runs, or an init is starting, for this workspace (or, without projectId, for this user). */
function workspaceInUse(userId, projectId) {
  for (const map of [sessions, starting]) {
    for (const s of map.values()) {
      if (s.userId === userId && (projectId === undefined || s.projectId === projectId)) return true;
    }
  }
  return false;
}

// Delete workspaces no shell has used for WORKSPACE_TTL_HOURS (default 24),
// at startup and every hour (lib/workspace.js).
const stopWorkspaceSweep = startWorkspaceSweep({
  inUse: (userId, projectId) => workspaceInUse(userId, projectId),
  userActive: (userId) => workspaceInUse(userId),
});

// Close shells with no input and no output for a while.
const idleSweep = setInterval(() => {
  const now = Date.now();
  for (const [socketId, session] of sessions) {
    if (now - session.lastActivity < IDLE_TIMEOUT_MS) continue;
    killSession(socketId);
    const socket = io.sockets.sockets.get(socketId);
    if (socket) {
      send(socket, YELLOW("Terminal closed after inactivity. Reopen it to start a new session."));
      socket.emit("terminal:exit", { exitCode: null, reason: "idle" });
    }
  }
}, IDLE_SWEEP_MS);
idleSweep.unref();

// Shutdown: kill every shell first, then close Socket.IO (it disconnects the
// clients, which reconnect and start a fresh session on the next instance).
gracefulShutdown({
  name: "terminal",
  server,
  hooks: [
    async () => {
      clearInterval(idleSweep);
      starting.clear();
      for (const socketId of [...sessions.keys()]) killSession(socketId);
      const sweepDone = stopWorkspaceSweep(); // no new sweep; one in progress may finish
      await io.close();
      await sweepDone;
    },
  ],
});

server.listen(PORT, listenHost(), () => {
  console.log(`[terminal] listening on :${PORT} (shell=${SHELL}, workspaces=${WORKSPACE_ROOT})`);
});
