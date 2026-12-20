import "dotenv/config";
import express from "express";
import morgan from "morgan";

import { errorHandler, listenHost, notFound } from "../../shared/http.js";
import { LLM_MODEL, LLM_PROVIDER, llmConfigError } from "./utils/llm.js";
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
  console.log(`[ai] listening on :${PORT} (provider=${LLM_PROVIDER}, model=${LLM_PROVIDER === "mock" ? "mock" : LLM_MODEL})`);
  if (problem) console.warn(`[ai] WARNING: ${problem}. Chat requests will return 503.`);
});
// Agent runs can take minutes, so don't let Node time out the response.
server.requestTimeout = 0;
