import "dotenv/config";
import crypto from "node:crypto";
import http from "node:http";
import express from "express";
import morgan from "morgan";
import { Server } from "socket.io";
import pty from "node-pty";

import { health, isValidId, listenHost } from "../../shared/http.js";
import { createMemoryLimiter, limitFromEnv } from "../../shared/rateLimit.js";
import { gracefulShutdown } from "../../shared/shutdown.js";
import { assertProjectAccess } from "./lib/access.js";
import { OutputBuffer } from "./lib/output.js";
import { shellCommand, shellEnv } from "./lib/shell.js";
import { MAX_SYNC_IDS, scanShellEdits, syncFiles, syncProject } from "./lib/sync.js";
import { WORKSPACE_ROOT, WorkspaceError, markWorkspaceUsed, startWorkspaceSweep } from "./lib/workspace.js";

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
// How long a shell outlives a dropped connection, waiting for its client to
// come back with the resume token (0 = kill it at once, as before).
const REATTACH_MS = reattachMs(process.env.TERMINAL_REATTACH_MS);
const OUTPUT_BUFFER_CHARS = 200_000;
// How often the files the last sync wrote are checked for edits made in the shell.
const EDIT_POLL_MS = 3_000;
// terminal:init starts an ownership check, a full project sync and a shell, so
// it is rate limited per user. In memory, not Redis: this service deliberately
// has no Redis access (a user's shell can read the service's environment, and
// Redis holds every session), and its shells live in this process anyway.
const initLimit = createMemoryLimiter({ limit: limitFromEnv("RATE_LIMIT_TERMINAL_INIT", 10), windowSeconds: 60 });

const RED = (text) => `\r\n\x1b[31m${text}\x1b[0m\r\n`;
const YELLOW = (text) => `\r\n\x1b[33m${text}\x1b[0m\r\n`;
const GREY = (text) => `\x1b[90m${text}\x1b[0m\r\n`;

function reattachMs(raw) {
  const ms = Number(raw);
  if (raw === undefined || raw === "" || !Number.isFinite(ms) || ms < 0) return 60_000;
  return Math.min(ms, 30 * 60_000);
}

const clamp = (value, min, max, fallback) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
};
const normalizeCols = (cols) => clamp(cols, 20, 500, 80);
const normalizeRows = (rows) => clamp(rows, 5, 200, 30);

// A shell session:
//   { userId, projectId, pty, lastActivity, output (OutputBuffer),
//     socket (the attached socket, or null while detached), token (its resume token),
//     detachedAt, detachedAtOutput, detachTimer, ended, exitCode,
//     syncing, pendingFull, pendingIds }
// Every live shell, attached or detached.
const shells = new Set();
// socket.id -> the shell attached to that socket
const attached = new Map();
// resume token -> shell. A shell has one token at a time, replaced on every
// attach (single use). A shell that exits while detached keeps its token until
// the reattach window ends, so its client learns that it exited.
const byToken = new Map();
// socket.id -> { userId, projectId, next } while a terminal:init is checking
// access and syncing (before its shell exists). One per socket at a time.
const starting = new Map();

function send(socket, data) {
  if (!socket?.connected) return;
  socket.emit("terminal:data", String(data ?? ""));
}

function dropToken(session) {
  if (session.token && byToken.get(session.token) === session) byToken.delete(session.token);
  session.token = null;
}

function newToken(session) {
  dropToken(session);
  session.token = crypto.randomBytes(16).toString("hex"); // 128 bits
  byToken.set(session.token, session);
  return session.token;
}

// Kills on purpose (re-init, idle, close, expiry, shutdown) remove the session
// first, so the shell's onExit sees it's no longer live and stays quiet.
function killSession(session) {
  if (!session) return;
  clearTimeout(session.detachTimer);
  session.detachTimer = null;
  dropToken(session);
  if (session.socket && attached.get(session.socket.id) === session) attached.delete(session.socket.id);
  session.socket = null;
  if (!shells.delete(session)) return; // already ended
  markWorkspaceUsed(session); // the unused-workspace TTL counts from now
  try {
    session.pty.kill();
  } catch {
    // Already exited.
  }
}

