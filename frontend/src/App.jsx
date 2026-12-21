import { Suspense, lazy, useCallback, useEffect, useRef } from "react";
import { useDispatch, useSelector } from "react-redux";
import { Navigate, Route, Routes, useNavigate } from "react-router-dom";
import { RotateCcw, ServerCrash } from "lucide-react";
import toast from "react-hot-toast";

import FullScreenLoader from "./components/FullScreenLoader.jsx";
import ProtectedRoute from "./components/ProtectedRoute.jsx";
import Logo from "./components/Logo.jsx";
import Login from "./pages/Login.jsx";
import { getMe } from "./features/me.js";
import { SESSION_EXPIRED_EVENT } from "./utils/axios.js";
import { clearUser, setUserData, setUserStatus } from "./redux/userSlice.js";
import { resetProjects } from "./redux/projectSlice.js";

// The IDE pulls in Monaco and xterm, so load pages on demand.
const Dashboard = lazy(() => import("./pages/Dashboard.jsx"));
const ProjectPage = lazy(() => import("./pages/ProjectPage.jsx"));
const Plan = lazy(() => import("./pages/Plan.jsx"));

/** The session check failed for a reason other than 401: the gateway is down or unreachable. */
function ServerUnreachable({ onRetry }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-5 bg-canvas px-6 text-center">
      <Logo size="lg" />
      <div className="flex flex-col items-center gap-2">
        <ServerCrash className="h-8 w-8 text-red-400" />
        <h1 className="text-lg font-medium">Can't reach the server</h1>
        <p className="max-w-sm text-sm text-muted">Check your connection, or wait a moment if the server is restarting.</p>
      </div>
      <button onClick={onRetry} className="bg-brand flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium text-white">
        <RotateCcw className="h-4 w-4" /> Retry
      </button>
    </div>
  );
}

export default function App() {
  const dispatch = useDispatch();
  const navigate = useNavigate();
  const status = useSelector((state) => state.user.status);
  const statusRef = useRef(status);
  statusRef.current = status;

  // Restore the session from the cookie. A 401 means signed out; any other failure shows the retry screen.
  const bootstrap = useCallback(() => {
    dispatch(setUserStatus("loading"));
    getMe()
      .then((user) => dispatch(setUserData(user)))
      .catch(() => dispatch(setUserStatus("error")));
  }, [dispatch]);

  useEffect(() => {
    if (status === "idle") bootstrap();
  }, [bootstrap, status]);

  // Any API call that comes back 401 (utils/axios.js, AIChat's fetch) lands here once.
  useEffect(() => {
    function onSessionExpired() {
      if (statusRef.current !== "authenticated") return;
      statusRef.current = "anonymous";
      dispatch(clearUser());
      dispatch(resetProjects());
      toast.error("Your session expired. Please sign in again.", { id: "session-expired" });
      // After signing in again, Login sends the user back to the page they were on.
      const from = window.location.pathname;
      navigate("/", { replace: true, state: from !== "/" ? { from } : undefined });
    }
    window.addEventListener(SESSION_EXPIRED_EVENT, onSessionExpired);
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, onSessionExpired);
  }, [dispatch, navigate]);

  if (status === "idle" || status === "loading") return <FullScreenLoader />;
  if (status === "error") return <ServerUnreachable onRetry={bootstrap} />;

  return (
    <Suspense fallback={<FullScreenLoader />}>
      <Routes>
        <Route path="/" element={status === "authenticated" ? <Navigate to="/dashboard" replace /> : <Login />} />
        <Route element={<ProtectedRoute />}>
          <Route path="/dashboard" element={<Dashboard />} />
          <Route path="/project/:id" element={<ProjectPage />} />
          <Route path="/plan" element={<Plan />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Suspense>
  );
}
