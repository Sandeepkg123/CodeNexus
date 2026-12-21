// WebSocket proxy for the terminal service (Socket.IO on /socket.io/).
//
// If the upgrade skipped authentication and the terminal trusted the userId
// sent by the client, anyone could open a shell on any project.
// Here the gateway authenticates the upgrade from the session cookie, checks
// the Origin, and injects x-user-id itself.
import httpProxy from "http-proxy";
import { loadSession, parseCookies, SESSION_COOKIE } from "./session.js";

function reject(socket, status, reason) {
  if (socket.writable) {
    socket.write(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  }
  socket.destroy();
}

/**
 * Returns { proxy, closeAll }. closeAll() destroys every proxied terminal
 * WebSocket (graceful shutdown: server.close() never closes upgraded sockets).
 */
export function attachTerminalSocketProxy(server, { target, allowedOrigins }) {
  const socketProxy = httpProxy.createProxyServer({ target, ws: true });
  const openSockets = new Set();

  socketProxy.on("error", (err, req, socket) => {
    console.error(`[gateway] terminal socket proxy error: ${err.code || err.message}`);
    // For WebSocket errors the third argument is the client socket.
    if (socket && typeof socket.destroy === "function" && !socket.destroyed) {
      if (typeof socket.writeHead === "function") {
        if (!socket.headersSent) socket.writeHead(502, { "Content-Type": "application/json" });
        socket.end(JSON.stringify({ message: "Service unavailable", code: "UPSTREAM_ERROR" }));
      } else {
        reject(socket, 502, "Bad Gateway");
      }
    }
  });

  server.on("upgrade", async (req, socket, head) => {
    socket.on("error", () => socket.destroy());

    if (!req.url?.startsWith("/socket.io/")) return reject(socket, 404, "Not Found");

    // Block cross-site WebSocket hijacking. Browsers always send Origin on WebSocket handshakes.
    const origin = req.headers.origin;
    if (origin && allowedOrigins.length && !allowedOrigins.includes(origin)) {
      return reject(socket, 403, "Forbidden");
    }

    const cookies = parseCookies(req.headers.cookie);
    const { user, error } = await loadSession(cookies[SESSION_COOKIE]);
    if (error) return reject(socket, error.status, error.status === 401 ? "Unauthorized" : "Service Unavailable");

    delete req.headers["x-internal-key"];
    req.headers["x-user-id"] = String(user._id);
    openSockets.add(socket);
    socket.once("close", () => openSockets.delete(socket));
    socketProxy.ws(req, socket, head);
  });

  function closeAll() {
    for (const socket of openSockets) socket.destroy();
    openSockets.clear();
  }

  return { proxy: socketProxy, closeAll };
}
