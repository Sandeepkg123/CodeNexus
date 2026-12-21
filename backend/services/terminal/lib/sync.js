// Two-way sync between the editor's copy of a project (the file service) and
// a shell's workspace on disk (lib/workspace.js has the layout).
//
// Editor -> disk (terminal:init and terminal:sync):
//   syncProject  the whole tree: write the files whose content differs, delete
//                files removed in the editor (tracked in the manifest), then the
//                folders that went with them (deepest first, only when empty).
//   syncFiles    only the given file and folder ids. Anything that moves a
//                path (a rename, a move, a deleted folder, an unknown parent)
//                falls back to syncProject, so the result is always the same.
//
// Disk -> editor (a shell edit of a tracked file: `npm install` rewriting
// package.json, a formatter, `sed -i`):
//   Each sync stores the content hash of every file it leaves on disk. When
//   the disk copy no longer matches that hash and the editor's copy still
//   does, the disk copy is saved to the file service instead of being
//   overwritten (POST /update/:id with x-user-id and baseUpdatedAt = the
//   updatedAt recorded at the last sync). The ids that were saved are
//   returned as `pushed` so the IDE can reload them (terminal:files-changed).
//   If both copies changed, the editor wins: the disk copy is overwritten by
//   the sync (a 409 FILE_CHANGED counts as both changed). scanShellEdits does
//   the same check between syncs; index.js runs it every few seconds while a
//   shell is attached, and it never writes to disk.
//
// Limits on what goes back: only files that a sync wrote (new files made in
// the shell are never imported), only UTF-8 text without NUL bytes, at most
// 1 MB (the file service's limit). A file the shell deleted isn't deleted in
// the editor; the next sync writes it back. Symlinks are never followed and
// nothing is written outside the workspace.
//
// Every function here runs in the workspace's queue (serialized), so syncs and
// scans of one workspace never overlap, even from two sockets.
import crypto from "node:crypto";
import { constants as fsc } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { isValidId } from "../../../shared/http.js";
import { nameError } from "../../../shared/names.js";
import { fetchFile, fetchTree, updateFileContent } from "./fileService.js";
import {
  WorkspaceError,
  emptyManifest,
  ensureDirInside,
  inside,
  manifestPath,
  parentInside,
  readManifest,
  serialized,
  workspaceDir,
  writeManifest,
} from "./workspace.js";

export const MAX_SYNC_IDS = 200;
/** The file service's own limit per file (MAX_CONTENT_BYTES). */
export const MAX_IMPORT_BYTES = 1_000_000;
// The scan leaves a file alone until it has been quiet this long, so it never sends a half-written one.
const SETTLE_MS = 1_000;

const READ_FLAGS = fsc.O_RDONLY | (fsc.O_NOFOLLOW ?? 0) | (fsc.O_NONBLOCK ?? 0);
const WRITE_FLAGS = fsc.O_WRONLY | fsc.O_CREAT | fsc.O_TRUNC | (fsc.O_NOFOLLOW ?? 0) | (fsc.O_NONBLOCK ?? 0);

const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");
const textOf = (content) => (typeof content === "string" ? content : "");
const idOf = (value) => (value == null ? null : String(value));
const sameStat = (stat, seen) => Boolean(seen) && stat.mtimeMs === seen.mtimeMs && stat.size === seen.size;
const joinRel = (parentRel, name) => (parentRel ? `${parentRel}/${name}` : name);

function checkName(name) {
  const invalid = nameError(name);
  if (invalid) throw new WorkspaceError(`Unsafe name "${name}": ${invalid}`);
}

/** Flatten the tree into { id, rel, type, name, parentId, content?, updatedAt? } entries with validated names. */
function flatten(nodes, prefix = "") {
  const out = [];
  for (const node of nodes) {
    checkName(node.name);
    const rel = joinRel(prefix, node.name);
    const base = { id: isValidId(idOf(node._id)) ? idOf(node._id) : null, rel, name: node.name, parentId: idOf(node.parentId) };
    if (node.type === "folder") {
      out.push({ ...base, type: "folder" });
      out.push(...flatten(node.children ?? [], rel));
    } else {
      out.push({ ...base, type: "file", content: textOf(node.content), updatedAt: node.updatedAt ?? null });
    }
  }
  return out;
}

