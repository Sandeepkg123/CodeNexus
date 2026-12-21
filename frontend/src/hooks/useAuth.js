import { useCallback } from "react";
import { useDispatch, useSelector } from "react-redux";
import { useNavigate } from "react-router-dom";
import toast from "react-hot-toast";

import { getMe } from "../features/me.js";
import { logout as logoutRequest } from "../features/logout.js";
import { signOutOfFirebase } from "../utils/firebase.js";
import { errorMessage } from "../utils/axios.js";
import { clearUser, setUserData } from "../redux/userSlice.js";
import { resetProjects } from "../redux/projectSlice.js";

/** Current user plus helpers to refresh it (e.g. credits) and to log out. */
export function useAuth() {
  const dispatch = useDispatch();
  const navigate = useNavigate();
  const userData = useSelector((state) => state.user.userData);

  const refreshUser = useCallback(async () => {
    try {
      const user = await getMe();
      dispatch(setUserData(user));
      return user;
    } catch {
      return null;
    }
  }, [dispatch]);

  /**
   * Ends the session on the server first. If that fails, the user stays signed
   * in and sees why: the httpOnly cookie can't be removed from JavaScript, so
   * clearing only this page would look logged out while the session still works
   * (a reload would sign them straight back in). Resolves true when logged out.
   */
  const logout = useCallback(async () => {
    try {
      await logoutRequest();
    } catch (err) {
      // 401: the session had already ended, which is what we wanted.
      if (err?.response?.status !== 401) {
        toast.error(`Couldn't log out. ${errorMessage(err, "Please try again.")}`, { id: "logout" });
        return false;
      }
    }
    await signOutOfFirebase();
    dispatch(clearUser());
    dispatch(resetProjects());
    toast.success("Logged out", { id: "logout" });
    navigate("/", { replace: true });
    return true;
  }, [dispatch, navigate]);

  return { userData, refreshUser, logout };
}
