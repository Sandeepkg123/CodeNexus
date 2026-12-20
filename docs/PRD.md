# PRD — CodeNexus

> **Status:** draft v1, 2026-12-20.
> **Scope:** auth, dashboard, projects, files, IDE, AI agent, terminal, credits, payments, responsive layout and AWS, plus what is needed to make it safe to deploy.
> Technical detail lives in [system-design.md](system-design.md), [api-design.md](api-design.md) and [database-design.md](database-design.md). Build order lives in [implementation-plan.md](implementation-plan.md).

---

## 1. Summary

CodeNexus is a **browser code editor with an AI coding agent**.

- You describe what you want, for example "a digital clock in HTML/CSS/JS" or "a React landing page". The agent creates and edits the project's files for you, and you watch the file tree fill in live.
- You can then edit the code yourself in a VS Code-style editor, preview it, and run it in a built-in terminal.
- Each AI request costs credits. New users get 100 free, and can buy more through Razorpay.

## 2. Goals

| # | Goal | Measured by |
|---|---|---|
| G1 | A new user goes from sign-in to a working AI-generated web page in **under 3 minutes** | Time from first login to the first successful `done` event |
| G2 | The agent builds complete, runnable small projects: static HTML/CSS/JS, and React + Vite | Share of chats that end in `done` with at least one file written. Manual QA on 10 standard prompts. |
| G3 | Credits are accurate and can't be bypassed | Zero chats served at 0 credits. Zero double credits in payment tests. |
| G4 | Ships to AWS and works over HTTPS | Production smoke test passes (Phase 11 checklist) |
| G5 | The code matches its documented contracts | Routes, ports, event names and response shapes match api-design.md |

## 3. Non-goals (v1)

- Real-time collaboration and multi-cursor editing.
- Git integration, GitHub import, or ZIP export. ZIP export is listed as P2.
- Production preview of React dev servers. React preview works only in local development (§7.7).
- Custom domains, teams and organizations, role-based permissions. The "Team" plan is only a bigger credit pack.
- Monthly subscriptions or recurring billing.
- Mobile code editing parity. Mobile gets a usable layout, but desktop is the target.
- Languages beyond what the browser preview and a bash shell can run.

## 4. Users

| Persona | Description | Main need |
|---|---|---|
| **Learner / student** (primary) | Learning to build web apps. Knows some JS. | See an AI agent build real files, and understand and run them |
| **Indie maker** | Wants quick prototypes and landing pages | Speed: prompt → working page → tweak → copy out |
| **Developer, evaluating** | Curious about agentic coding tools | Transparency: which files the agent touched, and editable output |

## 5. User journeys

1. **First run**
   1. Land on `/`.
   2. Click "Continue with Google".
   3. Arrive at the dashboard, with 100 credits shown in the sidebar.
   4. Click "New project", then enter a name and description.
   5. The project page opens with an empty root folder.
2. **Build with AI**
   1. Type "Create a digital clock using HTML, CSS and JS".
   2. "AI is working…" appears, followed by pills: *Created file · index.html*, *Created file · style.css*, *Created file · script.js*.
   3. The explorer updates after each pill.
   4. A summary message arrives.
   5. The credits drop by 10.
   6. The user opens Preview and sees the clock.
3. **Iterate**
   1. "Make the clock dark mode with a glow."
   2. The agent reads the files, then updates `style.css` (*Updated file · style.css*).
   3. The user edits a line in Monaco and clicks Save.
4. **React app**
   1. "Build a React landing page with Vite."
   2. The agent creates the `package.json`, `vite.config.js`, `index.html` and `src/*` files.
   3. In the terminal: `npm install`, then `npm run dev`.
   4. Local only: open `localhost:5174` in a new tab.
5. **Out of credits**
   1. A chat attempt at 0 credits shows "You're out of credits", with an "Upgrade" button that goes to `/plan`.
6. **Buy credits**
   1. On `/plan`, choose Pro (₹299). The Razorpay Checkout modal opens.
   2. Pay. The modal closes and a success toast shows.
   3. The sidebar shows the balance plus 500.
7. **Manage projects**
   1. On the dashboard, star or unstar a project; it appears under Starred.
   2. Delete a project after confirming; it disappears along with its files.
   3. Search projects by name.

## 6. Plans and credits