/**
 * Read a workspace file without following a symlink (or blocking on a FIFO).
 * Returns null when it is gone or isn't a regular file inside the workspace,
 * otherwise { seen: { mtimeMs, size }, hash, text, reason }. text is null
 * (with a reason) when the file can't go back to the editor.
 */
async function readDisk(root, target) {
  if (!(await parentInside(root, target))) return null;
  let handle;
  try {
    handle = await fs.open(target, READ_FLAGS);
  } catch {
    return null; // gone, a symlink (ELOOP) or unreadable
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) return null;
    const seen = { mtimeMs: stat.mtimeMs, size: stat.size };
    if (stat.size > MAX_IMPORT_BYTES) return { seen, hash: null, text: null, reason: "larger than 1 MB" };
    const bytes = await handle.readFile();
    const hash = sha256(bytes);
    if (bytes.length > MAX_IMPORT_BYTES) return { seen, hash, text: null, reason: "larger than 1 MB" };
    if (bytes.includes(0)) return { seen, hash, text: null, reason: "binary (NUL byte)" };
    try {
      // ignoreBOM keeps a leading BOM, so the text has exactly these bytes.
      const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
      return { seen, hash, text, reason: null };
    } catch {
      return { seen, hash, text: null, reason: "not UTF-8 text" };
    }
  } finally {
    await handle.close();
  }
}

/** Write content to target without following a symlink. Returns the { mtimeMs, size } left on disk. */
async function writeContent(root, target, content) {
  await ensureDirInside(root, path.dirname(target));
  let handle;
  try {
    handle = await fs.open(target, WRITE_FLAGS, 0o666);
  } catch (err) {
    // Something replaced the file between the check and the write (a symlink, a folder, a FIFO).
    if (!["ELOOP", "EISDIR", "ENXIO", "EEXIST"].includes(err.code)) throw err;
    await fs.rm(target, { recursive: true, force: true });
    handle = await fs.open(target, WRITE_FLAGS, 0o666);
  }
  try {
    await handle.writeFile(content, "utf8");
    const stat = await handle.stat();
    return { mtimeMs: stat.mtimeMs, size: stat.size };
  } finally {
    await handle.close();
  }
}

/** Delete a file a sync wrote (never a folder, never through a linked parent). Best effort. */
async function removeTracked(root, rel) {
  try {
    const target = inside(root, rel);
    if (!(await parentInside(root, target))) return;
    const stat = await fs.lstat(target);
    if (stat.isDirectory()) return; // the shell made a folder here: leave it
    await fs.rm(target, { force: true });
  } catch {
    // Already gone or unsafe: skip.
  }
}

const depthOf = (rel) => rel.split("/").length;
/** "a/b/c.js" -> ["a", "a/b"] */
const ancestorsOf = (rel) => rel.split("/").slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join("/"));

/** Delete a folder a sync made, only if it is empty (rmdir refuses otherwise). Never a link, never the workspace itself. */
async function removeEmptyFolder(root, rel) {
  try {
    const target = inside(root, rel);
    if (target === root || !(await parentInside(root, target))) return;
    const stat = await fs.lstat(target);
    if (!stat.isDirectory()) return; // gone, or a link or file the shell put there
    await fs.rmdir(target); // doesn't follow a link either
  } catch {
    // Not empty, gone, or unsafe: leave it.
  }
}

/**
 * Save a shell edit to the file service, based on the version recorded at the
 * last sync. A 409 whose current content is still the synced content (only
 * its metadata changed) is retried once on the new version. Returns
 * { pushed, updatedAt } | { conflict, current } | { failed, status }.
 */
async function pushShellEdit({ userId, id, text, known }) {
  let base = known.updatedAt;
  if (!base) return { failed: true, status: "no recorded version" };
  for (let attempt = 0; attempt < 2; attempt++) {
    const { status, data } = await updateFileContent({ id, userId, content: text, baseUpdatedAt: base });
    if (status === 200 && data?.updatedAt) return { pushed: true, updatedAt: data.updatedAt };
    if (status === 409 && data?.code === "FILE_CHANGED" && data.current) {
      if (attempt === 0 && sha256(textOf(data.current.content)) === known.hash && data.current.updatedAt) {
        base = data.current.updatedAt;
        continue;
      }
      return { conflict: true, current: data.current };
    }
    return { failed: true, status: status || data?.message };
  }
  return { failed: true, status: 409 };
}

