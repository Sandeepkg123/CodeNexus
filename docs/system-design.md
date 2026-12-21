# System Design — CodeNexus

> **Status:** design spec, 2026-12-20. No code exists yet.
> The main design decisions are listed in §12.

Related: [PRD.md](PRD.md) · [api-design.md](api-design.md) (routes, events, env vars) · [database-design.md](database-design.md) (schemas, Redis keys) · [implementation-plan.md](implementation-plan.md)

---

## 1. What we are building

CodeNexus is a browser IDE with a coding agent built in, similar in spirit to Cursor or Bolt.

- A user signs in with Google and creates a project, which gets a root folder.
- They edit files in Monaco and preview HTML, CSS and JS in an iframe.
- They ask the AI to build or change things. The agent creates, updates and deletes files itself, and the file tree updates while it works.
- They run commands in a real terminal (`npm install`, `npm run dev`).
- Each AI request costs credits. Users top up with Razorpay.

## 2. Architecture at a glance

```mermaid
flowchart LR
    subgraph Browser
        FE["React + Vite SPA<br/>Redux · Monaco · xterm.js"]
    end
    FB[("Firebase Auth<br/>Google sign-in")]
    FE -- signInWithPopup --> FB

    FE -- "HTTPS /api/* (cookie)<br/>SSE /api/ai/chat<br/>WS /socket.io" --> GW

    subgraph Backend["Backend (Node 24 LTS, Express, ESM)"]
        GW["API Gateway :8000<br/>protect · proxy · WS upgrade"]
        AUTH["Auth :8001<br/>login · sessions · credits"]
        PROJ["Project :8002<br/>CRUD · star · cache"]
        FILE["File :8003<br/>tree · files · folders"]
        AI["AI :8004<br/>LangGraph agent · SSE"]
        TERM["Terminal :8005<br/>Socket.IO · node-pty"]
        PAY["Payment :8006<br/>Razorpay orders · verify"]
    end

    GW --> AUTH & PROJ & FILE & AI & PAY
    GW -. "WS upgrade" .-> TERM
    AI -- "tools: x-user-id" --> FILE
    AI -- "internal: deduct/refund" --> AUTH
    AI -- "ownership check" --> PROJ
    TERM -- "tree sync" --> FILE
    PAY -- "internal: add credits" --> AUTH
    PROJ -- "cascade delete" --> FILE

    R[("Redis<br/>sessions · cache")]
    GW --- R
    AUTH --- R
    PROJ --- R

    M[("MongoDB Atlas<br/>auth · project · file · payment DBs")]
    AUTH --- M
    PROJ --- M
    FILE --- M
    PAY --- M

    AI -- HTTPS --> LLM[("OmniRoute, then Groq<br/>LLM providers")]
    PAY -- HTTPS --> RZP[("Razorpay")]
    AUTH -- verifyIdToken --> FB
```

Principles
1. **One public entry point.**
   - Only the gateway is reachable from outside.
   - Services trust `x-user-id` because only the gateway, or a peer service, can reach them.
   - On AWS this is enforced by security groups; locally it relies on discipline (§9).
   - The exception is the terminal's shell, which runs inside that boundary. Until the P2 sandbox exists, it must not be exposed on a shared deployment (§9).
2. **A database per service**, all on one Mongo cluster. No service reads another's collections.
3. **Stateless services**, except the terminal, which holds a pty and a workspace per socket. State lives in Mongo and Redis.
4. **Synchronous HTTP between services.** There's no message bus yet. Every cross-service write is idempotent or can be retried (§8).
5. **Stable contracts.** Routes, ports, events and response shapes follow api-design.md. Changes are explicit (§12).

## 3. Repository layout (target)

```
code editor/
├── CLAUDE.md
├── docs/                         # these design docs
├── docker-compose.yml            # local Redis (+ optional all-services profile)
├── backend/
│   ├── package.json              # shared deps (ioredis, mongoose, dotenv…)
│   ├── shared/
│   │   ├── redis.js              # ioredis client from REDIS_URL
│   │   ├── db.js                 # connectDB(MONGODB_URI)
│   │   └── internal.js           # requireInternalKey middleware, internal axios client
│   ├── gateway/                  # :8000  index.js, middleware/protect.js, Dockerfile
│   └── services/
│       ├── auth/                 # :8001  config/firebase.js, models/User.js, controllers, routes
│       ├── project/              # :8002
│       ├── file/                 # :8003
│       ├── ai/                   # :8004  utils/llm.js, utils/fetchFileApi.js, graph/{tools,graph,prompt}.js
│       ├── terminal/             # :8005  index.js (socket.io + node-pty)
│       └── payment/              # :8006  config/razorpay.js, constants/plans.js, utils/updateCredits.js
└── frontend/                     # Vite React app (:5173)
    └── src/
        ├── utils/axios.js  firebase.js
        ├── redux/          store.js, userSlice.js, projectSlice.js
        ├── features/       login.js me.js logout.js project.js file.js payment.js
        ├── pages/          Login.jsx Dashboard.jsx ProjectPage.jsx Plan.jsx
        └── components/     Sidebar, ProjectCard, FileExplorer, EditorTabs, CodeEditor,
                            Preview, AIChat, ToolBadge, Terminal, BottomPanel, ...
```

