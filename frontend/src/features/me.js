import api from "../utils/axios.js";

/** GET /api/me: the signed-in user (with credits), or null when not signed in. */
export async function getMe() {
  try {
    const { data } = await api.get("/api/me");
    return data;
  } catch (err) {
    if (err.response?.status === 401) return null;
    throw err;
  }
}
