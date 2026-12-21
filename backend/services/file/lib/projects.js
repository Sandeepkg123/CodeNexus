// Calls to the project service: ownership checks (read-only GET /:id/access)
// and the activity "touch" that keeps the project's updatedAt current.
import axios from "axios";
import { HttpError } from "../../../shared/http.js";
import { internalClient } from "../../../shared/internal.js";

const PROJECT_SERVICE_URL = process.env.PROJECT_SERVICE_URL || "http://localhost:8002";

/**
 * Returns { _id, name } when the caller owns the project. Throws 404 when the
 * project service says it doesn't exist or isn't theirs, and 502 when the
 * project service can't answer (fail closed: an error never means "allowed").
 */
export async function getProjectAccess({ owner, projectId }) {
  try {
    const { data } = await axios.get(`${PROJECT_SERVICE_URL}/${projectId}/access`, {
      headers: { "x-user-id": String(owner) },
      timeout: 10_000,
    });
    return data;
  } catch (err) {
    if (err.response?.status === 404) throw new HttpError(404, "Project not found");
    console.error(`[file] project access check failed for ${projectId}: ${err.message}`);
    throw new HttpError(502, "A required service is unavailable", "UPSTREAM_ERROR");
  }
}

// At most one touch per project per window (per file-service instance): a burst
// of saves, or an AI run writing ten files, bumps updatedAt once.
export const TOUCH_INTERVAL_MS = 30_000;
const lastTouch = new Map(); // projectId -> time of the last touch sent
const projectInternal = internalClient(PROJECT_SERVICE_URL, { timeout: 5_000 });
let warnedNoKey = false;
let lastFailureLog = 0;

setInterval(() => {
  const cutoff = Date.now() - TOUCH_INTERVAL_MS;
  for (const [projectId, at] of lastTouch) if (at < cutoff) lastTouch.delete(projectId);
}, 60_000).unref();

/**
 * Fire and forget: tell the project service its files changed, so the
 * project's updatedAt (the dashboard order) follows real activity. Never
 * throws and never delays the caller; a failure is only logged.
 */
export function touchProject({ owner, projectId }) {
  if (!process.env.INTERNAL_API_KEY) {
    if (!warnedNoKey) {
      warnedNoKey = true;
      console.warn("[file] INTERNAL_API_KEY is not set: project updatedAt won't follow file changes");
    }
    return;
  }
  const id = String(projectId);
  const now = Date.now();
  if (now - (lastTouch.get(id) ?? 0) < TOUCH_INTERVAL_MS) return;
  lastTouch.set(id, now);

  projectInternal
    .post(`/internal/projects/${id}/touch`, null, { headers: { "x-user-id": String(owner) } })
    .catch((err) => {
      if (err.response?.status === 404) return; // the project was deleted meanwhile
      if (Date.now() - lastFailureLog < 10_000) return;
      lastFailureLog = Date.now();
      console.error(`[file] project touch failed for ${id}: ${err.response?.data?.message || err.message}`);
    });
}
