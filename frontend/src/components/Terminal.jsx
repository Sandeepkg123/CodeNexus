import { useEffect, useRef, useState } from "react";
import { Terminal as XTerm } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { io } from "socket.io-client";
import { Eraser, RotateCcw, SquareTerminal } from "lucide-react";
import "@xterm/xterm/css/xterm.css";

// Always the gateway, which authenticates the WebSocket upgrade from the session cookie.
const TERMINAL_URL = (import.meta.env.VITE_TERMINAL_SERVICE_URL || import.meta.env.VITE_SERVER_URL || window.location.origin).replace(/\/$/, "");

const THEME = {
  background: "#0b1020",
  foreground: "#e2e8f0",
  cursor: "#38bdf8",
  selectionBackground: "#38bdf855",
  black: "#1e293b",
  brightBlack: "#64748b",
  red: "#f87171",
  green: "#4ade80",
  yellow: "#facc15",
  blue: "#60a5fa",
  magenta: "#c084fc",
  cyan: "#22d3ee",
  white: "#e2e8f0",
};

// "connecting" (no socket) -> "starting" (socket up, waiting for terminal:ready) -> "ready".
// If init fails (project not found, too many terminals) the server writes the reason
// into the terminal in red and the status stays "starting", never a misleading green.
// "exited": the shell ended (the user typed exit, or the server stopped it when idle); Restart starts a new one.
const STATUS = {
  connecting: { dot: "bg-amber-400 animate-pulse", label: "Connecting…" },
  starting: { dot: "bg-amber-400", label: "Starting shell…" },
  ready: { dot: "bg-emerald-400", label: "Terminal ready" },
  offline: { dot: "bg-red-400", label: "Terminal disconnected" },
  exited: { dot: "bg-slate-500", label: "Shell exited" },
};

const EXIT_LABELS = { idle: "Stopped after inactivity", moved: "Opened in another window" };

// terminal:sync sends at most this many ids; more becomes a full sync (the server's limit too).
const MAX_SYNC_IDS = 200;
// Where a page that is unloading leaves its resume token, so a reload reattaches the same shell.
const resumeKey = (projectId) => `codenexus:terminal-resume:${projectId}`;

/**
 * True when the element is really on screen: no display:none on it or above it,
 * and not visibility:hidden. The IDE keeps the terminal mounted while it's hidden
 * (desktop: display:none, mobile: visibility:hidden).
 */
function isShown(el) {
  if (!el?.isConnected) return false;
  if (typeof el.checkVisibility === "function" && !el.checkVisibility({ visibilityProperty: true })) return false;
  const { width, height } = el.getBoundingClientRect();
  return width > 0 && height > 0 && getComputedStyle(el).visibility === "visible";
}

/**
 * A shell in the project's workspace. Only projectId is sent: the server knows who you are.
 *   syncKey         changes whenever the project's files change in the editor; the shell's copy is re-synced.
 *   changedIds      optional: the file/folder ids behind the latest syncKey change, so only they are synced
 *                   (without them, the whole project is).
 *   onFilesChanged  optional: called with the ids of files the shell edited (saved back to the file service),
 *                   so the IDE can reload them.
 * Nothing connects until the terminal is first visible, so users who never open it don't cost a shell.
 */
