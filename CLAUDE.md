# CLAUDE.md

Guidance for Claude Code when working in this repository.

## Project

**CodeNexus** is a browser code editor with an AI coding agent, similar to Cursor or Bolt. It is a MERN microservices app.

**Status (2026-12-31):** Phases 0–10 are implemented: all seven backend services, the React frontend and the Docker images. An improvement pass (bug fixes, streaming chat, IDE and terminal UX, first-load size, reliability) is done too; system-design §12 #38–48 lists what it changed. Phase 11 (AWS) and Phase 12 (sandbox) remain. Real credentials are in the local `.env` files and tested end to end in the browser: Firebase login with Atlas, the OmniRoute → Groq model chain, and a Razorpay test checkout. The per-phase progress table is in `docs/implementation-plan.md`.

## Read first

| Doc | Owns |
|---|---|
| `README.md` | Public front page: how to clone, set up, run and troubleshoot |
| `docs/PRD.md` | Features, requirement IDs (AUTH-1, AI-8…), plans and credits rules, scope |
| `docs/system-design.md` | Architecture, flows, AI graph, security model, AWS topology, **§12 design decisions**, open decisions |
| `docs/api-design.md` | **Source of truth** for routes, request and response shapes, SSE events, Socket.IO events, internal calls and env vars |
| `docs/database-design.md` | **Source of truth** for Mongo schemas, indexes and Redis keys |
| `docs/implementation-plan.md` | Phases 0–12 with checklists and a runnable **Check** for each phase |

If code and the API or DB doc disagree, fix one of them in the same change. Don't let them drift. The same goes for `README.md` when a setup command, port, env var or key requirement changes.

## Architecture (quick reference)

| Component | Port | Path | Notes |
|---|---|---|---|
| frontend | 5173 | `frontend/` | React + Vite + Tailwind v4, Redux Toolkit, Monaco, xterm.js |
| gateway | 8000 | `backend/gateway/` | The only public entry point. `protect` (cookie → Redis) and `x-user-id` injection. WebSocket upgrade for `/socket.io/`. |
| auth | 8001 | `backend/services/auth/` | Firebase `verifyIdToken`, sessions, **only writer of credits** |
| project | 8002 | `backend/services/project/` | Project CRUD and star, Redis list cache |
| file | 8003 | `backend/services/file/` | File and folder tree (adjacency list, soft delete) |
| ai | 8004 | `backend/services/ai/` | LangGraph agent (one agent node plus ToolNode), 7 file tools, streamed SSE. LLM: OmniRoute models, then Groq, falling back per step. |
| terminal | 8005 | `backend/services/terminal/` | Socket.IO + node-pty. Syncs the project to `WORKSPACE_ROOT/<userId>/<projectId>`. |
| payment | 8006 | `backend/services/payment/` | Razorpay orders and verify |
| redis | 6379 | docker compose | Sessions and caches |
| MongoDB | — | Atlas | One DB per service: `auth`, `project`, `file`, `payment` |

Shared code lives in `backend/shared/` (`redis.js`, `db.js`, `internal.js`, `http.js`, `shutdown.js`, `rateLimit.js`). Dockerfiles build from the `backend/` context.

## Commands

```bash
docker compose up -d                          # Redis + MongoDB (local stand-in for Atlas), bound to 127.0.0.1
cd backend && npm run install:all             # shared deps + every service's own deps
for d in backend/gateway backend/services/* frontend; do cp -n "$d/.env.example" "$d/.env"; done   # first setup only (bash, from the repo root)
cd backend && npm run dev                     # all 7 services (node --watch) via concurrently
cd backend && npm run dev:<gateway|auth|project|file|ai|terminal|payment>   # one service
cd frontend && npm install && npm run dev     # :5173
cd frontend && npm run build                  # production build into frontend/dist
docker compose --profile full up -d --build   # all services in containers; secrets from the root .env. Not alongside npm run dev: both use :8000
docker compose down                           # stop the containers, keep the data (-v deletes it)
cd backend && docker build --platform linux/amd64 -t <name> -f services/<svc>/Dockerfile .   # gateway: -f gateway/Dockerfile
```

Each service reads its own `.env` (copy from `.env.example`). `INTERNAL_API_KEY` must be the same in auth, project, file, ai and payment. The databases a service uses come from its `MONGODB_URI`: when that points to Atlas, the local Mongo container is unused and dev changes go to the real data.