| Plan | Price (INR) | Credits | How you get it |
|---|---|---|---|
| Free | ₹0 | **100** | Automatic at signup, once |
| Pro | **₹299**, one-time | **500** | Razorpay Checkout. Badge: "Most popular". |
| Team | **₹799**, one-time | **2 000** | Razorpay Checkout |

Rules
- **Cost:** 1 AI chat request costs **10 credits** (`AI_CREDIT_COST`), however many files it touches. *Open decision: token-based pricing later.*
- **Packs stack.** Buying Pro twice adds 1 000.
- **Credits never expire and never reset.**
  - The plan page must not show "/month" or say that credits reset or expire. That would be **wrong** for this system.
  - Copy for the plan page footer: *"One-time credit packs. Credits never expire. 1 AI request = 10 credits."*
- **When credits are deducted:** when a request starts, after validation.
- **Refunds:** automatic if the request fails before the AI writes any file.
- **Paying with no credits:** a request at fewer than 10 credits is refused with an upgrade prompt; the AI never runs.
- **What the UI shows:** the balance in the sidebar ("AI credits" card), refreshed after every AI request and every purchase.
- **Plan badges:** no "Current plan" badge, because there is no subscription state. Free is labelled "Included".
- **Test mode:** Razorpay test keys until there is an explicit decision to go live. Live mode needs KYC and a business account.

## 7. Functional requirements

Priority key:
- **P0** must ship (core features plus critical safeguards)
- **P1** should ship (correctness and polish)
- **P2** later

### 7.1 Authentication

| ID | Requirement | Pri |
|---|---|---|
| AUTH-1 | Sign in with Google (Firebase popup). First login creates the account with 100 credits. | P0 |
| AUTH-2 | The session lasts 7 days, in an httpOnly cookie. Reloading keeps the user signed in. | P0 |
| AUTH-3 | Logout clears only this device's session | P0 |
| AUTH-4 | Every route except `/` requires a session. Without one, the user is redirected to `/`. | P0 |
| AUTH-5 | Several devices can be signed in at once, and all of them see the right credit balance | P1 |

### 7.2 Dashboard

| ID | Requirement | Pri |
|---|---|---|
| DASH-1 | Sidebar with the logo, nav (All projects, Starred), "Upgrade now", the AI credits card, and the user's avatar and name with logout | P0 |
| DASH-2 | Project grid with cards showing name, description, "updated x ago", a star toggle and delete | P0 |
| DASH-3 | "New project" modal (name required, description optional). It creates the project and its root folder, then opens it. | P0 |
| DASH-4 | Starred tab shows only starred projects | P0 |
| DASH-5 | Search filters cards by name, on the client | P1 |
| DASH-6 | Empty states for no projects and no starred projects | P1 |
| DASH-7 | Delete asks for confirmation. Clicking delete doesn't open the card (`stopPropagation`). | P0 |
| DASH-8 | **Responsive.** Below `md`, the sidebar becomes a drawer: a Menu button, a blurred backdrop that closes it, the panel at about 72% width, and an X button. The grid has 1, 2, 3 or 4 columns at the base, `sm`, `lg` and `xl` breakpoints. The header stacks on mobile, and "New project" is full width there. | P0 |

### 7.3 Project page (IDE)

| ID | Requirement | Pri |
|---|---|---|
| IDE-1 | Layout: top bar (project name, back, panel toggles), activity bar, file explorer, editor area with tabs, AI chat panel, bottom panel with the terminal. **All panels start open.** | P0 |
| IDE-2 | Explorer shows the tree, sorted with folders first and then by name, with icons by file type. Folders expand and collapse. | P0 |
| IDE-3 | Right-click menu: New file, New folder, Rename, Delete. Delete asks for confirmation; deleting a folder removes everything in it. | P0 |
| IDE-4 | Duplicate names in the same folder show an inline error | P1 |
| IDE-5 | Clicking a file opens it in a Monaco tab with syntax highlighting chosen by language. Tabs can be closed, and unsaved tabs show a dot. | P0 |
| IDE-6 | Save button and Ctrl/Cmd+S persist the file | P0 (button), P1 (shortcut) |
| IDE-7 | Preview: an iframe built from `index.html`, with the linked CSS and JS inlined. It has a Refresh button and a full-screen mode. | P0 |
| IDE-8 | When the AI changes a file that is open in a tab, the tab reloads it. If the tab has unsaved local edits, ask the user first. | P1 |
| IDE-9 | Mobile: bottom tabs switch between Files, Editor, AI and Terminal | P1 |