/** Bind a session to a socket (taking it from an older socket) and return its new resume token. */
function attach(session, socket) {
  clearTimeout(session.detachTimer);
  session.detachTimer = null;
  const previous = session.socket;
  if (previous && previous !== socket) {
    // The client came back on a new connection before the server noticed the
    // old one had dropped. If the old one is somehow still alive, it is told.
    attached.delete(previous.id);
    send(previous, YELLOW("This terminal was reopened in another connection."));
    if (previous.connected) previous.emit("terminal:exit", { exitCode: null, reason: "moved" });
  }
  session.socket = socket;
  attached.set(socket.id, session);
  return newToken(session);
}

/** The connection dropped: keep the shell for REATTACH_MS, buffering its output. */
function detach(session) {
  if (session.socket) attached.delete(session.socket.id);
  session.socket = null;
  session.detachedAt = Date.now();
  session.detachedAtOutput = session.output.total;
  clearTimeout(session.detachTimer);
  session.detachTimer = setTimeout(() => {
    session.detachTimer = null;
    if (!session.socket) killSession(session);
  }, REATTACH_MS);
  session.detachTimer.unref();
}

/** The user's terminals besides the one on this socket: shells (detached ones too, unless asked) and inits still starting. */
function terminalsOf(userId, exceptSocketId, { detached = true } = {}) {
  let count = 0;
  for (const s of shells) {
    if (s.userId !== userId) continue;
    if (s.socket ? s.socket.id !== exceptSocketId : detached) count++;
  }
  for (const [id, s] of starting) if (s.userId === userId && id !== exceptSocketId) count++;
  return count;
}

/** Close the user's oldest detached shells until one more fits. False when open ones already fill the limit. */
function makeRoom(userId, exceptSocketId) {
  while (terminalsOf(userId, exceptSocketId) >= MAX_TERMINALS_PER_USER) {
    let oldest = null;
    for (const s of shells) {
      if (s.userId === userId && !s.socket && (!oldest || s.detachedAt < oldest.detachedAt)) oldest = s;
    }
    if (!oldest) return false;
    killSession(oldest);
  }
  return true;
}

const limitMessage = () =>
  RED(`You can have at most ${MAX_TERMINALS_PER_USER} terminals open. Close one and retry.`);

/** Tell every attached client of this workspace that shell edits were saved to these files. */
function notifyFilesChanged(userId, projectId, fileIds) {
  if (!fileIds?.length) return;
  for (const s of attached.values()) {
    if (s.userId === userId && s.projectId === projectId && s.socket?.connected) {
      s.socket.emit("terminal:files-changed", { fileIds });
    }
  }
}

/**
 * Queue a sync for this session: fileIds (an array) for just those, or null
 * for the whole project. One sync at a time per session; requests during a
 * sync fold into one more pass (a union of ids, or a full sync if any asked for it).
 */
function requestSync(session, fileIds) {
  if (fileIds === null) session.pendingFull = true;
  else for (const id of fileIds) session.pendingIds.add(id);
  if (!session.syncing) runSyncs(session);
}

async function runSyncs(session) {
  session.syncing = true;
  let success = true;
  try {
    while (shells.has(session) && (session.pendingFull || session.pendingIds.size)) {
      const full = session.pendingFull || session.pendingIds.size > MAX_SYNC_IDS;
      const fileIds = [...session.pendingIds];
      session.pendingFull = false;
      session.pendingIds.clear();
      const { userId, projectId } = session;
      const result = full ? await syncProject({ userId, projectId }) : await syncFiles({ userId, projectId, fileIds });
      notifyFilesChanged(userId, projectId, result.pushed);
    }
  } catch (err) {
    success = false;
    session.pendingFull = true; // the next request syncs everything
    console.error("[terminal] sync failed:", err.message);
  } finally {
    session.syncing = false;
  }
  if (session.socket?.connected) session.socket.emit("terminal:synced", { success });
}

