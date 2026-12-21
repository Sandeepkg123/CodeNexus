// Sync a project's files from the file service onto disk for the shell.
//
// Layout (one workspace per user and project, so two users never share a folder):
//   WORKSPACE_ROOT/<userId>/<projectId>/                  the files (root folder's children)
//   WORKSPACE_ROOT/.manifests/<userId>/<projectId>.json   paths written by the last sync
//
// The manifest lets a re-sync delete files that were removed in the editor,
// without touching what the shell created (node_modules, build output).
// (Only ever writing files would leave deleted ones on disk.)
//
// Syncs of one workspace run one at a time, even from different sockets (two
// tabs on one project), so two syncs never write or delete in the same folder at once.
//
// Cleanup (sweepWorkspaces, at startup and every hour): a workspace no shell
// uses and not synced or used for WORKSPACE_TTL_HOURS is deleted with its
// manifest. Its files are only a copy of the database, so the next terminal
// rebuilds them; only shell-made files (node_modules, builds) are lost.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import axios from "axios";
import { isValidId } from "../../../shared/http.js";
import { nameError } from "../../../shared/names.js";

export const WORKSPACE_ROOT = path.resolve(process.env.WORKSPACE_ROOT || path.join(os.tmpdir(), "codenexus"));
const FILE_SERVICE_URL = process.env.FILE_SERVICE_URL || "http://localhost:8003";
const MANIFEST_DIR = path.join(WORKSPACE_ROOT, ".manifests");

export class WorkspaceError extends Error {}

function checkIds(userId, projectId) {
  // Both become path segments, so they must be plain ObjectIds.
  if (!isValidId(String(userId)) || !isValidId(String(projectId))) {
    throw new WorkspaceError("Invalid workspace id");
  }
}

export function workspaceDir(userId, projectId) {
  checkIds(userId, projectId);
  return path.join(WORKSPACE_ROOT, String(userId), String(projectId));
}

function manifestPath(userId, projectId) {
  checkIds(userId, projectId);
  return path.join(MANIFEST_DIR, String(userId), `${projectId}.json`);
}

/** The project tree as a raw array (the file service returns TreeNode[], not { tree }). */
export async function fetchTree({ projectId, userId }) {
  const { data } = await axios.get(`${FILE_SERVICE_URL}/tree/${projectId}`, {
    headers: { "x-user-id": String(userId) },
    timeout: 15_000,
  });
  return Array.isArray(data) ? data : [];
}

/** Flatten the tree into { rel, type, content } entries with validated names. */
function flatten(nodes, prefix = "") {
  const out = [];
  for (const node of nodes) {
    const invalid = nameError(node.name);
    if (invalid) throw new WorkspaceError(`Unsafe name "${node.name}": ${invalid}`);
    const rel = prefix ? `${prefix}/${node.name}` : node.name;
    if (node.type === "folder") {
      out.push({ rel, type: "folder" });
      out.push(...flatten(node.children ?? [], rel));
    } else {
      out.push({ rel, type: "file", content: node.content ?? "" });
    }
  }
  return out;
}

/** Resolve rel inside root, refusing anything that escapes it. */
function inside(root, rel) {
  const target = path.resolve(root, rel);
  if (target !== root && !target.startsWith(root + path.sep)) {
    throw new WorkspaceError(`Path escapes the workspace: ${rel}`);
  }
  return target;
}

/** Make sure dir is a real directory inside root (not a symlink pointing elsewhere). */
async function ensureDirInside(root, dir) {
  await fs.mkdir(dir, { recursive: true });
  const real = await fs.realpath(dir);
  const realRoot = await fs.realpath(root);
  if (real !== realRoot && !real.startsWith(realRoot + path.sep)) {
    throw new WorkspaceError("A folder in the workspace links outside of it");
  }
}

async function readManifest(file) {
  try {
    const raw = await fs.readFile(file, "utf8");
    const paths = JSON.parse(raw);
    return Array.isArray(paths) ? paths : [];
  } catch {
    return [];
  }
}

async function writeManifest(file, paths) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(paths), "utf8");
}

// workspace dir -> the tail of its queue of syncs. The tail never rejects.
const syncQueues = new Map();

/** Run task after every sync already queued for this workspace. */
function serialized(dir, task) {
  const run = (syncQueues.get(dir) ?? Promise.resolve()).then(task);
  const tail = run.catch(() => {});
  syncQueues.set(dir, tail);
  tail.then(() => {
    if (syncQueues.get(dir) === tail) syncQueues.delete(dir);
  });
  return run;
}

/** True when the file on disk already holds exactly this content. */
async function isSameContent(target, stat, content) {
  const wanted = Buffer.from(content ?? "", "utf8");
  if (stat.size !== wanted.length) return false;
  const current = await fs.readFile(target).catch(() => null);
  return current !== null && current.equals(wanted);
}

