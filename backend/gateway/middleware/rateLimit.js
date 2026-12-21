// Per-user and per-IP rate limits at the gateway (Redis, shared by every
// gateway instance). Over the limit: 429 { message, code: "RATE_LIMITED" }
// with a Retry-After header. If Redis is unavailable the request goes through.
//
// They live here rather than in the services because the gateway is the only
// place that knows the client's IP (the auth service only ever sees the
// gateway's address), and it can refuse a request before it reaches a service.
import redis from "../../shared/redis.js";
import { createRedisLimiter, limitFromEnv } from "../../shared/rateLimit.js";

function rateLimit({ name, limit, windowSeconds = 60, key, when }) {
  const hit = createRedisLimiter(redis, { name, limit, windowSeconds });
  return async function rateLimitMiddleware(req, res, next) {
    if (!when(req)) return next();
    const { allowed, retryAfterSeconds } = await hit(key(req));
    if (allowed) return next();
    res.set("Retry-After", String(retryAfterSeconds));
    return res.status(429).json({
      message: `Too many requests. Please try again in ${retryAfterSeconds} s.`,
      code: "RATE_LIMITED",
    });
  };
}

// Paths are matched like Express routes match them in the services: case-insensitive,
// with an optional trailing slash. req.path is relative to the app.use() mount.
const isPost = (req, pattern) => req.method === "POST" && pattern.test(req.path);
const userKey = (req) => String(req.user._id);

/** POST /api/auth/login: per client IP (req.ip honours "trust proxy"). */
export const loginRateLimit = rateLimit({
  name: "login",
  limit: limitFromEnv("RATE_LIMIT_LOGIN", 10),
  key: (req) => req.ip || "unknown",
  when: (req) => isPost(req, /^\/login\/?$/i),
});

/** POST /api/ai/chat: per user. Runs before the AI service charges any credits. Mount after protect. */
export const chatRateLimit = rateLimit({
  name: "aiChat",
  limit: limitFromEnv("RATE_LIMIT_AI_CHAT", 6),
  key: userKey,
  when: (req) => isPost(req, /^\/chat\/?$/i),
});

/** POST /api/project (create, which also creates the root folder): per user. Mount after protect. */
export const projectCreateRateLimit = rateLimit({
  name: "projectCreate",
  limit: limitFromEnv("RATE_LIMIT_PROJECT_CREATE", 20),
  key: userKey,
  when: (req) => isPost(req, /^\/?$/),
});

/** POST /api/file/create-root-folder: the same per-user bucket as project create. Mount after protect. */
export const rootFolderRateLimit = rateLimit({
  name: "projectCreate",
  limit: limitFromEnv("RATE_LIMIT_PROJECT_CREATE", 20),
  key: userKey,
  when: (req) => isPost(req, /^\/create-root-folder\/?$/i),
});
