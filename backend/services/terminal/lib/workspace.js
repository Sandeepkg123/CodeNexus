// Sync a project's files from the file service onto disk for the shell.
//
// Layout:
//   WORKSPACE_ROOT/<projectId>/            the files (root folder's children)
//   WORKSPACE_ROOT/.manifests/<id>.json    paths written by the last sync
//
// The manifest lets a re-sync delete files that were removed in the editor,
// without touching what the shell created (node_modules, build output).
// (Only ever writing files would leave deleted ones on disk.)
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import axios from "axios";
import { nameError } from "../../../shared/names.js";

export const WORKSPACE_ROOT = path.resolve(process.env.WORKSPACE_ROOT || path.join(os.tmpdir(), "codenexus"));
const FILE_SERVICE_URL = process.env.FILE_SERVICE_URL || "http://localhost:8003";
const MANIFEST_DIR = path.join(WORKSPACE_ROOT, ".manifests");

export class WorkspaceError extends Error {}

export function workspaceDir(projectId) {
  return path.join(WORKSPACE_ROOT, projectId);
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

async function readManifest(projectId) {
  try {
    const raw = await fs.readFile(path.join(MANIFEST_DIR, `${projectId}.json`), "utf8");
    const paths = JSON.parse(raw);
    return Array.isArray(paths) ? paths : [];
  } catch {
    return [];
  }
}

async function writeManifest(projectId, paths) {
  await fs.mkdir(MANIFEST_DIR, { recursive: true });
  await fs.writeFile(path.join(MANIFEST_DIR, `${projectId}.json`), JSON.stringify(paths), "utf8");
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
 * Throws WorkspaceError for "not found" or unsafe content.
 */
export async function syncProject({ projectId, userId }) {
  const tree = await fetchTree({ projectId, userId });
  if (!tree.length) throw new WorkspaceError("Project not found");

  // A single root folder: its children go straight into the workspace.
  const nodes = tree.length === 1 && tree[0].type === "folder" ? tree[0].children ?? [] : tree;
  const entries = flatten(nodes);

  const root = workspaceDir(projectId);
  await fs.mkdir(root, { recursive: true });

  // Remove files from the previous sync that no longer exist in the editor.
  const current = new Set(entries.filter((e) => e.type === "file").map((e) => e.rel));
  for (const rel of await readManifest(projectId)) {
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

  await writeManifest(projectId, [...current]);
  return { root, fileCount: current.size };
}
