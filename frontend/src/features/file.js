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

export async function updateFile(id, { name, content }) {
  const { data } = await api.post(`/api/file/update/${id}`, { name, content });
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
