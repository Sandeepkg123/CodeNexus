import "dotenv/config";
import express from "express";
import morgan from "morgan";

import { closeDB, connectDB } from "../../shared/db.js";
import { errorHandler, listenHost, notFound } from "../../shared/http.js";
import { gracefulShutdown } from "../../shared/shutdown.js";
import { paymentsConfigured } from "./config/razorpay.js";
import { startReconcileJob } from "./lib/reconcile.js";
import paymentRoutes from "./routes/payment.routes.js";

const PORT = Number(process.env.PORT) || 8006;

const app = express();
app.disable("x-powered-by");
app.use(morgan(process.env.NODE_ENV === "production" ? "combined" : "dev"));
app.use(express.json({ limit: "64kb" }));

// app.use, not app.get: app.get("/", router) would break every POST route.
app.use("/", paymentRoutes);

app.use(notFound);
app.use(errorHandler);

try {
  await connectDB();
  const server = app.listen(PORT, listenHost(), () => {
    console.log(`[payment] listening on :${PORT}`);
    if (!paymentsConfigured()) console.warn("[payment] WARNING: Razorpay keys are not set. Payment routes will return 503.");
  });
  // Credits that /verify couldn't deliver (CREDITS_PENDING, or a tab closed before verify): retried every minute.
  const stopReconcile = startReconcileJob();
  // The reconcile run in progress (if any) finishes before MongoDB is closed.
  gracefulShutdown({ name: "payment", server, hooks: [stopReconcile], close: [closeDB] });
} catch (err) {
  console.error(`[payment] failed to start: ${err.message}`);
  process.exit(1);
}
