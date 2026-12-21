// The shell's copy of a project on disk: paths, the manifest, the per-workspace
// queue, and the cleanup of unused workspaces. The sync itself is in lib/sync.js.
//
// Layout (one workspace per user and project, so two users never share a folder):
//   WORKSPACE_ROOT/<userId>/<projectId>/                  the files (root folder's children)
//   WORKSPACE_ROOT/.manifests/<userId>/<projectId>.json   what the last sync left on disk
//
// The manifest (version 2) records, per file id, its path, the content hash
// and updatedAt of the editor's copy at the last sync, and the last mtime and
// size seen on disk; and per folder id, its path. It lets a re-sync delete
// files that were removed in the editor without touching what the shell
// created (node_modules, build output), lets a sync of a few ids find their
// paths, and tells a shell edit (disk hash != manifest hash) from an editor
// edit. (Only ever writing files would leave deleted ones on disk.)
// An older manifest (a plain array of paths) is still read; the next full
// sync replaces it.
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
import { isValidId } from "../../../shared/http.js";

export const WORKSPACE_ROOT = path.resolve(process.env.WORKSPACE_ROOT || path.join(os.tmpdir(), "codenexus"));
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

export function manifestPath(userId, projectId) {
  checkIds(userId, projectId);
  return path.join(MANIFEST_DIR, String(userId), `${projectId}.json`);
}

/** Resolve rel inside root, refusing anything that escapes it. */
export function inside(root, rel) {
  const target = path.resolve(root, rel);
  if (target !== root && !target.startsWith(root + path.sep)) {
    throw new WorkspaceError(`Path escapes the workspace: ${rel}`);
  }
  return target;
}

/** Make sure dir is a real directory inside root (not a symlink pointing elsewhere). */
export async function ensureDirInside(root, dir) {
  await fs.mkdir(dir, { recursive: true });
  if (!(await isRealDirInside(root, dir))) {
    throw new WorkspaceError("A folder in the workspace links outside of it");
  }
}

async function isRealDirInside(root, dir) {
  const real = await fs.realpath(dir);
  const realRoot = await fs.realpath(root);
  return real === realRoot || real.startsWith(realRoot + path.sep);
}

/** True when target's folder exists and really is inside root (no linked folder on the way). */
export async function parentInside(root, target) {
  return isRealDirInside(root, path.dirname(target)).catch(() => false);
}

export function emptyManifest() {
  return { version: 2, rootId: null, folders: {}, files: {}, legacyPaths: null };
}

const idOrNull = (value) => (isValidId(value) ? value : null);
const stringOrNull = (value) => (typeof value === "string" && value ? value : null);
const statOrNull = (seen) =>
  seen && Number.isFinite(seen.mtimeMs) && Number.isFinite(seen.size) ? { mtimeMs: seen.mtimeMs, size: seen.size } : null;

/**
 * The manifest, checked entry by entry (the shell can write to it, so nothing
 * in it is trusted: ids must be ObjectIds and paths strings, and every path is
 * checked again with inside() where it is used). A missing or unreadable file
 * is an empty manifest; the old array format comes back as { legacyPaths }.
 */
export async function readManifest(file) {
  const manifest = emptyManifest();
  let raw;
  try {
    raw = JSON.parse(await fs.readFile(file, "utf8"));
  } catch {
    return manifest;
  }
  if (Array.isArray(raw)) {
    manifest.legacyPaths = raw.filter((rel) => typeof rel === "string" && rel);
    return manifest;
  }
  if (!raw || typeof raw !== "object" || raw.version !== 2) return manifest;
  manifest.rootId = idOrNull(raw.rootId);
  for (const [id, folder] of Object.entries(raw.folders ?? {})) {
    if (!isValidId(id) || !stringOrNull(folder?.rel) || !stringOrNull(folder.name)) continue;
    manifest.folders[id] = { rel: folder.rel, name: folder.name, parentId: idOrNull(folder.parentId) };
  }
  for (const [id, entry] of Object.entries(raw.files ?? {})) {
    if (!isValidId(id) || !stringOrNull(entry?.rel) || !stringOrNull(entry.name)) continue;
    manifest.files[id] = {
      rel: entry.rel,
      name: entry.name,
      parentId: idOrNull(entry.parentId),
      hash: stringOrNull(entry.hash),
      updatedAt: stringOrNull(entry.updatedAt),
      seen: statOrNull(entry.seen),
      diskHash: stringOrNull(entry.diskHash),
    };
  }
  return manifest;
}

export async function writeManifest(file, manifest) {
  const { version, rootId, folders, files } = manifest;
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify({ version, rootId, folders, files }), "utf8");
}

// workspace dir -> the tail of its queue of syncs. The tail never rejects.
const syncQueues = new Map();

/** Run task after every sync already queued for this workspace. */
export function serialized(dir, task) {
  const run = (syncQueues.get(dir) ?? Promise.resolve()).then(task);
  const tail = run.catch(() => {});
  syncQueues.set(dir, tail);
  tail.then(() => {
    if (syncQueues.get(dir) === tail) syncQueues.delete(dir);
  });
  return run;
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
