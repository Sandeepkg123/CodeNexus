// Security middleware that runs before any route or proxy.

// Identity and privilege headers that only the gateway or services may set.
const SPOOFABLE_HEADERS = ["x-user-id", "x-internal-key"];

/** Drop identity and privilege headers sent by the client. */
export function stripSpoofableHeaders(req, res, next) {
  for (const header of SPOOFABLE_HEADERS) delete req.headers[header];
  next();
}

/** True when a raw URL path targets an /internal route (case-insensitive, also when percent-encoded). */
export function isInternalPath(rawPath = "") {
  let decoded = rawPath;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    // Malformed encoding: check the raw path.
  }
  return /\/internal(\/|$)/i.test(decoded) || /\/internal(\/|$)/i.test(rawPath);
}

/** Service /internal/* routes are never reachable from the internet. */
export function blockInternalRoutes(req, res, next) {
  const path = req.originalUrl.split("?")[0];
  if (isInternalPath(path)) return res.status(404).json({ message: "Route not found" });
  next();
}
