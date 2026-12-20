import api from "../utils/axios.js";

/** GET /api/auth/logout: ends this device's session. */
export async function logout() {
  await api.get("/api/auth/logout");
}