const log = (rel, message) => console.warn(`[terminal] ${rel}: ${message}`);

/**
 * Bring one file to its synced state. entry is the editor's copy
 * ({ id, rel, name, parentId, content, updatedAt }); tracked is the manifest
 * record for this id from the last sync, if any. Returns the new record.
 * Shell edits that were saved to the editor are added to pushed.
 */
async function reconcileFile({ root, userId, entry, tracked, pushed }) {
  const target = inside(root, entry.rel);
  await ensureDirInside(root, path.dirname(target));
  let content = entry.content;
  let updatedAt = entry.updatedAt;
  const record = (hash, seen, diskHash = hash) => ({
    rel: entry.rel,
    name: entry.name,
    parentId: entry.parentId,
    hash,
    updatedAt,
    seen,
    diskHash,
  });

  let stat = await fs.lstat(target).catch(() => null);
  if (stat && !stat.isFile()) {
    // Never write through a symlink planted in the workspace; a folder or FIFO
    // at a file's path is replaced as well.
    await fs.rm(target, { recursive: true, force: true });
    stat = null;
  }

  const known = stat && tracked?.hash && tracked.rel === entry.rel ? tracked : null;
  if (known) {
    const serverHash = sha256(content);
    // Re-read only when the file's mtime or size moved, or it was already different last time.
    const untouched = sameStat(stat, known.seen) && known.diskHash === known.hash;
    const disk = untouched ? { hash: known.hash, seen: known.seen } : await readDisk(root, target);
    if (disk && disk.hash !== known.hash) {
      const fresh = disk.hash !== known.diskHash; // first time this disk content is seen
      if (serverHash === known.hash) {
        // Changed in the shell only: send it to the editor instead of overwriting it.
        const result = disk.text == null ? { skipped: disk.reason } : await pushShellEdit({ userId, id: entry.id, text: disk.text, known });
        if (result.pushed) {
          pushed.push(entry.id);
          updatedAt = result.updatedAt;
          return record(disk.hash, disk.seen);
        }
        if (result.conflict) {
          log(entry.rel, "changed in both the editor and the shell; keeping the editor's version");
          content = textOf(result.current.content);
          updatedAt = result.current.updatedAt ?? updatedAt;
        } else {
          // Not importable, or the save failed: leave the shell's copy alone; the next sync retries.
          if (fresh) log(entry.rel, `changed in the shell but not sent to the editor (${result.skipped ?? `save failed: ${result.status}`})`);
          return record(known.hash, disk.seen, disk.hash);
        }
      } else {
        log(entry.rel, "changed in both the editor and the shell; keeping the editor's version");
      }
    } else if (disk && serverHash === known.hash) {
      return record(known.hash, disk.seen); // unchanged on both sides
    }
    // The editor changed it (or both did, or it vanished mid-check): write the editor's copy.
  } else if (stat && stat.size === Buffer.byteLength(content, "utf8")) {
    // Not tracked at this path yet (new, renamed, moved, or an old manifest):
    // the editor's copy wins, as before. Skip identical files, so a re-sync
    // doesn't touch every file (a running `npm run dev` would restart).
    const disk = await readDisk(root, target);
    if (disk && disk.hash === sha256(content)) return record(disk.hash, disk.seen);
  }

  const seen = await writeContent(root, target, content);
  return record(sha256(content), seen);
}

// --- Full sync ---------------------------------------------------------------

/**
 * Write the project to disk. Returns { root, fileCount, pushed }.
 * Throws WorkspaceError for unsafe content. The caller checks ownership first
 * (terminal:init asks the project service), so an empty tree is an owned
 * project without files (e.g. its root folder was never created): it syncs
 * as an empty workspace.
 */
export function syncProject({ projectId, userId }) {
  const root = workspaceDir(userId, projectId);
  return serialized(root, () => syncAll({ projectId, userId, root }));
}

