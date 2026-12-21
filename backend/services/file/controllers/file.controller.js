import File, { MAX_CONTENT_BYTES } from "../models/File.js";
import { HttpError, isValidId, requireUserId } from "../../../shared/http.js";
import { extensionOf, languageOf, nameError } from "../../../shared/names.js";
import { buildTree, collectSubtreeIds } from "../lib/tree.js";
import { getProjectAccess } from "../lib/projects.js";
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
    return res.status(201).json(file);
  } catch (err) {
    next(err);
  }
}

// POST /update/:id  { name?, content? }
export async function updateFile(req, res, next) {
  try {
    const owner = requireUserId(req);
    const { id } = req.params;
    if (!isValidId(id)) throw fileNotFound();

    const node = await File.findOne({ _id: id, owner, ...live });
    if (!node) throw fileNotFound();

    if (req.body?.name !== undefined) {
      const name = cleanName(req.body.name);
      if (name !== node.name) {
        node.name = name;
        if (node.type === "file") {
          node.extension = extensionOf(name);
          node.language = languageOf(name);
        }
      }
    }
    if (req.body?.content !== undefined) {
      if (node.type === "folder") throw new HttpError(400, "Folders have no content");
      node.content = cleanContent(req.body.content);
      node.size = Buffer.byteLength(node.content, "utf8");
    }

    await node.save().catch((err) => {
      throw duplicateName(err);
    });
    return res.json(node);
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
    const result = await File.updateMany({ _id: { $in: ids }, owner }, { $set: { isDeleted: true } });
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

    const result = await File.updateMany({ projectId, owner, ...live }, { $set: { isDeleted: true } });
    return res.json({ message: "Deleted", count: result.modifiedCount });
  } catch (err) {
    next(err);
  }
}
