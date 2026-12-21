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

const NETWORK_DOWN = "Can't reach the server. Check your connection and try again.";
const OFFLINE = "You're offline. Check your connection and try again.";
const TIMED_OUT = "The server took too long to answer. Please try again.";
const UNAVAILABLE = "The server is having trouble right now. Please try again in a moment.";

// The gateway's own "a service is down / too slow" answers. Other coded 502/503s
// (CREDITS_PENDING, AI_NOT_CONFIGURED, PAYMENTS_NOT_CONFIGURED…) say something
// specific, so their message is kept.
const GENERIC_UPSTREAM = new Set(["UPSTREAM_ERROR", "UPSTREAM_TIMEOUT"]);

/**
 * A message for an error that a person can act on: the server's { message } when
 * it sent one, plain words for network failures, timeouts and a server that is
 * down, otherwise `fallback`. Raw texts like "Network Error" or "Request failed
 * with status code 500" are never shown.
 */
export function errorMessage(err, fallback = "Something went wrong") {
  if (!err || err.code === "ERR_CANCELED") return fallback;
  const status = err.response?.status;
  const data = err.response?.data;
  const serverMessage = typeof data?.message === "string" && data.message.trim() ? data.message : null;
  const code = typeof data?.code === "string" ? data.code : null;

  if (err.code === "ETIMEDOUT" || (err.code === "ECONNABORTED" && /timeout/i.test(err.message ?? ""))) return TIMED_OUT;
  if (status === 502 || status === 503 || status === 504) {
    if (serverMessage && code && !GENERIC_UPSTREAM.has(code)) return serverMessage;
    return status === 504 ? TIMED_OUT : UNAVAILABLE;
  }
  // No response at all: offline, DNS, CORS, the gateway not running. fetch() rejects with a TypeError.
  const noResponse = (err.isAxiosError && !err.response) || (err instanceof TypeError && /fetch|network|load failed/i.test(err.message));
  if (noResponse) return typeof navigator !== "undefined" && navigator.onLine === false ? OFFLINE : NETWORK_DOWN;
  if (serverMessage) return serverMessage;
  if (status === 429) return "Too many requests. Wait a moment and try again.";
  if (err.isAxiosError) return fallback;
  return err.message || fallback;
}

export default api;
