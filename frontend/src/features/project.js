import api from "../utils/axios.js";

export async function createProject({ name, description }) {
  const { data } = await api.post("/api/project", { name, description });
  return data;
}

export async function getAllProjects() {
  const { data } = await api.get("/api/project");
  return Array.isArray(data) ? data : [];
}

export async function getStarredProjects() {
  const { data } = await api.get("/api/project/starred");
  return Array.isArray(data) ? data : [];
}

export async function getProject(id) {
  const { data } = await api.get(`/api/project/${id}`);
  return data;
}

export async function toggleStar(id) {
  const { data } = await api.patch(`/api/project/${id}`);
  return data;
}

export async function deleteProject(id) {
  const { data } = await api.delete(`/api/project/${id}`);
  return data;
}
