// Dashboard list caches. A Redis failure falls back to MongoDB: the cache is an
// optimisation and must never take the dashboard down.
import redis, { getJSON, setJSON } from "../../../shared/redis.js";

export const LIST_TTL_SECONDS = 60 * 60;

export const projectsKey = (userId) => `projects:${userId}`;
export const starredKey = (userId) => `starredProjects:${userId}`;

/** Return the cached list or load, cache and return it. */
export async function cachedList(key, load) {
  try {
    const cached = await getJSON(key);
    if (Array.isArray(cached)) return cached;
  } catch (err) {
    console.error(`[project] cache read failed (${key}): ${err.message}`);
  }
  const list = await load();
  try {
    await setJSON(key, list, LIST_TTL_SECONDS);
  } catch (err) {
    console.error(`[project] cache write failed (${key}): ${err.message}`);
  }
  return list;
}

/** Clear both lists for a user. Every project write calls this (clearing one would leave the other stale). */
export async function invalidateLists(userId) {
  try {
    await redis.del(projectsKey(userId), starredKey(userId));
  } catch (err) {
    console.error(`[project] cache invalidation failed for ${userId}: ${err.message}`);
  }
}
