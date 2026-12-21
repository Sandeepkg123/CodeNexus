// Ownership checks against the project service (read-only GET /:id/access).
import axios from "axios";
import { HttpError } from "../../../shared/http.js";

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