/**
 * Write the project to disk. Returns { root, fileCount }.
 * Throws WorkspaceError for unsafe content. The caller checks ownership first
 * (terminal:init asks the project service), so an empty tree is an owned
 * project without files (e.g. its root folder was never created): it syncs
 * as an empty workspace.
 */
export async function syncProject({ projectId, userId }) {
  const root = workspaceDir(userId, projectId);
  return serialized(root, () => syncNow({ projectId, userId, root }));
}

async function syncNow({ projectId, userId, root }) {
  const tree = await fetchTree({ projectId, userId });

  // A single root folder: its children go straight into the workspace.
  const nodes = tree.length === 1 && tree[0].type === "folder" ? tree[0].children ?? [] : tree;
  const entries = flatten(nodes);

  await fs.mkdir(root, { recursive: true });
  const manifest = manifestPath(userId, projectId);

  // Remove files from the previous sync that no longer exist in the editor.
  const current = new Set(entries.filter((e) => e.type === "file").map((e) => e.rel));
  for (const rel of await readManifest(manifest)) {
    if (current.has(rel)) continue;
    try {
      await fs.rm(inside(root, rel), { force: true });
    } catch {
      // Already gone or unsafe: skip.
    }
  }

  for (const entry of entries) {
    const target = inside(root, entry.rel);
    if (entry.type === "folder") {
      await ensureDirInside(root, target);
      continue;
    }
    await ensureDirInside(root, path.dirname(target));
    // Never write through a symlink planted in the workspace.
    const stat = await fs.lstat(target).catch(() => null);
    if (stat?.isSymbolicLink() || stat?.isDirectory()) await fs.rm(target, { recursive: true, force: true });
    // Skip files that are already up to date, so a re-sync after one save
    // doesn't touch every file (a running `npm run dev` would restart).
    else if (stat?.isFile() && (await isSameContent(target, stat, entry.content))) continue;
    await fs.writeFile(target, entry.content, "utf8");
  }

  await writeManifest(manifest, [...current]);
  return { root, fileCount: current.size };
}

// --- Cleanup of unused workspaces ---------------------------------------------

const HEX24 = /^[a-f\d]{24}$/i;

/** Hours from WORKSPACE_TTL_HOURS (default 24), in ms. */
export function workspaceTtlMs(raw = process.env.WORKSPACE_TTL_HOURS) {
  const hours = Number(raw);
  return (Number.isFinite(hours) && hours > 0 ? hours : 24) * 60 * 60_000;
}

/** Last use of a workspace: the newest mtime of its folder and its manifest (rewritten by every sync). */
async function lastUsed(dir, manifest) {
  const stat = await fs.lstat(dir).catch(() => null);
  if (!stat?.isDirectory()) return null; // gone, or a symlink: never touched
  const manifestStat = await fs.lstat(manifest).catch(() => null);
  return Math.max(stat.mtimeMs, manifestStat?.isFile() ? manifestStat.mtimeMs : 0);
}

/** Record that a shell stopped using this workspace, so the TTL counts from now. Best effort. */
export async function markWorkspaceUsed({ userId, projectId }) {
  try {
    const now = new Date();
    await fs.utimes(manifestPath(userId, projectId), now, now);
  } catch {
    // No manifest yet (the sync failed), or bad ids: nothing to mark.
  }
}

/**
 * Delete dir (and manifest) when it is stale and unused. Runs in the
 * workspace's sync queue and re-checks there, so it never races a sync: a sync
 * queued behind it simply rebuilds the folder.
 */
function removeIfStale({ dir, manifest, inUse, maxAgeMs }) {
  return serialized(dir, async () => {
    if (inUse()) return false;
    const last = await lastUsed(dir, manifest);
    if (last === null || Date.now() - last < maxAgeMs) return false;
    await fs.rm(dir, { recursive: true, force: true });
    await fs.rm(manifest, { force: true });
    return true;
  });
}

async function readDirents(dir) {
  return fs.readdir(dir, { withFileTypes: true }).catch((err) => {
    if (err.code === "ENOENT") return [];
    throw err;
  });
}

/** Remove dir only if it is empty (rmdir refuses otherwise). */
const removeIfEmpty = (dir) => fs.rmdir(dir).then(() => true, () => false);

/**
 * Directly under WORKSPACE_ROOT, a 24-hex folder is either a user folder (new
 * layout: it holds only 24-hex project folders) or a legacy project workspace
 * from the old flat layout (it holds project files and no 24-hex folder).
 * Anything mixed is left alone.
 */
function classify(children) {
  if (!children.length) return "empty";
  const projectDirs = children.filter((c) => c.isDirectory() && HEX24.test(c.name)).length;
  if (projectDirs === children.length) return "user";
  if (projectDirs === 0) return "legacy";
  return "unsure";
}

