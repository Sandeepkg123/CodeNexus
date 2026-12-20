// Requires a valid session cookie and sets req.user (the SessionUser from Redis).
import { loadSession, SESSION_COOKIE } from "../lib/session.js";

export default async function protect(req, res, next) {
  const { user, sessionId, error } = await loadSession(req.cookies?.[SESSION_COOKIE]);
  if (error) return res.status(error.status).json({ message: error.message });
  req.user = user;
  req.sessionId = sessionId;
  next();
}
