import axios from "axios";

export const SERVER_URL = (import.meta.env.VITE_SERVER_URL ?? "").replace(/\/$/, "");

/** Fired on window when a request comes back 401: the session cookie expired or was revoked. App.jsx handles it. */
export const SESSION_EXPIRED_EVENT = "codenexus:session-expired";

export function notifySessionExpired() {
  window.dispatchEvent(new CustomEvent(SESSION_EXPIRED_EVENT));
}

// A 401 from these is expected (bootstrap, signing in, signing out an expired session), not an expiry.
const NO_EXPIRY_SIGNAL = ["/api/me", "/api/auth/login", "/api/auth/logout"];

// Sends the httpOnly session cookie on every request.
const api = axios.create({
  baseURL: SERVER_URL,
  withCredentials: true,
  headers: { "Content-Type": "application/json" },
});

api.interceptors.response.use(
  (response) => response,
  (error) => {
    const url = error.config?.url ?? "";
    if (error.response?.status === 401 && !NO_EXPIRY_SIGNAL.some((path) => url.startsWith(path))) notifySessionExpired();
    return Promise.reject(error);
  }
);

/** The server's { message } for an axios error, or a fallback. */
export function errorMessage(err, fallback = "Something went wrong") {
  return err?.response?.data?.message || err?.message || fallback;
}

export default api;
