// Calls to the file service, made straight to FILE_SERVICE_URL with the
// session's x-user-id, exactly like any service behind the gateway. The
// terminal never gets INTERNAL_API_KEY (a user's shell can read this
// process's environment), so it only uses the user-scoped routes, and every
// one of them checks ownership itself.
import axios from "axios";

const FILE_SERVICE_URL = process.env.FILE_SERVICE_URL || "http://localhost:8003";
const TIMEOUT_MS = 15_000;
const headers = (userId) => ({ "x-user-id": String(userId) });

/** The project tree as a raw array (the file service returns TreeNode[], not { tree }). */
export async function fetchTree({ projectId, userId }) {
  const { data } = await axios.get(`${FILE_SERVICE_URL}/tree/${projectId}`, {
    headers: headers(userId),
    timeout: TIMEOUT_MS,
  });
  return Array.isArray(data) ? data : [];
}

/** One file or folder (GET /:id), or null when it doesn't exist, is deleted or isn't the user's. id must be a valid ObjectId. */
export async function fetchFile({ id, userId }) {
  try {
    const { data } = await axios.get(`${FILE_SERVICE_URL}/${id}`, { headers: headers(userId), timeout: TIMEOUT_MS });
    return data && typeof data === "object" && !Array.isArray(data) ? data : null;
  } catch (err) {
    if (err.response?.status === 404) return null;
    throw err;
  }
}

/**
 * Save new content (POST /update/:id with baseUpdatedAt, so a stale write
 * gets 409 FILE_CHANGED instead of overwriting the editor). Never throws:
 * resolves to { status, data }, with status 0 when the request failed.
 */
export async function updateFileContent({ id, userId, content, baseUpdatedAt }) {
  try {
    const res = await axios.post(
      `${FILE_SERVICE_URL}/update/${id}`,
      { content, baseUpdatedAt },
      { headers: headers(userId), timeout: TIMEOUT_MS, validateStatus: () => true }
    );
    return { status: res.status, data: res.data };
  } catch (err) {
    return { status: 0, data: { message: err.message } };
  }
}
