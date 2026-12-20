import "dotenv/config";
import http from "node:http";
import express from "express";
import morgan from "morgan";
import { Server } from "socket.io";
import pty from "node-pty";

import { health, isValidId, listenHost } from "../../shared/http.js";
import { shellCommand, shellEnv } from "./lib/shell.js";
import { WORKSPACE_ROOT, WorkspaceError, syncProject } from "./lib/workspace.js";

const PORT = Number(process.env.PORT) || 8005;
const FRONTEND_URLS = (process.env.FRONTEND_URL || "http://localhost:5173")
  .split(",")
  .map((url) => url.trim().replace(/\/$/, ""))
  .filter(Boolean);
const MAX_TERMINALS_PER_USER = Number(process.env.MAX_TERMINALS_PER_USER) || 2;
const IDLE_TIMEOUT_MS = (Number(process.env.TERMINAL_IDLE_MINUTES) || 30) * 60_000;
const MAX_INPUT_CHUNK = 64 * 1024;
const SHELL = shellCommand();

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

function send(socket, data) {
  if (!socket.connected) return;
  socket.emit("terminal:data", String(data ?? ""));
}

function killSession(socketId) {
  const session = sessions.get(socketId);
  if (!session) return;
  sessions.delete(socketId);
  try {
    session.pty.kill();
  } catch {
    // Already exited.
  }
}

function terminalsOf(userId, exceptSocketId) {
  let count = 0;
  for (const [id, s] of sessions) if (s.userId === userId && id !== exceptSocketId) count++;
  return count;
}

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

  socket.on("terminal:init", async (payload = {}) => {
    const projectId = payload?.projectId;
    try {
      if (!isValidId(projectId)) return send(socket, RED("A valid projectId is required"));
      if (terminalsOf(userId, socket.id) >= MAX_TERMINALS_PER_USER) {
        return send(socket, RED(`You can have at most ${MAX_TERMINALS_PER_USER} terminals open. Close one and retry.`));
      }

      killSession(socket.id);
      const cols = normalizeCols(payload.cols);
      const rows = normalizeRows(payload.rows);

      send(socket, "\x1b[90mSyncing project files…\x1b[0m\r\n");
      const { root } = await syncProject({ projectId, userId });
      if (!socket.connected) return;

      const shell = pty.spawn(SHELL, [], { name: "xterm-256color", cols, rows, cwd: root, env: shellEnv() });
      const session = { userId, projectId, pty: shell, lastActivity: Date.now() };
      sessions.set(socket.id, session);

      shell.onData((data) => send(socket, data));
      shell.onExit(({ exitCode }) => {
        send(socket, YELLOW(`Shell exited with code ${exitCode}`));
        // Only forget the session if it's still this shell (a re-init may have replaced it).
        if (sessions.get(socket.id)?.pty === shell) sessions.delete(socket.id);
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
    }
  });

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

  socket.on("disconnect", () => killSession(socket.id));
});

// Close shells nobody has typed in for a while.
const idleSweep = setInterval(() => {
  const now = Date.now();
  for (const [socketId, session] of sessions) {
    if (now - session.lastActivity < IDLE_TIMEOUT_MS) continue;
    const socket = io.sockets.sockets.get(socketId);
    if (socket) send(socket, YELLOW("Terminal closed after inactivity. Reopen it to start a new session."));
    killSession(socketId);
  }
}, 60_000);
idleSweep.unref();

function shutdown() {
  for (const socketId of [...sessions.keys()]) killSession(socketId);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3_000).unref();
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

server.listen(PORT, listenHost(), () => {
  console.log(`[terminal] listening on :${PORT} (shell=${SHELL}, workspaces=${WORKSPACE_ROOT})`);
});
