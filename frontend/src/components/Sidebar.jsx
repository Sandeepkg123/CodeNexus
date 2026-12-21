import { useState } from "react";
import { Link } from "react-router-dom";
import { AlertTriangle, Coins, LayoutGrid, Loader2, LogOut, Sparkles, Star } from "lucide-react";
import Logo from "./Logo.jsx";
import { useAuth } from "../hooks/useAuth.js";

const AI_REQUEST_COST = 10; // what the AI service deducts per request (PRD default, D5)
const LOW_CREDITS = 30; // under this, warn before the balance runs out

/** Warns when the balance is low (amber) or too low for another AI request (red). */
function CreditWarning({ credits }) {
  if (!Number.isFinite(credits) || credits >= LOW_CREDITS) {
    return <p className="mt-1 text-xs text-muted">Each AI request uses {AI_REQUEST_COST} credits.</p>;
  }
  if (credits < AI_REQUEST_COST) {
    return (
      <div role="status" className="mt-2 rounded-lg border border-red-500/40 bg-red-500/10 px-2.5 py-2 text-xs text-red-200">
        <p className="flex items-center gap-1.5 font-semibold text-red-300">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          {credits <= 0 ? "You're out of credits" : "Not enough for another AI request"}
        </p>
        <p className="mt-1">
          The AI can't run until you add more.{" "}
          <Link to="/plan" className="font-medium text-red-100 underline underline-offset-2 hover:text-white">
            Buy credits
          </Link>
        </p>
      </div>
    );
  }
  const left = Math.floor(credits / AI_REQUEST_COST);
  return (
    <p role="status" className="mt-1 flex flex-wrap items-center gap-x-1.5 text-xs text-amber-300">
      <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>
        Running low: {left} AI request{left === 1 ? "" : "s"} left.{" "}
        <Link to="/plan" className="font-medium text-amber-200 underline underline-offset-2 hover:text-amber-100">
          Get more
        </Link>
      </span>
    </p>
  );
}

const NAV = [
  { key: "all", label: "All projects", icon: LayoutGrid },
  { key: "starred", label: "Starred", icon: Star },
];

function Avatar({ user }) {
  const [broken, setBroken] = useState(false);
  if (user?.avatar && !broken) {
    return (
      <img
        src={user.avatar}
        alt=""
        referrerPolicy="no-referrer"
        onError={() => setBroken(true)}
        className="h-9 w-9 rounded-full object-cover"
      />
    );
  }
  return (
    <div className="bg-brand grid h-9 w-9 place-items-center rounded-full text-sm font-semibold text-white">
      {user?.name?.[0]?.toUpperCase() || "?"}
    </div>
  );
}

export default function Sidebar({ activeTab, onTabChange, showLogo = true }) {
  const { userData, logout } = useAuth();
  const credits = userData?.credits;
  const tone = !Number.isFinite(credits) || credits >= LOW_CREDITS ? "ok" : credits < AI_REQUEST_COST ? "out" : "low";
  const [loggingOut, setLoggingOut] = useState(false);

  async function handleLogout() {
    setLoggingOut(true);
    // On success this component unmounts (we leave the dashboard); on failure the button comes back.
    if (!(await logout())) setLoggingOut(false);
  }

  return (
    <div className="flex h-full flex-col gap-6 p-4">
      {showLogo && (
        <div className="px-2 pt-1">
          <Logo />
        </div>
      )}

      <nav className="space-y-1">
        {NAV.map(({ key, label, icon: Icon }) => (
          <button
            key={key}
            onClick={() => onTabChange?.(key)}
            aria-current={activeTab === key ? "page" : undefined}
            className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm transition ${
              activeTab === key ? "bg-panel-2 text-white" : "text-muted hover:bg-panel-2/60 hover:text-slate-200"
            }`}
          >
            <Icon className="h-4 w-4" />
            {label}
          </button>
        ))}
      </nav>

      <div className="mt-auto space-y-3">
        <div
          className={`rounded-xl border bg-panel-2 p-4 ${
            tone === "out" ? "border-red-500/40" : tone === "low" ? "border-amber-500/40" : "border-line"
          }`}
        >
          <div className="flex items-center gap-2 text-xs uppercase tracking-wide text-muted">
            <Coins className="h-4 w-4 text-amber-400" aria-hidden="true" />
            AI credits
          </div>
          <div
            className={`mt-1 text-2xl font-semibold ${tone === "out" ? "text-red-400" : tone === "low" ? "text-amber-300" : ""}`}
          >
            {credits ?? 0}
          </div>
          <CreditWarning credits={credits} />
          <Link
            to="/plan"
            className="bg-brand mt-3 flex w-full items-center justify-center gap-2 rounded-lg px-3 py-2 text-sm font-medium text-white transition hover:opacity-90"
          >
            <Sparkles className="h-4 w-4" aria-hidden="true" />
            Upgrade now
          </Link>
        </div>

        <div className="flex items-center gap-3 rounded-xl px-2 py-2">
          <Avatar user={userData} />
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-medium">{userData?.name}</div>
            <div className="truncate text-xs text-muted">{userData?.email}</div>
          </div>
          <button
            onClick={handleLogout}
            disabled={loggingOut}
            title="Log out"
            aria-label="Log out"
            className="rounded-lg p-2 text-muted transition hover:bg-panel-2 hover:text-red-400 disabled:opacity-60"
          >
            {loggingOut ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <LogOut className="h-4 w-4" aria-hidden="true" />}
          </button>
        </div>
      </div>
    </div>
  );
}