export default function Terminal({ projectId, syncKey = 0, changedIds, onFilesChanged }) {
  const containerRef = useRef(null);
  const terminalRef = useRef(null);
  const socketRef = useRef(null);
  const readyRef = useRef(false);
  const exitedRef = useRef(false);
  const pendingSyncRef = useRef({ full: false, ids: new Set() });
  const onFilesChangedRef = useRef(onFilesChanged);
  const [status, setStatus] = useState("connecting");
  const [exitReason, setExitReason] = useState(null);
  const [session, setSession] = useState(0); // bump to restart the shell
  const [visibleFor, setVisibleFor] = useState(null); // the projectId whose terminal has been shown
  const started = Boolean(projectId) && visibleFor === projectId;

  useEffect(() => {
    onFilesChangedRef.current = onFilesChanged;
  });

  // Start lazily: wait until the terminal is first actually visible, then keep it.
  // A ResizeObserver sees display:none being lifted; the poll also catches visibility:hidden
  // being lifted (the size doesn't change then). Both stop once it has been seen.
  useEffect(() => {
    const el = containerRef.current;
    if (!projectId || started || !el) return;
    let done = false;
    const check = () => {
      if (done || !isShown(el)) return;
      done = true;
      setVisibleFor(projectId);
    };
    const observer = new ResizeObserver(check);
    observer.observe(el);
    const poll = setInterval(check, 300);
    check();
    return () => {
      done = true;
      observer.disconnect();
      clearInterval(poll);
    };
  }, [projectId, started]);

  useEffect(() => {
    if (!started || !containerRef.current) return;

    const terminal = new XTerm({
      cursorBlink: true,
      cursorStyle: "block",
      fontSize: 13,
      fontFamily: "JetBrains Mono, Fira Code, ui-monospace, monospace",
      scrollback: 5000,
      theme: THEME,
      allowProposedApi: false,
    });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(containerRef.current);
    terminalRef.current = terminal;

    const safeFit = () => {
      try {
        if (containerRef.current?.offsetWidth) fit.fit();
      } catch {
        // Not visible yet.
      }
    };
    safeFit();

    // Resume state. The token (from terminal:ready) lets a reconnect reattach the same shell,
    // which the server keeps for a while after a dropped connection; `received` counts the
    // characters of this shell's output we got, so the server replays only what we missed.
    // A page that is being reloaded leaves its token in sessionStorage for the next page;
    // it is removed as soon as it is read, so a duplicated tab never shares it.
    const storageKey = resumeKey(projectId);
    let resumeToken = null;
    let received = 0;
    try {
      resumeToken = sessionStorage.getItem(storageKey);
      sessionStorage.removeItem(storageKey);
    } catch {
      // Storage blocked: reloads start a new shell.
    }
    const onPageHide = () => {
      if (!resumeToken || exitedRef.current) return;
      try {
        sessionStorage.setItem(storageKey, resumeToken);
      } catch {
        // Ignore.
      }
    };
    const onPageShow = (event) => {
      // Back from the back/forward cache: this page still owns the shell.
      if (!event.persisted) return;
      try {
        sessionStorage.removeItem(storageKey);
      } catch {
        // Ignore.
      }
    };
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("pageshow", onPageShow);

    const socket = io(TERMINAL_URL, { transports: ["websocket"], withCredentials: true });
    socketRef.current = socket;
    readyRef.current = false;
    exitedRef.current = false;
    pendingSyncRef.current = { full: false, ids: new Set() };
    setExitReason(null);

    const emitResize = () => socket.connected && socket.emit("terminal:resize", { cols: terminal.cols, rows: terminal.rows });

    setStatus("connecting");
    socket.on("connect", () => {
      // A dead shell stays dead until Restart; a reconnect must not quietly spawn a new one.
      if (exitedRef.current) return;
      setStatus("starting");
      safeFit();
      const init = { projectId, cols: terminal.cols, rows: terminal.rows };
      if (resumeToken) Object.assign(init, { resumeToken, received });
      socket.emit("terminal:init", init);
    });
    socket.on("terminal:data", (data) => {
      if (typeof data !== "string") return;
      received += data.length;
      terminal.write(data);
    });
    socket.on("terminal:ready", ({ resumeToken: token, resumed, offset } = {}) => {
      resumeToken = typeof token === "string" ? token : null;
      // Count this shell's output from the server's offset: 0 for a new shell (what came before was
      // the server's own notes), its total so far after a resume (a replay may have skipped output
      // older than the server's buffer).
      if (Number.isSafeInteger(offset) && offset >= 0) received = offset;
      else if (!resumed) received = 0;
      readyRef.current = true;
      setStatus("ready");
      safeFit();
      emitResize();
      // Don't steal focus from the chat box or the editor if the user is already typing there.
      const active = document.activeElement;
      if (!active || active === document.body || containerRef.current?.contains(active)) terminal.focus();
    });
    socket.on("terminal:files-changed", ({ fileIds } = {}) => {
      if (Array.isArray(fileIds) && fileIds.length) onFilesChangedRef.current?.(fileIds);
    });
    socket.on("terminal:exit", ({ reason } = {}) => {
      exitedRef.current = true;
      readyRef.current = false;
      resumeToken = null;
      setExitReason(reason ?? "exited");
      setStatus("exited");
      // Nothing more to say on this socket; Restart opens a new one.
      socket.disconnect();
    });
    socket.on("connect_error", () => !exitedRef.current && setStatus("offline"));
    socket.on("disconnect", () => {
      readyRef.current = false;
      if (!exitedRef.current) setStatus("offline");
    });

    const input = terminal.onData((data) => socket.emit("terminal:write", data));
    const resized = terminal.onResize(() => emitResize());

    const observer = new ResizeObserver(() => safeFit());
    observer.observe(containerRef.current);
    window.addEventListener("resize", safeFit);

    return () => {
      window.removeEventListener("resize", safeFit);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("pageshow", onPageShow);
      observer.disconnect();
      input.dispose();
      resized.dispose();
      socket.off();
      // A deliberate disconnect (Restart, leaving the project): the server ends the shell at once.
      socket.disconnect();
      terminal.dispose();
      terminalRef.current = null;
      socketRef.current = null;
      readyRef.current = false;
      exitedRef.current = false;
    };
  }, [projectId, session, started]);

  // The project's files changed in the editor: copy them into the shell's workspace.
  // Changes within 400 ms are sent together; their ids are collected so none is lost,
  // and a change without ids makes it a full sync. A shell that starts (or resumes)
  // later is synced by the server instead.
  useEffect(() => {
    if (!syncKey) return;
    const pending = pendingSyncRef.current;
    const ids = Array.isArray(changedIds) ? changedIds.filter((id) => typeof id === "string" && id) : [];
    if (ids.length) ids.forEach((id) => pending.ids.add(id));
    else pending.full = true;
    const timer = setTimeout(() => {
      const { full, ids: all } = pendingSyncRef.current;
      pendingSyncRef.current = { full: false, ids: new Set() };
      const socket = socketRef.current;
      if (!socket?.connected || !readyRef.current) return;
      if (full || all.size > MAX_SYNC_IDS) socket.emit("terminal:sync");
      else socket.emit("terminal:sync", { fileIds: [...all] });
    }, 400);
    return () => clearTimeout(timer);
    // changedIds belongs to the same render as syncKey; only a syncKey change means "sync".
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [syncKey]);

  return (
    <div className="flex h-full flex-col bg-canvas">
      <div className="flex items-center justify-between border-b border-line bg-panel px-3 py-1.5">
        <div className="flex items-center gap-2 text-xs">
          <SquareTerminal className="h-4 w-4 text-muted" />
          <span className={`h-2 w-2 rounded-full ${STATUS[status].dot}`} />
          <span className="text-muted">{status === "exited" ? EXIT_LABELS[exitReason] || STATUS.exited.label : STATUS[status].label}</span>
          {status === "exited" && (
            <button
              onClick={() => setSession((s) => s + 1)}
              className="ml-1 rounded border border-line px-2 py-0.5 text-slate-200 hover:border-accent hover:text-white"
            >
              Restart
            </button>
          )}
        </div>
        <div className="flex items-center gap-0.5">
          <button
            onClick={() => setSession((s) => s + 1)}
            title="Restart terminal (re-syncs the project files)"
            className="rounded p-1.5 text-muted hover:bg-panel-2 hover:text-white"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>
          <button onClick={() => terminalRef.current?.clear()} title="Clear" className="rounded p-1.5 text-muted hover:bg-panel-2 hover:text-white">
            <Eraser className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
      <div ref={containerRef} onClick={() => terminalRef.current?.focus()} className="min-h-0 flex-1 overflow-hidden" />
    </div>
  );
}
