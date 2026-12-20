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

/** A shell in the project's workspace. Only projectId is sent: the server knows who you are. */
export default function Terminal({ projectId }) {
  const containerRef = useRef(null);
  const terminalRef = useRef(null);
  const [connected, setConnected] = useState(false);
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

    const emitResize = () => socket.connected && socket.emit("terminal:resize", { cols: terminal.cols, rows: terminal.rows });

    socket.on("connect", () => {
      setConnected(true);
      safeFit();
      socket.emit("terminal:init", { projectId, cols: terminal.cols, rows: terminal.rows });
    });
    socket.on("terminal:data", (data) => terminal.write(data));
    socket.on("terminal:ready", () => {
      safeFit();
      emitResize();
      // Don't steal focus from the chat box or the editor if the user is already typing there.
      const active = document.activeElement;
      if (!active || active === document.body || containerRef.current?.contains(active)) terminal.focus();
    });
    socket.on("connect_error", () => setConnected(false));
    socket.on("disconnect", () => setConnected(false));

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
    };
  }, [projectId, session]);

  return (
    <div className="flex h-full flex-col bg-canvas">
      <div className="flex items-center justify-between border-b border-line bg-panel px-3 py-1.5">
        <div className="flex items-center gap-2 text-xs">
          <SquareTerminal className="h-4 w-4 text-muted" />
          <span className={`h-2 w-2 rounded-full ${connected ? "bg-emerald-400" : "bg-red-400"}`} />
          <span className="text-muted">{connected ? "Terminal connected" : "Terminal disconnected"}</span>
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
