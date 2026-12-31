# CodeNexus

A browser code editor with a built-in AI coding agent. Describe what you want, watch the agent create and edit real project files, then change the code yourself, preview it and run it in a terminal.

> **Status:** works locally and in Docker Compose. It isn't deployed yet. Read [Current limits](#current-limits) before hosting it anywhere public.

- [Features](#features)
- [Clone and start](#clone-and-start)
- [Get your keys](#get-your-keys)
- [Try it without keys](#try-it-without-keys)
- [Run the backend in Docker](#run-the-backend-in-docker)
- [Troubleshooting](#troubleshooting)
- [Architecture](#architecture)
- [Current limits](#current-limits)
- [Documentation](#documentation)

## Features

- **AI agent:** reads, creates, edits and deletes files in your project, and shows its progress live. If one model fails, the next one takes over.
- **Editor:** Monaco with tabs, autosave, format on save, quick open (Ctrl+P) and search in all files (Ctrl+Shift+F).
- **File explorer:** create, rename, delete, and move by drag and drop.
- **Live preview:** HTML, CSS and JavaScript in a sandboxed frame.
- **Terminal:** a real shell for each project, kept in sync with the editor. It survives a page reload.
- **Accounts and credits:** Google sign-in, 100 free credits, and 10 credits per AI request.
- **Payments:** one-time credit packs through Razorpay.

## Clone and start

### What you need

- [Git](https://git-scm.com/) and [Docker](https://docs.docker.com/get-started/get-docker/) with Docker Compose
- [Node.js](https://nodejs.org/) 22 or newer
- Linux, macOS or Windows with WSL. On Linux and WSL, also install `python3`, `make` and a C++ compiler (`g++`), which the terminal service needs.

Run the commands below in **bash** or **zsh**. If you use fish, type `bash` first.

### 1. Clone the repository

```bash
git clone https://github.com/Sandeepkg123/CodeNexus.git
cd CodeNexus
```

### 2. Install the packages

```bash
(cd backend && npm run install:all)
(cd frontend && npm install)
```

### 3. Create the settings files

This copies every `.env.example` to a `.env` file, and leaves any `.env` you already have alone:

```bash
for d in backend/gateway backend/services/* frontend; do cp -n "$d/.env.example" "$d/.env"; done
```

The services also need one shared secret to talk to each other. This creates it and saves it in the five files that use it:

```bash
KEY=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")
perl -pi -e "s/^INTERNAL_API_KEY=.*/INTERNAL_API_KEY=$KEY/" backend/services/{auth,project,file,ai,payment}/.env
```

### 4. Add your keys

The app starts without any keys, but sign-in, the AI and payments stay off until you add them. See [Get your keys](#get-your-keys), or [Try it without keys](#try-it-without-keys).

### 5. Start everything

Start Redis and MongoDB:

```bash
docker compose up -d
```

Start the backend, and leave it running:

```bash
cd backend && npm run dev
```

In a **second terminal**, from the `CodeNexus` folder, start the frontend:

```bash
cd frontend && npm run dev
```

Open **http://localhost:5173**. To check the backend, open http://localhost:8000/health, which should show `"success":true`.

### 6. Stop everything

Press Ctrl+C in both terminals, then run this in the `CodeNexus` folder:

```bash
docker compose down
```

Your data is kept. `docker compose down -v` also deletes the local database.

## Get your keys

Put each value in the file shown, then restart the backend and frontend. Each `.env.example` explains its settings.

| For | Setting | File | Where to get it |
|---|---|---|---|
| Sign-in | `VITE_FIREBASE_*` | `frontend/.env` | [Firebase console](https://console.firebase.google.com/) → Project settings → Your apps → Web app |
| Sign-in | `FIREBASE_SERVICE_ACCOUNT` | `backend/services/auth/.env` | Firebase console → Project settings → Service accounts → Generate new private key |
| AI | `GROQ_API_KEY` | `backend/services/ai/.env` | [Groq console](https://console.groq.com/keys) |
| AI (optional) | `OMNIROUTE_BASE_URL`, `OMNIROUTE_API_KEY`, `OMNIROUTE_MODELS` | `backend/services/ai/.env` | Your OmniRoute server. When set, its models are tried before Groq. |
| Payments | `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` | `backend/services/payment/.env` | [Razorpay dashboard](https://dashboard.razorpay.com/) → API keys. Use **test mode** keys. |

**For sign-in:**
1. In Firebase, turn on **Authentication → Sign-in method → Google**.
2. Turn the downloaded private key file into one line, and use the result as `FIREBASE_SERVICE_ACCOUNT`:

   ```bash
   base64 < serviceAccountKey.json | tr -d '\n'
   ```

**To use MongoDB Atlas** instead of the local database, change `MONGODB_URI` in the auth, project, file and payment services.

Never commit a `.env` file or the Firebase key file, and never put secrets in the terminal service's settings.

## Try it without keys

These work only in development:

- **AI:** set `LLM_PROVIDER=mock` in `backend/services/ai/.env`. A scripted model stands in for the real one and builds a small sample page.
- **Sign-in:** run the [Firebase Auth emulator](https://firebase.google.com/docs/emulator-suite) on port 9099, then set:

  | File | Settings |
  |---|---|
  | `backend/services/auth/.env` | `FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9099` and `FIREBASE_PROJECT_ID=demo-codenexus` |
  | `frontend/.env` | `VITE_FIREBASE_AUTH_EMULATOR_URL=http://127.0.0.1:9099`, `VITE_FIREBASE_PROJECT_ID=demo-codenexus`, `VITE_FIREBASE_API_KEY=demo` and `VITE_FIREBASE_AUTH_DOMAIN=localhost` |

- **Payments:** there is no stand-in. They stay off until you add Razorpay test keys.

## Run the backend in Docker

This runs the gateway and all six services in containers instead of `npm run dev`. Stop `npm run dev` first, because both use port 8000.

```bash
cp -n .env.example .env
```

Fill in the root `.env` (set `INTERNAL_API_KEY` to a long random value), then:

```bash
docker compose --profile full up -d --build
```

Start the frontend as in step 5. To stop, run `docker compose --profile full down`.

## Troubleshooting

| Problem | What to do |
|---|---|
| `EADDRINUSE` or "port is already in use" | Another program uses that port. Stop it, or stop an older copy of CodeNexus. |
| "Firebase is not configured" | Add the Firebase settings for the frontend and the auth service, then restart both. |
| `AI_NOT_CONFIGURED` | Add `GROQ_API_KEY`, or set `LLM_PROVIDER=mock`. |
| `PAYMENTS_NOT_CONFIGURED` | Add the Razorpay test keys. |
| Installing `node-pty` fails | Install `python3`, `make` and `g++`, then run `npm run install:all` again. |
| "Can't reach the server" | Check that `npm run dev` is running in `backend` and that Docker is running. |

## Architecture

The browser talks only to the gateway. The gateway checks the session and forwards each request to one of six services.

| Part | Port | Job |
|---|---|---|
| `frontend` | 5173 | React app |
| `backend/gateway` | 8000 | The only public entry point: sessions, rate limits, HTTP and WebSocket proxy |
| `backend/services/auth` | 8001 | Sign-in, sessions and credits |
| `backend/services/project` | 8002 | Projects |
| `backend/services/file` | 8003 | Files and folders |
| `backend/services/ai` | 8004 | The AI agent, streamed with Server-Sent Events |
| `backend/services/terminal` | 8005 | Shell sessions over Socket.IO |
| `backend/services/payment` | 8006 | Orders and payment verification |

Code used by every service is in `backend/shared`.

| Layer | Tools |
|---|---|
| Frontend | React 19, Vite, Tailwind CSS 4, Redux Toolkit, Monaco, xterm.js |
| Backend | Node.js, Express 5, node-pty |
| AI | LangGraph, with OmniRoute and Groq as model providers |
| Data | MongoDB for storage, Redis for sessions and caches |
| Sign-in | Firebase Authentication |

## Current limits

- **Don't host the terminal publicly yet.** Its shell can reach the internal services, so it needs a sandbox first. See the [security model](docs/system-design.md#9-security-model).
- Previewing React projects works only on your own machine: run `npm install` and `npm run dev` in the CodeNexus terminal, then open `localhost:5174`.
- Chat history is lost when the page reloads.
- There are no automated tests yet.

## Documentation

| Document | Contents |
|---|---|
| [PRD](docs/PRD.md) | Features, plans and scope |
| [System design](docs/system-design.md) | Architecture, security and design decisions |
| [API design](docs/api-design.md) | Routes, events and settings |
| [Database design](docs/database-design.md) | Schemas and Redis keys |
| [Implementation plan](docs/implementation-plan.md) | Build phases and progress |
