import File, { MAX_CONTENT_BYTES } from "../models/File.js";
import { HttpError, isValidId, requireUserId } from "../../../shared/http.js";
import { extensionOf, languageOf, nameError } from "../../../shared/names.js";
import { buildTree, collectSubtreeIds } from "../lib/tree.js";
import { getProjectAccess, touchProject } from "../lib/projects.js";
import { ensureRoot, findRoot, healRoot } from "../lib/roots.js";

const live = { isDeleted: false };

function fileNotFound() {
  return new HttpError(404, "File not found");
}

function cleanName(raw) {
  const name = typeof raw === "string" ? raw.trim() : "";
  const invalid = nameError(name);
  if (invalid) throw new HttpError(400, invalid, "INVALID_NAME");
  return name;
}

function cleanContent(raw) {
  if (raw === undefined || raw === null) return "";
  if (typeof raw !== "string") throw new HttpError(400, "content must be a string");
  if (Buffer.byteLength(raw, "utf8") > MAX_CONTENT_BYTES) {
    throw new HttpError(413, "File content is larger than 1 MB");
  }
  return raw;
}

function requireProjectId(raw) {
  if (!isValidId(raw)) throw new HttpError(400, "projectId is required");
  return raw;
}

/**
 * Resolve the parent folder for a new node. A null or missing parentId means
 * the project's root folder (the AI's create_folder tool depends on this).
 * A missing root is created on the spot (after an ownership check), so a
 * project whose root was never made still works.
 */
async function resolveParent(owner, projectId, parentId) {
  if (parentId === null || parentId === undefined || parentId === "") {
    return (await findRoot(owner, projectId)) ?? (await healRoot({ owner, projectId }));
  }
  const parent = isValidId(parentId) ? await File.findOne({ _id: parentId, owner, projectId, ...live }) : null;
  if (!parent || parent.type !== "folder") {
    throw new HttpError(400, "parentId must be a folder in this project", "INVALID_PARENT");
  }
  return parent;
}

/** Optional baseUpdatedAt for stale-save protection: null when absent, a Date otherwise. */
function parseBaseUpdatedAt(raw) {
  if (raw === undefined || raw === null || raw === "") return null;
  const date = typeof raw === "string" ? new Date(raw) : null;
  if (!date || Number.isNaN(date.getTime())) {
    throw new HttpError(400, "baseUpdatedAt must be an ISO date string");
  }
  return date;
}

// The errorHandler only sends { message, code }, so this 409 is sent directly.
function fileChanged(res, current) {
  return res.status(409).json({ message: "This file changed since you opened it", code: "FILE_CHANGED", current });
}

function duplicateName(err) {
  if (err?.code === 11000) {
    return new HttpError(409, "A file or folder with this name already exists here", "DUPLICATE_NAME");
  }
  return err;
}

// POST /create-root-folder  { projectId, name }  (idempotent)
// The project service calls this right after creating a project. Only the
// project's owner may create its root (404 otherwise); the unique isRoot
// index makes concurrent calls return the same root.
export async function createRootFolder(req, res, next) {
  try {
    const owner = requireUserId(req);
    const projectId = requireProjectId(req.body?.projectId);
    const name = cleanName(req.body?.name);
    await getProjectAccess({ owner, projectId });

    const { root, created } = await ensureRoot({ owner, projectId, name });
    return res.status(created ? 201 : 200).json(root);
  } catch (err) {
    next(err);
  }
}

// POST /create-folder  { projectId, parentId, name }
export async function createFolder(req, res, next) {
  try {
    const owner = requireUserId(req);
    const projectId = requireProjectId(req.body?.projectId);
    const name = cleanName(req.body?.name);
    const parent = await resolveParent(owner, projectId, req.body?.parentId);

    const folder = await File.create({ owner, projectId, parentId: parent._id, name, type: "folder" }).catch(
      (err) => {
        throw duplicateName(err);
      }
    );
    touchProject({ owner, projectId });
    return res.status(201).json(folder);
  } catch (err) {
    next(err);
  }
}

