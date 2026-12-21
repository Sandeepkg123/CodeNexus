import { useEffect, useRef, useState } from "react";
import { useDispatch } from "react-redux";
import { useLocation, useNavigate } from "react-router-dom";
import { m } from "motion/react";
import { Bot, Code2, Loader2, SquareTerminal } from "lucide-react";
import toast from "react-hot-toast";

import Logo from "../components/Logo.jsx";
import { login } from "../features/login.js";
import { firebaseConfigured, preloadFirebase, signInWithGoogle } from "../utils/firebase.js";
import { onIdle } from "../utils/idle.js";
import { errorMessage } from "../utils/axios.js";
import { setUserData } from "../redux/userSlice.js";

function GoogleIcon() {
  return (
    <svg viewBox="0 0 48 48" className="h-5 w-5" aria-hidden="true">
      <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3 0 5.8 1.1 7.9 3l5.7-5.7C34.1 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
      <path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3 0 5.8 1.1 7.9 3l5.7-5.7C34.1 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 38.2 44 33 44 24c0-1.3-.1-2.4-.4-3.5z" />
    </svg>
  );
}

const FEATURES = [
  { icon: Bot, text: "An AI agent that writes your project files" },
  { icon: Code2, text: "A VS Code-style editor with live preview" },
  { icon: SquareTerminal, text: "A real terminal to install and run code" },
];

// What to tell the person for each Firebase error. null: say nothing, because
// they closed the popup themselves or a newer click replaced it.
const SIGN_IN_ERRORS = {
  "auth/popup-closed-by-user": null,
  "auth/cancelled-popup-request": null,
  "auth/user-cancelled": null,
  "auth/popup-blocked": "Allow pop-ups for this site and try again.",
  "auth/network-request-failed": "Couldn't reach Google. Check your connection and try again.",
  "auth/timeout": "Google took too long to answer. Please try again.",
  "auth/too-many-requests": "Too many sign-in attempts. Wait a few minutes and try again.",
  "auth/user-disabled": "This Google account has been disabled for this app.",
  "auth/web-storage-unsupported":
    "Your browser is blocking the cookies Google sign-in needs. Allow them for this site, or try another browser.",
  "auth/unauthorized-domain":
    "Google sign-in isn't allowed on this web address yet. Add it under Authorized domains in the Firebase console.",
  "auth/operation-not-allowed": "Google sign-in is turned off for this app. Enable it in the Firebase console.",
  "auth/invalid-api-key": "Sign-in isn't set up correctly: the Firebase API key is invalid.",
  "app/sdk-load-failed": "Couldn't load Google sign-in. Check your connection and try again.",
};

/** Plain words for a failed sign-in, or null when there is nothing to say. */
function signInErrorMessage(err) {
  const code = typeof err?.code === "string" ? err.code : "";
  if (code in SIGN_IN_ERRORS) return SIGN_IN_ERRORS[code];
  if (code.startsWith("auth/api-key-not-valid")) return SIGN_IN_ERRORS["auth/invalid-api-key"];
  if (code.startsWith("auth/")) return "Google sign-in didn't work. Please try again."; // never "Firebase: Error (auth/…)"
  if (err?.response?.status === 401) return "Google sign-in couldn't be verified. Please try again.";
  return errorMessage(err, "Sign-in didn't work. Please try again.");
}

/**
 * Calls `onReturn` shortly after this window gets focus back, which is what
 * happens when the popup closes. Firebase only notices a closed popup after a
 * few seconds (up to 12 on phones), so this is what resets the button.
 * Returns a function that stops listening.
 */
function whenWindowRegainsFocus(onReturn, graceMs = 600) {
  let timer = null;
  const onFocus = () => {
    if (document.visibilityState !== "visible") return;
    clearTimeout(timer);
    timer = setTimeout(onReturn, graceMs); // a successful sign-in usually resolves within this
  };
  window.addEventListener("focus", onFocus);
  document.addEventListener("visibilitychange", onFocus);
  return () => {
    clearTimeout(timer);
    window.removeEventListener("focus", onFocus);
    document.removeEventListener("visibilitychange", onFocus);
  };
}

