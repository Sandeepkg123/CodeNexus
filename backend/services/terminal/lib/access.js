// Ownership check against the project service (read-only GET /:id/access).
// The file service's tree is already scoped to the user, but an empty tree
// can't tell "not yours" from "no files yet", so the terminal asks first.
import axios from "axios";
import { WorkspaceError } from "./workspace.js";

const PROJECT_SERVICE_URL = process.env.PROJECT_SERVICE_URL || "http://localhost:8002";

/** Resolves when the user owns the project. A 404 becomes WorkspaceError("Project not found"); other errors are rethrown. */
export async function assertProjectAccess({ projectId, userId }) {
  try {
    await axios.get(`${PROJECT_SERVICE_URL}/${projectId}/access`, {
      headers: { "x-user-id": String(userId) },
      timeout: 10_000,
    });
  } catch (err) {
    if (err.response?.status === 404) throw new WorkspaceError("Project not found");
    throw err;
  }
}