### 7.4 AI agent

| ID | Requirement | Pri |
|---|---|---|
| AI-1 | The chat panel has a message list (user messages right-aligned with a User icon; assistant messages with a Bot icon on a sky→violet gradient), an input and a Send button. Enter sends; Shift+Enter adds a new line. | P0 |
| AI-2 | Responses **stream**: "AI is working…" with a spinner while running, then the assistant text | P0 |
| AI-3 | Every file action appears as a pill. Created folder (sky, FolderPlus), Created file (FilePlus2), Updated file (amber, FilePen), Deleted file (red, FileMinus). Each pill shows the file name. | P0 |
| AI-4 | The file tree refreshes after each file action, while the agent is still running | P0 |
| AI-5 | The agent can see the project's structure, read files, and create, update or delete files and folders, **only inside the current project** | P0 |
| AI-6 | The agent builds complete projects: static (`index.html`, `style.css`, `script.js` at the root) and React + Vite (a `package.json` with `vite` and `@vitejs/plugin-react`, the config, `index.html`, `src/main.jsx`, `src/App.jsx`) | P0 |
| AI-7 | The agent remembers the last few turns of the conversation. History is kept while the page stays open. | P0 |
| AI-8 | A request at fewer than 10 credits is refused before the AI runs, with an upgrade prompt | P0 |
| AI-9 | Credits are refunded if the request fails before any file is written | P1 |
| AI-10 | Errors show in the chat as an error bubble, and the input is re-enabled | P0 |
| AI-11 | A Stop button cancels a running request: the stream is aborted and the server stops calling the LLM | P1 |
| AI-12 | Chat history persists across reloads, per project | P2 |
| AI-13 | Undo an AI run (a snapshot before the run) | P2 |

### 7.5 Terminal

| ID | Requirement | Pri |
|---|---|---|
| TERM-1 | The bottom panel has a real shell (bash) whose working directory holds the project's files | P0 |
| TERM-2 | Supports colors (`xterm-256color`), resizing to fit the panel, a 5 000-line scrollback and copy/paste | P0 |
| TERM-3 | Header shows a status dot (green "Terminal connected" or red "Terminal disconnected") and a Clear button | P0 |
| TERM-4 | Reconnecting after a drop starts a fresh shell with the latest saved files | P0 |
| TERM-5 | The terminal opens only for the signed-in user's own projects | P0 |
| TERM-6 | The shell can't see server secrets or other users' files | P0 locally (env allowlist and ownership). P2 for a shared deployment: the full sandbox, because until then the shell can call internal services directly. |
| TERM-7 | An idle session closes after 30 minutes. A user can have at most 2 terminals open. | P1 |
| TERM-8 | Files created in the terminal (for example by `npm create`) sync back to the explorer | P2 |

### 7.6 Payments

| ID | Requirement | Pri |
|---|---|---|
| PAY-1 | `/plan` shows Free, Pro and Team cards with price, credits, features and a CTA, with staggered animation and a Back button | P0 |
| PAY-2 | Clicking Pro or Team opens Razorpay Checkout for that plan's price | P0 |
| PAY-3 | Credits are added only after the server verifies the payment signature | P0 |
| PAY-4 | One payment adds credits **exactly once**, even if verify is called twice or retried | P0 |
| PAY-5 | On success, show a toast and update the balance at once. On failure or dismissal, show a toast and add no credits. | P0 |
| PAY-6 | If the payment succeeded but adding credits failed, tell the user "Credits will be added shortly" and let them retry | P1 |
| PAY-7 | Payment history page | P2 |
| PAY-8 | Razorpay webhook as a fallback when the browser closes mid-payment | P2 |

### 7.7 Preview scope (explicit)

| Project type | Local dev | Deployed (AWS) |
|---|---|---|
| Static HTML/CSS/JS | iframe preview ✅ | iframe preview ✅ |
| React + Vite | Terminal `npm install && npm run dev`, then open `localhost:5174` ✅ | ❌ not supported in v1. The UI should say "Run locally to preview React apps". |

## 8. Non-functional requirements

