import "dotenv/config";
import express from "express";
import cookieParser from "cookie-parser";
import morgan from "morgan";

import { closeDB, connectDB } from "../../shared/db.js";
import { errorHandler, listenHost, notFound } from "../../shared/http.js";
import { closeRedis } from "../../shared/redis.js";
import { gracefulShutdown } from "../../shared/shutdown.js";
import authRoutes from "./routes/auth.routes.js";
import internalRoutes from "./routes/internal.routes.js";

const PORT = Number(process.env.PORT) || 8001;

const app = express();
app.disable("x-powered-by");
app.use(morgan(process.env.NODE_ENV === "production" ? "combined" : "dev"));
app.use(express.json({ limit: "256kb" }));
app.use(cookieParser());

app.use("/internal", internalRoutes);
app.use("/", authRoutes);

app.use(notFound);
app.use(errorHandler);

try {
  await connectDB();
  const server = app.listen(PORT, listenHost(), () => console.log(`[auth] listening on :${PORT}`));
  gracefulShutdown({ name: "auth", server, close: [closeDB, closeRedis] });
} catch (err) {
  console.error(`[auth] failed to start: ${err.message}`);
  process.exit(1);
}
