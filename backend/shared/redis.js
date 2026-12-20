// Shared Redis client (ioredis). One connection per service process.
// Import "dotenv/config" before this module so REDIS_URL is loaded.
import { Redis } from "ioredis";

const REDIS_URL = process.env.REDIS_URL || "redis://localhost:6379";

const redis = new Redis(REDIS_URL, {
  maxRetriesPerRequest: 3,
  enableReadyCheck: true,
});

let lastErrorLog = 0;
redis.on("error", (err) => {
  // Throttle logs while Redis is down so they don't flood the console.
  const now = Date.now();
  if (now - lastErrorLog > 10_000) {
    lastErrorLog = now;
    console.error(`[redis] ${err.message}`);
  }
});
redis.on("ready", () => console.log("[redis] connected"));

/** GET a key and JSON.parse it. Returns null when missing or unparsable. */
export async function getJSON(key) {
  const raw = await redis.get(key);
  if (raw == null) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** SET a key to JSON. Pass ttlSeconds for EX, or "KEEPTTL" to keep the current TTL. */
export async function setJSON(key, value, ttlSeconds) {
  const json = JSON.stringify(value);
  if (ttlSeconds === "KEEPTTL") return redis.set(key, json, "KEEPTTL");
  if (ttlSeconds) return redis.set(key, json, "EX", ttlSeconds);
  return redis.set(key, json);
}

export default redis;
