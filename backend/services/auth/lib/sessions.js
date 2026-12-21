// Redis sessions.
//   session:<sessionId>    SessionUser JSON, 7-day TTL
//   userSessions:<userId>  set of that user's session ids (one per device)
import crypto from "node:crypto";
import redis, { getJSON } from "../../../shared/redis.js";

function parseSession(raw) {
  if (raw == null) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;
export const SESSION_COOKIE = "session";

const sessionKey = (id) => `session:${id}`;
const userSessionsKey = (userId) => `userSessions:${userId}`;

/** Cookie options. Pass the same options to clearCookie, or the browser keeps the cookie. */
export function cookieOptions() {
  const isProd = process.env.NODE_ENV === "production";
  // "lax" for same-origin production (one CloudFront distribution). Set
  // COOKIE_SAMESITE=none when frontend and backend are on different sites.
  const sameSite = process.env.COOKIE_SAMESITE || (isProd ? "lax" : "strict");
  return {
    httpOnly: true,
    secure: isProd || sameSite === "none",
    sameSite,
    path: "/",
    maxAge: SESSION_TTL_SECONDS * 1000,
  };
}

export async function createSession(sessionUser) {
  const sessionId = crypto.randomUUID();
  await redis
    .multi()
    .set(sessionKey(sessionId), JSON.stringify(sessionUser), "EX", SESSION_TTL_SECONDS)
    .sadd(userSessionsKey(sessionUser._id), sessionId)
    .expire(userSessionsKey(sessionUser._id), SESSION_TTL_SECONDS)
    .exec();
  return sessionId;
}

/** Delete one session and drop it from its user's set. Safe with any cookie value. */
export async function destroySession(sessionId) {
  if (typeof sessionId !== "string" || !sessionId || sessionId.length > 128) return;
  const session = await getJSON(sessionKey(sessionId));
  const tx = redis.multi().del(sessionKey(sessionId));
  if (session?._id) tx.srem(userSessionsKey(session._id), sessionId);
  await tx.exec();
}

/**
 * Write a new credit balance into every live session of the user.
 * It merges into the existing session (rebuilding it from a
 * credits-only document would wipe name, email and avatar) and keeps the TTL.
 * XX means a session that has just expired is never brought back.
 * Three round trips however many devices: SMEMBERS, one MGET, and one MULTI
 * with every SET (plus an SREM for each id whose session is gone).
 */
export async function refreshSessionCredits(userId, credits) {
  try {
    const key = userSessionsKey(userId);
    const ids = await redis.smembers(key);
    if (!ids.length) return;
    const values = await redis.mget(ids.map(sessionKey));
    const tx = redis.multi();
    ids.forEach((id, i) => {
      const session = parseSession(values[i]);
      if (!session) {
        tx.srem(key, id);
        return;
      }
      session.credits = credits;
      tx.set(sessionKey(id), JSON.stringify(session), "KEEPTTL", "XX");
    });
    const results = await tx.exec();
    const failed = results?.find(([err]) => err);
    if (failed) throw failed[0];
  } catch (err) {
    // MongoDB is the source of truth. A stale cache must not fail the credit operation.
    console.error(`[auth] failed to refresh sessions for ${userId}: ${err.message}`);
  }
}