// POST /create-file  { projectId, parentId, name, content?, language? }
export async function createFile(req, res, next) {
  try {
    const owner = requireUserId(req);
    const projectId = requireProjectId(req.body?.projectId);
    const name = cleanName(req.body?.name);
    const content = cleanContent(req.body?.content);
    const parent = await resolveParent(owner, projectId, req.body?.parentId);
    const language =
      typeof req.body?.language === "string" && req.body.language.trim() && req.body.language !== "plaintext"
        ? req.body.language.trim()
        : languageOf(name);

    const file = await File.create({
      owner,
      projectId,
      parentId: parent._id,
      name,
      type: "file",
      extension: extensionOf(name),
      language,
      content,
      size: Buffer.byteLength(content, "utf8"),
    }).catch((err) => {
      throw duplicateName(err);
    });
    touchProject({ owner, projectId });
    return res.status(201).json(file);
  } catch (err) {
    next(err);
  }
}

// POST /update/:id  { name?, content?, baseUpdatedAt? }
// baseUpdatedAt (optional) is the updatedAt the editor loaded. When it no
// longer matches (the AI or another tab saved in between), nothing is written
// and the answer is 409 FILE_CHANGED with the current file. The AI's edit_file
// sends it; create_file and update_file (full rewrites) don't, so they keep
// last-write-wins.
export async function updateFile(req, res, next) {
  try {
    const owner = requireUserId(req);
    const { id } = req.params;
    if (!isValidId(id)) throw fileNotFound();
    const base = parseBaseUpdatedAt(req.body?.baseUpdatedAt);

    const node = await File.findOne({ _id: id, owner, ...live });
    if (!node) throw fileNotFound();
    if (base && node.updatedAt.getTime() !== base.getTime()) return fileChanged(res, node);

    const changes = {};
    if (req.body?.name !== undefined) {
      const name = cleanName(req.body.name);
      if (name !== node.name) {
        changes.name = name;
        if (node.type === "file") {
          changes.extension = extensionOf(name);
          changes.language = languageOf(name);
        }
      }
    }
    if (req.body?.content !== undefined) {
      if (node.type === "folder") throw new HttpError(400, "Folders have no content");
      const content = cleanContent(req.body.content);
      if (content !== node.content) {
        changes.content = content;
        changes.size = Buffer.byteLength(content, "utf8");
      }
    }
    // Nothing changed: no write, so updatedAt stays and the editor's base stays valid.
    if (!Object.keys(changes).length) return res.json(node);

    if (!base) {
      node.set(changes);
      await node.save().catch((err) => {
        throw duplicateName(err);
      });
      touchProject({ owner, projectId: node.projectId });
      return res.json(node);
    }

    // Compare-and-set on updatedAt, so a write that lands between the read
    // above and this update can't be overwritten.
    const updated = await File.findOneAndUpdate(
      { _id: id, owner, ...live, updatedAt: base },
      { $set: changes },
      { returnDocument: "after" }
    )
      .lean()
      .catch((err) => {
        throw duplicateName(err);
      });
    if (updated) {
      touchProject({ owner, projectId: updated.projectId });
      return res.json(updated);
    }

    const current = await File.findOne({ _id: id, owner, ...live }).lean();
    if (!current) throw fileNotFound();
    return fileChanged(res, current);
  } catch (err) {
    next(err);
  }
}

/** True when walking up the parents from startId meets nodeId (at most 256 levels). */
async function reachesNode(startId, nodeId, owner) {
  let current = startId;
  for (let depth = 0; current && depth < 256; depth++) {
    if (String(current) === String(nodeId)) return true;
    const parent = await File.findOne({ _id: current, owner, ...live }, { parentId: 1 }).lean();
    current = parent?.parentId ?? null;
  }
  return false;
}