Each service is an Express app with `"type": "module"`, its own `.env`, and `"start": "node index.js"` plus `"dev": "node --watch index.js"` (Node's built-in watcher instead of nodemon, so one less dependency). Shared dependencies (express, mongoose, ioredis…) are installed once in `backend/package.json`; Node resolves them upward, so every service uses the same mongoose.

## 4. Components

### 4.1 Frontend (React 19 + Vite + Tailwind v4)

| Concern | Choice |
|---|---|
| Routing | `react-router-dom`: `/` (Login), `/dashboard`, `/project/:id`, `/plan` |
| State | Redux Toolkit. `user.userData` (SessionUser), `project.currentProject`, project lists. |
| HTTP | axios instance with `withCredentials: true`. `fetch` for SSE. |
| Editor | `@monaco-editor/react`, with tabs and a Save button (calls `updateFile`) |
| Preview | An iframe `srcdoc` built from the project's `index.html`, with the CSS and JS inlined and unsaved editor changes included. Sandboxed with `allow-scripts` but **not** `allow-same-origin`, so previewed code can't read the app's cookies or storage; an injected in-memory `localStorage`/`sessionStorage` keeps apps that use storage working. Has refresh and full-screen. |
| AI chat | `AIChat.jsx`: SSE reader, message list, `ToolBadge` pills, "AI is working…" |
| Terminal | `@xterm/xterm`, `@xterm/addon-fit`, `socket.io-client` |
| UI | lucide-react icons, `motion` (Framer Motion) animations, dark theme, responsive layout (mobile drawer and bottom tabs) |
| Payments | Razorpay Checkout script in `index.html`, `window.Razorpay` |

Auth bootstrap
1. On app load, call `getMe()`.
2. On 200, dispatch `setUserData`.
3. On 401, redirect to `/`.

After any credit change (AI `done`, payment verified), call `getMe()` again so the sidebar's credit card stays accurate.

### 4.2 Gateway (:8000)

- Express + `express-http-proxy` for HTTP, and `http-proxy` (`createProxyServer({ ws: true })`) for the terminal WebSocket.
- Middleware order:
  1. `morgan`
  2. `cors({ origin: FRONTEND_URL, credentials: true })`
  3. `cookie-parser`
  4. strip `x-user-id` and `x-internal-key` from inbound requests
  5. block any path containing `/internal`
  6. routes
- `protect` loads `session:<cookie>` from Redis and sets `req.user`. `proxyWithHeader(target)` adds `x-user-id: req.user._id`.
- Rate limits in Redis for login (per IP), AI chat and project create (per user), `429 RATE_LIMITED`, failing open when Redis is down; and a 30 s upstream idle timeout (`504 UPSTREAM_TIMEOUT`) on every proxy except `/api/ai` and the WebSocket. Details in [api-design.md §2.1](api-design.md#21-routing-table).
- `GET /health` answers without a session or any service call (compose healthcheck); `GET /` stays the ALB check.
- The server is `http.createServer(app)`, so it can register `server.on("upgrade")` for `/socket.io/`. It also authenticates the cookie there (§6.4).
- The gateway has no `express.json()` of its own. `express-http-proxy` reads request bodies itself, with a default `limit` of `1mb`; the `/api/file` proxy sets `limit: "2mb"`. Only `/api/me` is answered by the gateway itself, and it has no body.

The full route table is in [api-design.md §2](api-design.md#2-gateway-backendgateway-port-8000).

### 4.3 Auth service (:8001)

- Firebase Admin SDK (`verifyIdToken`). Credentials come from the `FIREBASE_SERVICE_ACCOUNT` env var, not a committed JSON file.
- Owns `User` and `CreditTransaction`, and is the **only writer** of `credits` and of `session:*`.
- Internal credit endpoints are guarded by `x-internal-key`.
- After each balance change it rewrites the cached credits in every active session.

### 4.4 Project service (:8002)

- Project CRUD and starring, with Redis list caches (1 h TTL, cleared on every write; a version check stops a slow read from storing a stale list).
- Opening a project updates `lastOpenedAt` and starring flips `starred` atomically; neither changes `updatedAt`. File changes do, through the internal touch route the file service calls.
- On delete it first has the file service soft-delete the project's files (`502` and nothing deleted if that fails), then deletes the project.

### 4.5 File service (:8003)

- Stores the file and folder tree with an adjacency list (`parentId`).
- `GET /tree/:projectId` builds the nested tree with a single query.
- Enforces name rules, unique sibling names and a parent-must-be-folder check, and cascades soft deletes. Soft-deleted nodes get `deletedAt`; a TTL purge after `FILE_PURGE_DAYS` (30) is implemented but not enabled yet.
- After a write it "touches" the project (fire and forget, at most once per 30 s per project) so the dashboard order follows file activity.
- Three callers: the browser (through the gateway), the AI tools and the terminal sync. All three send `x-user-id`.

### 4.6 AI service (:8004)

Detailed in §5. In short: `POST /chat` deducts credits, builds a LangGraph agent bound to seven file tools, and streams progress, including the model's text as it is written, as SSE.

### 4.7 Terminal service (:8005)

Detailed in §6.4. In short: Socket.IO server; on `terminal:init` it syncs the project's files to disk and spawns `bash` (or `powershell.exe` on Windows) through `node-pty`. Keystrokes and output stream over the socket. `terminal:init` is rate limited per user in memory, and an hourly sweep deletes workspaces unused for `WORKSPACE_TTL_HOURS` (24).

### 4.8 Payment service (:8006)

- Razorpay orders and signature verification. `Payment` documents follow the state machine in [database-design.md §2.5](database-design.md#25-payment-payment-db--payments).
- Credits are granted by calling the auth service's internal add endpoint, which is idempotent on the payment id.

## 5. AI agent design

### 5.1 Graph

There is **one agent node and one tool node in a loop**. It is not a multi-agent system.

```mermaid
flowchart LR
    S((START)) --> A["agent<br/>llm.bindTools(tools)"]
    A -- "AIMessage has tool_calls" --> T["tools<br/>ToolNode"]
    T --> A
    A -- "no tool_calls" --> E((END))
```

```js
const graph = new StateGraph(MessagesAnnotation)
  .addNode("agent", agentNode)       // [SystemMessage(SYSTEM_PROMPT), ...trimHistory(state.messages)] → model.invoke
  .addNode("tools", new ToolNode(tools))
  .addEdge(START, "agent")
  .addConditionalEdges("agent", shouldContinue)   // AIMessage.isInstance(last) && last.tool_calls?.length ? "tools" : END
  .addEdge("tools", "agent")
  .compile();
```

- **Model.**
  - `utils/llm.js` exports one chat model, a `FallbackChatModel` over an ordered chain. `LLM_PROVIDER` (default `omniroute,groq`) gives the provider order: every model in `OMNIROUTE_MODELS`, then every model in `GROQ_MODELS`. A provider without a base URL, key or models is skipped with a startup warning. `mock` (alone, development only) replaces the chain.
  - Both providers speak OpenAI chat completions, so each model is a `ChatOpenAI` with `configuration: { baseURL }`, `maxRetries: 0` (the chain is the retry), `timeout: LLM_TIMEOUT_MS` (default 120 s), `useResponsesApi: false` and no temperature (some reasoning models reject one).
  - **Fallback is per agent step.** Each `invoke` returns the first model that answers, so one run can span several models. On a failure:
    - abort (Stop, tab closed): rethrow, no fallback
    - `ContextOverflowError` or `INVALID_TOOL_RESULTS`: rethrow, since every model would reject the same request
    - 400, 403, 404, 422: next model; this one cools down for 10 min
    - 429, 5xx, or Groq's 400 `tool_use_failed`: next model; 60 s cooldown
    - no HTTP status (timeout, network) or 401: skip the rest of that provider; the provider cools down for 60 s
  - Cooling models move to the end of the order and are never dropped. Cooldowns are in memory, per process.
  - If every model fails, one `LlmChainError` lists each `provider:model → status` (never the keys). The controller handles it like any run failure: SSE `error` with `AI_FAILED`, and a refund if no file was written.
  - Changing provider means changing this one file. Provider choice is decided (D1).
- **Tools.** `get_tree`, `get_file`, `create_folder`, `create_file`, `update_file`, `delete_file`. Their contract is in [api-design.md §6.2](api-design.md#62-agent-tools-the-contract-between-the-llm-and-the-ai-service).
  - Each tool is a closure over `{ projectId, userId }`, so the model can't reach another user's project.
- **System prompt.**
  - `graph/prompt.js` holds the system prompt.
  - It must cover:
    - the role (a senior full-stack engineer working inside an IDE)
    - the tool-use rules from api-design §6.2
    - full file content only, never partial diffs
    - for React, a Vite project: `package.json` with `react`, `react-dom`, `vite`, `@vitejs/plugin-react` and scripts `dev`/`build`; `vite.config.js`; `index.html`; `src/main.jsx`; `src/App.jsx`; `src/index.css`
    - for plain web, `index.html`, `style.css` and `script.js` at the root, so the iframe preview works
    - when finished, a short summary of what was built and how to run it (e.g. `npm install && npm run dev`)
    - never print secrets, and never use terminal commands
- **History.**
  - The client sends up to its last 6 user and assistant turns as text.
  - Inside the run, `trimHistory` keeps the first `HumanMessage` plus the last `MAX_MESSAGES = 12` messages.
  - **Change:** the trim must never split an `AIMessage` that has `tool_calls` from its matching `ToolMessage`s. Cut only at a `HumanMessage` or at an `AIMessage` without tool calls. A dangling tool call makes most providers return 400.
- **Limits.**
  - `recursionLimit = AI_RECURSION_LIMIT` (default 80; 40 would be about 20 tool calls, too few for a React app).
  - An `AbortSignal` is passed into `graph.stream(..., { signal })` and fires when the client disconnects.

### 5.2 Streaming

- The graph runs with `streamMode: "updates"`, which yields `{ agent: { messages } }` or `{ tools: { messages } }` per step.
- The controller maps the steps to SSE events:
  - an agent tool call → `tool_start`
  - agent text → `message`
  - a tool result that has an `operation` field → `folder_created`, `file_created`, `file_updated` or `file_deleted`
  - the end of the run → `done`
- A heartbeat keeps the proxies from closing an idle stream.

The event contract is in [api-design.md §6.1](api-design.md#61-post-apiaichat-server-sent-events).

## 6. Key flows

### 6.1 Login

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser
    participant F as Firebase
    participant G as Gateway
    participant A as Auth
    participant R as Redis
    participant M as Mongo(auth)
    B->>F: signInWithPopup(GoogleAuthProvider)
    F-->>B: user.getIdToken()
    B->>G: POST /api/auth/login {token}
    G->>A: proxy (no protect)
    A->>F: verifyIdToken(token)
    A->>M: findOne({firebaseUid}) / create (credits 100)
    A->>R: SET session:{uuid} SessionUser EX 7d<br/>SADD userSessions:{userId} {uuid}
    A-->>B: 200 {user} + Set-Cookie session={uuid}
    B->>G: GET /api/me (cookie)
    G->>R: GET session:{uuid}
    G-->>B: SessionUser → Redux → /dashboard
```

### 6.2 Create and open a project

1. `POST /api/project { name, description }` returns a Project. The project service creates its root folder (`create-root-folder`) itself; if that fails, the file service creates the root on first use. **Change:** the browser doesn't send a second request for it.
2. Go to `/project/:id`:
   - `GET /api/project/:id` updates `lastOpenedAt`.
   - `GET /api/file/tree/:id` returns `[root]`.
   - Explorer, AI chat, terminal and the bottom panel all start **open**.
3. Clicking a file runs `GET /api/file/:id` and opens it in a Monaco tab. Save runs `POST /api/file/update/:id`.

### 6.3 AI chat (SSE)

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser (AIChat)
    participant G as Gateway
    participant AI as AI service
    participant P as Project
    participant A as Auth
    participant L as LLM (OmniRoute, then Groq)
    participant F as File
    B->>G: POST /api/ai/chat {projectId,message,history} (fetch, credentials include)
    G->>AI: proxy + x-user-id (streaming)
    AI->>P: GET /:projectId (ownership)
    AI->>A: POST /internal/credits/deduct {amount:10, referenceId}
    alt insufficient
        A-->>AI: 402
        AI-->>B: 402 JSON {code: INSUFFICIENT_CREDITS}
    else ok
        AI-->>B: 200 text/event-stream · event: start
        loop until no tool_calls (≤ recursionLimit)
            AI->>L: messages + tool schemas
            L-->>AI: AIMessage (tool_calls | text)
            AI-->>B: event: tool_start / message
            AI->>F: tool → POST /create-file … (x-user-id)
            F-->>AI: File
            AI-->>B: event: file_created {file}
            B->>G: GET /api/file/tree/:id (reloadTree)
        end
        AI-->>B: event: done {finalMessage, credits}
        B->>G: GET /api/me (refresh credits)
    end
```

On failure before any write, the AI service refunds the credits with `/internal/credits/add { reason: "refund", referenceId }`. It then sends `event: error`.

### 6.4 Terminal

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser (xterm + socket.io)
    participant G as Gateway
    participant R as Redis
    participant T as Terminal
    participant P as Project
    participant F as File
    B->>G: GET /socket.io/?EIO=4&transport=websocket (Upgrade, cookie)
    G->>R: GET session:{cookie}
    alt no session
        G-->>B: 401, socket destroyed
    else ok
        G->>T: proxy upgrade + x-user-id
        T-->>B: connected
        B->>T: terminal:init {projectId, cols, rows, resumeToken?, received?}
        Note over B: sent once the terminal is first visible (lazy start)
        Note over T: one init at a time per socket
        T->>P: GET /:projectId/access (x-user-id from handshake)
        alt 404
            T-->>B: terminal:data "Project not found" (red)
        end
        T->>F: GET /tree/:projectId (x-user-id from handshake)
        T->>T: sync files to WORKSPACE_ROOT/{userId}/{projectId}, delete removed ones (queued per workspace)
        T->>T: pty.spawn(bash, cwd=workspace, env=allowlist)
        T-->>B: terminal:ready {cols, rows, resumeToken, resumed, offset}
        B->>T: terminal:resize / terminal:write (keystrokes)
        T-->>B: terminal:data (output)
        B->>T: terminal:sync {fileIds?} (after a save: that file; other changes: everything)
        T->>F: GET /:id for each id (or GET /tree/:projectId), then write what changed
        T-->>B: terminal:synced
        Note over T: every 3 s, tracked files edited in the shell
        T->>F: POST /update/:id {content, baseUpdatedAt}
        T-->>B: terminal:files-changed {fileIds} (the IDE reloads them)
        Note over B,T: a dropped connection keeps the shell 60 s; init with the resumeToken reattaches it
        T-->>B: terminal:exit {exitCode, reason} (shell exited, or idle timeout)
    end
```

React preview
1. In the terminal, run `npm install`, then `npm run dev`.
2. Vite starts on `localhost:5174`, because 5173 is taken by our own frontend.
3. The user opens that URL in a new browser tab.

This **only works when everything runs on the user's own machine.** On AWS the dev server runs inside the Fargate task, and nothing routes to it. Production React preview is **out of scope** (see PRD). A future design would either proxy `/preview/<sessionId>/*` to the sandbox's port or bundle in the browser (esbuild-wasm or Sandpack).

### 6.5 Buying credits

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser (/plan)
    participant G as Gateway
    participant P as Payment
    participant Z as Razorpay
    participant A as Auth
    B->>G: POST /api/payment/create {plan:"pro"}
    G->>P: proxy + x-user-id
    P->>Z: orders.create {amount:29900, notes:{userId,plan}}
    P->>P: Payment{status:created, credits:500}
    P-->>B: 201 {order, plan, keyId}
    B->>Z: new Razorpay({...}).open() — user pays
    Z-->>B: handler({razorpay_order_id, razorpay_payment_id, razorpay_signature})
    B->>G: POST /api/payment/verify {…}
    G->>P: proxy + x-user-id
    P->>P: HMAC check (timingSafeEqual) → atomic created→paid
    P->>A: POST /internal/credits/add {userId: payment.userId, credits:500, referenceId: payment._id}
    A-->>P: {credits}
    P-->>B: 200 {message, credits} → getMe()
```

## 7. Data

All schemas, indexes and Redis keys are in [database-design.md](database-design.md). The key points:

- `User.credits` is authoritative, and changes only through atomic `$inc`. The copy in `session:*` is a cache.
- `File` is an adjacency-list tree. Each project has exactly one root, and sibling names are unique.
- `Payment` goes `created → paid | failed` and stores `creditsAppliedAt` for safe retries.

## 8. Reliability and consistency

| Concern | Approach |
|---|---|
| Two services both write (credits) | Credit adds are idempotent on `referenceId` through the ledger's unique index. Payment verify is safe to call again. |
| Credit race (two AI requests at once) | `findOneAndUpdate({ credits: { $gte: amount } }, { $inc })` is atomic per document, so the balance never goes negative. |
| Credits charged but the AI failed | Refund when the run fails before any write event. Once a file has been written, the request counts as used. |
| Payment captured but the browser closed before verify | P2: Razorpay webhook `payment.captured`. Meanwhile, verify can be retried while `creditsAppliedAt` is null. |
| Long-lived connections behind proxies | SSE heartbeat every 15 s. Socket.IO's own ping is 25 s. The ALB idle timeout is raised to 300 s. |
| Redis outage | Login and `protect` fail (503). Project lists fall back to Mongo if Redis errors. |
| Terminal task restarts | Workspaces are lost, and the client reconnects and re-runs init. Users must save in the editor; terminal-only files are temporary. |
| Health checks | Every service, the gateway included, exposes `GET /health`; none of them needs a session or calls another service. The ALB checks the gateway at `GET /`. In docker compose every backend service has a healthcheck on it (`node -e "fetch(…)"`; the images have no curl), and the gateway starts only once all six services are healthy. |
| Graceful shutdown | `backend/shared/shutdown.js`, used by every service. On SIGTERM or SIGINT: stop accepting connections, run the service's hooks (payment: stop the reconcile job and wait for its run; terminal: kill every shell, then close Socket.IO; gateway: close terminal WebSockets; ai: abort running chats, which refund unless a file was written and end with an `error` event), let other requests in flight finish for up to 8 s while idle connections are closed, then close MongoDB and Redis and exit 0. A hard timer exits 1 at 9.5 s, inside compose's `stop_grace_period: 10s`. Compose runs `init: true` (tini forwards signals and reaps the shells' zombies) and stops `ai` and `payment` before `auth`, so their last credit calls still land. |
| Slow or hung services | The gateway gives up after 30 s without a byte from a service (`504 UPSTREAM_TIMEOUT`), except for AI chats and the terminal WebSocket. |
| Orphaned data | Project delete soft-deletes the files before it deletes the project, and a TTL purge of soft-deleted files after 30 days is ready but not enabled yet. The terminal sweep deletes unused workspaces after 24 h. |
| Logging | `morgan` HTTP logs to stdout, collected by CloudWatch Logs (`/ecs/<service>`). Never log tokens, cookies or file contents. |

## 9. Security model

**Trust boundaries**
- The browser is untrusted.
- The gateway is the only public component and the only place that reads cookies.
- Services trust `x-user-id`, and `x-internal-key` for privileged routes.
- The terminal shell is **untrusted code execution** and must be contained.

| Threat | Control |
|---|---|
| A forged `x-user-id` from the internet | The gateway strips inbound `x-user-id` and `x-internal-key`. On AWS only `alb-sg` reaches port 8000, and 8001–8006 accept only `ecs-sg`. |
| A user crediting themselves (for example through a public `/user/add-credits`) | Credit routes moved under `/internal/*`, the gateway blocks `/internal`, and `x-internal-key` is required |
| IDOR on projects and files | Every query is filtered by `owner = x-user-id`. A non-owner gets 404. |
| Terminal opened for someone else's project (if the client's `userId` were trusted) | The gateway authenticates the WebSocket upgrade and injects `x-user-id`. The terminal ignores payload `userId`, and the file tree fetch is owner-scoped. |
| The shell reading service secrets (if it were given `{...process.env}`) | The pty env is an **allowlist**: `PATH`, `HOME`, `TERM=xterm-256color`, `LANG`, `USER`. The terminal task holds no DB or payment secrets at all. |
| The shell calling internal services directly (`curl http://file:8003/tree/<id> -H 'x-user-id: <anyone>'`) | The terminal task sits inside `ecs-sg`, so its shell can reach ports 8001–8006 and forge any identity. The env allowlist does **not** stop this. The fix is the P2 sandbox: shells run in their own security group with no route to `ecs-sg`. **Until then the terminal is not safe on a shared deployment**: run it locally, or deploy it only for a private demo whose URL isn't shared (D4). |
| The shell escaping into other users' workspaces or the host | P1: an unprivileged OS user, `cwd` locked to the workspace, idle and CPU timeouts. **P2 (required before public launch): one container per session** (Fargate task, gVisor or Firecracker) with no IAM role and egress limited to the npm registry. |
| Path traversal while writing the tree to disk | Name rules (no `/`, `\`, `..`), plus a `path.resolve` check that every path stays inside `WORKSPACE_ROOT/<userId>/<projectId>` |
| Stealing a session cookie | `httpOnly`, `secure` in production, `sameSite` (§1.2 of the API doc). Random UUID ids with a 7-day lifetime. |
| CSRF | SameSite cookies. Same-origin deployment is recommended. State-changing routes take JSON bodies (`Content-Type: application/json`, which needs a CORS preflight). |
| Forging a payment | HMAC-SHA256 checked with `timingSafeEqual`, an atomic status change, and credits going to `payment.userId` only |
| Prompt injection through project files | Tools are scoped to one project, and the agent has no shell, no network tools and no access to secrets. The worst case is damage to the user's own project files. |
| Secrets in git or images | `.gitignore` and `.dockerignore` exclude `.env*` and `serviceAccountKey.json`. In production, ECS task definitions read secrets from Secrets Manager. |
| AWS root keys | Use an IAM user or role with ECR and ECS permissions, never root access keys |
| Abuse and cost | Credits act as a rate limit on AI use. Rate limits at the gateway (Redis, fail open, no new dependency): login 10/min per IP, AI chat 6/min per user (before any charge), project create 20/min per user; `terminal:init` 10/min per user in the terminal service. Caps on terminal sessions per user. Not yet: payment create. Behind CloudFront and the ALB, `trust proxy` must count both hops, or every user behind one CloudFront edge shares a login bucket. |

## 10. Deployment

### 10.1 Local

- `docker compose up -d redis` (Redis on 6379).
- Each service runs `npm run dev`, and the frontend runs `npm run dev` on 5173.
- MongoDB is Atlas, with one DB per service, or a local `mongo` container.
- `VITE_SERVER_URL` and `VITE_TERMINAL_SERVICE_URL` are both `http://localhost:8000`.

### 10.2 AWS (region `ap-south-1`)

```mermaid
flowchart TB
    U["Users"] --> CF1["CloudFront 'codenexus-frontend'<br/>S3 origin · SPA errors 403/404→/index.html 200"]
    U --> CF2["CloudFront 'codenexus-backend'<br/>ALB origin (HTTP) · CachingDisabled · AllViewer · all methods"]
    CF1 --> S3[("S3 codenexus-frontend<br/>Vite dist/")]
    CF2 --> ALB["ALB codenexus-alb :80<br/>alb-sg · TG codenexus-tg (IP, :8000, health /)"]
    subgraph VPC["VPC codenexus (2 AZ, public subnets, no NAT)"]
        ALB --> GWs
        subgraph ECS["ECS Fargate cluster codenexus-backend · Service Connect ns 'codenexus' · ecs-sg"]
            GWs["gateway-service :8000<br/>client-only"]
            AUs["auth :8001"]
            PRs["project :8002"]
            FIs["file :8003"]
            AIs["ai :8004"]
            TEs["terminal :8005"]
            PAs["payment :8006"]
        end
        GWs --> AUs & PRs & FIs & AIs & TEs & PAs
        RC[("ElastiCache Redis OSS<br/>cache.t4g.micro + 1 replica · redis-sg")]
    end
    GWs & AUs & PRs --- RC
    ECS --> ATLAS[("MongoDB Atlas")]
    ECS --> EXT[("OmniRoute · Groq · Razorpay · Firebase")]
    ECR[("ECR: gateway, auth-service, …")] -. images .-> ECS
```

Steps. The checklist is in [implementation-plan.md](implementation-plan.md) Phase 11.
1. **Images.**
   - One Dockerfile per service. The build context is `backend/`, because the services need `shared/`.
   - Build with `docker build --platform linux/amd64 -t <name> -f services/<svc>/Dockerfile .`.
   - Push to private ECR repos: `gateway`, `auth-service`, `project-service`, `file-service`, `ai-service`, `terminal-service`, `payment-service`.
2. **Network.**
   - VPC `codenexus` (created with "VPC and more", 2 AZs, no NAT gateway). Tasks run in public subnets with public IPs, so they can reach Atlas and the outside APIs without NAT.
   - Security groups:
     - `alb-sg`: 80 and 443 from anywhere
     - `ecs-sg`: 8000 from `alb-sg`; 8001–8006 from `ecs-sg`
     - `redis-sg`: 6379 from `ecs-sg`
3. **Redis.** ElastiCache Redis OSS `codenexus` (no TLS, so `redis://`; backups off). `REDIS_URL=redis://<primary-endpoint>:6379`.
4. **ECS.**
   - Fargate cluster `codenexus-backend` with task definitions `<svc>-task` (execution role `ecsTaskExecutionRole`, and an `/ecs/<svc>` log group created first).
   - Service Connect namespace `codenexus`. Each backend service is client+server with a DNS name (`auth`, `project`, `file`, `ai`, `terminal`, `payment`). The gateway is client-only.
   - Autoscaling: 1–5 tasks at 70% CPU.
   - **The terminal stays at exactly 1 task** until a sticky-session or per-session sandbox design exists. Each socket's pty lives on one task, and Socket.IO with WebSocket-only transport needs no sticky sessions while there is a single task.
5. **Gateway service.** Attached to ALB `codenexus-alb`, with target group `codenexus-tg` (IP type, port 8000) and health check `/`.
6. **HTTPS.**
   - The ALB speaks only HTTP:80, so CloudFront sits in front of it.
   - The backend behavior uses **CachingDisabled** (otherwise `/api/me` would be cached for everyone), origin request policy **AllViewer** (forwards cookies and the WebSocket headers) and all HTTP methods.
7. **Frontend.**
   - `npm run build` with the production `VITE_*` values, then upload `dist/` to S3 `codenexus-frontend`.
   - CloudFront with OAC and default root `index.html`.
   - SPA fallback, with two distributions: custom error responses **403 and 404 → `/index.html`, status 200**. Mapping only 404 isn't enough: S3 returns 403 for missing keys under OAC.
   - In the single-distribution layout, see below: custom error responses must **not** be used.
8. **Wiring.**
   - The gateway's `FRONTEND_URL` is the frontend CloudFront URL.
   - Add the frontend domain to Firebase → Authentication → Settings → **Authorized domains**.
   - Allow the ECS tasks in Atlas network access. Their public IPs change, so either use `0.0.0.0/0` with a strong password, or use NAT with an Elastic IP.

**Recommended topology change**
- Use a **single CloudFront distribution**: default behavior → S3, and `/api/*` plus `/socket.io/*` → ALB.
- Frontend and backend then share one origin. The cookie becomes first-party (`SameSite=Lax`), CORS disappears, and `VITE_SERVER_URL` can be `""`.
- With two `*.cloudfront.net` hosts, the cookie is **third-party**: `cloudfront.net` is on the Public Suffix List. Safari and Chrome's third-party-cookie blocking then break login.
- A custom domain (`app.example.com` and `api.example.com`) also fixes this.
- **SPA fallback in a single distribution.**
  - Custom error responses apply to the **whole distribution**, not per behavior. They would turn every API 403 or 404 (including the "not owned → 404" rule and the `/internal` block) into `200 index.html`.
  - So set no custom error responses. Instead, attach a CloudFront Function (viewer request) to the default S3 behavior that rewrites any URI without a file extension to `/index.html`.

**Cost note.** The ALB, seven always-on Fargate tasks, ElastiCache with a replica and two CloudFront distributions cost real money even with no traffic. For a demo, scale services to 0 when idle, or run everything on one EC2 instance with docker compose.

## 11. Scaling notes

| Component | How it scales | Limit |
|---|---|---|
| gateway, auth, project, file, payment | Horizontally, since they are stateless | Mongo connections: keep the pool small (`maxPoolSize: 10`) |
| ai | Horizontally. Each request is one long SSE connection (seconds to minutes). | LLM rate limits and cost. ALB/CloudFront timeouts, handled with heartbeats. |
| terminal | **Vertically only, for now** | Each pty is a real process on one task. Scaling out needs sticky routing, or better, one sandbox per session (P2). |
| Redis | One primary and one replica | Tiny working set (sessions and list caches) |
| MongoDB | Atlas tiers | `files.content` holds full file text. Large projects mean large tree responses; P2 is to leave `content` out of `/tree`. |

## 12. Design decisions

Every row compares an alternative (a simpler approach, or how an earlier version of this app worked) with this design, and says why. Implement the "This design" column.

| # | Area | Alternative | This design | Why |
|---|---|---|---|---|
| 1 | Credit APIs | `POST /user/add-credits` and `/user/deduct-credits` on the auth router, public at `/api/auth/user/*` | `/internal/credits/{add,deduct}`, blocked at the gateway, requires `x-internal-key` | Anyone could give themselves unlimited credits |
| 2 | Terminal auth | `userId` comes from the client's `terminal:init`. The WebSocket proxy skips `protect`. Dev connects straight to `:8005`. | The gateway authenticates the upgrade and injects `x-user-id`. The client always connects through the gateway. | Anyone could open a shell on any project |
| 3 | Terminal env | `env: { ...process.env }` | An allowlisted env | The shell could read the MongoDB URI, Razorpay secret and so on |
| 4 | Terminal sandbox | A shell on the service host | P1: unprivileged user and limits. P2: a per-session container. | It runs code from anyone on the internet |
| 5 | Chat without credits | `deductCredits` errors are swallowed and the AI runs anyway | `402 INSUFFICIENT_CREDITS` before streaming, and a refund if the run fails before any write | Otherwise the credit system would be decorative |
| 6 | Session refresh on credit change | Rebuilds the session from `select("credits")`, which wipes name, email and avatar and resets the TTL | Get, merge and `SET … KEEPTTL` | Users would lose their name and avatar after their first AI call |
| 7 | Sessions per user | `userSession:<userId>` holds one id | A `userSessions:<userId>` set | A second device would show stale credits |
| 8 | Payment verify | Credits the caller's userId with no atomic transition. A crash after `paid` loses the credits. Plain `===` compare. | Credits `payment.userId`, atomic `created→paid`, `creditsAppliedAt`, idempotent add, `timingSafeEqual` | Double credits, lost credits, timing leak |
| 9 | Add-credits math | `user.credits = user.credits + n; save()` | `$inc` | Lost updates when requests race |
| 10 | Plan copy | Monthly wording, such as `/month` | One-time packs that never expire. The copy says so. | The system never resets credits |
| 11 | Current plan | Free is hardcoded as `current: true` | No current-plan badge. Show the credit balance instead. | There is no subscription state |
| 12 | Credits in the UI | Fetched only at login | `getMe()` after AI `done` and after payment verify | The sidebar would show stale credits |
| 13 | History trimming | `slice(-12)` | Cut only at safe boundaries | Orphaned `tool_calls` cause provider 400 errors |
| 14 | Recursion limit | 40 | `AI_RECURSION_LIMIT`, default 80, with a friendly error | Large React apps hit the limit |
| 15 | Client disconnect | Stops reading, but the graph keeps calling the LLM | `AbortController` signal | Paying for tokens nobody receives |
| 16 | SSE through proxies | No heartbeat | `: ping` every 15 s, ALB idle timeout 300 s | CloudFront cuts origin reads after 30 s |
| 17 | CloudFront backend | Default cache policy | CachingDisabled, AllViewer, all methods | The `/api/me` response could be cached |
| 18 | Two CloudFront domains | Frontend and backend on separate `*.cloudfront.net` hosts with `SameSite=None` | One distribution, or a custom domain | Third-party cookie blocking breaks login |
| 19 | SPA fallback | Custom error responses 400 and 404 → index.html | Two distributions: 403 and 404 → index.html on the frontend distribution. Single distribution: a CloudFront Function rewrite, with no custom error responses. | S3 returns 403 for missing keys. Error responses apply to the whole distribution, so in a single distribution they would turn API 404s into `index.html`. |
| 20 | Cookie option typo | `samesite` | `sameSite` | Express ignores the lowercase key |
| 21 | Docker | `FROM node` (latest), no `.dockerignore` | `node:24-bookworm-slim` (plus `python3 make g++` for node-pty), `.dockerignore` | Builds that can't be reproduced. `.env` and keys baked into images. Node 20 reached end-of-life in April 2026. |
| 22 | Secrets | Plain-text task env, root access keys, committed `serviceAccountKey.json` | Secrets Manager, an IAM user or role, base64 env var | Credential leaks |
| 23 | Unused Mongo DBs | The ai and terminal services connect to `/ai` and `/terminal` | No connection | They have no models |
| 24 | Terminal sync | Writes the tree on top of old files | Manifest sync: write the tree, delete files removed since the last sync, keep `node_modules`; path, name and symlink checks | Files deleted in the editor would stay on disk. A full wipe (the original plan) also deleted `node_modules` on every open. Prevents path traversal. |
| 25 | File names | No duplicate check. `split(".").pop()` for the extension. | A unique partial index and correct extension parsing | Duplicate `index.html` files. `Dockerfile` would get the wrong extension. |
| 26 | Project delete | Files left orphaned | Cascade a soft delete through the file service | Storage leak |
| 27 | Folder delete | Only the folder is marked | All descendants are marked | Orphaned children |
| 28 | Project cache | No TTL, and starring clears one key | 1 h TTL, and both keys are cleared on every write | Stale lists |
| 29 | Common mistakes | Missing `await verifyIdToken`, cache returned unparsed, `toString` without `()` in `buildTree`, `userId` undefined in toggleStar and delete | Each one is avoided | Each one is a correctness bug |
| 30 | Docker images | Unpinned base image, `npm install`, root user, `npm start` | `node:24-bookworm-slim`, `npm ci --omit=dev`, `USER node`, `backend/.dockerignore`, `CMD ["node", "index.js"]`; compose profile `full` | Reproducible builds, no `.env` in any layer, and SIGTERM reaches Node |
| 31 | Bind address | Every service listens on all interfaces | `127.0.0.1` in development, `0.0.0.0` in production; `HOST` overrides | Internal services (which trust `x-user-id`) aren't reachable from the LAN during development |
| 32 | Running without credentials | Needs Firebase, OpenRouter and Razorpay keys from the start | `LLM_PROVIDER=mock` (a scripted model) and the Firebase Auth emulator, both development only and refused in production; 503 `AI_NOT_CONFIGURED` / `PAYMENTS_NOT_CONFIGURED` when keys are missing | The whole app can be built and tested before keys exist |
| 33 | AI payloads | Tool results and SSE events echo full file content | Summaries without `content`; the client re-fetches open files | Smaller model context and stream |
| 34 | Preview | `srcdoc` iframe | Sandboxed without `allow-same-origin`, plus an in-memory storage shim | Previewed code can't read the app's session or storage |
| 35 | Dev watcher | `nodemon` | `node --watch` | Built into Node, one less dependency |
| 36 | LLM provider | OpenRouter with one model (`deepseek/deepseek-chat`) | OmniRoute models first, then Groq, in one `FallbackChatModel`: each agent step goes to the next model when one fails, with cooldowns (§5.1). `maxRetries: 0`, a per-call timeout, `useResponsesApi: false`. OpenRouter is removed. | The user's choice (D1). One missing, rate-limited or unreachable model no longer fails a paid request. |
| 37 | Terminal file sync | Files are written to disk only when the terminal starts | `terminal:sync` re-syncs the running shell after every file change in the IDE | Files the AI created after the shell started were missing, so `npm install` after an AI build failed |
| 38 | Shutdown and health | The process dies on SIGTERM; no gateway health route | Graceful shutdown in every service (`shared/shutdown.js`), compose healthchecks, `init: true`, `stop_grace_period` | A deploy cut AI streams without a refund and left the terminal's shells behind |
| 39 | Rate limits | None | Redis fixed windows at the gateway (login, chat, project create), in memory for `terminal:init`; `429 RATE_LIMITED`, fail open | Login and chat floods, and project-create spam |
| 40 | Project order and star | Opening a project bumps `updatedAt`; the star toggle reads, flips and saves | `timestamps: false` on open and star; an atomic update pipeline for the star; file changes "touch" the project | Opening reordered the dashboard, and two quick clicks could lose a toggle |
| 41 | Project delete order | Delete the project, then (best effort) its files | Files first (502 keeps the project), project, files again; a TTL purge of soft-deleted files (implemented, not enabled yet) | A failed cascade left the files live forever, and soft-deleted files were never removed |
| 42 | Logout | `GET /api/auth/logout` | `POST` only | A `GET` can be triggered by a link or an image on another site |
| 43 | Terminal connection | A disconnect kills the shell; the terminal starts with the IDE | The shell outlives a dropped connection for `TERMINAL_REATTACH_MS` (60 s); `terminal:init` with the `resumeToken` (bound to user and project) reattaches it and replays missed output, a reload too. The socket opens only once the terminal is first visible | A Wi-Fi blip or a reload killed `npm run dev`; users who never open the terminal cost a shell |
| 44 | Terminal sync direction | Disk only receives files | Two-way for tracked files: a shell edit is saved back with `baseUpdatedAt` and announced with `terminal:files-changed`; the editor wins when both changed. `terminal:sync {fileIds}` syncs only a saved file | `npm install` rewriting `package.json` was overwritten by the next sync; a save re-synced the whole project |
| 45 | Monaco | `@monaco-editor/react` loads Monaco from the jsDelivr CDN | `monaco-editor` bundled by Vite (lazy chunk, workers from our origin), prefetched while the dashboard is idle | A blank editor for seconds on first open, no editor offline, a third-party script in the IDE |
| 46 | Moving files | Not possible | `POST /api/file/move/:id {parentId}`, drag and drop and "Move to…" in the explorer; `updatedAt` unchanged | Reorganising a project meant recreating files by hand |
| 47 | First load | Every page, Firebase and the full animation library in one 571 kB entry | Lazy routes (`src/routes.js`), Firebase imported on the login page only, `LazyMotion`, a cached vendor chunk; Razorpay's script loaded on `/plan` | 572 → 370 kB of JavaScript before the first paint |
| 48 | Preview updates | The iframe rebuilds on every keystroke | Rebuild 500 ms after typing stops (or on save), and CSS-only changes swapped into the running page | The preview flashed, scrolled to the top and lost its state while typing |

## 13. Open decisions

| # | Decision | Default until decided |
|---|---|---|
| D1 | LLM provider and model | **Decided:** OmniRoute first (`OMNIROUTE_MODELS`), Groq as the fallback (`GROQ_MODELS`), no OpenRouter, all behind `utils/llm.js` (§5.1, §12 #36) |
| D2 | Build order: everything at once, or phase by phase with a review at each | Phase by phase (implementation plan) |
| D3 | Hosting: AWS with two CloudFront distributions, AWS with one, or a cheaper single-VM option | AWS with a single CloudFront distribution |
| D4 | Terminal on AWS before the sandbox exists | Local use, plus at most a private demo whose URL isn't shared, until the P2 sandbox exists (§9) |
| D5 | Credit cost per AI request | 10 credits, flat (`AI_CREDIT_COST`) |
| D6 | Persist chat history | Not yet (React state only) |
| D7 | Razorpay webhook | P2 |
