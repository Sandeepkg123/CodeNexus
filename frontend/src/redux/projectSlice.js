import { createSlice } from "@reduxjs/toolkit";

const initialState = { projects: [], starredProjects: [], currentProject: null };

const projectSlice = createSlice({
  name: "project",
  initialState,
  reducers: {
    setProjects(state, action) {
      state.projects = action.payload ?? [];
    },
    setStarredProjects(state, action) {
      state.starredProjects = action.payload ?? [];
    },
    setCurrentProject(state, action) {
      state.currentProject = action.payload;
    },
    upsertProject(state, action) {
      const project = action.payload;
      const replace = (list) => {
        const i = list.findIndex((p) => p._id === project._id);
        if (i >= 0) list[i] = project;
        else list.unshift(project);
      };
      replace(state.projects);
      state.starredProjects = state.starredProjects.filter((p) => p._id !== project._id);
      if (project.starred) state.starredProjects.unshift(project);
      if (state.currentProject?._id === project._id) state.currentProject = project;
    },
    removeProject(state, action) {
      const id = action.payload;
      state.projects = state.projects.filter((p) => p._id !== id);
      state.starredProjects = state.starredProjects.filter((p) => p._id !== id);
      if (state.currentProject?._id === id) state.currentProject = null;
    },
    // On logout or an expired session, so the next account never sees this one's projects.
    resetProjects() {
      return initialState;
    },
  },
});

export const { setProjects, setStarredProjects, setCurrentProject, upsertProject, removeProject, resetProjects } =
  projectSlice.actions;
export default projectSlice.reducer;
