// Small HTTP helpers shared by every Express service.

/** An error that carries an HTTP status and an optional machine-readable code. */
export class HttpError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** True for a 24-character hex MongoDB ObjectId string. */
export function isValidId(id) {
  return typeof id === "string" && /^[a-f\d]{24}$/i.test(id);
}

/** Read the user id that the gateway injected. Throws 401 when missing or invalid. */
export function requireUserId(req) {
  const userId = req.headers["x-user-id"];
  if (!isValidId(userId)) throw new HttpError(401, "Unauthorized");
  return userId;
}

/** Terminal 404 handler for unknown routes. */
export function notFound(req, res) {
  res.status(404).json({ message: "Route not found" });
}

/**
 * Final error handler. It turns HttpError and common Mongoose errors into the
 * standard { message, code? } shape and never leaks a stack trace to clients.
 */
// eslint-disable-next-line no-unused-vars
export function errorHandler(err, req, res, next) {
  let status = err.status || err.statusCode || 500;
  let message = err.message || "Internal server error";
  let code = err.code && typeof err.code === "string" ? err.code : undefined;

  if (err.type === "entity.too.large") {
    status = 413;
    message = "Request body too large";
  } else if (err.type === "entity.parse.failed") {
    status = 400;
    message = "Invalid JSON body";
  } else if (err.name === "CastError") {
    status = 404;
    message = "Not found";
  } else if (err.name === "ValidationError") {
    status = 400;
  } else if (err.code === 11000) {
    status = 409;
    message = "Duplicate value";
    code = "DUPLICATE";
  }

  if (status >= 500) {
    console.error(`[error] ${req.method} ${req.originalUrl}:`, err);
    message = status === 500 ? "Internal server error" : message;
  }
  if (res.headersSent) return;
  res.status(status).json(code ? { message, code } : { message });
}

/**
 * Interface to listen on. Services trust x-user-id, so in development they bind
 * to localhost only; otherwise anyone on your Wi-Fi could call them directly
 * (and, for the terminal, get a shell). Containers set NODE_ENV=production and
 * listen on all interfaces so ECS Service Connect can reach them. Override with HOST.
 */
export function listenHost() {
  if (process.env.HOST) return process.env.HOST;
  return process.env.NODE_ENV === "production" ? "0.0.0.0" : "127.0.0.1";
}

/** Health route body: { success: true, service }. */
export function health(service) {
  return (req, res) => res.json({ success: true, service });
}
