// File service client used by the agent's tools. Calls go straight to the
// file service (never through the gateway) and carry the user's x-user-id, so
// the file service's owner scoping applies to everything the agent does.
import axios from "axios";

const FILE_SERVICE_URL = process.env.FILE_SERVICE_URL || "http://localhost:8003";

const http = axios.create({ baseURL: FILE_SERVICE_URL, timeout: 15_000 });

function headers(userId) {
  return { "x-user-id": String(userId) };
}

/** Turn an axios error into an Error with the service's message. */
function toError(err) {
  const message = err.response?.data?.message || err.message || "File service request failed";
  const error = new Error(message);
  error.status = err.response?.status;
  error.code = err.response?.data?.code;
  return error;
}

async function call(promise) {
  try {
    const { data } = await promise;
    return data;
  } catch (err) {
    throw toError(err);
  }
}

export const getTree = ({ projectId, userId }) =>
  call(http.get(`/tree/${projectId}`, { headers: headers(userId) }));

export const getFile = ({ id, userId }) => call(http.get(`/${id}`, { headers: headers(userId) }));

export const createFolder = ({ projectId, parentId, name, userId }) =>
  call(http.post("/create-folder", { projectId, parentId, name }, { headers: headers(userId) }));

export const createFile = ({ projectId, parentId, name, content, language, userId }) =>
  call(
    http.post("/create-file", { projectId, parentId, name, content, language }, { headers: headers(userId) })
  );

/**
 * baseUpdatedAt (optional) is the updatedAt of the version the change is based
 * on. The file service rejects a stale save with 409 { code: "FILE_CHANGED" }.
 */
export const updateFile = ({ id, name, content, baseUpdatedAt, userId }) =>
  call(
    http.post(
      `/update/${id}`,
      { name, content, ...(baseUpdatedAt !== undefined && baseUpdatedAt !== null ? { baseUpdatedAt } : {}) },
      { headers: headers(userId) }
    )
  );

export const deleteFile = ({ id, userId }) => call(http.delete(`/${id}`, { headers: headers(userId) }));
