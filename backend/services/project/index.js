import "dotenv/config";
import express from "express";
import morgan from "morgan";

import { closeDB, connectDB } from "../../shared/db.js";
import { errorHandler, listenHost, notFound } from "../../shared/http.js";
import { closeRedis } from "../../shared/redis.js";
import { gracefulShutdown } from "../../shared/shutdown.js";
import projectRoutes from "./routes/project.routes.js";
import internalRoutes from "./routes/internal.routes.js";

const PORT = Number(process.env.PORT) || 8002;

const app = express();
app.disable("x-powered-by");
app.use(morgan(process.env.NODE_ENV === "production" ? "combined" : "dev"));
app.use(express.json({ limit: "256kb" }));

app.use("/internal", internalRoutes);
app.use("/", projectRoutes);

app.use(notFound);
app.use(errorHandler);

try {
  await connectDB();
  const server = app.listen(PORT, listenHost(), () => console.log(`[project] listening on :${PORT}`));
  gracefulShutdown({ name: "project", server, close: [closeDB, closeRedis] });
} catch (err) {
  console.error(`[project] failed to start: ${err.message}`);
  process.exit(1);
}
