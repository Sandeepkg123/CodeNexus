import "dotenv/config";
import http from "node:http";
import express from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import morgan from "morgan";

import protect from "./middleware/protect.js";
import {
  chatRateLimit,
  loginRateLimit,
  projectCreateRateLimit,
  rootFolderRateLimit,
} from "./middleware/rateLimit.js";
import { blockInternalRoutes, stripSpoofableHeaders } from "./middleware/security.js";
import { proxyTo, proxyWithHeader } from "./lib/proxy.js";
import { attachTerminalSocketProxy } from "./lib/terminalSocket.js";
import { health, listenHost } from "../shared/http.js";
import { closeRedis } from "../shared/redis.js";
import { gracefulShutdown } from "../shared/shutdown.js";

const PORT = Number(process.env.PORT) || 8000;
const FRONTEND_URLS = (process.env.FRONTEND_URL || "http://localhost:5173")
  .split(",")
  .map((url) => url.trim().replace(/\/$/, ""))
  .filter(Boolean);

const SERVICES = {
  auth: process.env.AUTH_SERVICE || "http://localhost:8001",
  project: process.env.PROJECT_SERVICE || "http://localhost:8002",
  file: process.env.FILE_SERVICE || "http://localhost:8003",
  ai: process.env.AI_SERVICE || "http://localhost:8004",
  terminal: process.env.TERMINAL_SERVICE || "http://localhost:8005",
  payment: process.env.PAYMENT_SERVICE || "http://localhost:8006",
};

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1); // behind the ALB / CloudFront in production

app.use(morgan(process.env.NODE_ENV === "production" ? "combined" : "dev"));
app.use(cors({ origin: FRONTEND_URLS, credentials: true }));
app.use(cookieParser());
app.use(stripSpoofableHeaders);
app.use(blockInternalRoutes);

// Health check (ALB target group) and smoke test.
app.get("/", (req, res) => res.send("Hello from gateway"));
// Liveness for docker compose and ECS: no session, and no call to any service.
app.get("/health", health("gateway"));

// The signed-in user, read straight from the Redis session.
app.get("/api/me", protect, (req, res) => res.json(req.user));

// Public: login and logout handle their own auth.
app.use("/api/auth", loginRateLimit, proxyTo(SERVICES.auth));

// Protected: the services trust the x-user-id that the gateway adds.
// Rate limits (429 RATE_LIMITED) run after protect, so they key on the session's user id.
app.use("/api/project", protect, projectCreateRateLimit, proxyWithHeader(SERVICES.project));
app.use("/api/file", protect, rootFolderRateLimit, proxyWithHeader(SERVICES.file, { limit: "2mb" }));
// No upstream timeout: a chat is a Server-Sent Events stream that runs for minutes.
app.use("/api/ai", protect, chatRateLimit, proxyWithHeader(SERVICES.ai, { timeout: 0 }));
app.use("/api/payment", protect, proxyWithHeader(SERVICES.payment));

// Terminal: only /health is plain HTTP. The shell itself uses the WebSocket upgrade below.
app.use("/api/terminal", proxyTo(SERVICES.terminal));
app.use("/socket.io", (req, res) =>
  res.status(400).json({ message: "Use the WebSocket transport for the terminal" })
);

app.use((req, res) => res.status(404).json({ message: "Route not found" }));

const server = http.createServer(app);
// Keep idle connections open longer than the ALB idle timeout (300 s) to avoid 502s.
server.keepAliveTimeout = 310_000;
server.headersTimeout = 320_000;

const terminalSockets = attachTerminalSocketProxy(server, { target: SERVICES.terminal, allowedOrigins: FRONTEND_URLS });

// Open terminal WebSockets are closed at once (the client reconnects); HTTP
// requests in flight get the usual drain.
gracefulShutdown({ name: "gateway", server, hooks: [terminalSockets.closeAll], close: [closeRedis] });

server.listen(PORT, listenHost(), () => {
  console.log(`[gateway] listening on http://${listenHost()}:${PORT}`);
});