Running **without credentials**:
- AI: `LLM_PROVIDER=mock` in `services/ai/.env` gives a scripted model (development only). The default, `omniroute,groq`, needs `OMNIROUTE_BASE_URL`, `OMNIROUTE_API_KEY` and `OMNIROUTE_MODELS`, and/or `GROQ_API_KEY`; a provider missing any of them is skipped, and with none left chat returns `503 AI_NOT_CONFIGURED`.
- Login: set `FIREBASE_AUTH_EMULATOR_HOST` and `FIREBASE_PROJECT_ID` in `services/auth/.env`, and `VITE_FIREBASE_AUTH_EMULATOR_URL` in `frontend/.env`. The frontend also needs non-empty `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN` and `VITE_FIREBASE_PROJECT_ID` (any placeholder), or sign-in stays off. Development only; auth refuses the emulator when `NODE_ENV=production`.
- Payments return `503 PAYMENTS_NOT_CONFIGURED` until the Razorpay keys are set.

## Conventions

- **ESM everywhere:** `"type": "module"`, and `import … from "./x.js"` with the `.js` extension.
- **Identity:**
  - Services get the user **only** from the `x-user-id` header that the gateway sets.
  - Never trust a `userId` from a request body, a query string or a Socket.IO payload.
  - The gateway strips any `x-user-id` and `x-internal-key` the client sends.
- **Ownership:**
  - Every query on user data filters by `owner` / `userId`.
  - A resource the caller doesn't own, or an invalid ObjectId, returns **404**, never 403 and never a 500 CastError.
- **Responses:**
  - Success returns the resource itself (a document or an array) or `{ message }`.
  - Errors are `{ message, code? }`. Codes are in api-design §11.
  - Lists return `[]`, never `null`.
- **Internal routes:**
  - Privileged routes live under `/internal/*` and need `x-internal-key` (middleware `requireInternalKey`). `INTERNAL_API_KEY` is checked by auth and project, and sent by ai, payment and file (project `touch`). Never give it to the terminal.
  - The gateway answers 404 for any `/internal` path.
  - Service-to-service calls go straight to the service URL env vars, never through the gateway.
- **Credits:**
  - Change them only through auth's `/internal/credits/{deduct,add}`, using atomic `$inc` in one MongoDB transaction with the ledger row (so Mongo must be a replica set; local URIs need `?directConnection=true`).
  - Adds are idempotent on `referenceId`.
  - After a change, refresh every session in `userSessions:<userId>` with get, merge, then `SET … KEEPTTL`.
- **Redis:** values are JSON strings, so always `JSON.parse` on read. Key names are exactly those in database-design §3.
- **Cookies:** use camelCase `httpOnly`, `secure`, `sameSite`, and pass the same options to `clearCookie`.
- **SSE (AI chat):**
  - The client uses `fetch` POST with `credentials: "include"`, not `EventSource`.
  - The server writes `event: <type>\ndata: <json>\n\n`, plus a `: ping` heartbeat every 15 s.
  - The event names are fixed: `start`, `tool_start`, `folder_created`, `file_created`, `file_updated`, `file_deleted`, `message`, `done`, `error`.
- **Socket.IO (terminal):**
  - `terminal:init {projectId, cols, rows, resumeToken?, received?}`, `terminal:ready {resumeToken, resumed, offset}`, `terminal:data`, `terminal:write`, `terminal:resize`, `terminal:sync {fileIds?}` / `terminal:synced` (re-sync after file changes; no ids = the whole project), `terminal:files-changed {fileIds}` (shell edits saved back), `terminal:exit {exitCode, reason: "exited" | "idle" | "moved"}` (the shell is gone, or another window took it over).
  - A dropped connection keeps the shell for `TERMINAL_REATTACH_MS` (60 s); the resume token is bound to the user and project. Only tracked text files flow back from the shell, with `baseUpdatedAt`; the editor wins when both changed.
  - The client always connects **through the gateway** with `transports: ["websocket"]`.
- **AI tools:**
  - They are closures over `{ projectId, userId }` and return JSON strings.
  - They **return** `{ success: false, error }` instead of throwing.
  - The LLM is configured in exactly one file, `services/ai/utils/llm.js`.
- **Env vars:**
  - Names come from api-design §10.
  - Every service has a committed `.env.example`. Real `.env` files are never committed.
