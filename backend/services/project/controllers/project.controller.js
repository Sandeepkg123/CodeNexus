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
    return res.status(201).json(project);
  } catch (err) {
    next(err);
  }
}

// GET /  (all projects, newest first)
export async function getProjects(req, res, next) {
  try {
    const owner = requireUserId(req);
    const projects = await cachedList(projectsKey(owner), () =>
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
    const projects = await cachedList(starredKey(owner), () =>
      Project.find({ owner, starred: true }).sort({ updatedAt: -1 }).lean()
    );
    return res.json(projects);
  } catch (err) {
    next(err);
  }
}

// GET /:id  (also records lastOpenedAt)
export async function getProject(req, res, next) {
  try {
    const owner = requireUserId(req);
    const { id } = req.params;
    if (!isValidId(id)) throw notFound();

    const project = await Project.findOneAndUpdate(
      { _id: id, owner },
      { $set: { lastOpenedAt: new Date() } },
      { returnDocument: "after" }
    ).lean();
    if (!project) throw notFound();

    await invalidateLists(owner); // updatedAt changed, so the list order changed
    return res.json(project);
  } catch (err) {
    next(err);
  }
}

// PATCH /:id  (toggle starred)
export async function toggleStar(req, res, next) {
  try {
    const owner = requireUserId(req);
    const { id } = req.params;
    if (!isValidId(id)) throw notFound();

    const project = await Project.findOne({ _id: id, owner });
    if (!project) throw notFound();
    project.starred = !project.starred;
    await project.save();

    await invalidateLists(owner);
    return res.json(project);
  } catch (err) {
    next(err);
  }
}

// DELETE /:id  (also soft-deletes the project's files)
export async function deleteProject(req, res, next) {
  try {
    const owner = requireUserId(req);
    const { id } = req.params;
    if (!isValidId(id)) throw notFound();

    const project = await Project.findOneAndDelete({ _id: id, owner });
    if (!project) throw notFound();
    await invalidateLists(owner);

    // Cascade to the file service, so no orphaned files are left behind.
    try {
      await axios.delete(`${FILE_SERVICE_URL}/project/${id}`, {
        headers: { "x-user-id": owner },
        timeout: 10_000,
      });
    } catch (err) {
      console.error(`[project] failed to delete files of project ${id}: ${err.message}`);
    }

    return res.json({ message: "Project deleted" });
  } catch (err) {
    next(err);
  }
}
