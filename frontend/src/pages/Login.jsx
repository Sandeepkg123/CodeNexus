import { useEffect, useState } from "react";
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

export default function Login() {
  const dispatch = useDispatch();
  const navigate = useNavigate();
  const location = useLocation();
  const [loading, setLoading] = useState(false);

  // Have the Firebase SDK ready before the click, so the popup opens straight away.
  useEffect(() => onIdle(preloadFirebase, 1000), []);

  async function handleLogin() {
    setLoading(true);
    try {
      const token = await signInWithGoogle();
      const user = await login(token);
      dispatch(setUserData(user));
      toast.success(`Welcome, ${user.name?.split(" ")[0] || "there"}!`);
      navigate(location.state?.from || "/dashboard", { replace: true });
    } catch (err) {
      if (err?.code === "auth/popup-closed-by-user" || err?.code === "auth/cancelled-popup-request") return;
      toast.error(errorMessage(err, "Sign-in failed"));
    } finally {
      setLoading(false);
    }
  }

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
          disabled={loading || !firebaseConfigured}
          className="mt-8 flex w-full items-center justify-center gap-3 rounded-xl bg-white px-4 py-3 font-medium text-slate-900 transition hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {loading ? <Loader2 className="h-5 w-5 animate-spin" /> : <GoogleIcon />}
          {loading ? "Signing in…" : "Continue with Google"}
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