- **Frontend bundle:** pages are lazy through `src/routes.js` (React.lazy and prefetch share one loader). Firebase is imported on demand by `utils/firebase.js`; never import `firebase/*` elsewhere. Outside the IDE, animate with `m.*` (the app is wrapped in `LazyMotion`), not `motion.*`. Keep the main entry small: check `npx vite build` sizes when adding a library.
- **Frontend API calls:** use the axios instance in `src/utils/axios.js` (`withCredentials: true`). SSE is the only exception.
- **Dependencies:** shared ones (express, mongoose, ioredis, axios, dotenv…) live only in `backend/package.json`. Never add mongoose to a single service: a second copy breaks the models.
- **Shutdown:** every service's `index.js` calls `gracefulShutdown()` (`shared/shutdown.js`): drain up to 8 s, exit by 9.5 s. Compose sets `init: true`. Put new timers and sockets in its hooks.
- **Rate limits:** in the gateway (`middleware/rateLimit.js`, Redis, fail open), keyed by the session's user id or the client IP, answering 429 `RATE_LIMITED`. The terminal limits `terminal:init` in memory.
- **Binding:** services call `listenHost()` (`shared/http.js`): `127.0.0.1` in development, `0.0.0.0` in production, `HOST` overrides. Containers set `HOST=0.0.0.0`.
- **IDE panels** (`pages/ProjectPage.jsx`): hide panels with CSS, never unmount them. Unmounting the chat aborts a paid AI request, and unmounting the terminal kills the shell.

## Gotchas (known pitfalls; don't introduce them)

- Never expose credit endpoints under `/api/auth/user/*`. Keep them internal.
- Never trust a `userId` from the client in the terminal, or pass `{...process.env}` to the shell. Authenticate the upgrade at the gateway, and give the pty an allowlisted env.
- Chat must stop when the credit deduction fails. Return 402 `INSUFFICIENT_CREDITS` before streaming.
- Don't rebuild the session from `select("credits")`: that wipes name, email and avatar. Merge into the session instead.
- Payment verify must credit `payment.userId`, not the caller, with an atomic status change. Use `findOneAndUpdate` from `created` and set `creditsAppliedAt`.
- Mount the payment router with `app.use`, not `app.get`. `Payment.credits` is required.
- Write `sameSite` in camelCase. Express ignores a lowercase `samesite`.
- `fetch` needs `credentials: "include"`, not `true`.
- The SSE parser must `split("\n")` each event.
- `/tree/:projectId` returns a **raw array**, so the terminal must not read `data.tree`.
- Trimming history with `slice(-12)` can orphan `tool_calls`. Cut only at safe boundaries.
- CloudFront for the backend needs CachingDisabled and AllViewer.
- SPA fallback: with two distributions, map **403** and 404 to `/index.html` on the frontend distribution. With a single distribution, use a CloudFront Function instead. Custom error responses apply distribution-wide and would turn API 404s into `index.html`.
- The gateway's ECS task needs `REDIS_URL` too.
- React preview (`npm run dev` on `localhost:5174`) works **only locally**.
- Found while building:
  - express-http-proxy behind Node's default keep-alive agent made every second proxied request a bare 400. The gateway uses `agent: false`.
  - The gateway also drops `Expect: 100-continue`, which broke proxied uploads.
  - Keep the preview iframe sandboxed **without** `allow-same-origin`. Storage works through the injected in-memory shim.
  - Docker images use `CMD ["node", "index.js"]`, not `npm start`, so SIGTERM reaches Node.
  - `@langchain/openai` 1.9 switches some model names to the Responses API on its own. OmniRoute and Groq are used through chat completions only, so every `ChatOpenAI` sets `useResponsesApi: false`.
  - Groq validates tool arguments against the JSON schema on its side and rejects the whole response (400 `tool_use_failed`). A field a model may send as `null`, like `create_file`'s `parentId`, must be `.nullable()`.

The full list is in `docs/system-design.md` §12.

## Working agreements

- Build one phase at a time. Run that phase's **Check** before starting the next.
- Keep the existing names, ports, routes and UI unless a §12 decision says otherwise.
- Never commit `.env`, `serviceAccount*.json` or keys. Docker images use `.dockerignore`.
- Don't deploy the terminal publicly until the Phase 12 sandbox exists. From the shell, a user can call internal services (`file:8003`…) directly and forge `x-user-id`; the env allowlist doesn't stop that.
- Before adding a dependency, check that it isn't already in `backend/package.json`.

## Open decisions (ask the user; don't assume)

- **D1 (decided):** LLM provider and model. OmniRoute first (`OMNIROUTE_MODELS` in order), Groq as the fallback (`GROQ_MODELS`), no OpenRouter.
- **D2:** build everything at once, or phase by phase. The default is phase by phase.
- **D3:** a single CloudFront distribution (recommended) or two separate ones.
- **D4:** the terminal on AWS before the sandbox exists. The default is local use only, or a private demo.
- **D5:** credit cost. The default is 10 per AI request.
- **D6:** whether to persist chat history.
- The system prompt lives in `services/ai/graph/prompt.js`.
