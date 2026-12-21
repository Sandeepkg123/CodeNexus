// Dashboard list caches. A Redis failure falls back to MongoDB: the cache is an
// optimisation and must never take the dashboard down.
//
//   projects:<userId>, starredProjects:<userId>   the cached lists (1 h TTL)
//   projectsVersion:<userId>                      bumped by every write (2 h TTL)
//
// Every write deletes both lists and bumps the version. A read that misses
// loads from MongoDB and stores the list only if the version is still the one
// it saw before loading (an atomic compare-and-set in Lua). Without that, a
// read that loaded just before a write could store its stale list right after
// the write's delete, and the dashboard would show it for up to an hour.
import redis from "../../../shared/redis.js";

export const LIST_TTL_SECONDS = 60 * 60;
// The version only has to outlive one MongoDB load (a reader compares the
// value it saw before loading with the current one). The TTL keeps the key
// evictable under volatile-lru, like every other key.
const VERSION_TTL_SECONDS = 2 * LIST_TTL_SECONDS;

export const projectsKey = (userId) => `projects:${userId}`;
export const starredKey = (userId) => `starredProjects:${userId}`;
export const versionKey = (userId) => `projectsVersion:${userId}`;

// KEYS[1] version key, KEYS[2] list key; ARGV[1] version seen ("" = none), ARGV[2] list JSON, ARGV[3] TTL.
redis.defineCommand("setListIfVersion", {
  numberOfKeys: 2,
  lua: `
    local current = redis.call("GET", KEYS[1]) or ""
    if current ~= ARGV[1] then return 0 end
    redis.call("SET", KEYS[2], ARGV[2], "EX", ARGV[3])
    return 1
  `,
});

function parseList(raw) {
  if (raw == null) return null;
  try {
    const list = JSON.parse(raw);
    return Array.isArray(list) ? list : null;
  } catch {
    return null;
  }
}

/** Return the cached list or load it from MongoDB (and cache it unless a write happened meanwhile). */
export async function cachedList(userId, key, load) {
  let version;
  try {
    const results = await redis.multi().get(versionKey(userId)).get(key).exec();
    const failed = results?.find(([err]) => err);
    if (!results || failed) throw failed?.[0] ?? new Error("transaction aborted");
    const cached = parseList(results[1][1]);
    if (cached) return cached;
    version = results[0][1] ?? "";
  } catch (err) {
    console.error(`[project] cache read failed (${key}): ${err.message}`);
  }

  const list = await load();
  if (version === undefined) return list; // the read failed: don't write either
  try {
    await redis.setListIfVersion(versionKey(userId), key, version, JSON.stringify(list), LIST_TTL_SECONDS);
  } catch (err) {
    console.error(`[project] cache write failed (${key}): ${err.message}`);
  }
  return list;
}

/**
 * Clear both lists for a user and bump the version. Call it after the MongoDB
 * write. Every project write calls this (clearing one would leave the other stale).
 */
export async function invalidateLists(userId) {
  try {
    await redis
      .multi()
      .incr(versionKey(userId))
      .expire(versionKey(userId), VERSION_TTL_SECONDS)
      .del(projectsKey(userId), starredKey(userId))
      .exec();
  } catch (err) {
    console.error(`[project] cache invalidation failed for ${userId}: ${err.message}`);
  }
}
