// Service-to-service authentication for privileged /internal/* routes.
// The gateway strips x-internal-key from browser requests and returns 404 for
// any public path containing /internal. Only services that hold
// INTERNAL_API_KEY can call these routes.
import crypto from "node:crypto";
import axios from "axios";

export const INTERNAL_HEADER = "x-internal-key";

function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

/** Express middleware: requires a valid x-internal-key header. */
export function requireInternalKey(req, res, next) {
  const expected = process.env.INTERNAL_API_KEY;
  if (!expected) {
    console.error("[internal] INTERNAL_API_KEY is not set; refusing internal call");
    return res.status(500).json({ message: "Internal API key not configured" });
  }
  const provided = req.headers[INTERNAL_HEADER];
  if (!provided || !safeEqual(provided, expected)) {
    return res.status(401).json({ message: "Invalid internal key" });
  }
  next();
}

/** axios instance for calling another service's /internal routes. */
export function internalClient(baseURL, { timeout = 10_000 } = {}) {
  return axios.create({
    baseURL,
    timeout,
    headers: { [INTERNAL_HEADER]: process.env.INTERNAL_API_KEY || "" },
  });
}
