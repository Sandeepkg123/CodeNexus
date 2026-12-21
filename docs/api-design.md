# API Design — CodeNexus

> **Status:** design spec, 2026-12-20. No code exists yet.
> This file is the **source of truth** for routes, request and response shapes, SSE events, Socket.IO events, service-to-service calls and environment variables. The other docs link here instead of repeating these tables. If code and this file disagree, fix one of them in the same change.

Related: [system-design.md](system-design.md) · [database-design.md](database-design.md) · [PRD.md](PRD.md) · [implementation-plan.md](implementation-plan.md)

**Legend**
- **Change**: a deliberate choice that differs from the simplest approach, and why. The full list is in [system-design.md §12](system-design.md#12-design-decisions).

---

## 1. Conventions

### 1.1 Base URLs

| Environment | Browser talks to | Notes |
|---|---|---|
| Local dev | `http://localhost:8000` (gateway) | Frontend runs at `http://localhost:5173`. |
| AWS, recommended | `https://<dist>.cloudfront.net` (same origin as the frontend) | One CloudFront distribution. `/api/*` and `/socket.io/*` go to the ALB and then the gateway; everything else goes to S3. The SPA fallback is a CloudFront Function, not custom error responses, so API 404s stay JSON 404s. |
| AWS, two distributions | a second CloudFront URL just for the backend | Two distributions. Cookies must then be `SameSite=None; Secure`. |

The browser never calls a service directly. Only the gateway is public.

### 1.2 Authentication

1. The frontend signs in with Google through Firebase (`signInWithPopup`) and gets an ID token.
2. `POST /api/auth/login { token }`. The auth service verifies the token, then creates a server session in Redis and sets the cookie `session=<uuid>`.
3. The gateway's `protect` middleware reads `req.cookies.session`, loads `session:<id>` from Redis and sets `req.user`.
   - No cookie → `401 { "message": "Unauthorized" }`
   - Cookie present but no Redis entry → `401 { "message": "Session not found" }`
4. For protected routes the gateway forwards the identity as the header `x-user-id: <user._id>`.
   - Services trust this header, and nothing else, for identity.
   - **Change:** before proxying any request, the gateway deletes client-sent `x-user-id` and `x-internal-key` headers.
5. The browser must send credentials on every call:
   - axios: `withCredentials: true`
   - `fetch`: `credentials: "include"` (`true` throws)
   - socket.io: `withCredentials: true`

Cookie options. Express spells them `httpOnly`, `secure`, `sameSite` (camelCase). A lowercase `samesite` is silently ignored and causes a login loop after deployment.

| Option | Local dev | Prod, one distribution (recommended) | Prod, two distributions |
|---|---|---|---|
| `httpOnly` | true | true | true |
| `secure` | false | true | true |
| `sameSite` | `"strict"` | `"lax"` | `"none"` |
| `maxAge` | 7 days (604 800 000 ms) | same | same |
| `path` | `/` | `/` | `/` |

`res.clearCookie("session", sameOptions)` must pass the same options, or the browser keeps the cookie.

### 1.3 Service-to-service calls

- Services call each other **directly** using a base-URL env var: `http://localhost:800x` locally, `http://<name>:800x` on AWS through ECS Service Connect. They never go through the gateway.
- A call made on behalf of a user sends `x-user-id`.
- **Change:** privileged endpoints (credits) live under `/internal/*` and need the header `x-internal-key: <INTERNAL_API_KEY>`.
  - The gateway answers `404` to any public path that contains `/internal`.
  - A public `/user/add-credits` route would be reachable by anyone at `/api/auth/user/add-credits`.

### 1.4 Formats and status codes

- **Bodies:** JSON with `Content-Type: application/json`.
- **IDs:** MongoDB ObjectId strings.
- **Dates:** ISO-8601 strings (Mongoose `createdAt` and `updatedAt`).
- **Success:** the resource itself (a document or an array), or `{ "message": "..." }` for actions.
- **Error:** `{ "message": "<human readable>", "code": "<OPTIONAL_CODE>" }`. Codes are listed in §11.

| Status | Meaning |
|---|---|
| 200 / 201 | OK / created |
| 400 | Validation failed |
| 401 | Not signed in, session expired, or bad internal key |
| 402 | Insufficient credits. **Change:** the chat must stop here, never carry on silently. |
| 404 | Not found, or not owned by the caller (we never reveal that a resource exists) |
| 409 | Conflict: duplicate name, or payment already verified |
| 413 | Body too large |
| 429 | Rate limited (`RATE_LIMITED`, with a `Retry-After` header in seconds). See §2.1. |
| 500 | Server error |
| 502 | An upstream service or provider failed |
| 503 | Not configured (AI, payments), the session store is down, or the AI service is shutting down |
| 504 | The gateway gave up waiting for a service (`UPSTREAM_TIMEOUT`, §2.1) |

### 1.5 Ownership rule (requirement)

- Every query that touches user data filters by `owner` / `userId` taken from `x-user-id`.
- A resource that exists but belongs to someone else returns `404`.
- Invalid ObjectIds return `404`, not a 500 `CastError`.
- Every controller must follow this rule.

### 1.6 Body size

- The gateway does **not** use `express.json()`. `express-http-proxy` reads the body itself, and its `limit` option defaults to `1mb`. Set `limit: "2mb"` on the `/api/file` proxy.
- In the services, `express.json()` accepts only 100 kB by default. Use `express.json({ limit: "2mb" })` in the file service and `"256kb"` in the others.
- Larger bodies get `413`.

---

## 2. Gateway (`backend/gateway`, port 8000)

### 2.1 Routing table

| Public path | Env var | Local target | AWS target | `protect` | How it's proxied |
|---|---|---|---|---|---|
| `GET /` | — | — | — | no | Answered by the gateway: `"Hello from gateway"`. Also the ALB health check. With a single CloudFront distribution, `/` goes to S3, so smoke-test the gateway through `/api/auth/health` instead. |
| `GET /health` | — | — | — | no | Answered by the gateway: `200 { success: true, service: "gateway" }`. It reads no session and calls no service (the compose healthcheck uses it). |
| `GET /api/me` | — | — | — | yes | Answered by the gateway (§2.2) |
| `/api/auth/*` | `AUTH_SERVICE` | `http://localhost:8001` | `http://auth:8001` | no | `express-http-proxy` |
| `/api/project/*` | `PROJECT_SERVICE` | `http://localhost:8002` | `http://project:8002` | yes | `proxyWithHeader` (adds `x-user-id`) |
| `/api/file/*` | `FILE_SERVICE` | `http://localhost:8003` | `http://file:8003` | yes | `proxyWithHeader` |
| `/api/ai/*` | `AI_SERVICE` | `http://localhost:8004` | `http://ai:8004` | yes | `proxyWithHeader`. Must stream (SSE): no `userResDecorator`, no compression, and no upstream timeout. |
| `/api/payment/*` | `PAYMENT_SERVICE` | `http://localhost:8006` | `http://payment:8006` | yes | `proxyWithHeader` |
| `/api/terminal/*` | `TERMINAL_SERVICE` | `http://localhost:8005` | `http://terminal:8005` | no | `express-http-proxy` (only `/health` exists) |
| `/socket.io/*` (WebSocket upgrade) | `TERMINAL_SERVICE` | `http://localhost:8005` | `http://terminal:8005` | session checked at upgrade (**Change**) | `http-proxy` with `ws: true`, through `server.on("upgrade")` |
| any path containing `/internal` | — | — | — | — | `404` (**Change**) |

Notes
- Express mounts strip the prefix: `/api/project/starred` arrives at the project service as `/starred`. Every service mounts its router at `/`.
- The gateway runs on `http.createServer(app)` so that it can handle `upgrade` events. It listens on `0.0.0.0:${PORT}`.
- **Socket upgrade:**
  - The client forces `transports: ["websocket"]`, so only the upgrade path is needed. HTTP long-polling is not supported.
  - The upgrade handler checks `req.url.startsWith("/socket.io/")`; `req.url` is not stripped there.
  - **Change:** it reads the `session` cookie and loads the Redis session. If there is none, it answers `HTTP/1.1 401` and destroys the socket. Otherwise it sets `req.headers["x-user-id"]` and calls `socketProxy.ws(req, socket, head)`.
- CORS: `cors({ origin: FRONTEND_URL, credentials: true })`. With the single-distribution setup, production is same-origin and CORS is not involved.
- **Upstream timeout (Change):** a proxied request whose service sends nothing for `UPSTREAM_TIMEOUT_MS` (default 30 s; an idle timeout, so a response that keeps streaming is never cut) gets `504 { message, code: "UPSTREAM_TIMEOUT" }`. A service that can't be reached is still `502 UPSTREAM_ERROR`. `/api/ai/*` (chats stream for minutes) and the `/socket.io/` upgrade have no timeout.
- **Rate limits (Change):** checked at the gateway before proxying, in Redis (`rateLimit:<name>:<id>`, [database-design.md §3](database-design.md#3-redis)), so every gateway instance shares the counts. Fixed one-minute windows. Over the limit: `429 { message, code: "RATE_LIMITED" }` with `Retry-After`. If Redis is down or slow (300 ms), the request is allowed and the gateway logs it (fail open).

  | Request | Key | Limit per minute | Env var |
  |---|---|---|---|
  | `POST /api/auth/login` | client IP (`req.ip`, which honours `trust proxy`) | 10 | `RATE_LIMIT_LOGIN` |
  | `POST /api/ai/chat` | user id (after `protect`), checked **before** the AI service charges credits | 6 | `RATE_LIMIT_AI_CHAT` |
  | `POST /api/project` and `POST /api/file/create-root-folder` | user id, one shared bucket | 20 | `RATE_LIMIT_PROJECT_CREATE` |

  The login limit is at the gateway, not in the auth service, because the auth service only sees the gateway's address. `terminal:init` has its own limit in the terminal service (§7.2).
- **Graceful shutdown:** on SIGTERM the gateway stops accepting connections, closes open terminal WebSockets at once (the client reconnects), lets HTTP requests in flight finish for up to 8 s, then closes Redis and exits. Every service does the same (`backend/shared/shutdown.js`); see [system-design.md §8](system-design.md#8-reliability-and-consistency).

### 2.2 Gateway endpoints

#### `GET /api/me` (protected)
Returns the session user from Redis.

```json
200 { "_id": "665f…", "name": "Asha", "email": "asha@example.com", "avatar": "https://…", "credits": 90 }
```

`SessionUser` = `{ _id, name, email, avatar, credits }`. Defined in [database-design.md §3](database-design.md#3-redis).

---

## 3. Auth service (`services/auth`, port 8001)

Router mounted at `/`. Public through `/api/auth`, except `/internal/*`.

| Method | Public path | Internal path | Auth |
|---|---|---|---|
| GET | `/api/auth` | `/` | none (smoke test: `"Hello from auth service"`) |
| POST | `/api/auth/login` | `/login` | none |
| POST | `/api/auth/logout` | `/logout` | cookie (optional) |
| GET | `/api/auth/logout` | `/logout` | cookie (optional). Kept until the frontend switches to POST. |
| POST | — (blocked) | `/internal/credits/deduct` | `x-internal-key` |
| POST | — (blocked) | `/internal/credits/add` | `x-internal-key` |
| GET | `/api/auth/health` | `/health` | none |

### 3.1 `POST /api/auth/login`

Request: `{ "token": "<Firebase ID token>" }`

Steps
1. `await getAuth(app).verifyIdToken(token)`. The `await` is required.
2. `User.findOne({ firebaseUid: decoded.uid })`. If there is none, create one with `name`, `email`, `avatar: decoded.picture`. `credits` defaults to 100.
   - **Change (P0):** also write a `signup` credit-ledger entry.
3. **Change:** if the request already carries a `session` cookie (a second login in the same browser, or an account switch), delete that session first (`DEL session:<old>`, `SREM` it from its user's `userSessions` set). Before, the old session stayed valid for the rest of its 7 days.
4. `sessionId = crypto.randomUUID()`, then `SET session:<sessionId> <SessionUser JSON> EX 604800`.
5. **Change:** `SADD userSessions:<userId> <sessionId>` and `EXPIRE userSessions:<userId> 604800`.
   - A single string per user, `userSession:<userId>`, would refresh only the newest login's cached credits.
6. Set the `session` cookie (§1.2).

Responses
- `200 { "message": "Login successful", "user": SessionUser }`
- `400 { message: "Token is required" }`
- `401 { message: "Invalid or expired token" }`
- `429 { code: "RATE_LIMITED" }` from the gateway (§2.1)
- `500`

### 3.2 `POST /api/auth/logout` (and `GET`)

`DEL session:<id>`, then `SREM userSessions:<userId> <id>`, then `clearCookie`. It is idempotent: it answers `200 { "message": "Logged out" }` even when there is no session. **Change:** `POST` is the preferred form (a `GET` can be triggered by a link or an image on another site). `GET` is kept until the frontend switches.

### 3.3 `POST /internal/credits/deduct`

Headers: `x-internal-key`. Body: `{ "userId": "…", "amount": 10, "referenceId": "<chat request uuid>" }`

The update is atomic:
```js
User.findOneAndUpdate(
  { _id: userId, credits: { $gte: amount } },
  { $inc: { credits: -amount } },
  { new: true }
).select("credits")
```

- `200 { "credits": 80 }`
- `402 { message: "Insufficient credits", code: "INSUFFICIENT_CREDITS" }`
- `400` if `amount` is not a positive integer or `userId` is invalid
- `401` for a bad key

Side effects
- **Change (P0):** write a ledger entry `{ delta: -amount, reason: "ai_request", referenceId }` in the **same MongoDB transaction** as the `$inc` ([database-design §2.2](database-design.md#22-credittransaction-auth-db--credittransactions-p0-change)). It makes the call idempotent: a repeated `referenceId` returns `200 { "credits": 80, "alreadyApplied": true }`, even if the balance is now too low.
- Refresh the credits in **every** session listed in `userSessions:<userId>`: `GET`, parse, set `credits`, then `SET … KEEPTTL XX`. Remove ids whose session key is gone. It takes three round trips however many devices the user has: `SMEMBERS`, one `MGET`, and one `MULTI` with every `SET` and `SREM`.
- **Change:** rebuilding the session JSON from a document selected with only `credits` would wipe `name`, `email` and `avatar`, and reset the TTL.

### 3.4 `POST /internal/credits/add`

Body: `{ "userId": "…", "credits": 500, "reason": "payment" | "refund", "referenceId": "<payment _id | chat request uuid>" }`

- **Idempotent on `referenceId`** (**Change**, through the ledger's unique index). A repeat call returns `200 { "credits": 590, "alreadyApplied": true }` without adding again.
- The ledger row and the `$inc` commit in **one transaction**. Before, a failure between the two writes left a ledger row without the credits, and the retry answered `alreadyApplied`, so the credits were lost.
- `$inc: { credits: +credits }`. `user.credits = user.credits + credits; save()` could lose updates when requests race.
- Refreshes sessions exactly as in §3.3, after the commit. An `alreadyApplied` answer refreshes them too.
- `200 { "credits": 590 }`
- `404 { message: "User not found" }`
- `400` / `401`

---

## 4. Project service (`services/project`, port 8002)

All routes use `x-user-id` as `owner`. `Project` is defined in [database-design.md §2.3](database-design.md#23-project-project-db--projects).

| Method | Public path | Body | Success | Notes |
|---|---|---|---|---|
| POST | `/api/project` | `{ name, description? }` | `201 Project` | Clears both list caches. **Change:** then calls the file service `POST /create-root-folder { projectId, name }` with `x-user-id` (the frontend doesn't make that call). Best effort: a failure is logged and the project is still returned; the file service creates a missing root on the first create (§5). Rate limited at the gateway: `429 RATE_LIMITED` (§2.1). |
| GET | `/api/project` | — | `200 Project[]` (newest `updatedAt` first) | Cached as `projects:<userId>`. No projects → `[]` (never `null`). |
| GET | `/api/project/starred` | — | `200 Project[]` | Cached as `starredProjects:<userId>`. Must be declared before `/:id`. |
| GET | `/api/project/:id` | — | `200 Project` | Sets `lastOpenedAt = now`. **Change:** without touching `updatedAt` (`timestamps: false`), so opening a project doesn't move it to the top of the dashboard. Clears the list caches, which carry `lastOpenedAt`. |
| GET | `/api/project/:id/access` | — | `200 { _id, name }` | **Change:** a read-only ownership check for the file, terminal and AI services. It writes nothing (no `lastOpenedAt`, no cache clear). Not owned, unknown or invalid id → `404`. |
| PATCH | `/api/project/:id` | — | `200 Project` | Toggles `starred`. **Change:** one atomic update pipeline, `findOneAndUpdate({ _id, owner }, [{ $set: { starred: { $not: ["$starred"] } } }], { updatePipeline: true, timestamps: false })`, so concurrent clicks never lose a toggle (read-then-save could), and `updatedAt` stays. Clears **both** caches (clearing one would leave the other stale). |
| DELETE | `/api/project/:id` | — | `200 { message: "Project deleted" }` | **Change (P1):** first the file service `DELETE /project/:projectId` (with `x-user-id`) soft-deletes the files; if that call fails the answer is `502 UPSTREAM_ERROR` and the project is kept, so the user can retry (deleting the project first left its files live forever when the call failed). Then the project is deleted, both caches are cleared, and the file call runs once more (best effort) for a file created in between, e.g. by a running AI request. |
| POST | — (blocked) | — | `200 { message: "Project touched" }` | `/internal/projects/:id/touch`, `x-internal-key` and `x-user-id`. **Change:** sets `updatedAt = now` (nothing else) and clears both caches. The file service calls it after a file or folder is created, saved or deleted, at most once per 30 s per project, so the dashboard order follows real activity. Not owned or unknown → `404`. |
| GET | `/api/project/health` | — | `200 { success: true, service: "project" }` | |

Validation
- `name`: trimmed, 1–80 characters, required. It must not be `.` or `..` and must not contain `/` or `\`. The project name becomes the root folder's name, which follows the file name rules in §5; otherwise `400 { code: "INVALID_NAME" }`.
- Route order: declare `/health` and `/starred` before `/:id`, or `/:id` captures them.
- `description`: up to 300 characters.

Example
```http
POST /api/project
{ "name": "Digital Clock", "description": "HTML/CSS/JS clock" }

201 { "_id": "6660…", "owner": "665f…", "name": "Digital Clock", "description": "HTML/CSS/JS clock",
      "starred": false, "lastOpenedAt": "2026-12-20T10:00:00.000Z",
      "createdAt": "…", "updatedAt": "…" }
```

Cache reads `JSON.parse` the cached value before sending it, never the raw string. **Change:** a read that misses stores the list it loaded only if no write happened meanwhile (a version check, [database-design.md §3](database-design.md#3-redis)), so a slow read can't put a stale list back right after a write cleared it.

---

## 5. File service (`services/file`, port 8003)

All queries are scoped by `owner = x-user-id` and `isDeleted: false`. `File` and `TreeNode` are defined in [database-design.md §2.4](database-design.md#24-file-file-db--files).

| Method | Public path | Body | Success |
|---|---|---|---|
| POST | `/api/file/create-root-folder` | `{ projectId, name }` | `200 File` if a root already exists, otherwise `201 File`. `404` if the caller doesn't own the project. Shares the project-create rate limit at the gateway (`429`, §2.1). |
| POST | `/api/file/create-folder` | `{ projectId, parentId, name }` | `201 File` (`type: "folder"`) |
| POST | `/api/file/create-file` | `{ projectId, parentId, name, content?, language? }` | `201 File` |
| POST | `/api/file/update/:id` | `{ name?, content?, baseUpdatedAt? }` | `200 File`. `409 FILE_CHANGED` when `baseUpdatedAt` is stale (see Rules). |
| POST | `/api/file/move/:id` | `{ parentId }` (`null` or `""` = the root) | `200 File`. **Change (new):** moves a file or folder, with everything inside, to another folder of the same project. `updatedAt` is unchanged (it is the content version `baseUpdatedAt` checks). Same parent → `200`, no write. `400` root, a file as the target, or a folder into itself or a descendant (`INVALID_PARENT`); `409 DUPLICATE_NAME` on a name clash; `409` when another move changed it meanwhile; `404` not yours. |
| DELETE | `/api/file/:id` | — | `200 { message: "Deleted", count }`. Soft delete (`isDeleted: true`, `deletedAt: now`). **Change:** includes all descendants. Purged `FILE_PURGE_DAYS` later once the purge is enabled (not yet) ([database-design.md §2.4](database-design.md#24-file-file-db--files)). |
| GET | `/api/file/:id` | — | `200 File` |
| GET | `/api/file/tree/:projectId` | — | `200 TreeNode[]`, normally `[rootFolder]` with nested `children` |
| DELETE | `/api/file/project/:projectId` | — | `200 { message, count }`. **Change (P1):** soft-deletes a whole project's files (with `deletedAt`). |
| GET | `/api/file/health` | — | `200 { success: true, service: "file" }` |

Rules
- **Route order:** declare `/health`, `/tree/:projectId` and `/project/:projectId` before `/:id`.
- **Root folder:**
  - It has `parentId: null`, `isRoot: true`, and its name is the project name.
  - **Change:** the project service creates it right after creating the project (§4).
  - Each project has exactly one; `create-root-folder` returns the existing one instead of making a duplicate. A unique partial index on `isRoot` ([database-design.md §2.4](database-design.md#24-file-file-db--files)) makes concurrent calls safe: they all return the same root.
  - **Change:** `create-root-folder` checks ownership with the project service's `GET /:id/access` (env `PROJECT_SERVICE_URL`). Not the owner → `404 { message: "Project not found" }`. If the project service fails → `502 UPSTREAM_ERROR` (it fails closed). Before, any user could create a root inside another user's project.
  - It can't be deleted: `DELETE /api/file/:id` on the root returns `400`. Deleting the project removes it (`DELETE /project/:projectId`).
  - A `parentId` of `null` in `create-folder` or `create-file` means the root.
  - **Change (self-heal):** if that project has no root yet (the project service's call failed, or the project is older), the file service creates it, named after the project, after the same ownership check (`404` if not the owner), and uses it. Before, this returned `400 INVALID_PARENT`.
- **parentId:** must be a non-deleted **folder** in the same project, owned by the same user. Otherwise `400 { code: "INVALID_PARENT" }`.
- **Names:**
  - Trimmed and 1–255 characters.
  - Must not be `.` or `..`, and must not contain `/` or `\`. Otherwise `400 { code: "INVALID_NAME" }`.
  - Unique among non-deleted siblings. Otherwise `409 { code: "DUPLICATE_NAME" }`.
  - The terminal service applies the same name check before writing to disk.
- **Extension:**
  - It is the text after the last `.` when the name has a dot that is not its first character. Otherwise it is `""`.
  - **Change:** not `name.split(".").pop()`, which turns `Dockerfile` into extension `"Dockerfile"`.
- **Language:**
  - It comes from the body when given (a body value of `"plaintext"` counts as not given). Otherwise it comes from the extension map in [database-design.md §2.4](database-design.md#24-file-file-db--files), falling back to `"plaintext"`.
  - Monaco uses this value.
- **Size:** `size = Buffer.byteLength(content, "utf8")`, recomputed on every content update.
- **Project activity (Change):** after a successful create (file or folder), a save that changed something, or a delete, the file service tells the project service (`POST /internal/projects/:id/touch` with `x-internal-key`, §4) so the project's `updatedAt` follows its files. Fire and forget: it never delays or fails the request. At most once per 30 s per project (per file-service instance). Needs `INTERNAL_API_KEY` in the file and project services; without it the touch is skipped with one warning.
- **Tree:**
  - Built from a single query.
  - Within each folder: folders first, then names in case-insensitive ascending order.
  - Map keys use `String(id)`. A `toString` without parentheses would break the lookup.
  - An invalid or unknown `projectId` returns `200 []`, so a list is never `null`.
  - Only nodes with `parentId: null` are roots. **Change:** an orphan (its parent is deleted or missing) is left out; before, it showed up as an extra root.
- **Rename:** the extension and language are recomputed when `name` changes.
- **Stale-save protection (Change):**
  - `baseUpdatedAt` (optional, ISO string) is the `updatedAt` of the file as the editor loaded it. The editor sends it with every save and rename.
  - If it doesn't equal the file's current `updatedAt`, nothing is written and the answer is `409 { message: "This file changed since you opened it", code: "FILE_CHANGED", current: File }`. `current` has the same shape as `GET /api/file/:id`.
  - The check is atomic: `findOneAndUpdate({ _id, owner, isDeleted: false, updatedAt: baseUpdatedAt }, …)`. If that matches nothing, the file is loaded again to answer `404` or `409`.
  - A value that isn't a valid date → `400`. A body that changes nothing (same name and content) writes nothing, so `updatedAt` stays the same.
  - Without `baseUpdatedAt` the update is last-write-wins, as before. Of the AI's tools, `edit_file` sends it; `create_file` and `update_file` (full rewrites) don't.
  - Every success returns the file, including its new `updatedAt`, which is the base for the next save.

---

## 6. AI service (`services/ai`, port 8004)

### 6.1 `POST /api/ai/chat` (Server-Sent Events)

Request
```http
POST /api/ai/chat
Content-Type: application/json
Accept: text/event-stream

{
  "projectId": "6660…",
  "message": "Build a digital clock using HTML, CSS and JS",
  "history": [
    { "role": "user", "content": "…" },
    { "role": "assistant", "content": "…" }
  ]
}
```

- `history` is optional and **excludes** the current `message`; the server appends that itself.
- The server keeps the last 6 entries whose `role` is `user` or `assistant` and whose `content` is non-empty. Other entries are dropped, including the client's local `role: "tool"` badges.
- `message` is trimmed, 1–4000 characters.

Checks before streaming. These return plain JSON responses, not SSE.

| Status | Body | When |
|---|---|---|
| 400 | `{ message: "projectId is required" }` / `{ message: "message is required" }` | missing fields |
| 404 | `{ message: "Project not found" }` | **Change (P1):** the project service `GET /:id` with `x-user-id` fails |
| 402 | `{ message: "Insufficient credits", code: "INSUFFICIENT_CREDITS" }` | the deduction is refused. **Change:** the AI never runs after a failed deduction. |
| 502 | `{ message: "Credits service unavailable", code: "UPSTREAM_ERROR" }` | the auth service can't be reached |
| 503 | `{ message, code: "AI_NOT_CONFIGURED" }` | the LLM isn't configured: no provider in `LLM_PROVIDER` has a base URL, key and models, a provider name is unknown, `mock` is combined with another provider, or `mock` runs in production. Checked **before** charging, so nothing is deducted. |
| 503 | `{ message: "The AI service is restarting. …" }` | the service is shutting down. A shutdown that starts during the deduction refunds it before answering. |
| 429 | `{ message, code: "RATE_LIMITED" }` | **Change:** more than `RATE_LIMIT_AI_CHAT` (6) chats in a minute. Answered by the gateway (§2.1), so nothing is charged. |

Credits are deducted (`AI_CREDIT_COST`, default 10) **before** streaming starts. The deduction uses `referenceId = requestId` (a UUID made for this request).

Response headers, sent immediately with `res.flushHeaders()`:
```
Content-Type: text/event-stream; charset=utf-8
Cache-Control: no-cache, no-transform
Connection: keep-alive
X-Accel-Buffering: no
```

Wire format. Every event is written as:
```
event: <type>\n
data: <JSON>\n
\n
```
**Change:** every 15 s the server also writes the heartbeat comment `: ping\n\n`. CloudFront closes an origin connection after 30 s without bytes, and the ALB after 60 s idle.

Events

| `event` | When | `data` |
|---|---|---|
| `start` | Right after the headers | `{ success: true, message: "AI started", requestId }` |
| `delta` | The model is writing text (streamed) | `{ id, content }`: append `content` to the bubble for message `id`. A new `id` means a new model attempt (the fallback chain switched models), so start that bubble over. **Change:** text shows as it is written, not only once the whole step has finished. |
| `tool_pending` | A tool call is being written (streamed) | `{ id, tool, file? }`: sent when the tool name is first known, and again once a `path` or `name` appears in the partial arguments ("Writing index.html…"). |
| `tool_start` | The agent asked for a tool; one event per call | `{ id, tool: "create_file", args: { … } }`. **Change:** `args` is a summary: `content` becomes `contentLength`, and `edits` becomes a count. |
| `folder_created` | `create_folder` succeeded | `{ success: true, operation: "folder_created", folder: { id, parentId, name, type } }` |
| `file_created` | `create_file` succeeded | `{ success: true, operation: "file_created", file: { id, parentId, name, type, language, extension, size }, createdFolders: [folder…] }`. `createdFolders` lists folders made for a `path` (no separate `folder_created` events); the client reloads the tree. |
| `file_updated` | `update_file` or `edit_file` succeeded | `{ success: true, operation: "file_updated", file: { id, parentId, name, type, language, extension, size } }`, plus `edits: n` from `edit_file` |
| `file_deleted` | `delete_file` succeeded | `{ success: true, operation: "file_deleted", file: { id, name, type } }` |
| `message` | An agent step finished with text | `{ content: "…" }`: the step's full text, which replaces what the `delta` events built. May come more than once per turn. |
| `done` | The graph finished | `{ success: true, message: "done", finalMessage, credits }`. **Change:** includes `credits`. |
| `error` | A failure after the stream started, or a run that ended with no answer and no file change | `{ success: false, code: "AI_STEP_LIMIT" \| "AI_FAILED" \| "AI_BUSY" \| "AI_EMPTY", message, refunded, credits }`, then the stream ends. `refunded` is true only if the refund call succeeded. |

**Change:** write events and tool results carry a file **summary without `content`**. The model already knows what it wrote, and echoing whole files would bloat both the model's context and the stream. The client reloads the tree and re-fetches open tabs with `GET /api/file/:id`.

- `get_tree` and `get_file` results are not sent to the client because they are read-only. There is no generic `tool_result` event.
- **On disconnect:** `res.on("close")` sets `disconnected = true` and **aborts the graph through an `AbortController` signal** (**Change**; only stopping the stream would leave the LLM running).
  - **Change:** a run stopped before it delivered anything (no `delta` or `message` text sent, and no write tool started) is refunded, like a failed run. Once text was shown or a write began, Stop keeps the charge, so Stop can't be used to read answers for free.
- **Refund (Change, P1):** if the run fails before any write event (`*_created`, `*_updated`, `*_deleted`) was sent, call `/internal/credits/add { reason: "refund", referenceId: requestId }`.
- **Shutdown (Change):** on SIGTERM the service aborts every running chat with a shutdown reason (not a disconnect). Each takes the failure path: refund unless a file was written, then `error { code: "AI_FAILED", message: "The AI service restarted during your request. …", refunded, credits }`, and the stream ends. The process exits once the streams are closed. In docker compose `ai` depends on `auth`, so it is stopped first and the refunds still reach auth.
- **Limits:** `recursionLimit = AI_RECURSION_LIMIT`. The default is 80, because each tool round trip uses two graph steps. Hitting the limit sends `error { code: "AI_STEP_LIMIT" }` with a friendly message.

What the client does with each event (`components/AIChat.jsx`)
- `folder_created` / `file_created` / `file_updated` / `file_deleted`:
  - Push `{ role: "tool", toolType: event, detail: data.file?.name ?? data.folder?.name }`.
  - Call `reloadTree()`.
- `message`: if the last message is an assistant message, replace its `content`; otherwise push `{ role: "assistant", content }`.
- `error`: show an error bubble, and say so when the credits were refunded.
- `done`:
  - Stop the loading state.
  - **Change (P1):** refresh the user with `getMe()` so the sidebar credits update. The client does this after **every** request (done, error, Stop or a dropped stream), because only `done` and `error` carry `credits`.

Parsing the stream on the client. Each event must be split into lines:
```js
buffer += decoder.decode(value, { stream: true });
const events = buffer.split("\n\n");
buffer = events.pop() ?? "";
for (const evt of events) {
  let type = "message", dataText = "";
  for (const line of evt.split("\n")) {          // without this split, no event is ever parsed
    if (line.startsWith("event:")) type = line.slice(6).trim();
    else if (line.startsWith("data:")) dataText += line.slice(5).trim();
  }                                              // ": ping" comment lines are ignored
  if (dataText) onEvent(type, safeJson(dataText));
}
```

### 6.2 Agent tools: the contract between the LLM and the AI service

- Tools are created per request by `fileTools({ projectId, userId })`, built with `tool()` from `@langchain/core/tools` and `zod` schemas, and bound with `llm.bindTools(tools)`.
- `projectId` and `userId` are **captured in closures**, so the LLM can never supply them.
- Each tool calls the file service through `utils/fetchFileApi.js` (axios, with `x-user-id`).

| Tool | Input schema | File service call | Returns (a JSON string) |
|---|---|---|---|
| `get_tree` | `z.object({})` | `GET /tree/:projectId` | `{ success, tree: CompactNode[] }`. `CompactNode = { id, parentId, name, type, language, extension, children }`. |
| `get_file` | `{ fileId: z.string(), startLine?, endLine? }` (numbers, nullable; 1-based, inclusive) | `GET /:id` | Files up to 40 000 characters without a range: `{ success, file: { id, name, content, language, type, extension, parentId, size } }`. **Change:** bigger files, or a requested range, come back as one page of whole lines that fits in 40 000 characters: `file` adds `{ totalLines, startLine, endLine, truncated }`, plus a top-level `note` saying where to continue. A single line longer than the cap is cut. Not found or a folder → `{ success: false, error, instruction }`. |
| `create_folder` | `{ name: z.string(), parentId: z.string().nullable() }` | `POST /create-folder` | `{ success, operation: "folder_created", folder }`. **Change:** a `null` parentId means the project root. |
| `create_file` | `{ name?, path?, parentId: z.string().nullable(), content: z.string(), language? }` (`name`, `path` and `language` are nullable and optional) | `GET /tree/:projectId` and `POST /create-folder` for missing folders when `path` is given, then `POST /create-file` | `{ success, operation: "file_created", file }`. **Change:** `path` (e.g. `src/components/App.jsx`, relative to the root or to `parentId`) finds or creates each folder and names the file after the last part; the result adds `createdFolders: FolderSummary[]`. A path starting with the root folder's name means the root. `..`, `.`, empty parts, `\` and absolute paths → `{ success: false, code: "INVALID_PATH" }`. A `name` that differs from the path's last part → `INVALID_PATH` (nothing is created). |
| `edit_file` | `{ fileId, edits: [{ find: z.string(), replace: z.string().nullable() }] }` (1–20 edits) | `GET /:id`, then `POST /update/:id` with `baseUpdatedAt` | `{ success, operation: "file_updated", file, edits: n }`. **Change (new tool):** edits apply in order to the whole file; each `find` must occur exactly once (0 → `find text not found: …`, more → `find text matches N places; include more surrounding lines`), and if any edit fails none is applied. A `409 FILE_CHANGED` → `{ success: false, code: "FILE_CHANGED", error: "The file changed while editing; read it again" }`. Edits that change nothing → success without `operation` and no save. |
| `update_file` | `{ fileId, name: z.string().nullable().optional(), content }` (`name` only when renaming) | `POST /update/:id` | `{ success, operation: "file_updated", file }` |
| `delete_file` | `{ fileId }` | `DELETE /:id` | `{ success, operation: "file_deleted", file: { id, name, type } }` |

`folder` and `file` in write results are summaries `{ id, parentId, name, type, language?, extension?, size? }` without `content` (see §6.1). Only `get_file` returns content. `edit_file` results become the same `file_updated` SSE event as `update_file`. `create_file` emits one `file_created` event even when it created folders: those are in `createdFolders`, and the client sees them when it reloads the tree.

- **Groq** checks tool arguments against the JSON schema itself, so every field a model may send as `null` is `.nullable()`, and limits (edit count, path rules, line numbers) are checked in code, where a mistake comes back as a readable error.
- Parallel `create_file` calls with a `path` (ToolNode runs one step's calls together) resolve folders one at a time per request, and a `409` from `create-folder` re-reads the tree and reuses the folder, so a shared folder is created once.
- **Context (Change):** before each model call, `trimHistory` keeps at most `AI_MAX_MESSAGES` messages and `AI_MAX_CONTEXT_CHARS` characters (message text plus tool-call arguments as JSON), dropping whole steps from the oldest; an AIMessage with tool_calls is never separated from its ToolMessages. The latest user message and the newest step are always kept. In messages older than the last 4, tool-call argument strings over 1000 characters are sent as `"<N chars omitted>"` (the graph state keeps the full text).

- Tools **return** `{ success: false, error }` instead of throwing, so the model can recover. A `409 DUPLICATE_NAME` comes back as an error the model can read.
- The tool descriptions carry these rules:
  - Call `get_tree` once, when the structure is unknown.
  - Use the exact ids from `get_tree`.
  - Never pass a folder id to `get_file`.
  - Read a file before `edit_file` or `update_file`.
  - Prefer `edit_file` for small or local changes; `create_file` and `update_file` are for new files and full rewrites.
  - Create parent folders before their files, or give `create_file` a `path`.
  - Send complete file content to `create_file` and `update_file`.
  - Never use terminal commands to create, inspect or delete files.
  - Don't stop after one file.
  - Don't re-verify with `get_tree`.

---

## 7. Terminal service (`services/terminal`, port 8005)

### 7.1 HTTP

`GET /health` → `200 { "success": true, "service": "terminal" }`. Public at `/api/terminal/health`.

### 7.2 Socket.IO

- Path: `/socket.io` (the default).
- Client: `io(VITE_TERMINAL_SERVICE_URL, { transports: ["websocket"], withCredentials: true })`.
- `VITE_TERMINAL_SERVICE_URL` is the **gateway** URL in every environment (`http://localhost:8000` locally).
  - **Change:** never connect straight to `:8005`, not even in dev, because that skips auth.
- **Auth (Change):**
  - The gateway authenticates the upgrade (§2.1) and injects `x-user-id`.
  - The terminal service reads `socket.handshake.headers["x-user-id"]` and refuses the connection if it is missing.
  - It **ignores any `userId` in payloads**. A `userId` sent by the client can't be trusted.

| Direction | Event | Payload | Behaviour |
|---|---|---|---|
| client → server | `terminal:init` | `{ projectId, cols?: 80, rows?: 30, resumeToken?, received? }` | **One init at a time per socket (Change):** while one is starting, a repeat for the same project is ignored, and one for another project runs after it, so two shells can never start for one socket. **Resume (Change):** if `resumeToken` names a live shell of the **same user and project** (from `x-user-id`, never the payload), that shell is reattached instead: `pty.resize(cols, rows)`, the output after `received` is replayed as `terminal:data` (see Reattach), and `terminal:ready { resumed: true }` follows. This skips the rate limit and the terminal limit (nothing starts). Any other token (unknown, expired, used, another user's or another project's) starts a fresh shell, after the grey line "The previous shell has closed. Starting a new one."; another user's shell is not touched. If the shell exited while the client was away, the client gets the rest of its output, the yellow exit line and `terminal:exit { reason: "exited" }`. **Fresh start:** kill any existing pty for this socket. **Change:** check ownership with the project service's `GET /:id/access` (`x-user-id`); `404` → red "Project not found". Fetch the tree from the file service with `x-user-id` (an empty tree is an owned project with no files: the workspace is empty). Sync it to `<WORKSPACE_ROOT>/<userId>/<projectId>` (**Change:** per user, so two users never share a folder; the sync rules are under `terminal:sync`). Re-check the per-user limit, then spawn the shell. Reply `terminal:ready`. |
| server → client | `terminal:ready` | `{ cols, rows, resumeToken, resumed, offset }` | **Change:** `resumeToken` is 128 random bits (32 hex), bound on the server to this user and project; a new one is issued on every attach, so each is single use. `resumed: true` when an existing shell was reattached. `offset` is how much output the shell has sent so far (0 for a new shell, which also discards the server's notes before it). The client keeps the token in memory for its next `terminal:init`, sets its `received` count to `offset` (so it stays exact even when a replay skipped output older than the buffer), calls `fit()`, emits `terminal:resize`, and focuses the terminal unless the user is typing somewhere else (the chat box or the editor). Only now does the status dot turn green. |
| server → client | `terminal:data` | `string` (raw pty output, may contain ANSI codes) | `terminal.write(data)`. The client adds up `data.length` (UTF-16 code units) per shell: that is `received`. |
| client → server | `terminal:write` | `string` (keystrokes) | `pty.write(String(data))` |
| client → server | `terminal:sync` | none, or `{ fileIds }` | Re-sync this socket's shell, using the `projectId` and user stored at init (never values from the client). **Change:** `{ fileIds }` (at most 200 ObjectIds; invalid ones are dropped, more than 200 is a full sync) syncs only those files and folders: each is fetched with `GET /:id` (`x-user-id`), and one of another project is ignored. A content change, a deleted file, and a new file or folder whose parent is known are applied directly; a rename, a move, a deleted folder or an unknown parent falls back to the full sync. Without a payload: the full sync. One sync at a time per shell; requests during a sync fold into one more pass (the union of the ids; full if any request was full). Syncs and edit scans of one workspace are queued across sockets (two tabs on one project), so two never touch the same folder at once. Reply `terminal:synced`. **Full sync:** write every file whose content differs from the disk (unchanged files are not touched, so a running dev server doesn't restart); delete files the previous sync wrote that are gone from the editor, then the folders that are gone, deepest first and **only when empty**, so a folder the shell put files in stays (**Change:** before, a moved or deleted folder stayed behind empty). Files and folders only the shell made (`package-lock.json`, `node_modules`) are kept. **Two-way (Change):** the manifest (`<WORKSPACE_ROOT>/.manifests/<userId>/<projectId>.json`) stores each synced file's content hash and `updatedAt`. If the disk copy no longer matches the hash (the shell edited it, e.g. `npm install <pkg>` rewrote `package.json`) and the editor's copy still does, the disk copy is saved to the file service (`POST /update/:id` with `x-user-id` and `baseUpdatedAt` = the recorded `updatedAt`; a `409` whose `current` content is unchanged is retried once on `current.updatedAt`) and announced with `terminal:files-changed`, instead of being overwritten. If both changed (or the save gets a real `409`), **the editor wins**: the sync writes the editor's version and logs it. Only UTF-8 text without NUL bytes, up to 1 MB, goes back; a tracked file the shell made binary or bigger is left alone until the editor's copy changes, then replaced. New files made in the shell are never imported, a file deleted in the shell is written back by the next sync, symlinks are never followed (one at a synced path is replaced) and nothing is written outside the workspace. The IDE sends `terminal:sync` 400 ms after any file change (AI run, save, create, rename, move, delete), with the ids of the changed files when it knows them. **Change:** syncing only when the terminal starts would miss every later change. |
| server → client | `terminal:synced` | `{ success }` | Nothing to show; the files on disk are up to date. After a failure the next request is a full sync. |
| server → client | `terminal:files-changed` | `{ fileIds }` | **Change:** shell edits of these files were saved to the file service (by a sync, or by the scan every 3 s while a shell is attached, which reads only files whose mtime or size moved and that have been quiet for 1 s, so a half-written file isn't sent). Sent to every attached client of that workspace. The IDE reloads them (`onFilesChanged(fileIds)` on `Terminal.jsx`); an editor tab still based on the old `updatedAt` gets `409 FILE_CHANGED` on its next save (§5). |
| server → client | `terminal:exit` | `{ exitCode, reason }` | **Change:** the shell is gone. `reason: "exited"` when it exited by itself (e.g. the user typed `exit`; `exitCode` is the shell's code), `"idle"` when the idle timeout closed it (`exitCode: null`), `"moved"` when the same shell was resumed on another connection (`exitCode: null`). Sent together with the yellow text line. Not sent when the server replaces the shell on a re-init or when the socket disconnects. The client shows that the session ended and offers a restart; it never resumes after this. |
| client → server | `terminal:resize` | `{ cols, rows }` | Ignored unless finite; `cols` clamped to 20–500 (default 80), `rows` to 5–200 (default 30); then `pty.resize` |
| built-in | `disconnect` | — | **Change:** the client disconnecting on purpose (reason `client namespace disconnect`: Restart, leaving the project, after `terminal:exit`) kills the pty at once. Any other reason (network drop, ping timeout, page reload, gateway restart) **detaches** it: the shell keeps running for `TERMINAL_REATTACH_MS` (60 s) and its output is buffered; if no `terminal:init` resumes it in time, it is killed. `TERMINAL_REATTACH_MS=0` restores the old kill-on-disconnect. |

- Errors are written into the terminal as red text: `\r\n\x1b[31m<message>\x1b[0m\r\n`.
- When the shell exits by itself, the server writes in yellow: `\r\n\x1b[33mShell exited with code <n>\x1b[0m\r\n`, then emits `terminal:exit`.
- The client emits `terminal:init` inside its `connect` handler. **Change:** it sends the last `resumeToken` and its `received` count, so a reconnect resumes the same shell; without a valid token it starts a fresh one.
- **Reattach (Change):** every shell keeps its last ~200 000 characters of output (oldest whole chunks dropped first). A resume replays what follows `received` (everything kept if `received` is older than the buffer; without `received`, what was printed since the disconnect). A valid token also takes over a shell still attached to an older socket (the server can take up to ~45 s to notice a dead connection); that socket gets `terminal:exit { reason: "moved" }`. After a resume the server runs a full sync, since editor changes made while the client was away were not synced. A page that unloads stores its token in `sessionStorage` (`codenexus:terminal-resume:<projectId>`); the next page load reads and deletes it, so a reload resumes the shell (and replays the buffer) while a duplicated tab doesn't share it.
- **Lazy start (Change):** `Terminal.jsx` opens no socket until the terminal is first actually visible (the IDE keeps it mounted but hidden: `display: none` on desktop, `visibility: hidden` on mobile; checked with `checkVisibility({ visibilityProperty: true })`, size and computed visibility, on resize and every 300 ms until seen), then keeps it while hidden.
- **Limits (Change, P1):** one pty per socket, at most 2 per user (detached shells and inits still starting count too, and the limit is checked again just before the spawn; when a new shell would go over it, the user's oldest detached shell is closed to make room), and a 30-minute idle timeout. Both typing and shell output count as activity, so a running `npm run dev` that keeps printing isn't closed.
- **Init rate limit (Change):** at most `RATE_LIMIT_TERMINAL_INIT` (10) `terminal:init`s per user per minute that actually start (repeats dropped by the init lock and successful resumes don't count). Over it, the terminal gets the red line "Too many terminal starts. Wait N s, then reopen the terminal." and no shell starts. The count is kept in memory, not Redis: the terminal service deliberately has no Redis access (a user's shell can read the service's environment, and Redis holds every session), and its shells live in that one process anyway.
- **No internal key:** the terminal never gets `INTERNAL_API_KEY`. It calls only the file service's user routes (`GET /tree/:projectId`, `GET /:id`, `POST /update/:id`) and the project service's `GET /:id/access`, directly, with the session's `x-user-id`. Until the Phase 12 sandbox, a shell can still reach those services itself, and every shell runs as the same OS user (it can write other users' workspaces and manifests, so a manifest is validated on read, and an edit planted in another user's workspace could be saved to that user's file); keep the terminal local or private.
- **Workspace cleanup (Change):** at startup and every hour, a workspace that no shell uses (open, detached or starting) and that wasn't synced or used for `WORKSPACE_TTL_HOURS` (default 24) is deleted with its manifest; the next `terminal:init` rebuilds it from the database. "Used" is the newest of the folder's and the manifest's mtime; the manifest is rewritten by every sync (and by an edit scan that saw a change) and touched when a shell ends. Legacy flat `WORKSPACE_ROOT/<projectId>` folders (and `.manifests/<projectId>.json`) are removed by the same rule, and so are manifests whose folder is gone. An old manifest (a plain array of paths) is still read: it has no hashes, so its first sync lets the editor win once and writes the new format. See [database-design.md §4](database-design.md#4-terminal-workspace-disk).
- **Shutdown:** on SIGTERM the service kills every shell (detached ones too), closes Socket.IO (clients reconnect and start a fresh session) and exits.

---

## 8. Payment service (`services/payment`, port 8006)

### 8.1 Plans (canonical)

| key | Name | Price | `amount` (paise) | Credits | Notes |
|---|---|---|---|---|---|
| `free` | Free | ₹0 | — | 100 | Given at signup; can't be bought |
| `pro` | Pro | ₹299 | 29 900 | 500 | Marked "Most popular" |
| `team` | Team | ₹799 | 79 900 | 2 000 | A bigger pack; no team features |

Credits are **one-time packs**: they never expire and never reset. See [PRD.md §6](PRD.md#6-plans-and-credits).

### 8.2 `POST /api/payment/create` (protected)

Request: `{ "plan": "pro" }`

1. Look the plan up in `PLANS[plan]`. An unknown or `free` plan → `400 { message: "Plan is not found", code: "INVALID_PLAN" }`.
2. Call `razorpay.orders.create({ amount, currency: "INR", receipt: "receipt_<Date.now()>", notes: { userId, plan } })`.
3. Create a `Payment` with `{ userId, plan, amount, credits, currency: "INR", razorpayOrderId: order.id, status: "created" }`.

Response
```json
201 {
  "order": { "id": "order_Nk…", "amount": 29900, "currency": "INR" },
  "plan":  { "name": "pro", "credits": 500 },
  "keyId": "rzp_test_…"
}
```
Errors: a Razorpay failure → `502 { code: "UPSTREAM_ERROR" }`.

### 8.3 `POST /api/payment/verify` (protected)

Request: the Razorpay Checkout handler's `response`, passed on unchanged:
```json
{ "razorpay_order_id": "order_…", "razorpay_payment_id": "pay_…", "razorpay_signature": "…" }
```

1. Any field missing → `400`.
2. `Payment.findOne({ razorpayOrderId, userId })`. If not found → `404`.
   - **Change:** the lookup also filters by `userId`.
   - **Change:** credits go to `payment.userId`, never to whoever made the call.
3. Compute `expected = HMAC_SHA256(RAZORPAY_KEY_SECRET, "<order_id>|<payment_id>")` as hex.
   - Compare it with `crypto.timingSafeEqual` (**Change**; length-check first).
   - Mismatch → set `status: "failed"` (only if it was `created`) → `400 { message: "Invalid payment signature", code: "INVALID_SIGNATURE" }`.
4. **Atomic transition (Change):**
   - `findOneAndUpdate({ _id, status: { $in: ["created","failed"] } }, { $set: { status: "paid", razorpayPaymentId } })`.
   - If it is already `paid` with `creditsAppliedAt` set → `409 { code: "PAYMENT_ALREADY_VERIFIED" }`.
   - If it is `paid` but `creditsAppliedAt` is still null → go straight to step 5. Calling verify again is a safe retry.
5. Call the auth service `/internal/credits/add { userId: payment.userId, credits: payment.credits, reason: "payment", referenceId: payment._id }`. The call is idempotent.
   - On success: set `creditsAppliedAt = now` and return `200 { message: "Payment verified", credits }`.
   - On failure: return `502 { message: "Payment received. Credits will be added shortly.", code: "CREDITS_PENDING" }`. The payment stays `paid` with `creditsAppliedAt: null`.
   - **Change:** the payment service's reconcile job retries the grant within about a minute ([database-design §2.5](database-design.md#25-payment-payment-db--payments)). The Plan page says so and polls `/api/me` every 10 s for up to 2 minutes. Calling verify again is also safe.

On the frontend: the Plan page loads `https://checkout.razorpay.com/v1/checkout.js` on demand (`utils/loadRazorpay.js`; **Change:** not in `index.html`, where every page would download it). It waits for the script **before** creating the order, then:
```js
new window.Razorpay({
  key: data.keyId,
  amount: data.order.amount,
  currency: data.order.currency ?? "INR",
  name: "CodeNexus",
  description: `${plan.name} plan`,
  order_id: data.order.id,
  handler: async (r) => { await verifyPayment(r); await refreshMe(); },
  theme: { color: "#4f46e5" },
}).open();
```

### 8.4 `POST /api/payment/webhook` (P2, optional)

- No `protect`, and the gateway sends no `x-user-id`. It needs the raw body (`express.raw`) to check `X-Razorpay-Signature` against `RAZORPAY_WEBHOOK_SECRET`.
- On `payment.captured` it runs the same steps 4–5 for the order. Doing so recovers payments whose browser closed before `/verify` ran.
- Without the webhook, the reconcile job covers that case: every minute it asks Razorpay about `created` or `failed` orders that are 2 minutes to 48 hours old, and credits the ones that are paid.

---

## 9. Frontend API client map

| File | Function | Calls |
|---|---|---|
| `src/utils/axios.js` | axios instance | `baseURL: import.meta.env.VITE_SERVER_URL`, `withCredentials: true` |
| `src/features/login.js` | `login(token)` | `POST /api/auth/login` |
| `src/features/me.js` | `getMe()` | `GET /api/me` |
| `src/features/logout.js` | `logout()` | `GET /api/auth/logout` |
| `src/features/project.js` | `createProject`, `getAllProjects`, `getStarredProjects`, `getProject`, `toggleStar`, `deleteProject` | §4 |
| `src/features/file.js` | `createRootFolder`, `createFolder`, `createFile`, `updateFile`, `deleteFile`, `getFile`, `getTree` | §5 |
| `src/features/payment.js` | `createPayment(planKey)`, `verifyPayment(payload)` | §8 |
| `src/components/AIChat.jsx` | `handleChat()` with `fetch` and `ReadableStream` (not axios, not `EventSource`, because it is a POST) | §6.1 |
| `src/components/Terminal.jsx` | socket.io client and `@xterm/xterm` + `@xterm/addon-fit` | §7.2 |

---

## 10. Environment variables (canonical)

Each service keeps an `.env` (never committed) and an `.env.example` (committed). The AWS column shows ECS task-definition values.

| Service | Variable | Local value | AWS value |
|---|---|---|---|
| gateway | `PORT` | `8000` | `8000` |
| | `NODE_ENV` | `development` | `production` |
| | `FRONTEND_URL` | `http://localhost:5173` | frontend CloudFront URL |
| | `REDIS_URL` | `redis://localhost:6379` | `redis://<elasticache-primary-endpoint>:6379` (the gateway task needs it too) |
| | `AUTH_SERVICE` · `PROJECT_SERVICE` · `FILE_SERVICE` · `AI_SERVICE` · `TERMINAL_SERVICE` · `PAYMENT_SERVICE` | `http://localhost:8001` … `:8006` | `http://auth:8001` · `http://project:8002` · `http://file:8003` · `http://ai:8004` · `http://terminal:8005` · `http://payment:8006` |
| | `UPSTREAM_TIMEOUT_MS` | optional; default `30000`: a proxied request whose service stays silent this long gets `504 UPSTREAM_TIMEOUT` (never `/api/ai`) | same |
| | `RATE_LIMIT_LOGIN` · `RATE_LIMIT_AI_CHAT` · `RATE_LIMIT_PROJECT_CREATE` | optional, per minute; defaults `10` (per IP) · `6` (per user) · `20` (per user) (§2.1) | same |
| auth | `PORT` | `8001` | `8001` |
| | `NODE_ENV` | `development` | `production` (switches the cookie options) |
| | `MONGODB_URI` | `mongodb://localhost:27017/auth?directConnection=true` (the local Mongo is a single-node replica set; credit changes use transactions) | Atlas URI `…/auth` |
| | `REDIS_URL` | as gateway | as gateway |
| | `FIREBASE_SERVICE_ACCOUNT` | base64 of the service-account JSON (**Change:** never a committed `serviceAccountKey.json`) | from Secrets Manager |
| | `INTERNAL_API_KEY` | random 32+ bytes | from Secrets Manager |
| | `COOKIE_SAMESITE` | unset: `strict` in development, `lax` in production | unset. Set `none` only if the frontend and API are on different sites; that forces `secure`. |
| | `FIREBASE_AUTH_EMULATOR_HOST` · `FIREBASE_PROJECT_ID` | optional, for the Firebase Auth emulator | never; refused when `NODE_ENV=production` |
| project | `PORT`, `MONGODB_URI` (`…/project`), `REDIS_URL` | `8002` | |
| | `FILE_SERVICE_URL` | `http://localhost:8003` | `http://file:8003` (P1: the root folder on create, and the delete cascade) |
| | `INTERNAL_API_KEY` | same as auth (checks the file service's `/internal/projects/:id/touch`) | same |
| file | `PORT`, `MONGODB_URI` (`…/file`) | `8003` | |
| | `PROJECT_SERVICE_URL` | `http://localhost:8002` (code default) | `http://project:8002` (ownership check for `create-root-folder` and the missing-root self-heal, and the project touch) |
| | `INTERNAL_API_KEY` | same as auth (sent with the project touch; unset: the touch is skipped) | same |
| | `FILE_PURGE_DAYS` | optional; default `30`, at least `1`: soft-deleted nodes are removed this many days after `deletedAt` (TTL index). **Not enabled yet** (`lib/purge.js` isn't called at startup). | same |
| ai | `PORT` | `8004` | |
| | `FILE_SERVICE_URL` · `AUTH_SERVICE_URL` · `PROJECT_SERVICE_URL` | `http://localhost:8003` · `:8001` · `:8002` | `http://file:8003` · `http://auth:8001` · `http://project:8002` |
| | `LLM_PROVIDER` | ordered, comma-separated provider list; default `omniroute,groq`. `mock` (alone) is a scripted model with no API key (development only). | `omniroute,groq` |
| | `OMNIROUTE_BASE_URL` | the OmniRoute `/v1` URL; no default. Unset: OmniRoute is skipped with a startup warning. | same |
| | `OMNIROUTE_API_KEY` | secret | secret |
| | `OMNIROUTE_MODELS` | comma-separated, tried in order before any Groq model | same |
| | `GROQ_API_KEY` | secret | secret |
| | `GROQ_MODELS` | comma-separated, tried in order after OmniRoute; code default `openai/gpt-oss-120b` (`.env.example` and compose add `qwen/qwen3.8-27b`) | same |
| | `GROQ_BASE_URL` | optional; default `https://api.groq.com/openai/v1` | same |
| | `LLM_TIMEOUT_MS` | optional; default `120000`: how long to wait for a model's response headers | same |
| | `LLM_FIRST_CHUNK_MS` | optional; default `30000`: the first streamed chunk must arrive within this time | same |
| | `LLM_IDLE_CHUNK_MS` | optional; default `60000`: the longest allowed pause between chunks. A timeout or stall skips the rest of that provider. | same |
| | `AI_CREDIT_COST` · `AI_RECURSION_LIMIT` · `AI_MAX_MESSAGES` | `10` · `80` · `24` (messages kept in the model context during a run) | same |
| | `AI_MAX_CONTEXT_CHARS` | `120000`: characters of message text plus tool-call arguments sent to the model per step; the oldest whole steps are dropped first (§6.2) | same |
| | `INTERNAL_API_KEY` | same as auth | same |
| terminal | `PORT` | `8005` | |
| | `FRONTEND_URL` | `http://localhost:5173` | frontend CloudFront URL (Socket.IO CORS) |
| | `FILE_SERVICE_URL` | `http://localhost:8003` | `http://file:8003` |
| | `PROJECT_SERVICE_URL` | `http://localhost:8002` (code default) | `http://project:8002` (ownership check at `terminal:init`) |
| | `WORKSPACE_ROOT` | `<os.tmpdir()>/codenexus` (default); workspaces are `<WORKSPACE_ROOT>/<userId>/<projectId>` | `/tmp/codenexus` |
| | `MAX_TERMINALS_PER_USER` · `TERMINAL_IDLE_MINUTES` · `TERMINAL_SHELL` | `2` · `30` · `bash` (falls back to `sh`; `powershell.exe` on Windows) | same |
| | `RATE_LIMIT_TERMINAL_INIT` | optional; default `10` `terminal:init`s per user per minute (in memory) | same |
| | `WORKSPACE_TTL_HOURS` | optional; default `24`: an unused workspace is deleted after this many hours (checked hourly) | same |
| | `TERMINAL_REATTACH_MS` | optional; default `60000` (at most 30 min): how long a shell outlives a dropped connection, waiting to be resumed; `0` kills it on disconnect | same |
| all services | `HOST` | unset: `127.0.0.1` in development, `0.0.0.0` in production | `0.0.0.0` (the compose `full` profile sets it) |
| payment | `PORT`, `MONGODB_URI` (`…/payment`) | `8006` | |
| | `RAZORPAY_KEY_ID` · `RAZORPAY_KEY_SECRET` | test keys | test keys, live keys later |
| | `AUTH_SERVICE_URL` | `http://localhost:8001` | `http://auth:8001` |
| | `INTERNAL_API_KEY` | same as auth | same |
| | `RAZORPAY_WEBHOOK_SECRET` | — | P2 |
| frontend | `VITE_SERVER_URL` | `http://localhost:8000` | `""` (same origin) or the backend CloudFront URL |
| | `VITE_TERMINAL_SERVICE_URL` | `http://localhost:8000` | same as `VITE_SERVER_URL` (or `window.location.origin`) |
| | `VITE_FIREBASE_API_KEY` · `_AUTH_DOMAIN` · `_PROJECT_ID` · `_STORAGE_BUCKET` · `_MESSAGING_SENDER_ID` · `_APP_ID` | Firebase web config | same |
| | `VITE_FIREBASE_AUTH_EMULATOR_URL` | optional, dev only (e.g. `http://127.0.0.1:9099`) | — |

Compose gives `INTERNAL_API_KEY` to auth, project, file, ai and payment, never to the terminal. Every backend service there has `init: true`, `stop_grace_period: 10s` and a healthcheck on its own `GET /health` (through `node -e "fetch(…)"`, since the images have no curl), and the gateway starts only once all six services are healthy.

`docker compose --profile full` reads its secrets from a gitignored root `.env` (see the root `.env.example`): `INTERNAL_API_KEY`, `FIREBASE_SERVICE_ACCOUNT`, `LLM_PROVIDER` with the `OMNIROUTE_*` and `GROQ_*` settings, the Razorpay keys, optional Atlas URIs, `GATEWAY_PORT` and `CODENEXUS_NODE_ENV`. Service URLs are fixed to the compose service names.

**Change:** the AI and terminal services get no `MONGODB_URI`, because neither has a model.

---

## 11. Error codes

| `code` | HTTP | Meaning |
|---|---|---|
| `INSUFFICIENT_CREDITS` | 402 | Balance is below the cost of the AI request |
| `INVALID_NAME` | 400 | The file or folder name failed the name check |
| `INVALID_PARENT` | 400 | `parentId` is deleted, not a folder, or in another project. (A `null` or missing `parentId` means the root, which is created if it is missing.) |
| `DUPLICATE_NAME` | 409 | A sibling already has this name |
| `FILE_CHANGED` | 409 | The save's `baseUpdatedAt` is stale: the file changed since the editor loaded it. The body carries `current`, the file as it is now (§5). |
| `DUPLICATE` | 409 | Any other unique-index conflict (MongoDB error 11000) |
| `INVALID_PLAN` | 400 | Unknown plan key |
| `INVALID_SIGNATURE` | 400 | The Razorpay signature doesn't match |
| `PAYMENT_ALREADY_VERIFIED` | 409 | The payment is already paid and credited |
| `CREDITS_PENDING` | 502 | Paid, but adding the credits failed. The reconcile job adds them within about a minute; verify is also safe to retry |
| `AI_STEP_LIMIT` | SSE `error` | The agent hit `recursionLimit` |
| `AI_FAILED` | SSE `error` | Any other failure during the run (the LLM or a service) |
| `AI_BUSY` | SSE `error` | Every model that answered was rate-limited (429); try again in a minute |
| `AI_EMPTY` | SSE `error` | The run ended without any text and without changing a file (for example, the model kept sending unreadable tool calls). Credits are refunded. |
| `AI_NOT_CONFIGURED` | 503 | No usable LLM model chain (no provider with URL, key and models, or a bad `LLM_PROVIDER`; see §6.1); returned before any credits are deducted |
| `PAYMENTS_NOT_CONFIGURED` | 503 | The payment service has no Razorpay keys |
| `UPSTREAM_ERROR` | 502 | A dependent service or provider failed |
| `UPSTREAM_TIMEOUT` | 504 | The gateway got no answer from a service within `UPSTREAM_TIMEOUT_MS` (default 30 s; §2.1) |
| `RATE_LIMITED` | 429 | Too many requests of one kind in a minute (login per IP, AI chat and project create per user; §2.1). The `Retry-After` header gives the seconds to wait. |
