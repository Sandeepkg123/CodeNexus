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

const EXIT_LABELS = { idle: "Stopped after inactivity" };

/** A shell in the project's workspace. Only projectId is sent: the server knows who you are. */
export default function Terminal({ projectId, syncKey = 0 }) {
  const containerRef = useRef(null);
  const terminalRef = useRef(null);
  const socketRef = useRef(null);
  const readyRef = useRef(false);
  const exitedRef = useRef(false);
  const [status, setStatus] = useState("connecting");
  const [exitReason, setExitReason] = useState(null);
  const [session, setSession] = useState(0); // bump to restart the shell

  useEffect(() => {
    if (!projectId || !containerRef.current) return;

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

    const socket = io(TERMINAL_URL, { transports: ["websocket"], withCredentials: true });
    socketRef.current = socket;
    readyRef.current = false;
    exitedRef.current = false;
    setExitReason(null);

    const emitResize = () => socket.connected && socket.emit("terminal:resize", { cols: terminal.cols, rows: terminal.rows });

    setStatus("connecting");
    socket.on("connect", () => {
      // A dead shell stays dead until Restart; a reconnect must not quietly spawn a new one.
      if (exitedRef.current) return;
      setStatus("starting");
      safeFit();
      socket.emit("terminal:init", { projectId, cols: terminal.cols, rows: terminal.rows });
    });
    socket.on("terminal:data", (data) => terminal.write(data));
    socket.on("terminal:ready", () => {
      readyRef.current = true;
      setStatus("ready");
      safeFit();
      emitResize();
      // Don't steal focus from the chat box or the editor if the user is already typing there.
      const active = document.activeElement;
      if (!active || active === document.body || containerRef.current?.contains(active)) terminal.focus();
    });
    socket.on("terminal:exit", ({ reason } = {}) => {
      exitedRef.current = true;
      readyRef.current = false;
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
      observer.disconnect();
      input.dispose();
      resized.dispose();
      socket.off();
      socket.disconnect();
      terminal.dispose();
      terminalRef.current = null;
      socketRef.current = null;
      readyRef.current = false;
      exitedRef.current = false;
    };
  }, [projectId, session]);

  // The project's files changed in the editor: copy them into the shell's workspace.
  // A shell that starts later gets them from terminal:init instead.
  useEffect(() => {
    if (!syncKey) return;
    const timer = setTimeout(() => {
      const socket = socketRef.current;
      if (socket?.connected && readyRef.current) socket.emit("terminal:sync");
    }, 400);
    return () => clearTimeout(timer);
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
