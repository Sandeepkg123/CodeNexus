import { createSlice } from "@reduxjs/toolkit";

// projects is the full list from GET /api/project (newest updatedAt first); the
// Starred tab filters it on `starred`, so it needs no second request.
// projectsLoaded is false until the first load succeeds, so the dashboard can
// tell "not loaded yet" (skeletons) from "loaded, and there are none".
const initialState = { projects: [], projectsLoaded: false, currentProject: null };

const projectSlice = createSlice({
  name: "project",
  initialState,
  reducers: {
    setProjects(state, action) {
      state.projects = action.payload ?? [];
      state.projectsLoaded = true;
    },
    setCurrentProject(state, action) {
      state.currentProject = action.payload;
    },
    upsertProject(state, action) {
      const project = action.payload;
      const i = state.projects.findIndex((p) => p._id === project._id);
      if (i >= 0) state.projects[i] = project;
      else state.projects.unshift(project);
      if (state.currentProject?._id === project._id) state.currentProject = project;
    },
    removeProject(state, action) {
      const id = action.payload;
      state.projects = state.projects.filter((p) => p._id !== id);
      if (state.currentProject?._id === id) state.currentProject = null;
    },
    // On logout or an expired session, so the next account never sees this one's projects.
    resetProjects() {
      return initialState;
    },
  },
});

export const { setProjects, setCurrentProject, upsertProject, removeProject, resetProjects } = projectSlice.actions;
export default projectSlice.reducer;
