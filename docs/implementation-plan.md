# Implementation Plan — CodeNexus

> **Status (2026-12-20):** Phases 0–10 are implemented on `main`. Phase 11 (AWS) and Phase 12 (sandbox) haven't started. See **Progress** below.
> How to use this plan:
> - Work **one phase at a time**. Every phase ends with a **Check**, a set of commands or clicks that must pass before the next phase starts.
> - **Change** marks a deliberate design choice. The full list is in [system-design.md §12](system-design.md#12-design-decisions).
> - The contracts are in [api-design.md](api-design.md) and the schemas in [database-design.md](database-design.md).

## Progress

| Phase | State | Verified locally | Still needs |
|---|---|---|---|
| 0 Scaffold | Done | `docker compose up -d`, `npm run dev` | — |
| 1 Gateway | Done | header stripping, `/internal` 404 (encoded and uppercase too), 502, unbuffered SSE, WebSocket auth | — |
| 2 Auth | Done | real Firebase: ID token verified by `firebase-admin`, user created in Atlas with 100 credits, cookie flags, logout; the Google popup opens for the project. Earlier: emulator, multi-device sessions | a person signing in with their own Google account |
| 3 Project + dashboard | Done | CRUD, ownership 404s, cache TTLs; browser: dashboard, star, delete, search | — |
| 4 File + IDE | Done | tree, duplicates, cascade delete, 413s; browser: explorer, tabs, save, Ctrl+S, preview | — |
| 5 AI | Done | real OmniRoute → Groq chain: tool calls on the first models, fallback on a missing model, OmniRoute down, mid-run switch; browser: counter app built and run in the preview. Earlier with `mock`: refunds, 402/404/503, heartbeat, abort | the rest of [prompts/test-prompts.md](prompts/test-prompts.md) |
| 6 Terminal | Done | auth on upgrade, ownership, env allowlist, resize, limits, sync; `terminal:sync` after AI, save, create and delete; browser and container | — |
| 7 Credits | Done | idempotent deduct and add, concurrency, session merge with `KEEPTTL` | — |
| 8 Payment + Plan | Done | real Razorpay test checkout (card + OTP): order, verify, 500 credits added once, payment `paid` in Atlas. Earlier: signature, idempotency, `CREDITS_PENDING` retry, concurrency | — |
| 9 Responsive | Done | no horizontal scroll at 360, 768 and 1280 px; drawer; mobile IDE tabs | — |
| 10 Docker | Done | all seven images build, run as `node`, contain no `.env`; `--profile full` end to end | — |
| Improvement pass (A–E) | Done | **A** atomic credits with a payment reconcile job, autosave + conflict banner (409 `FILE_CHANGED`), session-expired handling, per-user workspaces, roots created server-side; **B** streamed chat (first status at once, real models), `edit_file`, paged `get_file`, refunds for empty or stopped runs; **C** preview debounce + CSS hot-swap, render isolation, resizable panels, Ctrl+P, search in files, format on save, moving files and folders, terminal reattach (same PID after a reload), partial and two-way sync; **D** main entry 571 → 7.6 kB (+ 358 kB vendor), dashboard skeletons and cache, plain-language errors, low-credit warning, keyboard access; **E** graceful shutdown, health checks, rate limits, cascade delete, race-free caches. Browser E2E on the dev stack and on `--profile full` with Atlas. | Decide whether to enable the 30-day purge of soft-deleted files (`services/file/lib/purge.js`, not wired) |
| 11 AWS | Not started | — | AWS account and credentials |
| 12 Hardening | Not started | — | — |

---

## Phase 0: Prerequisites and scaffold

**Accounts and keys**
- Firebase project with the Google provider enabled. Note the web config and download a service account key, but **never commit it**.
- MongoDB Atlas cluster with a DB user. Network access is your IP in dev.
- OmniRoute base URL, API key and model list, plus a Groq API key for the fallback (D1, decided).
- Razorpay **test mode** key id and secret.
- AWS account with an **IAM user** (not root keys) for Phase 11.
- Docker installed. Node 24 LTS (Node 20 reached end-of-life in April 2026).

**Tasks**
- [ ] `git init`, and a `.gitignore` covering `node_modules/`, `.env`, `.env.*` (except `.env.example`), `dist/`, `serviceAccountKey*.json` and `*.pem`.
- [ ] Create the folders from [system-design.md §3](system-design.md#3-repository-layout-target): `backend/{gateway,shared,services/{auth,project,file,ai,terminal,payment}}` and `frontend/`.
- [ ] `backend/package.json` with `"type": "module"` and the shared deps `ioredis mongoose dotenv`.
- [ ] Each service: `npm init -y`, `"type": "module"`, `"scripts": { "start": "node index.js", "dev": "nodemon index.js" }`, plus `express cors cookie-parser morgan dotenv` and `nodemon` as a dev dependency. **Implemented as:** `"dev": "node --watch index.js"` (no nodemon), with the shared deps installed once in `backend/package.json`.
- [ ] `docker-compose.yml` with `redis:7-alpine` on 6379.
- [ ] `backend/shared/redis.js` and `backend/shared/db.js`.
- [ ] `backend/shared/internal.js` (**Change**):
  - the `requireInternalKey` middleware (compares `x-internal-key` with `INTERNAL_API_KEY` using `timingSafeEqual`)
  - `internalClient(baseURL)`, an axios instance with that header
- [ ] Each service gets a `.env.example` with the variables from [api-design.md §10](api-design.md#10-environment-variables-canonical).
- [ ] `frontend/`: `npm create vite@latest frontend -- --template react`, then Tailwind v4 (`@tailwindcss/vite`), `react-router-dom @reduxjs/toolkit react-redux axios firebase lucide-react motion date-fns @monaco-editor/react`.

**Check**
- `docker compose up -d redis && docker compose exec redis redis-cli ping` prints `PONG`.
- `cd frontend && npm run dev` serves the page at `:5173`.
- `git status` shows no `.env` files.

---

## Phase 1: Gateway

- [ ] `gateway/index.js`:
  - `express()`, `morgan("dev")`, `cors({ origin: FRONTEND_URL, credentials: true })`, `cookieParser()`
  - `GET /` returns `"Hello from gateway"`
- [ ] Middleware that **strips** `x-user-id` and `x-internal-key` from every inbound request (**Change**).
- [ ] Middleware that returns 404 for any path containing `/internal` (**Change**).
- [ ] `middleware/protect.js`:
  - cookie `session` → `redis.get("session:"+id)` → `JSON.parse` → `req.user`
  - 401 `Unauthorized` / `Session not found`
- [ ] `proxyWithHeader(target)`: `express-http-proxy` with `proxyReqOptDecorator`, which sets `x-user-id`.
- [ ] Routes as in [api-design.md §2.1](api-design.md#21-routing-table). For now only `/api/auth` and `/api/me` need to work.
- [ ] Start with `http.createServer(app).listen(PORT, "0.0.0.0")`; this is needed for the WebSocket upgrade later.

**Check**
- `curl localhost:8000/` prints `Hello from gateway`.
- `curl -i localhost:8000/api/me` returns `401`.
- `curl -i localhost:8000/api/auth/internal/credits/add` returns `404`.

---

## Phase 2: Auth service and login

**Backend**
- [ ] `config/firebase.js`: `initializeApp({ credential: cert(JSON.parse(Buffer.from(FIREBASE_SERVICE_ACCOUNT, "base64"))) })`. **Change:** no JSON key file is imported.
- [ ] `models/User.js` as in [database-design.md §2.1](database-design.md#21-user-auth-db--users), including `credits` (default 100).
- [ ] `POST /login`, following [api-design.md §3.1](api-design.md#31-post-apiauthlogin):
  - **`await` verifyIdToken**
  - upsert the user
  - `SET session:<uuid> EX 604800`
  - `SADD userSessions:<userId>`
  - cookie with `httpOnly`, `secure` and **`sameSite`** in camelCase
- [ ] `GET /logout`: delete the session, `SREM`, then `clearCookie` with the same options.
- [ ] `GET /health`.
- [ ] Gateway `GET /api/me` returns `req.user`.

**Frontend**
- [ ] `utils/firebase.js` (VITE_FIREBASE_* config), `utils/axios.js` (`withCredentials: true`).
- [ ] Redux: `store.js` and `userSlice` (`userData`, `setUserData`, `clearUser`).
- [ ] `features/login.js`, `me.js`, `logout.js`.
- [ ] `pages/Login.jsx`: `signInWithPopup` → `getIdToken()` → `login(token)` → `navigate("/dashboard")`.
- [ ] App bootstrap: `getMe()`. On 401, go to `/`. Add protected-route wrappers.

**Check**
- Clicking Google sign-in lands on `/dashboard`.
- In devtools, the `session` cookie is `HttpOnly`.
- `redis-cli keys 'session:*'` lists one key.
- Reloading keeps you signed in.
- Logout followed by reload goes back to `/`.

---

## Phase 3: Project service and dashboard

**Backend (`services/project`)**
- [ ] `models/Project.js` with indexes.
- [ ] Routes as in [api-design.md §4](api-design.md#4-project-service-servicesproject-port-8002). `/health` and `/starred` are declared **before** `/:id`.
- [ ] Project name validation follows the file name rules (no `/` or `\`, not `.` or `..`), because the root folder takes the project name.
- [ ] Every query filters by `owner: req.headers["x-user-id"]` (**Change:** fixes the undefined `userId` in toggleStar and delete).
- [ ] Cache:
  - `projects:<userId>` and `starredProjects:<userId>` with `EX 3600`
  - `JSON.parse` on read
  - delete **both** keys on every write
- [ ] Invalid ObjectId → 404.

**Frontend**
- [ ] `projectSlice`, `features/project.js` (return `[]` when there is no data, never `null`).
- [ ] `Sidebar.jsx`:
  - nav, "Upgrade now" (goes to `/plan`; the page arrives in Phase 8)
  - **AI credits** card (Coins icon, `userData?.credits ?? 0`)
  - user block with logout
- [ ] `Dashboard.jsx`:
  - greeting `userData?.name?.split(" ")[0]`, search, New project modal
  - grid of `ProjectCard` (star, delete with `e.stopPropagation()`, "updated x ago")
  - Starred tab
  - `useEffect` deps `[activeSession, userData]`

**Check**
- Create 3 projects, star 1, and delete 1. The grid and the Starred tab update straight away.
- `redis-cli ttl projects:<id>` is at most 3600.
- With two Google accounts, neither sees the other's projects.
- `curl -b session=<A> localhost:8000/api/project/<B's id>` returns 404.

---

## Phase 4: File service and IDE

**Backend (`services/file`)**
- [ ] `models/File.js` with all indexes, including the **unique partial index** on siblings (**Change**).
- [ ] The routes in [api-design.md §5](api-design.md#5-file-service-servicesfile-port-8003), with these rules:
  - name validation, and parent must be a folder in the same project
  - correct extension parsing and the language map
  - `size`, and a 1 MB limit
  - idempotent `create-root-folder`
  - cascade on soft delete
  - `DELETE /project/:projectId`
- [ ] `buildTree` uses `String(id)` keys and sorts with folders first, then by name.
- [ ] Declare `/health`, `/tree/:projectId` and `/project/:projectId` before `/:id`.
- [ ] `express.json({ limit: "2mb" })` here, and `limit: "2mb"` on the gateway's `/api/file` proxy (express-http-proxy defaults to 1 MB).
- [ ] Project service: on project delete, call the file service `DELETE /project/:id` with `x-user-id` (**Change**).

**Frontend**
- [ ] New project → `createRootFolder({ projectId, name })` → navigate to `/project/:id`.
- [ ] `ProjectPage.jsx`:
  - loads the project and the tree
  - explorer, AI chat, terminal and the bottom panel all **default to open**
  - `reloadTree()` is passed down to the children
- [ ] `FileExplorer`: a recursive tree with icons by extension, plus the context menu (new file, new folder, rename, delete).
- [ ] `EditorTabs` + `CodeEditor` (Monaco, `language` from the file, a Save button that calls `updateFile`, an unsaved dot).
- [ ] `Preview`: inline the CSS and JS linked from `index.html` into an iframe `srcdoc`. Add Refresh and full screen.
- [ ] Mobile bottom tabs for the IDE.

**Check**
- Create `index.html`, `style.css` and `script.js` with a visible effect. The preview renders it.
- Creating a second `index.html` in the same folder shows a duplicate-name error (409).
- Deleting a folder removes its children: `db.files.find({ isDeleted:false, parentId:<folder> })` returns nothing.
- Deleting the project leaves no live files for that `projectId`.

---

## Phase 5: AI service and AI chat

**Backend (`services/ai`)**
- [ ] Deps: `@langchain/core @langchain/langgraph @langchain/openai zod axios uuid`.
- [ ] `utils/llm.js`: one `ChatOpenAI` per model in `OMNIROUTE_MODELS`, then `GROQ_MODELS` (`configuration: { baseURL }`, `maxRetries: 0`, `timeout: LLM_TIMEOUT_MS`, `useResponsesApi: false`, no temperature), wrapped in `FallbackChatModel` so a failing model hands the step to the next one ([system-design.md §5.1](system-design.md#51-graph)). This is the one file to change if the provider changes. **Change:** more than one model, so one failing model doesn't end the run.
- [ ] `utils/fetchFileApi.js`: axios calls to FILE_SERVICE_URL with `x-user-id` (createFolder, createFile, updateFile, deleteFile, getTree, getFile).
- [ ] `graph/tools.js`: the six tools from [api-design.md §6.2](api-design.md#62-agent-tools-the-contract-between-the-llm-and-the-ai-service) (seven since `edit_file` was added after Phase 10).
  - They take `{ projectId, userId }` through a closure.
  - They return JSON strings, and **return** errors instead of throwing.
  - `create_folder` with `parentId: null` resolves to the root.
- [ ] `graph/prompt.js`: **write our own system prompt**, covering the points in [system-design.md §5.1](system-design.md#51-graph). Keep `docs/prompts/test-prompts.md` with 10 test prompts: clock, todo, calculator, landing page, React counter, React router app, and so on.
- [ ] `graph/graph.js`:
  - StateGraph(MessagesAnnotation) with the agent and ToolNode
  - `shouldContinue`
  - `trimHistory` that **never splits tool_calls from their ToolMessages** (**Change**)
- [ ] `controllers/ai.controller.js` `chat`, following [api-design.md §6.1](api-design.md#61-post-apiaichat-server-sent-events):
  1. Validate the input. Check ownership with the project service (`PROJECT_SERVICE_URL/:id`).
  2. Deduct credits through `internalClient(AUTH_SERVICE_URL)`. **402 if the balance is too low** (**Change**). The internal credit endpoints arrive in Phase 7, so stub the deduction until then.
  3. SSE headers, then `flushHeaders`.
  4. Heartbeat `setInterval(() => res.write(": ping\n\n"), 15000)`.
  5. `AbortController`, aborted on `res.on("close")`.
  6. `graph.stream({ messages }, { streamMode: "updates", recursionLimit: AI_RECURSION_LIMIT, signal })`.
  7. Map the steps to events: `tool_start`, `message`, `folder_created`, `file_created`, `file_updated`, `file_deleted`, `done`, `error`.
  8. Refund if no write event was sent. Clear the interval in `finally`.
- [ ] The gateway's `/api/ai` proxy must not buffer. Use `express-http-proxy` without `userResDecorator`, or `http-proxy`'s `web()`.

**Frontend**
- [ ] `AIChat.jsx`:
  - `fetch(`${VITE_SERVER_URL}/api/ai/chat`, { method: "POST", credentials: "include", headers: { "Content-Type": "application/json", Accept: "text/event-stream" }, body })`
  - handle non-200 JSON first (402 → an upgrade CTA)
  - then the SSE reader loop from api-design §6.1, **including the per-event `split("\n")`**
- [ ] `onEvent`: pills for the four operations plus `reloadTree()`; `message` updates the last assistant bubble; `done` calls `getMe()`.
- [ ] `ToolBadge.jsx` with the `TOOL_META` icons and colours. Bubbles, the "AI is working…" spinner, Enter to send.
- [ ] Stop button (P1): `AbortController` on the fetch.

**Check**
- In the browser, "Create a digital clock using HTML, CSS and JS" produces at least three *Created file* pills. The tree updates live, and the preview shows a working clock.
- Command line:
  ```bash
  curl -N -b "session=$S" -H 'Content-Type: application/json' \
    -d '{"projectId":"'$P'","message":"add a README.md"}' localhost:8000/api/ai/chat
  ```
  It prints `event: start`, then `event: file_created`, then `event: done`, with `: ping` lines during waits.
- A follow-up, "make it dark mode", produces an *Updated file* pill, not a new file.
- Closing the tab mid-run stops the LLM calls (the AI service logs `aborted`).

---

## Phase 6: Terminal service and panel

**Backend (`services/terminal`)**
- [ ] Deps: `socket.io node-pty`. Building node-pty needs `python3 make g++`.
- [ ] `index.js`:
  - `http.createServer(app)`, `new Server(server, { cors: { origin: FRONTEND_URL, credentials: true } })`, `GET /health`
- [ ] `io.use()` reads `socket.handshake.headers["x-user-id"]`; if it is missing, reject. **Never** read `userId` from payloads (**Change**).
- [ ] Helpers:
  - `safeName`, which follows the file service's name rules
  - `workspace(projectId)` (now `workspaceDir(userId, projectId)`: one workspace per user and project)
  - `normalizeCols` (20–500, default 80) and `normalizeRows` (5–200, default 30)
  - `getTree`, which returns the raw array (`Array.isArray(data) ? data : []`)
  - `writeNodes`, which uses `node.name` and resolves each path, checking that it stays inside the workspace
  - `syncProject`, which writes the root's children and deletes files removed since the last sync, using a manifest in `WORKSPACE_ROOT/.manifests/` (**implemented instead of the planned `rm -rf` wipe**, which also deleted `node_modules` on every open)
- [ ] `terminal:init`:
  - kill any old pty
  - sync
  - `pty.spawn(SHELL, [], { name: "xterm-256color", cols, rows, cwd, env: SAFE_ENV })` (**Change:** an allowlisted env)
  - `onData` → `terminal:data`; `onExit` → a yellow message, and `sessions.delete` only if it is the same pty
  - emit `terminal:ready`
- [ ] `terminal:write`, `terminal:resize` (finite check, clamp), `disconnect` (kill the pty).
- [ ] P1:
  - a 30-minute idle timer and at most 2 ptys per user
  - run the shell as an unprivileged user (`uid` and `gid` options in the Docker image)
- [ ] **Gateway:**
  - `http-proxy` `createProxyServer({ target: TERMINAL_SERVICE, ws: true })`
  - `server.on("upgrade")` for `/socket.io/`: parse the cookie and check the Redis session. With no session, write `HTTP/1.1 401 Unauthorized\r\n\r\n` and destroy the socket. Otherwise set `x-user-id` and call `proxy.ws(...)`.
  - Also proxy plain `/api/terminal`.

**Frontend**
- [ ] `Terminal.jsx`:
  - `@xterm/xterm` + `@xterm/xterm/css/xterm.css` + `@xterm/addon-fit`
  - `io(VITE_TERMINAL_SERVICE_URL /* = gateway */, { transports: ["websocket"], withCredentials: true })`
  - On connect: `fit()`, then emit `terminal:init { projectId, cols, rows }`.
  - Wire up data, write, resize, a ResizeObserver, focus on click, and the status dot and Clear button.
  - Clean up everything on unmount.
- [ ] `BottomPanel` passes `currentProject._id` (no `userId`).

**Check**
- `ls` shows the project files, and `node -v` works.
- `env | grep -i -E 'mongo|razorpay|omniroute|groq|internal'` prints **nothing**.
- An upgrade without a cookie is refused:
  ```bash
  curl -i -N -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' \
    -H 'Sec-WebSocket-Key: dGVzdGtleTEyMzQ1Njc4OQ==' 'http://localhost:8000/socket.io/?EIO=4&transport=websocket'
  ```
  The response is `HTTP/1.1 401`.
- User A emitting `terminal:init` with user B's projectId gets an error and no files.
- React flow: ask the AI for a React + Vite app, then run `npm install && npm run dev`. Opening `localhost:5174` in a new tab shows the app (**local only**).

---

## Phase 7: Credits

- [ ] Auth service: an `/internal` router behind `requireInternalKey`. There are no public `/user/deduct-credits` or `/user/add-credits` routes.
  - `POST /internal/credits/deduct`: an atomic conditional `$inc` with `{ $gte: amount }`. 402 if the balance is too low.
  - `POST /internal/credits/add`: `$inc`, idempotent on `referenceId`. Uses the `CreditTransaction` ledger from [database-design.md §2.2](database-design.md#22-credittransaction-auth-db--credittransactions-p0-change).
  - `refreshSessions(userId, credits)`: for each id in `SMEMBERS userSessions:<userId>`, `GET`, merge `credits`, then `SET … KEEPTTL`. `SREM` ids whose key is gone.
- [ ] AI service: replace the Phase 5 stub with the real deduct and refund calls.
- [ ] Frontend: `getMe()` after `done`. A 402 shows "Out of credits" with a link to `/plan`.

**Check**
- Run a chat. `GET /api/me` shows the credits down by 10, and `name`, `email` and `avatar` are **still present**. `redis-cli ttl session:<id>` was **not** reset to 604800.
- Set the balance to 5 in Mongo, then chat: you get a 402 and no AI call is made.
- Send 5 chats in parallel at 20 credits: exactly 2 succeed, and the balance is never below 0.
- `curl -X POST localhost:8000/api/auth/internal/credits/add` returns 404. A direct call to `:8001` without the key returns 401.
- Sign in on two browsers. A chat in browser A updates the credits shown in browser B after `getMe()`.

---

## Phase 8: Payment service and Plan page

**Backend (`services/payment`)**
- [ ] Deps: `razorpay axios`. `config/razorpay.js`, `constants/plans.js` (pro 29900/500, team 79900/2000).
- [ ] `models/Payment.js` as in [database-design.md §2.5](database-design.md#25-payment-payment-db--payments), with `credits` required and `creditsAppliedAt`.
- [ ] Mount the router with **`app.use("/", router)`**. `app.get` would break every POST.
- [ ] `POST /create` as in [api-design.md §8.2](api-design.md#82-post-apipaymentcreate-protected).
- [ ] `POST /verify` as in §8.3:
  - all three fields required
  - a lookup filtered by `userId`
  - an HMAC check with `timingSafeEqual`
  - an atomic `created|failed → paid`
  - `utils/updateCredits.js`, which calls `/internal/credits/add` with `userId: payment.userId` and `referenceId: payment._id`
  - set `creditsAppliedAt`
  - 409 on repeat, 502 `CREDITS_PENDING` if adding the credits fails

**Frontend**
- [ ] `index.html`: `<script src="https://checkout.razorpay.com/v1/checkout.js"></script>`. (Later moved to an on-demand load from the Plan page: `utils/loadRazorpay.js`.)
- [ ] `features/payment.js` (`createPayment`, `verifyPayment`).
- [ ] `pages/Plan.jsx`:
  - three cards (Zap, Sparkles, Crown) with staggered `motion` animations, a "Most popular" badge on Pro, and a Back button using `navigate(-1)`
  - `handlePayment`, which opens `new window.Razorpay({...})`; its handler runs verify, then `getMe()`, then a toast; also handle `modal.ondismiss`
  - **Copy:** no "/month" and no "resets monthly"; use the footer text from [PRD §6](PRD.md#6-plans-and-credits). Free shows "Included" rather than "Current plan".
- [ ] Route `/plan`. "Upgrade now" in the sidebar goes there.

**Check**
- Pay for Pro with Razorpay's test card. The credits go up by 500 and the `Payment` status is `paid` with `creditsAppliedAt` set.
- Repeating the same `/verify` body returns 409, and the credits don't change.
- A tampered `razorpay_signature` returns 400 `INVALID_SIGNATURE`, and the status becomes `failed`.
- User B calling `/verify` with user A's order returns 404.
- Stop the auth service, then pay: the response is 502 `CREDITS_PENDING`. Start auth again and repeat verify: the credits are added once.

---

## Phase 9: Responsive dashboard

- [ ] `mobileSidebarOpen` state.
  - Desktop sidebar: `hidden md:flex`.
  - Mobile drawer: `fixed inset-0 z-40 md:hidden` with a `backdrop-blur` overlay that closes on click, a panel at `w-[72%] max-w-[80vw]`, a "Menu" title and an X button.
  - Menu button: `md:hidden`.
- [ ] Header `flex-col sm:flex-row`. New project button `w-full sm:w-auto`.
- [ ] Grid `grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4`. Login card `p-6 sm:p-8`.
- [ ] Check the IDE's mobile bottom tabs and the Plan page on narrow screens.

**Check**
- Devtools at 360, 768 and 1280 px: no horizontal scroll, the drawer opens and closes, and the cards reflow.

---

## Phase 10: Containerise

- [ ] `backend/.dockerignore` excludes `**/node_modules`, `**/.env*`, `**/serviceAccountKey*.json`, `**/*.pem`, `.git` and `**/npm-debug.log`.
- [ ] A Dockerfile per service, built from the `backend/` context:
  ```dockerfile
  FROM node:24-bookworm-slim
  # terminal only: RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ bash git && rm -rf /var/lib/apt/lists/*
  WORKDIR /app
  COPY package*.json ./
  RUN npm ci --omit=dev
  COPY services/ai/package*.json ./services/ai/
  RUN cd services/ai && npm ci --omit=dev
  COPY shared ./shared
  COPY services/ai ./services/ai
  WORKDIR /app/services/ai
  ENV NODE_ENV=production
  USER node
  CMD ["node", "index.js"]   # not npm start: SIGTERM must reach Node
  ```
  The gateway's version uses `gateway/` paths. **Change:** pinned base image, `npm ci`, a non-root user and `.dockerignore`.
- [ ] Optional: a `docker-compose.yml` profile `full` that runs all seven services and Redis for a local end-to-end test. **Implemented:** secrets come from a gitignored root `.env` (see `.env.example`); only the gateway is published.

**Check**
- `docker build --platform linux/amd64 -t ai-service -f services/ai/Dockerfile .` succeeds for all seven.
- `docker run --rm ai-service ls -a /app/services/ai` shows **no** `.env`.
- `docker compose --profile full up` passes the Phase 5–8 checks.

---

## Phase 11: AWS deployment

Region `ap-south-1`. Follow [system-design.md §10.2](system-design.md#102-aws-region-ap-south-1).

- [ ] **IAM:** an IAM user or role with ECR, ECS, ElastiCache, ELB, CloudFront, S3 and Logs permissions. `aws configure` with **that** user's keys.
- [ ] **ECR:**
  - Create the 7 private repos.
  - Log in: `aws ecr get-login-password --region ap-south-1 | docker login --username AWS --password-stdin <acct>.dkr.ecr.ap-south-1.amazonaws.com`.
  - Tag and push all images.
- [ ] **VPC** `codenexus` (VPC and more, 2 AZs, no NAT, no endpoints) and the security groups `alb-sg`, `ecs-sg` and `redis-sg` (system-design §10.2).
- [ ] **ALB** `codenexus-alb` across both AZs with HTTP:80 → TG `codenexus-tg` (IP, port 8000, health check `/`). **Idle timeout 300 s** (**Change**).
- [ ] **ElastiCache** Redis OSS `codenexus`: cache.t4g.micro with 1 replica, `redis-sg`, no in-transit encryption, no backups. Copy the primary endpoint.
- [ ] **Atlas:** allow the task IPs in network access (see system-design §10.2, step 8).
- [ ] **Secrets Manager:** `MONGODB_URI_*`, `FIREBASE_SERVICE_ACCOUNT`, `OMNIROUTE_API_KEY`, `GROQ_API_KEY`, `RAZORPAY_KEY_SECRET` and `INTERNAL_API_KEY`, referenced as `secrets` in the task definitions (**Change**). Grant `ecsTaskExecutionRole` `secretsmanager:GetSecretValue`.
- [ ] **CloudWatch:** create the log groups `/ecs/<svc>-task` if ECS doesn't.
- [ ] **ECS:**
  - Cluster `codenexus-backend` (Fargate).
  - Task definitions `auth-task` … `gateway-task`, using the AWS column of [api-design.md §10](api-design.md#10-environment-variables-canonical), `NODE_ENV=production`, and the container port mapping named for Service Connect.
- [ ] **ECS services:**
  - Public subnets, `ecs-sg`, public IP on.
  - Service Connect namespace `codenexus`, client+server, with DNS names `auth`, `project`, `file`, `ai`, `terminal`, `payment` and their ports.
  - Autoscaling 1–5 at 70% CPU, **except the terminal, which runs exactly 1**.
  - **Terminal (D4):** its shell can reach the internal services and forge `x-user-id` (system-design §9). Until Phase 12, deploy it only for a private demo whose URL isn't shared, or leave the terminal service out of AWS.
- [ ] **Gateway service:**
  - client-only Service Connect
  - load balancer `codenexus-alb`, using the existing listener and TG
  - env includes `REDIS_URL` (easy to forget) and `FRONTEND_URL`
- [ ] **CloudFront.** Recommended: a single distribution.
  - Origin 1 is the S3 bucket `codenexus-frontend` (OAC). Origin 2 is the ALB (HTTP only).
  - Behaviors:
    - `/api/*` and `/socket.io/*` → ALB, with **CachingDisabled**, **AllViewer**, all methods, compression off
    - default → S3
  - Default root `index.html`.
  - **No custom error responses.** They apply to the whole distribution and would turn API 404s into `index.html`. Instead, attach a CloudFront Function (viewer request) to the default S3 behavior that rewrites URIs without a file extension to `/index.html`.
  - Only with two distributions: on the frontend distribution, custom errors **403 and 404 → `/index.html` with 200**.
  - If you use two distributions instead, set the cookie to `sameSite: "none"`, `secure: true`, and expect Safari to fail.
- [ ] **Frontend:**
  - Set `VITE_SERVER_URL` and `VITE_TERMINAL_SERVICE_URL` to the backend URL, or `""` and `window.location.origin` when using a single distribution.
  - `npm run build`, then `aws s3 sync dist/ s3://codenexus-frontend --delete`, then invalidate `/*`.
- [ ] **Firebase:** add the CloudFront domain (no `https://`, no trailing slash) under Authentication → Settings → Authorized domains.
- [ ] **Updates:** push a new image, register a new task definition revision, then Update service with **Force new deployment**.
- [ ] **Budget alarm** in AWS Billing.

**Check (production smoke test)**
- `curl https://<cf>/api/auth/health` returns JSON from the auth service. With two distributions, `curl https://<backend-cf>/` prints `Hello from gateway`.
- `curl -i https://<cf>/api/me` without a cookie returns a **JSON 401**, not `index.html`.
- `curl -i https://<cf>/project/anything` returns `200` with `index.html` (the SPA fallback).
- Google login works in Chrome **and** Safari.
- An AI chat streams for more than 60 s without being cut, and the file pills appear.
- The terminal connects, and `ls` shows the files. Once more, `env | grep -i mongo` prints nothing.
- A Pro payment in test mode adds the credits.
- `curl https://<cf>/api/auth/internal/credits/add` returns 404.
- CloudWatch shows logs for all seven services.

---

## Phase 12: Hardening, required before sharing the URL publicly

- [ ] **Terminal sandbox:**
  - one isolated container per session (for example an ECS `RunTask` per session, or gVisor or Firecracker)
  - no task role, CPU and memory limits, egress limited to the npm registry, workspace on a disk local to that container
- [x] Rate limits, done without `express-rate-limit` (Redis fixed windows at the gateway, fail open; [api-design.md §2.1](api-design.md#21-routing-table)):
  - login: 10/min per IP
  - chat: 6/min per user, before any credits are charged
  - project create (and `create-root-folder`): 20/min per user
  - `terminal:init`: 10/min per user (in memory, in the terminal service)
- [ ] Rate limit payment create: 5/min per user.
- [x] Graceful shutdown in every service, compose healthchecks, `init: true` and `stop_grace_period` ([system-design.md §8](system-design.md#8-reliability-and-consistency)).
- [ ] Razorpay webhook `payment.captured`, following [api-design.md §8.4](api-design.md#84-post-apipaymentwebhook-p2-optional).
- [ ] Leave `content` out of `/tree` (fetch it lazily with `get_file`).
- [ ] Persist chat history (`Conversation` model), if decision D6 says yes.
- [ ] Automated tests:
  - `supertest` for each service's contract tests
  - one Playwright end-to-end test for login → project → AI chat → preview

**Check**
- A shell in one session can't see another session's files, and can't reach `169.254.170.2` (the task metadata endpoint) or the internal service ports.
- Rate limits return 429.
- The test suite is green.

---

## Cross-cutting definition of done

- The endpoint or event matches [api-design.md](api-design.md). If the design changed, the doc was updated in the same change.
- No secret in git or in an image. `.env.example` is updated.
- Owner scoping is tested with two accounts.
- Error responses are `{ message, code? }`. No stack traces reach the client.
- Logs contain no tokens, cookies or file contents.
