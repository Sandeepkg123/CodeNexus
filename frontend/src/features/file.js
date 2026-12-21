import api from "../utils/axios.js";

export async function createRootFolder({ projectId, name }) {
  const { data } = await api.post("/api/file/create-root-folder", { projectId, name });
  return data;
}

export async function createFolder({ projectId, parentId, name }) {
  const { data } = await api.post("/api/file/create-folder", { projectId, parentId, name });
  return data;
}

export async function createFile({ projectId, parentId, name, content = "", language }) {
  const { data } = await api.post("/api/file/create-file", { projectId, parentId, name, content, language });
  return data;
}

/**
 * Rename and/or change a file. baseUpdatedAt is the updatedAt you last loaded or saved:
 * if the file changed since then, the server answers 409 { code: "FILE_CHANGED", current }.
 */
export async function updateFile(id, { name, content, baseUpdatedAt }) {
  const { data } = await api.post(`/api/file/update/${id}`, { name, content, baseUpdatedAt });
  return data;
}

/** Move a file or folder into another folder of its project (null = the root). Keeps updatedAt. */
export async function moveFile(id, parentId) {
  const { data } = await api.post(`/api/file/move/${id}`, { parentId });
  return data;
}

export async function deleteFile(id) {
  const { data } = await api.delete(`/api/file/${id}`);
  return data;
}

export async function getFile(id) {
  const { data } = await api.get(`/api/file/${id}`);
  return data;
}

/** The project's tree: normally [rootFolder] with nested children. */
export async function getTree(projectId) {
  const { data } = await api.get(`/api/file/tree/${projectId}`);
  return Array.isArray(data) ? data : [];
}
