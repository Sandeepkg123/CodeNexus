import axios from "axios";

export const SERVER_URL = (import.meta.env.VITE_SERVER_URL ?? "").replace(/\/$/, "");

// Sends the httpOnly session cookie on every request.
const api = axios.create({
  baseURL: SERVER_URL,
  withCredentials: true,
  headers: { "Content-Type": "application/json" },
});

/** The server's { message } for an axios error, or a fallback. */
export function errorMessage(err, fallback = "Something went wrong") {
  return err?.response?.data?.message || err?.message || fallback;
}

export default api;
