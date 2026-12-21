import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Coins, LayoutGrid, Loader2, LogOut, Sparkles, Star } from "lucide-react";
import Logo from "./Logo.jsx";
import { useAuth } from "../hooks/useAuth.js";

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
  const navigate = useNavigate();
  const { userData, logout } = useAuth();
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
        <div className="rounded-xl border border-line bg-panel-2 p-4">
          <div className="flex items-center gap-2 text-xs uppercase tracking-wide text-muted">
            <Coins className="h-4 w-4 text-amber-400" />
            AI credits
          </div>
          <div className="mt-1 text-2xl font-semibold">{userData?.credits ?? 0}</div>
          <p className="mt-1 text-xs text-muted">Each AI request uses 10 credits.</p>
          <button
            onClick={() => navigate("/plan")}
            className="bg-brand mt-3 flex w-full items-center justify-center gap-2 rounded-lg px-3 py-2 text-sm font-medium text-white transition hover:opacity-90"
          >
            <Sparkles className="h-4 w-4" />
            Upgrade now
          </button>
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
