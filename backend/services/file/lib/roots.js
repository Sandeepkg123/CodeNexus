// The project's root folder: lookup, creation and the startup backfill of isRoot.
//
// A root has parentId: null, type "folder" and isRoot: true. A unique partial
// index on { owner, projectId } where isRoot is true (and the node is live)
// makes root creation race-safe: two concurrent creates can't both win.
import File from "../models/File.js";
import { nameError } from "../../../shared/names.js";
import { getProjectAccess } from "./projects.js";

const FALLBACK_ROOT_NAME = "project";

/**
 * The live root folder of a user's project, or null. Prefers the marked root
 * (isRoot: true) and falls back to the oldest unmarked one, so lookups still
 * work before the startup backfill has run.
 */
export function findRoot(owner, projectId) {
  return File.findOne({ owner, projectId, parentId: null, type: "folder", isDeleted: false }).sort({
    isRoot: -1,
    createdAt: 1,
    _id: 1,
  });
}

/**
 * Create the root folder, or return the one that already exists.
 * Returns { root, created }. A duplicate-key error means another request made
 * it first (either unique index can fire), so we return that one.
 */
export async function ensureRoot({ owner, projectId, name }) {
  const existing = await findRoot(owner, projectId);
  if (existing) return { root: existing, created: false };
  try {
    const root = await File.create({ owner, projectId, parentId: null, name, type: "folder", isRoot: true });
    return { root, created: true };
  } catch (err) {
    if (err?.code === 11000) {
      const raced = await findRoot(owner, projectId);
      if (raced) return { root: raced, created: false };
    }
    throw err;
  }
}

/**
 * A missing root (the project service's best-effort create failed, or the
 * project predates server-made roots) is created on demand, named after the
 * project. Throws 404 when the caller doesn't own the project.
 */
export async function healRoot({ owner, projectId }) {
  const project = await getProjectAccess({ owner, projectId });
  const name = typeof project?.name === "string" && !nameError(project.name) ? project.name : FALLBACK_ROOT_NAME;
  const { root, created } = await ensureRoot({ owner, projectId, name });
  if (created) console.log(`[file] created the missing root folder of project ${projectId}`);
  return root;
}

/**
 * Mark existing roots with isRoot: true (data from before the flag existed).
 * Oldest first; when a project has two live roots, the unique index rejects
 * the second, which is then marked isRoot: false so it isn't retried.
 * Runs at startup, after the indexes exist. Never bumps updatedAt.
 */
export async function backfillRootFlags() {
  const unmarked = await File.find(
    { parentId: null, type: "folder", isRoot: { $exists: false } },
    { _id: 1 }
  )
    .sort({ createdAt: 1, _id: 1 })
    .lean();
  if (!unmarked.length) return { marked: 0, duplicates: 0 };

  let marked = 0;
  let duplicates = 0;
  for (const { _id } of unmarked) {
    try {
      await File.updateOne({ _id }, { $set: { isRoot: true } }, { timestamps: false });
      marked++;
    } catch (err) {
      if (err?.code !== 11000) throw err;
      await File.updateOne({ _id }, { $set: { isRoot: false } }, { timestamps: false });
      duplicates++;
    }
  }
  console.log(`[file] isRoot backfill: marked ${marked} root folder(s); ${duplicates} extra root(s) set to isRoot: false`);
  return { marked, duplicates };
}
