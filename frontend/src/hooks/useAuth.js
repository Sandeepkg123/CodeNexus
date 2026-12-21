import { useCallback } from "react";
import { useDispatch, useSelector } from "react-redux";
import { useNavigate } from "react-router-dom";
import toast from "react-hot-toast";

import { getMe } from "../features/me.js";
import { logout as logoutRequest } from "../features/logout.js";
import { signOutOfFirebase } from "../utils/firebase.js";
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

  const logout = useCallback(async () => {
    try {
      await logoutRequest();
    } catch {
      // Clear the client state even if the server is unreachable.
    }
    await signOutOfFirebase();
    dispatch(clearUser());
    dispatch(resetProjects());
    toast.success("Logged out");
    navigate("/", { replace: true });
  }, [dispatch, navigate]);

  return { userData, refreshUser, logout };
}
