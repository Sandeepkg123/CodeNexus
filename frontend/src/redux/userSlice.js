import { createSlice } from "@reduxjs/toolkit";

// status: "idle" (not checked yet) | "loading" | "authenticated" | "anonymous"
//   | "error" (the server could not be reached while restoring the session)
const userSlice = createSlice({
  name: "user",
  initialState: { userData: null, status: "idle" },
  reducers: {
    setUserData(state, action) {
      state.userData = action.payload;
      state.status = action.payload ? "authenticated" : "anonymous";
    },
    setUserStatus(state, action) {
      state.status = action.payload;
    },
    setCredits(state, action) {
      if (state.userData && Number.isFinite(action.payload)) state.userData.credits = action.payload;
    },
    clearUser(state) {
      state.userData = null;
      state.status = "anonymous";
    },
  },
});

export const { setUserData, setUserStatus, setCredits, clearUser } = userSlice.actions;
export default userSlice.reducer;