| Area | Requirement |
|---|---|
| Performance | Dashboard data in under 500 ms p95 (cached). Tree load in under 500 ms for 200 files. First AI event (`start`) in under 1 s. First `file_*` event usually in under 15 s, depending on the model. |
| Streaming | Streams of 5 minutes or more survive CloudFront, the ALB and the gateway (heartbeats) |
| Security | All items in [system-design §9](system-design.md#9-security-model). The P0 items are hard launch gates. |
| Privacy | Logs never contain tokens, cookies, file contents or payment signatures. Users can delete projects, and files go with them. |
| Availability | Single region (`ap-south-1`). Each service autoscales 1–5 tasks, except the terminal, which runs 1. |
| Compatibility | The latest Chrome, Edge, Firefox and Safari. Mobile layout at 360 px and up. |
| Cost guardrails | Credits cap AI spend per user. Terminal idle timeout. A documented way to scale to zero for demos. |
| Maintainability | ESM everywhere. One `.env.example` per service. The API and DB docs stay in sync with the code. |

## 9. Screens

| Route | Screen | Key elements |
|---|---|---|
| `/` | Login | Logo, tagline, "Continue with Google" card (`p-6 sm:p-8`) |
| `/dashboard` | Dashboard | Sidebar or drawer, header (greeting with first name, search, New project), project grid, Starred tab |
| `/project/:id` | IDE | Explorer, tabs and Monaco, preview, AI chat, terminal |
| `/plan` | Plans | Three plan cards, Back, footer copy from §6 |

## 10. Success metrics (post-launch)

- **Activation:** at least 60% of new users finish an AI chat that writes at least one file on their first day.
- **AI success rate:** at least 90% of chats end with `done`, not `error`.
- **Conversion:** the share of users who buy at least one pack within 14 days. Baseline to be set.
- **Reliability:** fewer than 1% of SSE streams cut off by infrastructure (no `done` and no `error`).
- **Integrity:** 0 incidents of negative balances, double credits, or cross-user file access.

## 11. Release plan

| Milestone | Contents | Exit criteria |
|---|---|---|
| M1: Core editor | Auth, dashboard, projects, files, IDE, preview | Journeys 1, 3 and 7 work locally |
| M2: AI agent | AI service, AIChat, credits deduction | Journeys 2 and 5 work locally |
| M3: Terminal | Terminal service and panel, with an authenticated socket | Journey 4 works locally |
| M4: Payments | Payment service, `/plan`, internal credits | Journey 6 works in Razorpay test mode |
| M5: Responsive | Dashboard drawer and grid, mobile IDE tabs | Checked at 360, 768 and 1280 px |
| M6: Deploy | Docker, ECR, ECS, ElastiCache, ALB, CloudFront, S3 | Production smoke test (Phase 11) |
| M7: Hardening | Terminal sandbox, rate limits, webhook | Required before sharing the URL publicly |

## 12. Dependencies and risks

| Risk | Impact | Mitigation |
|---|---|---|
| A weak system prompt | Agent quality | Iterate on the prompt in `graph/prompt.js`. Keep a set of 10 test prompts. |
| LLM model quality, cost or outages (OmniRoute, then Groq) | Broken output, high spend or failed requests | The models are configurable (`OMNIROUTE_MODELS`, `GROQ_MODELS`), and a failing model hands the step to the next one. Track the success rate. D1 is decided. |
| Terminal = remote code execution | A security incident | P0 env allowlist and auth. P2 sandbox **before** public launch. Keep the deployed demo private until then. |
| Cross-site cookie blocking with two CloudFront domains | Login broken in Safari and Chrome | Single distribution or a custom domain (system-design §10) |
| AWS cost of always-on Fargate, ALB and ElastiCache | Surprise bills | Scale to zero. Set a budget alarm. |
| Razorpay live mode needs business KYC | Can't charge real money | Stay in test mode for v1 |

## 13. Open questions

1. **D1 (decided):** which LLM provider and model? OmniRoute first, Groq as the fallback, no OpenRouter.
2. **D2:** build all at once, or phase by phase with a review after each? Default: phase by phase.
3. **D3:** deploy with two CloudFront distributions or with a single one? Default: single.
4. **D5:** keep 10 credits per request, or price by tokens?
5. Should the Team plan be renamed (for example "Power"), since it has no team features?
6. Is MongoDB Atlas (free M0) OK for dev, and which tier for production?
