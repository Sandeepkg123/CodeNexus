import { Suspense, lazy, useEffect } from "react";
import { useDispatch, useSelector } from "react-redux";
import { Navigate, Route, Routes } from "react-router-dom";

import FullScreenLoader from "./components/FullScreenLoader.jsx";
import ProtectedRoute from "./components/ProtectedRoute.jsx";
import Login from "./pages/Login.jsx";
import { getMe } from "./features/auth.js";
import { setUserData, setUserStatus } from "./redux/userSlice.js";

// The IDE pulls in Monaco and xterm, so load pages on demand.
const Dashboard = lazy(() => import("./pages/Dashboard.jsx"));
const ProjectPage = lazy(() => import("./pages/ProjectPage.jsx"));
const Plan = lazy(() => import("./pages/Plan.jsx"));

export default function App() {
  const dispatch = useDispatch();
  const status = useSelector((state) => state.user.status);

  // Restore the session from the cookie once, on load.
  useEffect(() => {
    if (status !== "idle") return;
    dispatch(setUserStatus("loading"));
    getMe()
      .then((user) => dispatch(setUserData(user)))
      .catch(() => dispatch(setUserData(null)));
  }, [dispatch, status]);

  if (status === "idle" || status === "loading") return <FullScreenLoader />;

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