// POST /move/:id  { parentId }  (null or "" means the root folder)
// Moves a file or folder (with everything inside it) to another folder of the
// same project. updatedAt is left alone: it is the content version that
// baseUpdatedAt checks, and a move doesn't change the content, so an editor
// tab open on the file keeps saving without a false FILE_CHANGED.
export async function moveFile(req, res, next) {
  try {
    const owner = requireUserId(req);
    const { id } = req.params;
    if (!isValidId(id)) throw fileNotFound();

    const node = await File.findOne({ _id: id, owner, ...live });
    if (!node) throw fileNotFound();
    if (node.parentId === null || node.isRoot) {
      throw new HttpError(400, "The project's root folder can't be moved");
    }

    const target = await resolveParent(owner, node.projectId, req.body?.parentId);
    if (String(target._id) === String(node.parentId)) return res.json(node); // already there

    if (node.type === "folder") {
      const inside = await collectSubtreeIds(File, { rootId: node._id, owner, projectId: node.projectId });
      if (inside.some((x) => String(x) === String(target._id))) {
        throw new HttpError(400, "A folder can't be moved into itself", "INVALID_PARENT");
      }
    }

    // Only if it is still where we read it, so two moves can't interleave.
    const moved = await File.findOneAndUpdate(
      { _id: node._id, owner, ...live, parentId: node.parentId },
      { $set: { parentId: target._id } },
      { returnDocument: "after", timestamps: false }
    )
      .lean()
      .catch((err) => {
        throw duplicateName(err);
      });
    if (!moved) throw new HttpError(409, "This file was moved or deleted meanwhile. Reload and try again.");

    // Two folder moves at the same moment (A into B while B goes into A) can
    // each pass the check above and form a loop cut off from the root. Walk up
    // from the new parent; if the path meets this folder, undo the move.
    if (node.type === "folder" && (await reachesNode(target._id, node._id, owner))) {
      await File.updateOne({ _id: node._id, owner, parentId: target._id }, { $set: { parentId: node.parentId } }, { timestamps: false });
      throw new HttpError(409, "Another move changed these folders meanwhile. Reload and try again.");
    }

    touchProject({ owner, projectId: node.projectId });
    return res.json(moved);
  } catch (err) {
    next(err);
  }
}

// DELETE /:id  (soft delete, including every descendant)
export async function deleteFile(req, res, next) {
  try {
    const owner = requireUserId(req);
    const { id } = req.params;
    if (!isValidId(id)) throw fileNotFound();

    const node = await File.findOne({ _id: id, owner, ...live });
    if (!node) throw fileNotFound();
    if (node.parentId === null) {
      throw new HttpError(400, "The project's root folder can't be deleted");
    }

    const ids = await collectSubtreeIds(File, { rootId: node._id, owner, projectId: node.projectId });
    const result = await File.updateMany(
      { _id: { $in: ids }, owner },
      { $set: { isDeleted: true, deletedAt: new Date() } }
    );
    touchProject({ owner, projectId: node.projectId });
    return res.json({ message: "Deleted", count: result.modifiedCount });
  } catch (err) {
    next(err);
  }
}

// GET /:id
export async function getFile(req, res, next) {
  try {
    const owner = requireUserId(req);
    const { id } = req.params;
    if (!isValidId(id)) throw fileNotFound();

    const node = await File.findOne({ _id: id, owner, ...live }).lean();
    if (!node) throw fileNotFound();
    return res.json(node);
  } catch (err) {
    next(err);
  }
}

// GET /tree/:projectId  -> TreeNode[] (a raw array, normally [rootFolder])
export async function getTree(req, res, next) {
  try {
    const owner = requireUserId(req);
    const { projectId } = req.params;
    if (!isValidId(projectId)) return res.json([]);

    const files = await File.find({ projectId, owner, ...live }).lean();
    return res.json(buildTree(files));
  } catch (err) {
    next(err);
  }
}

// DELETE /project/:projectId  (called by the project service when a project is deleted)
export async function deleteProjectFiles(req, res, next) {
  try {
    const owner = requireUserId(req);
    const { projectId } = req.params;
    if (!isValidId(projectId)) return res.json({ message: "Deleted", count: 0 });

    const result = await File.updateMany(
      { projectId, owner, ...live },
      { $set: { isDeleted: true, deletedAt: new Date() } }
    );
    return res.json({ message: "Deleted", count: result.modifiedCount });
  } catch (err) {
    next(err);
  }
}
