// Route chunks. App.jsx's React.lazy and every prefetch call the same loader,
// so a prefetched page is already in the module cache when its route renders.

let motionFeatures = null;

/** Animation code for the `m.*` components (main.jsx's LazyMotion uses this too). Loaded once. */
export function loadMotionFeatures() {
  motionFeatures ??= import("./utils/motionFeatures.js")
    .then((mod) => mod.default)
    .catch((err) => {
      motionFeatures = null; // let a later load retry
      throw err;
    });
  return motionFeatures;
}

// These pages fade in with `m.*` on mount. Before the features arrive an `m`
// element sits at its `initial` style (opacity 0), so a page only counts as
// loaded once both are here; the Suspense fallback covers the wait.
const withMotion = (load) => () => Promise.all([load(), loadMotionFeatures()]).then(([page]) => page);

export const loadLogin = withMotion(() => import("./pages/Login.jsx"));
export const loadDashboard = withMotion(() => import("./pages/Dashboard.jsx"));
export const loadPlan = withMotion(() => import("./pages/Plan.jsx"));
export const loadProjectPage = () => import("./pages/ProjectPage.jsx");

const quiet = (load) => load().catch(() => {}); // React.lazy loads again and reports the error

/**
 * Start downloading the page for `pathname` while the session check (/api/me)
 * is still in flight, instead of after it. "/" fetches both Login and
 * Dashboard: a signed-in user is redirected from it to the dashboard.
 */
export function preloadRoute(pathname) {
  if (pathname === "/") {
    quiet(loadLogin);
    quiet(loadDashboard);
  } else if (pathname.startsWith("/dashboard")) quiet(loadDashboard);
  else if (pathname.startsWith("/project/")) quiet(loadProjectPage);
  else if (pathname.startsWith("/plan")) quiet(loadPlan);
}

/** Fetch the IDE's chunk (editor, terminal, socket.io) ahead of time, so opening a project is instant. */
export function preloadProjectPage() {
  quiet(loadProjectPage);
}
