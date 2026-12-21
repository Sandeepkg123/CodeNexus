import api from "../utils/axios.js";

/** POST /api/auth/logout: ends this device's session (POST, so a link or image on another site can't). */
export async function logout() {
  await api.post("/api/auth/logout");
}
