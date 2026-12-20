// Redis sessions.
//   session:<sessionId>    SessionUser JSON, 7-day TTL
//   userSessions:<userId>  set of that user's session ids (one per device)
import crypto from "node:crypto";
import redis, { getJSON } from "../../../shared/redis.js";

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

export async function destroySession(sessionId) {
  if (!sessionId) return;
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
 */
export async function refreshSessionCredits(userId, credits) {
  try {
    const key = userSessionsKey(userId);
    const ids = await redis.smembers(key);
    for (const id of ids) {
      const session = await getJSON(sessionKey(id));
      if (!session) {
        await redis.srem(key, id);
        continue;
      }
      session.credits = credits;
      await redis.set(sessionKey(id), JSON.stringify(session), "KEEPTTL", "XX");
    }
  } catch (err) {
    // MongoDB is the source of truth. A stale cache must not fail the credit operation.
    console.error(`[auth] failed to refresh sessions for ${userId}: ${err.message}`);
  }
}
