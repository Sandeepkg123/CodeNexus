import "dotenv/config";
import express from "express";
import morgan from "morgan";

import { connectDB } from "../../shared/db.js";
import { errorHandler, listenHost, notFound } from "../../shared/http.js";
import fileRoutes from "./routes/file.routes.js";

const PORT = Number(process.env.PORT) || 8003;

const app = express();
app.disable("x-powered-by");
app.use(morgan(process.env.NODE_ENV === "production" ? "combined" : "dev"));
// Source files can be large. The model caps content at 1 MB; the margin covers JSON escaping.
app.use(express.json({ limit: "2mb" }));

app.use("/", fileRoutes);

app.use(notFound);
app.use(errorHandler);

try {
  await connectDB();
  app.listen(PORT, listenHost(), () => console.log(`[file] listening on :${PORT}`));
} catch (err) {
  console.error(`[file] failed to start: ${err.message}`);
  process.exit(1);
}
