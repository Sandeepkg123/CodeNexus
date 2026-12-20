import api from "../utils/axios.js";

/** POST /api/auth/login with a Firebase ID token. Sets the session cookie and returns the user. */
export async function login(token) {
  const { data } = await api.post("/api/auth/login", { token });
  return data.user;
}
