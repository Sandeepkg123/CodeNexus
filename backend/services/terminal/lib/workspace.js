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
