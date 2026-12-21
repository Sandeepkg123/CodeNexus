# Database Design — CodeNexus

> **Status:** design spec, 2026-12-20. No code exists yet.
> This file is the **source of truth** for MongoDB collections, indexes and Redis keys. Request and response shapes live in [api-design.md](api-design.md).

Related: [system-design.md](system-design.md) · [api-design.md](api-design.md) · [implementation-plan.md](implementation-plan.md)

---

## 1. Storage overview

| Store | What it holds | Who uses it |
|---|---|---|
| **MongoDB**: one cluster (Atlas), one *database per service* | Users, projects, files, payments, credit ledger | auth, project, file, payment |
| **Redis**: one instance (Docker locally, ElastiCache on AWS) | Sessions, session index, project list cache | gateway (read), auth (write), project (cache) |
| **Local disk** of the terminal task | Temporary copy of a project for the shell (`WORKSPACE_ROOT/<userId>/<projectId>`) | terminal |

```mermaid
erDiagram
    USER ||--o{ PROJECT : owns
    USER ||--o{ FILE : owns
    PROJECT ||--o{ FILE : contains
    FILE ||--o{ FILE : "parent of"
    USER ||--o{ PAYMENT : makes
    USER ||--o{ CREDIT_TRANSACTION : "balance changes"
    PAYMENT ||--o| CREDIT_TRANSACTION : "credits once"

    USER {
        ObjectId id PK
        string firebaseUid
        string name
        string email
        string avatar
        number credits
    }
    PROJECT {
        ObjectId id PK
        ObjectId owner
        string name
        string description
        bool starred
        date lastOpenedAt
    }
    FILE {
        ObjectId id PK
        ObjectId owner
        ObjectId projectId
        ObjectId parentId
        string name
        string type
        string extension
        string language
        string content
        number size
        bool isDeleted
        bool isRoot
    }
    PAYMENT {
        ObjectId id PK
        ObjectId userId
        string plan
        number amount
        number credits
        string currency
        string razorpayOrderId
        string razorpayPaymentId
        string status
        date creditsAppliedAt
    }
    CREDIT_TRANSACTION {
        ObjectId id PK
        ObjectId userId
        number delta
        string reason
        string referenceId
        number balanceAfter
    }
```

**Cross-service references are logical, not enforced.**
- `owner` in the project DB points to a user in the **auth** DB. `ref: "User"` is decorative only: `populate()` can't follow it across databases.
- Services never read another service's database. When one needs another's data, it calls that service's API.

### Database names