export default function Login() {
  const dispatch = useDispatch();
  const navigate = useNavigate();
  const location = useLocation();
  // "idle" | "popup" (the Google window is open) | "verifying" (our server is checking the token)
  const [phase, setPhase] = useState("idle");
  const attempt = useRef(0);

  // Have the Firebase SDK ready before the click, so the popup opens straight away.
  useEffect(() => onIdle(preloadFirebase, 1000), []);

  async function handleLogin() {
    const id = ++attempt.current;
    const isCurrent = () => attempt.current === id;
    setPhase("popup");
    // The popup closed (or the person came back to this window): make the button
    // usable again. A sign-in that still completes afterwards carries on below.
    const stopWatching = whenWindowRegainsFocus(() => {
      if (isCurrent()) setPhase((p) => (p === "popup" ? "idle" : p));
    });

    let token;
    try {
      token = await signInWithGoogle();
    } catch (err) {
      if (!isCurrent()) return; // a newer click replaced this popup
      setPhase("idle");
      const message = signInErrorMessage(err);
      if (message) toast.error(message, { id: "sign-in" });
      return;
    } finally {
      stopWatching();
    }
    if (!isCurrent()) return;

    setPhase("verifying");
    try {
      const user = await login(token);
      dispatch(setUserData(user));
      toast.success(`Welcome, ${user.name?.split(" ")[0] || "there"}!`);
      navigate(location.state?.from || "/dashboard", { replace: true });
    } catch (err) {
      if (!isCurrent()) return;
      setPhase("idle");
      toast.error(signInErrorMessage(err), { id: "sign-in" });
    }
  }

  const busy = phase !== "idle";

  return (
    <div className="relative flex min-h-full items-center justify-center overflow-hidden px-4 py-10">
      <div className="pointer-events-none absolute -top-40 left-1/2 h-[480px] w-[480px] -translate-x-1/2 rounded-full bg-violet-600/20 blur-3xl" />
      <div className="pointer-events-none absolute -bottom-40 right-0 h-[360px] w-[360px] rounded-full bg-sky-500/10 blur-3xl" />

      <m.div
        initial={{ opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4 }}
        className="relative w-full max-w-md rounded-2xl border border-line bg-panel/80 p-6 shadow-2xl backdrop-blur sm:p-8"
      >
        <Logo size="lg" />
        <h1 className="mt-6 text-2xl font-semibold tracking-tight sm:text-3xl">Build apps by describing them</h1>
        <p className="mt-2 text-sm text-muted">Sign in to start a project and let the AI write the code.</p>

        <ul className="mt-6 space-y-3">
          {FEATURES.map(({ icon: Icon, text }) => (
            <li key={text} className="flex items-center gap-3 text-sm text-slate-300">
              <span className="grid h-8 w-8 place-items-center rounded-lg bg-panel-2 text-accent">
                <Icon className="h-4 w-4" />
              </span>
              {text}
            </li>
          ))}
        </ul>

        <button
          onClick={handleLogin}
          disabled={busy || !firebaseConfigured}
          aria-busy={busy}
          className="mt-8 flex w-full items-center justify-center gap-3 rounded-xl bg-white px-4 py-3 font-medium text-slate-900 transition hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {busy ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" /> : <GoogleIcon />}
          {phase === "popup" ? "Waiting for Google…" : phase === "verifying" ? "Signing in…" : "Continue with Google"}
        </button>

        {!firebaseConfigured && (
          <p className="mt-4 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
            Firebase isn't configured yet. Add the VITE_FIREBASE_* values to <code>frontend/.env</code> and restart the dev
            server.
          </p>
        )}
        <p className="mt-6 text-center text-xs text-muted">New accounts get 100 free AI credits.</p>
      </m.div>
    </div>
  );
}