async function syncAll({ projectId, userId, root }) {
  const tree = await fetchTree({ projectId, userId });

  // A single root folder: its children go straight into the workspace.
  const single = tree.length === 1 && tree[0].type === "folder";
  const nodes = single ? tree[0].children ?? [] : tree;
  const entries = flatten(nodes);

  await fs.mkdir(root, { recursive: true });
  const manifestFile = manifestPath(userId, projectId);
  const previous = await readManifest(manifestFile);
  const next = emptyManifest();
  next.rootId = single && isValidId(idOf(tree[0]._id)) ? idOf(tree[0]._id) : null;

  // Remove files from the previous sync that no longer exist in the editor
  // (deleted, renamed or moved), then the folders that went with them, deepest
  // first and only when empty, so whatever the shell put in them stays.
  const current = new Set(entries.filter((e) => e.type === "file").map((e) => e.rel));
  const previousRels = previous.legacyPaths ?? Object.values(previous.files).map((f) => f.rel);
  for (const rel of previousRels) {
    if (!current.has(rel)) await removeTracked(root, rel);
  }
  const currentFolders = new Set(entries.filter((e) => e.type === "folder").map((e) => e.rel));
  const previousFolders = previous.legacyPaths
    ? previous.legacyPaths.flatMap(ancestorsOf) // an old manifest has no folders: its files' parents were made by a sync
    : Object.values(previous.folders).map((f) => f.rel);
  const goneFolders = [...new Set(previousFolders)].filter((rel) => !currentFolders.has(rel));
  goneFolders.sort((a, b) => depthOf(b) - depthOf(a));
  for (const rel of goneFolders) await removeEmptyFolder(root, rel);

  const pushed = [];
  for (const entry of entries) {
    if (entry.type === "folder") {
      await ensureDirInside(root, inside(root, entry.rel));
      if (entry.id) next.folders[entry.id] = { rel: entry.rel, name: entry.name, parentId: entry.parentId };
      continue;
    }
    const tracked = entry.id ? previous.files[entry.id] : undefined;
    const record = await reconcileFile({ root, userId, entry, tracked, pushed });
    if (entry.id) next.files[entry.id] = record;
  }

  await writeManifest(manifestFile, next);
  return { root, fileCount: current.size, pushed };
}

// --- Sync of some ids ----------------------------------------------------------

/**
 * Sync only these file or folder ids (valid ObjectIds, at most MAX_SYNC_IDS).
 * Returns { root, pushed, full }; full is true when it fell back to syncProject.
 */
export function syncFiles({ projectId, userId, fileIds }) {
  const root = workspaceDir(userId, projectId);
  return serialized(root, () => syncSome({ projectId, userId, root, fileIds }));
}

/** The workspace-relative folder for a parentId, "" for the top, or undefined when unknown. */
function folderRel(manifest, folders, parentId) {
  if (parentId === null) return manifest.rootId === null ? "" : undefined;
  if (parentId === manifest.rootId) return "";
  return folders[parentId]?.rel;
}

