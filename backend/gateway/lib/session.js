// Session lookup shared by the HTTP `protect` middleware and the WebSocket
// upgrade handler.
import redis from "../../shared/redis.js";

export const SESSION_COOKIE = "session";

/** Minimal Cookie header parser, used where cookie-parser isn't available (upgrades). */
export function parseCookies(header = "") {
  const out = {};
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    if (!key || key in out) continue;
    let value = part.slice(idx + 1).trim();
    if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
    try {
      out[key] = decodeURIComponent(value);
    } catch {
      out[key] = value;
    }
  }
  return out;
}

/**
 * Loads the SessionUser for a session id.
 * Resolves to { user } on success, or { error } with 401 or 503 status info.
 */
export async function loadSession(sessionId) {
  if (!sessionId) return { error: { status: 401, message: "Unauthorized" } };
  let raw;
  try {
    raw = await redis.get(`session:${sessionId}`);
  } catch (err) {
    console.error("[gateway] session lookup failed:", err.message);
    return { error: { status: 503, message: "Session store unavailable" } };
  }
  if (!raw) return { error: { status: 401, message: "Session not found" } };
  try {
    const user = JSON.parse(raw);
    if (!user?._id) throw new Error("session has no _id");
    return { user, sessionId };
  } catch {
    return { error: { status: 401, message: "Session not found" } };
  }
}
