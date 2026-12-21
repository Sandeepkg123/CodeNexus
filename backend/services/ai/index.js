import "dotenv/config";
import express from "express";
import morgan from "morgan";

import { errorHandler, listenHost, notFound } from "../../shared/http.js";
import { gracefulShutdown } from "../../shared/shutdown.js";
import { abortActiveChats } from "./controllers/ai.controller.js";
import { describeLlm, llmConfigError } from "./utils/llm.js";
import aiRoutes from "./routes/ai.routes.js";

const PORT = Number(process.env.PORT) || 8004;

const app = express();
app.disable("x-powered-by");
app.use(morgan(process.env.NODE_ENV === "production" ? "combined" : "dev"));
app.use(express.json({ limit: "256kb" }));

app.use("/", aiRoutes);

app.use(notFound);
app.use(errorHandler);

// No MongoDB: this service has no models.
const server = app.listen(PORT, listenHost(), () => {
  const problem = llmConfigError();
  const { chain, warnings } = describeLlm();
  console.log(`[ai] listening on :${PORT}`);
  console.log(`[ai] model chain (${chain.length}): ${chain.join(" → ") || "none"}`);
  for (const warning of warnings) console.warn(`[ai] WARNING: ${warning}`);
  if (problem) console.warn(`[ai] WARNING: ${problem}. Chat requests will return 503.`);
});
// Agent runs can take minutes, so don't let Node time out the response.
server.requestTimeout = 0;

// On shutdown, running chats are aborted right away (they refund and end their
// streams) instead of waiting for minutes-long agent runs.
gracefulShutdown({ name: "ai", server, hooks: [abortActiveChats] });