/** terminal:sync's payload: null for a full sync, or the valid, distinct ids to sync. */
function parseFileIds(payload) {
  const ids = payload?.fileIds;
  if (!Array.isArray(ids) || ids.length > MAX_SYNC_IDS) return null;
  return [...new Set(ids.filter(isValidId))];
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

  /**
   * Reattach the shell behind a resume token, if it is this user's shell for
   * this project. Replays the output the client missed: everything after
   * `received` (the characters of terminal:data it got from this shell), or,
   * without it, what was printed since the connection dropped.
   */
  function resume({ token, projectId, cols, rows, received }) {
    const session = byToken.get(token);
    if (!session || session.userId !== userId || session.projectId !== projectId) return false;
    const current = attached.get(socket.id);
    if (current && current !== session) killSession(current);
    const from = Number.isSafeInteger(received) && received >= 0 ? received : session.detachedAtOutput ?? session.output.total;

    if (session.ended) {
      // It exited while the client was away: show the end of its output and the exit.
      clearTimeout(session.detachTimer);
      dropToken(session);
      send(socket, session.output.since(from));
      send(socket, YELLOW(`Shell exited with code ${session.exitCode}`));
      socket.emit("terminal:exit", { exitCode: session.exitCode, reason: "exited" });
      return true;
    }

    const resumeToken = attach(session, socket);
    session.lastActivity = Date.now();
    try {
      session.pty.resize(cols, rows);
    } catch {
      // The pty may have just exited.
    }
    const missed = session.output.since(from);
    if (missed) send(socket, missed);
    socket.emit("terminal:ready", { cols, rows, resumeToken, resumed: true, offset: session.output.total });
    // Editor changes made while the client was away were never synced.
    requestSync(session, null);
    return true;
  }

  async function startTerminal(payload) {
    const projectId = payload?.projectId;
    if (!isValidId(projectId)) return send(socket, RED("A valid projectId is required"));
    const cols = normalizeCols(payload.cols);
    const rows = normalizeRows(payload.rows);
    const token = typeof payload.resumeToken === "string" && payload.resumeToken ? payload.resumeToken : null;
    // Resuming starts nothing, so it skips the rate limit and the terminal limit.
    if (token && resume({ token, projectId, cols, rows, received: payload.received })) return;

    const limited = initLimit(userId);
    if (!limited.allowed) {
      return send(socket, RED(`Too many terminal starts. Wait ${limited.retryAfterSeconds} s, then reopen the terminal.`));
    }
    // Detached shells don't block here: one is closed to make room just before the spawn.
    if (terminalsOf(userId, socket.id, { detached: false }) >= MAX_TERMINALS_PER_USER) return send(socket, limitMessage());

    killSession(attached.get(socket.id));
    // Registered before the first await, so the lock and the per-user count
    // cover the whole access check and sync.
    const pending = { userId, projectId, next: null };
    starting.set(socket.id, pending);
    try {
      if (token) send(socket, GREY("The previous shell has closed. Starting a new one."));
      send(socket, GREY("Syncing project files…"));
      await assertProjectAccess({ projectId, userId });
      const { root, pushed } = await syncProject({ projectId, userId });
      if (!socket.connected || pending.next) return; // gone, or replaced by an init for another project
      // Re-check after the awaits: other sockets may have opened shells meanwhile.
      if (!makeRoom(userId, socket.id)) return send(socket, limitMessage());

      killSession(attached.get(socket.id));
      const shell = pty.spawn(SHELL, [], { name: "xterm-256color", cols, rows, cwd: root, env: shellEnv() });
      const session = {
        userId,
        projectId,
        pty: shell,
        lastActivity: Date.now(),
        output: new OutputBuffer(OUTPUT_BUFFER_CHARS),
        socket: null,
        token: null,
        detachedAt: null,
        detachedAtOutput: null,
        detachTimer: null,
        ended: false,
        exitCode: null,
        syncing: false,
        pendingFull: false,
        pendingIds: new Set(),
      };
      shells.add(session);
      const resumeToken = attach(session, socket);

      shell.onData((data) => {
        // Output counts as activity, so a quiet-keyboard `npm run dev` that's
        // still printing isn't closed by the idle sweep.
        session.lastActivity = Date.now();
        session.output.push(data);
        if (session.socket) send(session.socket, data);
      });
      shell.onExit(({ exitCode }) => {
        // Not live: it was killed on purpose (re-init, idle, close, expiry), which reports itself.
        if (!shells.delete(session)) return;
        markWorkspaceUsed(session);
        session.ended = true;
        session.exitCode = exitCode;
        const client = session.socket;
        if (!client) return; // detached: the token stays until the window ends (see resume)
        attached.delete(client.id);
        session.socket = null;
        dropToken(session);
        send(client, YELLOW(`Shell exited with code ${exitCode}`));
        if (client.connected) client.emit("terminal:exit", { exitCode, reason: "exited" });
      });

      socket.emit("terminal:ready", { cols, rows, resumeToken, resumed: false, offset: 0 });
      notifyFilesChanged(userId, projectId, pushed); // edits a previous shell left behind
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
  // into the running shell's workspace. { fileIds } syncs just those (a full
  // sync without it). Uses the session's own project and user, never anything
  // from the client.
  socket.on("terminal:sync", (payload) => {
    const session = attached.get(socket.id);
    if (!session) return;
    requestSync(session, parseFileIds(payload));
  });

  socket.on("terminal:write", (data) => {
    const session = attached.get(socket.id);
    if (!session || typeof data !== "string" || data.length > MAX_INPUT_CHUNK) return;
    session.lastActivity = Date.now();
    session.pty.write(data);
  });

  socket.on("terminal:resize", (size = {}) => {
    const session = attached.get(socket.id);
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

  // The client closing on purpose (Restart, leaving the project, after
  // terminal:exit) ends the shell. A dropped connection (network, reload, a
  // gateway restart) only detaches it, so a reconnect can resume it.
  socket.on("disconnect", (reason) => {
    starting.delete(socket.id);
    const session = attached.get(socket.id);
    if (!session || session.socket !== socket) return; // already moved to a newer connection
    if (reason === "client namespace disconnect" || REATTACH_MS === 0) killSession(session);
    else detach(session);
  });
});

/** True while a shell runs (attached or detached), or an init is starting, for this workspace (or, without projectId, for this user). */
function workspaceInUse(userId, projectId) {
  for (const s of [...shells, ...starting.values()]) {
    if (s.userId === userId && (projectId === undefined || s.projectId === projectId)) return true;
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
  for (const session of [...shells]) {
    if (now - session.lastActivity < IDLE_TIMEOUT_MS) continue;
    const socket = session.socket;
    killSession(session);
    if (socket?.connected) {
      send(socket, YELLOW("Terminal closed after inactivity. Reopen it to start a new session."));
      socket.emit("terminal:exit", { exitCode: null, reason: "idle" });
    }
  }
}, IDLE_SWEEP_MS);
idleSweep.unref();

// Send shell edits of tracked files to the editor between syncs: one scan per
// workspace with an attached shell, never two at once (lib/sync.js).
const scanning = new Set();
const editPoll = setInterval(() => {
  const workspaces = new Map();
  for (const s of attached.values()) workspaces.set(`${s.userId}/${s.projectId}`, s);
  for (const [key, { userId, projectId }] of workspaces) {
    if (scanning.has(key)) continue;
    scanning.add(key);
    scanShellEdits({ userId, projectId })
      .then(({ pushed }) => notifyFilesChanged(userId, projectId, pushed))
      .catch((err) => console.error("[terminal] edit scan failed:", err.message))
      .finally(() => scanning.delete(key));
  }
}, EDIT_POLL_MS);
editPoll.unref();

// Shutdown: kill every shell (detached ones too) first, then close Socket.IO
// (it disconnects the clients, which reconnect and start a fresh session on
// the next instance).
gracefulShutdown({
  name: "terminal",
  server,
  hooks: [
    async () => {
      clearInterval(idleSweep);
      clearInterval(editPoll);
      starting.clear();
      for (const session of [...shells]) killSession(session);
      for (const session of byToken.values()) clearTimeout(session.detachTimer);
      byToken.clear();
      const sweepDone = stopWorkspaceSweep(); // no new sweep; one in progress may finish
      await io.close();
      await sweepDone;
    },
  ],
});

server.listen(PORT, listenHost(), () => {
  console.log(
    `[terminal] listening on :${PORT} (shell=${SHELL}, workspaces=${WORKSPACE_ROOT}, reattach=${REATTACH_MS / 1000}s)`
  );
});
