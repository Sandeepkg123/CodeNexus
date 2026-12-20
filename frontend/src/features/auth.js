import api from "../utils/axios.js";

/** POST /api/auth/login with a Firebase ID token. Sets the session cookie. */
export async function login(token) {
  const { data } = await api.post("/api/auth/login", { token });
  return data.user;
}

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

/** GET /api/auth/logout: ends this device's session. */
export async function logout() {
  await api.get("/api/auth/logout");
}