async function syncSome({ projectId, userId, root, fileIds }) {
  const full = async () => ({ ...(await syncAll({ projectId, userId, root })), full: true });
  const manifestFile = manifestPath(userId, projectId);
  const manifest = await readManifest(manifestFile);
  const rootStat = await fs.lstat(root).catch(() => null);
  if (manifest.legacyPaths || !rootStat?.isDirectory()) return full();

  // 1. Look everything up and plan, without touching the disk, so a fallback
  //    to the full sync starts from a clean state.
  const docs = [];
  for (const id of fileIds) docs.push({ id, doc: await fetchFile({ id, userId }) });

  const folders = { ...manifest.folders };
  const takenRels = new Set([...Object.values(manifest.files), ...Object.values(manifest.folders)].map((e) => e.rel));
  const deletes = [];
  const newFolders = [];
  const files = [];

  for (const { id, doc } of docs) {
    if (!doc) {
      if (manifest.folders[id]) return full(); // a deleted folder: its files go too
      if (manifest.files[id]) deletes.push(id);
      continue; // never synced, nothing on disk
    }
    if (idOf(doc.projectId) !== projectId) continue; // another project's file: not this workspace
    if (doc.type !== "folder") {
      files.push(doc);
      continue;
    }
    if (id === manifest.rootId) continue; // the root folder's own name isn't on disk
    const known = manifest.folders[id];
    if (known) {
      if (known.name !== doc.name || known.parentId !== idOf(doc.parentId)) return full(); // renamed or moved
      continue;
    }
    newFolders.push(doc);
  }
  for (const id of deletes) takenRels.delete(manifest.files[id].rel); // free for a file created in its place

  // New folders, parents before children (they may arrive in any order).
  let pending = newFolders;
  while (pending.length) {
    const later = [];
    for (const doc of pending) {
      const parentRel = folderRel(manifest, folders, idOf(doc.parentId));
      if (parentRel === undefined) {
        later.push(doc);
        continue;
      }
      checkName(doc.name);
      const rel = joinRel(parentRel, doc.name);
      if (takenRels.has(rel)) return full(); // the path belongs to something the editor renamed or deleted
      takenRels.add(rel);
      folders[idOf(doc._id)] = { rel, name: doc.name, parentId: idOf(doc.parentId) };
    }
    if (later.length === pending.length) return full(); // parent not known
    pending = later;
  }

  const fileEntries = [];
  for (const doc of files) {
    const id = idOf(doc._id);
    const parentRel = folderRel(manifest, folders, idOf(doc.parentId));
    if (parentRel === undefined) return full();
    checkName(doc.name);
    const rel = joinRel(parentRel, doc.name);
    const known = manifest.files[id];
    if (known ? known.rel !== rel : takenRels.has(rel)) return full(); // renamed, moved, or its path is taken
    takenRels.add(rel);
    fileEntries.push({
      id,
      rel,
      name: doc.name,
      parentId: idOf(doc.parentId),
      content: textOf(doc.content),
      updatedAt: doc.updatedAt ?? null,
    });
  }

  // 2. Apply.
  for (const id of deletes) {
    await removeTracked(root, manifest.files[id].rel);
    delete manifest.files[id];
  }
  for (const [id, folder] of Object.entries(folders)) {
    if (manifest.folders[id]) continue;
    await ensureDirInside(root, inside(root, folder.rel));
    manifest.folders[id] = folder;
  }
  const pushed = [];
  for (const entry of fileEntries) {
    manifest.files[entry.id] = await reconcileFile({ root, userId, entry, tracked: manifest.files[entry.id], pushed });
  }

  await writeManifest(manifestFile, manifest);
  return { root, pushed, full: false };
}

// --- Shell edits between syncs -------------------------------------------------

/**
 * Look for tracked files the shell changed since the last sync and save them
 * to the editor when the editor's copy is unchanged (the save's baseUpdatedAt
 * makes the file service check that). Only files whose mtime or size moved are
 * read, once they have been quiet for SETTLE_MS. Never writes to the workspace: a conflict is resolved by the next sync
 * (the editor wins). Returns { pushed }.
 */
export function scanShellEdits({ projectId, userId }) {
  const root = workspaceDir(userId, projectId);
  return serialized(root, () => scan({ projectId, userId, root }));
}

async function scan({ projectId, userId, root }) {
  const manifestFile = manifestPath(userId, projectId);
  const manifest = await readManifest(manifestFile);
  const pushed = [];
  if (manifest.legacyPaths) return { pushed };
  let changed = false;

  for (const [id, known] of Object.entries(manifest.files)) {
    if (!known.hash) continue;
    let target;
    try {
      target = inside(root, known.rel);
    } catch {
      continue;
    }
    const stat = await fs.lstat(target).catch(() => null);
    if (!stat?.isFile() || sameStat(stat, known.seen)) continue; // gone, a link or a folder (the next sync restores it), or not touched
    if (Date.now() - stat.mtimeMs < SETTLE_MS) continue; // maybe still being written: the next scan reads it
    const disk = await readDisk(root, target);
    if (!disk) continue;
    changed = true;
    const fresh = disk.hash !== known.diskHash;
    known.seen = disk.seen;
    known.diskHash = disk.hash;
    if (disk.hash === known.hash) continue; // touched, same content
    if (disk.text == null) {
      if (fresh) log(known.rel, `changed in the shell but not sent to the editor (${disk.reason})`);
      continue;
    }
    const result = await pushShellEdit({ userId, id, text: disk.text, known });
    if (result.pushed) {
      known.hash = disk.hash;
      known.updatedAt = result.updatedAt;
      pushed.push(id);
    } else if (result.conflict) {
      log(known.rel, "changed in both the editor and the shell; the next sync keeps the editor's version");
    } else {
      log(known.rel, `could not send the shell's change to the editor (${result.status})`);
    }
  }

  if (changed) await writeManifest(manifestFile, manifest);
  return { pushed };
}
