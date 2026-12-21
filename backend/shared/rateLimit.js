// Fixed-window rate limits, without a dependency.
//
//   createRedisLimiter: the count lives in Redis (key rateLimit:<name>:<id>),
//     so every instance of a service shares it. One MULTI creates the key with
//     the window as its TTL (SET NX EX) and then INCRs it, so a key can never be
//     left without a TTL (INCR keeps the TTL).
//   createMemoryLimiter: the same rule inside one process. The terminal uses
//     it: it has no Redis on purpose (see services/terminal/index.js).
//
// Fail open: when Redis is down, slow or errors, the request is allowed and
// the problem is logged (at most every 10 s). A limiter must never become the
// reason a service is down.
//
// hit(id) resolves to { allowed: true } or { allowed: false, retryAfterSeconds }.

const REDIS_TIMEOUT_MS = 300;

let lastLog = 0;
function logFailOpen(name, reason) {
  const now = Date.now();
  if (now - lastLog < 10_000) return;
  lastLog = now;
  console.error(`[rate-limit] ${name}: allowing requests, Redis unavailable (${reason})`);
}

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`no answer within ${ms} ms`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

export function createRedisLimiter(redis, { name, limit, windowSeconds = 60 }) {
  return async function hit(id) {
    // Don't queue behind a reconnect: ioredis would hold the command until Redis is back.
    if (redis.status !== "ready") {
      logFailOpen(name, `connection ${redis.status}`);
      return { allowed: true };
    }
    const key = `rateLimit:${name}:${id}`;
    try {
      const results = await withTimeout(
        redis.multi().set(key, "0", "EX", windowSeconds, "NX").incr(key).pttl(key).exec(),
        REDIS_TIMEOUT_MS
      );
      const failed = results?.find(([err]) => err);
      if (!results || failed) throw failed?.[0] ?? new Error("transaction aborted");
      const count = Number(results[1][1]);
      if (count <= limit) return { allowed: true };
      const ttlMs = Number(results[2][1]);
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((ttlMs > 0 ? ttlMs : windowSeconds * 1000) / 1000)) };
    } catch (err) {
      logFailOpen(name, err.message);
      return { allowed: true };
    }
  };
}

export function createMemoryLimiter({ limit, windowSeconds = 60 }) {
  const windows = new Map(); // id -> { count, resetAt }
  let lastPrune = Date.now();

  return function hit(id) {
    const now = Date.now();
    if (now - lastPrune > windowSeconds * 1000) {
      lastPrune = now;
      for (const [key, w] of windows) if (w.resetAt <= now) windows.delete(key);
    }
    let w = windows.get(id);
    if (!w || w.resetAt <= now) {
      w = { count: 0, resetAt: now + windowSeconds * 1000 };
      windows.set(id, w);
    }
    w.count++;
    if (w.count <= limit) return { allowed: true };
    return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((w.resetAt - now) / 1000)) };
  };
}

/** A positive integer from an env var, or the fallback. */
export function limitFromEnv(name, fallback) {
  const n = Math.floor(Number(process.env[name]));
  return Number.isFinite(n) && n > 0 ? n : fallback;
}