/**
 * Delete workspaces that no shell uses and that weren't used for maxAgeMs:
 *   WORKSPACE_ROOT/<userId>/<projectId>/ with .manifests/<userId>/<projectId>.json
 *   legacy WORKSPACE_ROOT/<projectId>/ with .manifests/<projectId>.json
 * plus manifests whose workspace is gone, and empty user folders.
 * inUse(userId, projectId) and userActive(userId) report live and starting shells.
 * Symlinks are never followed or deleted. Returns counters.
 */
export async function sweepWorkspaces({ inUse, userActive, maxAgeMs = workspaceTtlMs() }) {
  const stats = { removed: 0, legacy: 0, manifests: 0, skipped: 0 };

  for (const top of await readDirents(WORKSPACE_ROOT)) {
    if (!top.isDirectory() || !HEX24.test(top.name)) continue; // .manifests, files, symlinks
    const topDir = path.join(WORKSPACE_ROOT, top.name);
    const children = await readDirents(topDir);
    const kind = classify(children);

    if (kind === "user") {
      const userId = top.name;
      for (const child of children) {
        const projectId = child.name;
        const removed = await removeIfStale({
          dir: path.join(topDir, projectId),
          manifest: manifestPath(userId, projectId),
          inUse: () => inUse(userId, projectId),
          maxAgeMs,
        });
        if (removed) stats.removed++;
      }
      if (!userActive(userId)) await removeIfEmpty(topDir);
    } else if (kind === "legacy") {
      const removed = await removeIfStale({
        dir: topDir,
        manifest: path.join(MANIFEST_DIR, `${top.name}.json`),
        inUse: () => userActive(top.name), // never used by a shell now; only guard a same-named user folder
        maxAgeMs,
      });
      if (removed) stats.legacy++;
    } else if (kind === "empty") {
      if (!userActive(top.name)) await removeIfEmpty(topDir);
    } else {
      stats.skipped++;
    }
  }

  // Manifests whose workspace no longer exists.
  for (const entry of await readDirents(MANIFEST_DIR)) {
    if (entry.isFile() && entry.name.endsWith(".json") && HEX24.test(entry.name.slice(0, -5))) {
      const id = entry.name.slice(0, -5);
      if (await removeOrphanManifest(path.join(WORKSPACE_ROOT, id), path.join(MANIFEST_DIR, entry.name), maxAgeMs)) {
        stats.manifests++;
      }
    } else if (entry.isDirectory() && HEX24.test(entry.name)) {
      const userId = entry.name;
      const userManifests = path.join(MANIFEST_DIR, userId);
      for (const file of await readDirents(userManifests)) {
        if (!file.isFile() || !file.name.endsWith(".json")) continue;
        const projectId = file.name.slice(0, -5);
        if (!HEX24.test(projectId) || inUse(userId, projectId)) continue;
        const dir = path.join(WORKSPACE_ROOT, userId, projectId);
        if (await removeOrphanManifest(dir, path.join(userManifests, file.name), maxAgeMs)) stats.manifests++;
      }
      if (!userActive(userId)) await removeIfEmpty(userManifests);
    }
  }
  return stats;
}

/** Delete a stale manifest whose workspace folder is gone (in that workspace's sync queue). */
function removeOrphanManifest(dir, manifest, maxAgeMs) {
  return serialized(dir, async () => {
    if (await fs.lstat(dir).catch(() => null)) return false; // the workspace exists (or something else does)
    const stat = await fs.lstat(manifest).catch(() => null);
    if (!stat?.isFile() || Date.now() - stat.mtimeMs < maxAgeMs) return false;
    await fs.rm(manifest, { force: true });
    return true;
  });
}

/**
 * Sweep now, then every intervalMs. Sweeps never overlap and the timer
 * doesn't keep the process alive. Returns stop(), which resolves once a sweep
 * in progress has finished.
 */
export function startWorkspaceSweep({ inUse, userActive, maxAgeMs = workspaceTtlMs(), intervalMs = 60 * 60_000 }) {
  let current = null;
  let stopped = false;
  const tick = () => {
    if (current || stopped) return current;
    current = sweepWorkspaces({ inUse, userActive, maxAgeMs })
      .then((stats) => {
        if (stats.removed || stats.legacy || stats.manifests) {
          console.log(
            `[terminal] workspace sweep: removed ${stats.removed} workspace(s), ${stats.legacy} legacy folder(s), ${stats.manifests} orphan manifest(s)`
          );
        }
      })
      .catch((err) => console.error(`[terminal] workspace sweep failed: ${err.message}`))
      .finally(() => {
        current = null;
      });
    return current;
  };
  tick();
  const timer = setInterval(tick, intervalMs);
  timer.unref();
  return async function stop() {
    stopped = true;
    clearInterval(timer);
    await current;
  };
}