| Service | `MONGODB_URI` ends in | Collections |
|---|---|---|
| auth | `/auth` | `users`, `credittransactions` (P0) |
| project | `/project` | `projects` |
| file | `/file` | `files` |
| payment | `/payment` | `payments` |
| ai | — (**Change:** it has no model, so it doesn't connect) | — |
| terminal | — (**Change:** same as ai, `/terminal`) | — |

Mongoose defaults apply:
- `timestamps: true` adds `createdAt` and `updatedAt`.
- `versionKey: "__v"`.
- Collection names are the plural lowercase of the model name.

---

## 2. MongoDB collections

### 2.1 `User` (auth DB → `users`)

```js
const userSchema = new mongoose.Schema({
  firebaseUid: { type: String, required: true, unique: true },
  name:        { type: String, required: true, trim: true },
  email:       { type: String, required: true, lowercase: true, trim: true },
  avatar:      { type: String, default: "" },
  credits:     { type: Number, default: 100, min: 0 },   // new users start with 100
}, { timestamps: true });
```

| Field | Notes |
|---|---|
| `firebaseUid` | The stable identity from Firebase (`decoded.uid`). Login looks users up by this field. |
| `email` | Shown in the UI. It is **not** unique: a Google account can change its email address, but its uid never changes. |
| `avatar` | Taken from `decoded.picture` (the Google profile photo URL). |
| `credits` | The balance. It may only be changed with atomic `$inc`, by the internal credit endpoints. `min: 0` acts as a safety net; the real guard is the `{ credits: { $gte: amount } }` filter. |

Indexes
- `{ firebaseUid: 1 }`, unique.
- `{ email: 1 }`, non-unique, for support lookups.

### 2.2 `CreditTransaction` (auth DB → `credittransactions`): P0, **Change**

The ledger exists so that credit grants are idempotent and every balance change can be audited. It is P0 because PAY-4 ("credits added exactly once") depends on its unique index.

```js
const creditTransactionSchema = new mongoose.Schema({
  userId:       { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
  delta:        { type: Number, required: true },          // +500, -10, +10 (refund)
  reason:       { type: String, enum: ["signup", "ai_request", "refund", "payment", "admin"], required: true },
  referenceId:  { type: String, required: true },          // chat requestId | payment _id | "signup"
  balanceAfter: { type: Number },
}, { timestamps: true });

creditTransactionSchema.index({ userId: 1, reason: 1, referenceId: 1 }, { unique: true });
```

Every change runs in **one MongoDB transaction** (`session.withTransaction`, `{ session }` on every write), so the ledger row and the balance commit together or not at all:
- **Add:**
  1. Insert the ledger row first.
  2. Run the `$inc`, then write `balanceAfter`.
  3. A duplicate key (error 11000) on the insert aborts the transaction: this is a retry. Return the current balance with `alreadyApplied: true`.
- **Deduct** (idempotent too, on `referenceId = requestId`):
  1. Insert the ledger row first. A duplicate key means this request was already charged: return the current balance with `alreadyApplied: true`, even if the balance is now too low.
  2. Run the conditional `$inc` (`credits: { $gte: amount }`).
  3. If it matches nothing, abort (the ledger row goes with it) and return `402 INSUFFICIENT_CREDITS` (or `404` for an unknown user). Otherwise write `balanceAfter`.
- The Redis session refresh runs after the commit; the `alreadyApplied` answer refreshes too, so a retry repairs a cache missed by a crash after the commit.
- **Transactions are required, so MongoDB must be a replica set.** Atlas (M0 included) always is. The local compose `mongo` runs as the single-node replica set `rs0`, whose member is `localhost:27017`, so local URIs end in `?directConnection=true`.
- Before transactions, a crash or error between the insert and the `$inc` left a ledger row without the balance change. The retry then hit 11000 and answered `alreadyApplied`, so the credits were lost for good.

### 2.3 `Project` (project DB → `projects`)

```js
const projectSchema = new mongoose.Schema({
  owner:        { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  name:         { type: String, required: true, trim: true, maxlength: 80 },
  description:  { type: String, default: "", trim: true, maxlength: 300 },
  starred:      { type: Boolean, default: false },
  lastOpenedAt: { type: Date, default: Date.now },
}, { timestamps: true });

projectSchema.index({ owner: 1, updatedAt: -1 });
projectSchema.index({ owner: 1, starred: 1, updatedAt: -1 });
```

- The dashboard lists projects by `updatedAt` and shows it as "time ago" with `date-fns` `formatDistanceToNow`.
- **`updatedAt` means "last changed" (Change):** creating a project sets it, and so does a change to its files: the file service calls the project service's `/internal/projects/:id/touch` after a create, save or delete, at most once per 30 s per project. Opening a project (`lastOpenedAt`) and starring it are written with `timestamps: false`, so neither moves it in the list. The star toggle is a single update pipeline (`$not: ["$starred"]`), so concurrent toggles never lose one.
- Project names do not have to be unique. Two projects can both be called "Todo".
- Project names follow the file name rules (no `/` or `\`, not `.` or `..`), because the root folder takes the project name.
- **Delete (P1, Change):**
  1. Ask the file service to soft-delete every file with that `projectId`. If that fails, stop with `502` and keep the project, so the user can retry.
  2. Hard-delete the project.
  3. Ask the file service again (best effort), for a file created between 1 and 2 (e.g. by a running AI request).

  Without the cascade, the files would be orphaned. Deleting the project first (our earlier order) left them live forever whenever step 2's call failed. Soft-deleted files can be purged after `FILE_PURGE_DAYS` once the purge is enabled (§2.4).

### 2.4 `File` (file DB → `files`)

A single collection stores both files and folders as a tree using an adjacency list (`parentId`).

```js
const fileSchema = new mongoose.Schema({
  owner:     { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  projectId: { type: mongoose.Schema.Types.ObjectId, ref: "Project", required: true },
  parentId:  { type: mongoose.Schema.Types.ObjectId, ref: "File", default: null }, // null = root folder
  name:      { type: String, required: true, trim: true },
  type:      { type: String, enum: ["file", "folder"], required: true },
  extension: { type: String, default: "" },
  language:  { type: String, default: "plaintext" },
  content:   { type: String, default: "" },
  size:      { type: Number, default: 0 },           // bytes, Buffer.byteLength(content)
  isDeleted: { type: Boolean, default: false },
  deletedAt: { type: Date },                          // Change: set with isDeleted; unset on live nodes
  isRoot:    { type: Boolean },                       // true only on the root folder; unset elsewhere (no default)
}, { timestamps: true });

fileSchema.index({ projectId: 1, owner: 1, isDeleted: 1 });               // tree query
fileSchema.index({ parentId: 1, isDeleted: 1 });                          // children / cascade
fileSchema.index(                                                         // Change: no duplicate siblings
  { owner: 1, projectId: 1, parentId: 1, name: 1 },                       // owner first: see below
  { unique: true, partialFilterExpression: { isDeleted: false } }
);
fileSchema.index(                                                         // Change: one live root per project
  { owner: 1, projectId: 1 },
  { unique: true, partialFilterExpression: { isRoot: true, isDeleted: false } }
);
// Change: purge (NOT enabled yet). Would be created at startup by services/file/lib/purge.js, not in the schema:
db.files.createIndex(
  { deletedAt: 1 },
  { name: "deletedAt_ttl", expireAfterSeconds: FILE_PURGE_DAYS * 86400, partialFilterExpression: { isDeleted: true } }
);
```

**Purge (Change, not enabled yet).** `services/file/lib/purge.js` implements it, but the file service doesn't call it at startup yet: turning it on permanently deletes data, so it waits for an explicit decision. Once enabled: a soft delete sets `deletedAt: now` with `isDeleted: true`, and the TTL index makes MongoDB remove the document `FILE_PURGE_DAYS` (default 30, at least 1) after that; the TTL monitor runs about once a minute. The index is partial on `isDeleted: true`, so a live node is never purged whatever its `deletedAt`. It is created at startup instead of in the schema because its `expireAfterSeconds` comes from the environment: `createIndex` with a changed value fails with `IndexOptionsConflict` and would stop the service, so a changed value is applied with `collMod`. At startup, nodes soft-deleted before `deletedAt` existed get `deletedAt: now` (`timestamps: false`), so nothing is purged sooner than `FILE_PURGE_DAYS` after the upgrade. Nothing restores a soft-deleted node, so the purge loses nothing the app can show.

`owner` leads the unique index so the uniqueness is scoped to the owner: a request from another user, which the ownership rule already turns into a 404, can never hold or block a name inside a project it doesn't own.

Invariants
1. **One root folder per project.**
   - The root has `parentId: null`, `type: "folder"`, `isRoot: true`, and its name is the project name.
   - It is created by `create-root-folder`, which the project service calls when the project is created. The call is idempotent and checks project ownership.
   - **Change:** the unique partial index on `{ owner, projectId }` (where `isRoot: true` and not deleted) makes creation race-safe: when two requests create it at once, one gets error 11000 and returns the other's root.
   - A project without a root (the project service's call failed) gets one on its first `create-file` or `create-folder` with a `null` parent.
   - **Backfill:** at startup the file service marks roots from before `isRoot` existed (`parentId: null`, `type: "folder"`, `isRoot` unset), oldest first, without touching `updatedAt`. If a project has two live roots, the index rejects the second, which gets `isRoot: false`. Root lookups prefer `isRoot: true` and fall back to the oldest unmarked root, so they work before the backfill too.
2. **Folders don't hold content.** For a folder, `content` is `""`, `size` is 0 and `language` is `"plaintext"`.
3. **A parent is always a folder** in the same `projectId` with the same `owner`.
4. **Soft delete.** `isDeleted: true` (with `deletedAt`) hides a node, and deleting a folder also marks every descendant deleted. Once the purge is enabled, the node is removed `FILE_PURGE_DAYS` later.
   - The descendants are found by walking the tree with `$graphLookup`, or by a loop over children.
   - The partial unique index then lets the user create a new item with the same name.
5. **Name rules:** 1–255 characters; not `.` or `..`; no `/` or `\`. The terminal service writes these names to disk, so they must not be able to escape the workspace.
6. **Size limit:** content up to 1 MB per file (`413` beyond that). MongoDB's own document limit is 16 MB.

The tree is built in memory from one query, `find({ projectId, owner, isDeleted: false }).lean()`:

```js
// TreeNode = File fields + children: TreeNode[]
const map = new Map(); const roots = [];
for (const f of files) map.set(String(f._id), { ...f, children: [] });
for (const node of map.values()) {
  if (node.parentId == null) { roots.push(node); continue; }
  map.get(String(node.parentId))?.children.push(node);   // Change: an orphan (parent deleted or missing) is dropped, not a root
}
// sort each children[]: folders first, then name (case-insensitive)
return roots;            // normally [rootFolder]
```

Language map. This is the default when the client doesn't send `language`; values are Monaco language ids.

| Extension | Language | Extension | Language |
|---|---|---|---|
| `html`, `htm` | `html` | `json` | `json` |
| `css` | `css` | `md` | `markdown` |
| `js`, `mjs`, `cjs` | `javascript` | `py` | `python` |
| `jsx` | `javascript` | `java` | `java` |
| `ts` | `typescript` | `c`, `h` | `c` |
| `tsx` | `typescript` | `cpp` | `cpp` |
| `svg`, `xml` | `xml` | `yml`, `yaml` | `yaml` |
| `sh` | `shell` | anything else | `plaintext` |

### 2.5 `Payment` (payment DB → `payments`)

```js
const paymentSchema = new mongoose.Schema({
  userId:            { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  plan:              { type: String, enum: ["pro", "team"], required: true },
  amount:            { type: Number, required: true },        // paise: 29900 | 79900
  credits:           { type: Number, required: true },        // 500 | 2000 (snapshot of the plan at purchase)
  currency:          { type: String, default: "INR" },
  razorpayOrderId:   { type: String, required: true, unique: true },
  razorpayPaymentId: { type: String, default: null },
  status:            { type: String, enum: ["created", "paid", "failed"], default: "created" },
  creditsAppliedAt:  { type: Date, default: null },           // Change: set once credits are granted
}, { timestamps: true });

paymentSchema.index({ userId: 1, createdAt: -1 });
paymentSchema.index({ status: 1, creditsAppliedAt: 1, updatedAt: 1 }); // reconcile job queue
```

State machine
```mermaid
stateDiagram-v2
    [*] --> created: POST /create (Razorpay order)
    created --> paid: valid signature (atomic findOneAndUpdate)
    created --> failed: invalid signature
    failed --> paid: later valid verify / webhook
    paid --> paid: credits retry until creditsAppliedAt set
    created --> paid: reconcile job (Razorpay says the order is paid)
```

- `amount` and `credits` are **copied** from `PLANS` when the order is created. A later price change doesn't affect orders that already exist.
- `razorpayOrderId` is unique, so one order maps to one Payment.
- **Reconcile job** (`services/payment/lib/reconcile.js`): once at startup, then every 60 s. Runs never overlap, and each pass takes at most 20 payments, oldest `updatedAt` first.
  1. Unverified orders: `status` `created` or `failed`, `creditsAppliedAt: null`, `createdAt` 2 minutes to 48 hours ago. It calls `razorpay.orders.fetch`. If the order is `paid`, it takes the `captured` payment from `orders.fetchPayments`, checks that its amount equals `amount`, and sets `status: "paid"` and `razorpayPaymentId` (conditional on `created`/`failed`). Then it credits as in step 2. It skips this pass when Razorpay isn't configured. This recovers a tab closed before `/verify` ran.
  2. Credits pending: `status: "paid"`, `creditsAppliedAt: null`, `updatedAt` older than 30 s (a running verify is left alone). It calls auth `/internal/credits/add` (idempotent on the payment `_id`), then sets `creditsAppliedAt` with a conditional update.
  - Each payment it checks, and each failed grant, gets `updatedAt = now` (without other changes), which moves it to the back of the queue. A few stuck payments can't starve the rest. One failure is logged and the batch goes on.
- `credits` is required. Without it Mongoose rejects the document, and `/create` returns 500.

---

## 3. Redis

One `ioredis` client per service, from `backend/shared/redis.js`, built with `new Redis(process.env.REDIS_URL)`. All values are JSON strings, so reads must `JSON.parse` them.

| Key | Type | Value | TTL | Written by | Read by |
|---|---|---|---|---|---|
| `session:<sessionId>` | string | `SessionUser` JSON | 7 days (`EX 604800`), not extended on use | auth (login; credit changes use `KEEPTTL`) | gateway (`protect`, `/api/me`, socket upgrade) |
| `userSessions:<userId>` | **set** of sessionIds | — | 7 days, refreshed at each login | auth | auth (credit refresh) |
| `projects:<userId>` | string | `Project[]` JSON | **1 hour** (**Change:** never without a TTL) | project | project |
| `starredProjects:<userId>` | string | `Project[]` JSON | 1 hour | project | project |
| `projectsVersion:<userId>` | string | integer, `INCR`ed by every project write | 2 hours, set at each write | project | project (cache fill) |
| `rateLimit:<name>:<id>` | string | integer: requests in the current window. `name` is `login` (`id` = client IP), `aiChat` or `projectCreate` (`id` = user id) | the window, 60 s, set when the window opens (`SET 0 EX 60 NX`, then `INCR`, in one `MULTI`) | gateway | gateway |

`SessionUser`:
```json
{ "_id": "665f…", "name": "Asha", "email": "asha@example.com", "avatar": "https://…", "credits": 90 }
```

Notes
- **Sessions are tracked per device.**
  - One key per user, `userSession:<userId>` (a string), would update only the newest device's cached credits.
  - A set (`userSessions`) refreshes every device.
  - Logging out removes only the current session from the set.
- **Credits are cached.**
  - The balance in `session:*` is a copy; MongoDB holds the real value.
  - Every credit change rewrites the cached copy. Keep the other fields and keep the TTL: `SET key json KEEPTTL XX` (Redis ≥ 6). All sessions of the user are read with one `MGET` and written in one `MULTI` (with an `SREM` for each id whose session is gone).
- **Logging in again replaces the session.** A login that arrives with a `session` cookie deletes that session (and removes it from its user's set) before creating the new one.
- **Cache invalidation.** Any write to a project (create, star, delete, open, touch) runs, after the MongoDB write, one `MULTI`: `INCR projectsVersion:<userId>`, `EXPIRE` it, and `DEL projects:<userId> starredProjects:<userId>`.
- **Cache fill (Change).** A read gets the version and the list in one `MULTI`. On a miss it loads from MongoDB and stores the list with a small Lua script that `SET`s it only if `projectsVersion` still has the value it read. Before, a read that loaded just before a write could store its stale list right after the write's `DEL`, and the dashboard showed it for up to an hour. The version only has to stay the same for the length of one MongoDB read, so a counter that restarts after its key expires is safe.
- **Rate limits.** Fixed windows at the gateway (api-design §2.1). If Redis is down or slow, the request is allowed (fail open). The terminal's `terminal:init` limit is in memory, not here: the terminal service has no Redis access.
- **Eviction.** On ElastiCache, use `maxmemory-policy volatile-lru`. Every key has a TTL, so this evicts only keys that will expire anyway.
- **Redis is not durable here.** Losing Redis logs everyone out and empties the caches. No data is lost, so nothing is backed up (ElastiCache backups off).

---

## 4. Terminal workspace (disk)

| Path | Contents | Lifetime |
|---|---|---|
| `WORKSPACE_ROOT/<userId>/<projectId>/` | The project's files as of the last sync (`terminal:init`, then `terminal:sync` after each change). The root folder's *children* are written straight into this directory. **Change:** one folder per user and project; older flat `WORKSPACE_ROOT/<projectId>/` folders are no longer used and are deleted by the sweep. | **Change:** deleted by the sweep once no shell uses it and it wasn't used for `WORKSPACE_TTL_HOURS` (default 24); otherwise until the task restarts. With Fargate's ephemeral storage, everything is lost on redeploy. |
| `WORKSPACE_ROOT/.manifests/<userId>/<projectId>.json` | **Change (v2):** `{ version: 2, rootId, files: { <fileId>: { rel, name, parentId, hash, updatedAt, seen: { mtimeMs, size }, diskHash } }, folders: { <folderId>: { rel, name, parentId } } }`: per synced file, the SHA-256 of the content it left on disk, the file's `updatedAt` at that sync (the `baseUpdatedAt` for sending a shell edit back) and its last stat. Older manifests (a plain array of relative paths) are still read. Its mtime is the workspace's "last used" time: every sync rewrites it, and it is touched when a shell ends. | Deleted with its workspace, or when its workspace is gone and it is older than the TTL |

- **Change: two-way sync for tracked files.** DB → disk at `terminal:init`, after a resume, and on every `terminal:sync` (the whole project, or only `fileIds`; see api-design §7.2). Disk → DB: a tracked file whose disk hash differs from the manifest's `hash` while the editor's copy still matches it is saved with `POST /update/:id` and `baseUpdatedAt` (checked on each sync and by a 3 s poll while a shell is attached). If both changed, the editor wins. Implemented in `services/terminal/lib/sync.js`.
- Files the shell creates (`node_modules`, build output, any new file) are **never** saved to MongoDB, and neither are binary (NUL byte), non-UTF-8, over-1 MB or symlinked files. A file deleted in the shell is written back by the next sync.
- Folders that left the tree are removed by the full sync, deepest first, only when empty.
- **Change, P1:**
  - Files that were in the previous sync's manifest but are no longer in the tree are deleted, so files deleted in the editor don't remain on disk. **Implementation change:** the plan said to wipe the folder, but that also deleted `node_modules` and build output on every terminal open. Files the shell created itself are left alone.
  - Symlinks at a file's path are replaced, and parent folders are checked with `realpath`, so a symlink can't redirect a write outside the workspace.
  - Resolve each path with `path.resolve` and check that it stays inside the workspace.
- **Sweep (Change):** at startup and every hour (`services/terminal/lib/workspace.js`).
  - A 24-hex folder directly under `WORKSPACE_ROOT` that holds only 24-hex folders is a user folder; each project folder in it is deleted (with its manifest) when no shell or starting init uses it and the newest of its own mtime and its manifest's mtime is older than the TTL. An empty user folder is then removed.
  - A 24-hex folder that holds no 24-hex folder is a legacy flat workspace and is deleted (with `.manifests/<projectId>.json`) by the same age rule. A folder with both is left alone, and so is anything else under the root.
  - Each deletion runs in that workspace's sync queue and re-checks there, so it never races a sync; a sync queued behind it rebuilds the folder. Symlinks are never followed.
- **Isolation (P2):** a per-user directory and an unprivileged OS user, or one container per session. See [system-design.md §9](system-design.md#9-security-model).

---

## 5. Optional / future models

| Model | DB | Why | Priority |
|---|---|---|---|
| `Conversation { userId, projectId, messages: [{ role, content, toolEvents, createdAt }] }` | ai | Keep chat history across reloads. Today it lives only in React state. | P2 |
| `ProjectSnapshot { projectId, files[] }` | file | Undo after the AI makes bulk changes | P3 |

---

## 6. Seed and migration notes

- No migration framework is used. Mongoose creates collections when they are first written to.
- Run `Model.syncIndexes()` once per service at startup in dev, or by script in prod. Note: `syncIndexes()` drops indexes the schema doesn't declare, which includes the file service's `deletedAt_ttl`; the file service creates it again at its next start.
- In production, set `autoIndex: false` and run the script at each deploy.
- **Upgrading older users.** Users created before `credits` existed get the default of 100 when read. To make it explicit, run once: `db.users.updateMany({ credits: { $exists: false } }, { $set: { credits: 100 } })`.
- Test data:
  - Sign in with a Google test account.
  - Razorpay **test mode** keys, e.g. card `4111 1111 1111 1111`, any future expiry, any CVV.
