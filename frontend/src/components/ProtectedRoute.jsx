import { useSelector } from "react-redux";
import { Navigate, Outlet, useLocation } from "react-router-dom";

/** Renders child routes only for signed-in users; everyone else goes to the login page. */
export default function ProtectedRoute() {
  const status = useSelector((state) => state.user.status);
  const location = useLocation();
  if (status !== "authenticated") return <Navigate to="/" replace state={{ from: location.pathname }} />;
  return <Outlet />;
}
