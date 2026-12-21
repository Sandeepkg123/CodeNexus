import axios from "axios";
import Project, { PROJECT_DESCRIPTION_MAX, PROJECT_NAME_MAX } from "../models/Project.js";
import { HttpError, isValidId, requireUserId } from "../../../shared/http.js";
import { nameError } from "../../../shared/names.js";
import { cachedList, invalidateLists, projectsKey, starredKey } from "../lib/cache.js";

const FILE_SERVICE_URL = process.env.FILE_SERVICE_URL || "http://localhost:8003";

function notFound() {
  return new HttpError(404, "Project not found");
}

// POST /  { name, description? }
export async function createProject(req, res, next) {
  try {
    const owner = requireUserId(req);
    const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
    const description = typeof req.body?.description === "string" ? req.body.description.trim() : "";

    // The project name becomes the root folder's name, so it follows the file name rules too.
    const invalid = nameError(name, { maxLength: PROJECT_NAME_MAX });
    if (invalid) return res.status(400).json({ message: invalid, code: "INVALID_NAME" });
    if (description.length > PROJECT_DESCRIPTION_MAX) {
      return res
        .status(400)
        .json({ message: `Description must be at most ${PROJECT_DESCRIPTION_MAX} characters` });
    }

    const project = await Project.create({ owner, name, description });
    await invalidateLists(owner);
    await createRootFolder({ owner, projectId: String(project._id), name });
    return res.status(201).json(project);
  } catch (err) {
    next(err);
  }
}

/**
 * Ask the file service for the project's root folder. Best effort: if it
 * fails, the project still exists and the file service creates the root on
 * the first create-file or create-folder (it self-heals a missing root).
 */
async function createRootFolder({ owner, projectId, name }) {
  try {
    await axios.post(
      `${FILE_SERVICE_URL}/create-root-folder`,
      { projectId, name },
      { headers: { "x-user-id": owner }, timeout: 10_000 }
    );
  } catch (err) {
    const detail = err.response?.data?.message || err.message;
    console.error(`[project] failed to create the root folder of project ${projectId}: ${detail}`);
  }
}

// GET /:id/access  -> { _id, name }. A read-only ownership check for other
// services (file, terminal, ai). Unlike GET /:id it writes nothing, so it
// doesn't touch updatedAt or the list caches.
export async function getProjectAccess(req, res, next) {
  try {
    const owner = requireUserId(req);
    const { id } = req.params;
    if (!isValidId(id)) throw notFound();

    const project = await Project.findOne({ _id: id, owner }, { name: 1 }).lean();
    if (!project) throw notFound();
    return res.json({ _id: project._id, name: project.name });
  } catch (err) {
    next(err);
  }
}

// GET /  (all projects, newest first)
export async function getProjects(req, res, next) {
  try {
    const owner = requireUserId(req);
    const projects = await cachedList(owner, projectsKey(owner), () =>
      Project.find({ owner }).sort({ updatedAt: -1 }).lean()
    );
    return res.json(projects);
  } catch (err) {
    next(err);
  }
}

// GET /starred
export async function getStarredProjects(req, res, next) {
  try {
    const owner = requireUserId(req);
    const projects = await cachedList(owner, starredKey(owner), () =>
      Project.find({ owner, starred: true }).sort({ updatedAt: -1 }).lean()
    );
    return res.json(projects);
  } catch (err) {
    next(err);
  }
}

// GET /:id  (also records lastOpenedAt, without touching updatedAt: opening a
// project must not move it to the top of the dashboard)
export async function getProject(req, res, next) {
  try {
    const owner = requireUserId(req);
    const { id } = req.params;
    if (!isValidId(id)) throw notFound();

    const project = await Project.findOneAndUpdate(
      { _id: id, owner },
      { $set: { lastOpenedAt: new Date() } },
      { returnDocument: "after", timestamps: false }
    ).lean();
    if (!project) throw notFound();

    await invalidateLists(owner); // the cached lists carry lastOpenedAt
    return res.json(project);
  } catch (err) {
    next(err);
  }
}

// PATCH /:id  (toggle starred)
// One atomic update (an update pipeline flips the stored value), so two quick
// clicks always give two flips; read-then-save could lose one. Starring
// doesn't touch updatedAt.
export async function toggleStar(req, res, next) {
  try {
    const owner = requireUserId(req);
    const { id } = req.params;
    if (!isValidId(id)) throw notFound();

    const project = await Project.findOneAndUpdate(
      { _id: id, owner },
      [{ $set: { starred: { $not: ["$starred"] } } }],
      { returnDocument: "after", updatePipeline: true, timestamps: false }
    ).lean();
    if (!project) throw notFound();

    await invalidateLists(owner);
    return res.json(project);
  } catch (err) {
    next(err);
  }
}

// POST /internal/projects/:id/touch  (x-internal-key, x-user-id)
// Sets updatedAt to now: the project's files changed. Nothing else changes.
export async function touchProject(req, res, next) {
  try {
    const owner = requireUserId(req);
    const { id } = req.params;
    if (!isValidId(id)) throw notFound();

    const result = await Project.updateOne(
      { _id: id, owner },
      { $set: { updatedAt: new Date() } },
      { timestamps: false }
    );
    if (!result.matchedCount) throw notFound();

    await invalidateLists(owner); // the list order changed
    return res.json({ message: "Project touched" });
  } catch (err) {
    next(err);
  }
}

/** Ask the file service to soft-delete every file of the project. Throws 502 when it can't. */
async function deleteProjectFiles({ owner, projectId }) {
  try {
    await axios.delete(`${FILE_SERVICE_URL}/project/${projectId}`, {
      headers: { "x-user-id": owner },
      timeout: 10_000,
    });
  } catch (err) {
    console.error(`[project] failed to delete files of project ${projectId}: ${err.message}`);
    throw new HttpError(502, "Could not delete the project's files. Please try again.", "UPSTREAM_ERROR");
  }
}

// DELETE /:id  (also soft-deletes the project's files)
// Files first: if the file service fails, the answer is 502 and the project
// stays, so the user can retry. Deleting the project first (as before) left its
// files live forever whenever that call failed. A second pass after the delete
// catches a file created meanwhile (e.g. by a running AI request): once the
// project is gone, no new root can be created in it.
export async function deleteProject(req, res, next) {
  try {
    const owner = requireUserId(req);
    const { id } = req.params;
    if (!isValidId(id)) throw notFound();

    if (!(await Project.exists({ _id: id, owner }))) throw notFound();
    await deleteProjectFiles({ owner, projectId: id });

    const project = await Project.findOneAndDelete({ _id: id, owner });
    if (!project) throw notFound(); // deleted by a concurrent request
    await invalidateLists(owner);

    await deleteProjectFiles({ owner, projectId: id }).catch(() => {}); // logged inside; best effort

    return res.json({ message: "Project deleted" });
  } catch (err) {
    next(err);
  }
}
