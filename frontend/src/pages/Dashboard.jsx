import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useDispatch, useSelector } from "react-redux";
import { useNavigate } from "react-router-dom";
import { AnimatePresence, m } from "motion/react";
import { CloudOff, FolderPlus, Menu, Plus, RotateCcw, Search, Star, X } from "lucide-react";
import toast from "react-hot-toast";

import Sidebar from "../components/Sidebar.jsx";
import ProjectCard from "../components/ProjectCard.jsx";
import NewProjectModal from "../components/NewProjectModal.jsx";
import Logo from "../components/Logo.jsx";
import { createProject, deleteProject, getAllProjects, toggleStar } from "../features/project.js";
import { errorMessage } from "../utils/axios.js";
import { canPrefetch, onIdle } from "../utils/idle.js";
import { useDialog } from "../hooks/useDialog.js";
import { useMediaQuery } from "../hooks/useMediaQuery.js";
import { preloadProjectPage } from "../routes.js";
import { removeProject, setProjects, upsertProject } from "../redux/projectSlice.js";

function EmptyState({ starred, searching, onCreate }) {
  return (
    <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-line px-6 py-16 text-center">
      <div className="grid h-12 w-12 place-items-center rounded-xl bg-panel-2 text-accent">
        {starred ? <Star className="h-6 w-6" /> : <FolderPlus className="h-6 w-6" />}
      </div>
      <h3 className="mt-4 font-medium">
        {searching ? "No matching projects" : starred ? "No starred projects yet" : "No projects yet"}
      </h3>
      <p className="mt-1 max-w-sm text-sm text-muted">
        {searching
          ? "Try a different search."
          : starred
            ? "Star a project to pin it here."
            : "Create your first project and ask the AI to build something."}
      </p>
      {!starred && !searching && (
        <button onClick={onCreate} className="bg-brand mt-5 flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium text-white">
          <Plus className="h-4 w-4" /> New project
        </button>
      )}
    </div>
  );
}

/** Placeholder cards shaped like ProjectCard, shown only until the first load finishes. */
function SkeletonGrid() {
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4" aria-hidden="true">
      {Array.from({ length: 8 }, (_, i) => (
        <div key={i} className="flex flex-col rounded-xl border border-line bg-panel p-4 motion-safe:animate-pulse">
          <div className="h-10 w-10 rounded-lg bg-panel-2" />
          <div className="mt-4 h-4 w-2/3 rounded bg-panel-2" />
          <div className="mt-2.5 h-3 w-full rounded bg-panel-2" />
          <div className="mt-1.5 h-3 w-4/5 rounded bg-panel-2" />
          <div className="mt-5 h-3 w-1/3 rounded bg-panel-2" />
        </div>
      ))}
    </div>
  );
}

/** The first load failed, so there is nothing to show: say so instead of "No projects yet". */
function LoadError({ message, onRetry }) {
  return (
    <div role="alert" className="flex flex-col items-center justify-center rounded-2xl border border-red-500/30 bg-red-500/5 px-6 py-16 text-center">
      <div className="grid h-12 w-12 place-items-center rounded-xl bg-panel-2 text-red-400">
        <CloudOff className="h-6 w-6" />
      </div>
      <h3 className="mt-4 font-medium">Couldn't load your projects</h3>
      <p className="mt-1 max-w-sm text-sm text-muted">{message}</p>
      <button onClick={onRetry} className="bg-brand mt-5 flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium text-white">
        <RotateCcw className="h-4 w-4" /> Retry
      </button>
    </div>
  );
}

export default function Dashboard() {
  const dispatch = useDispatch();
  const navigate = useNavigate();
  const userData = useSelector((state) => state.user.userData);
  const { projects, projectsLoaded } = useSelector((state) => state.project);

  const [tab, setTab] = useState("all");
  const [search, setSearch] = useState("");
  const [loadError, setLoadError] = useState(null); // the message of the last failed load
  const [showNew, setShowNew] = useState(false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const drawerRef = useRef(null);
  const closeDrawer = useCallback(() => setMobileSidebarOpen(false), []);
  // Escape closes the drawer, Tab stays inside it, and focus returns to the menu button.
  useDialog(drawerRef, mobileSidebarOpen, closeDrawer);
  // The drawer is mobile-only; widening the window past `md` shouldn't leave an invisible focus trap.
  const isDesktop = useMediaQuery("(min-width: 768px)");
  useEffect(() => {
    if (isDesktop) setMobileSidebarOpen(false);
  }, [isDesktop]);

  // Bumped by every create, star and delete. A list request that started before
  // one of them may predate it, so its answer is dropped and the list fetched again.
  const changes = useRef(0);
  // Cards fade in when the list arrives; a list already in redux shows without the wait.
  const [cardsAppear] = useState(!projectsLoaded);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);


  // One request: GET /api/project returns every project with its `starred` flag,
  // so the Starred tab is filtered here instead of calling /api/project/starred.
  // Projects already in redux (from an earlier visit) show at once; this refreshes them.
  const loadProjects = useCallback(async () => {
    const before = changes.current;
    try {
      const list = await getAllProjects();
      if (!mounted.current) return;
      if (changes.current !== before) return loadProjects();
      dispatch(setProjects(list));
      setLoadError(null);
    } catch (err) {
      if (mounted.current) setLoadError(errorMessage(err, "Something went wrong while loading them."));
    }
  }, [dispatch]);

  const retry = useCallback(() => {
    setLoadError(null);
    loadProjects();
  }, [loadProjects]);

  useEffect(() => {
    if (userData?._id) loadProjects();
  }, [loadProjects, userData?._id]);

  // Once the list has loaded (so it doesn't compete with that request), fetch the
  // IDE's chunk while the dashboard sits idle, so opening a project is instant.
  // Note: importing the IDE also starts its editor download (CodeEditor.jsx loads Monaco on import).
  const listSettled = projectsLoaded || Boolean(loadError);
  useEffect(() => (listSettled && canPrefetch() ? onIdle(preloadProjectPage) : undefined), [listSettled]);

  const visible = useMemo(() => {
    const list = tab === "starred" ? projects.filter((p) => p.starred) : projects;
    const q = search.trim().toLowerCase();
    return q ? list.filter((p) => p.name.toLowerCase().includes(q)) : list;
  }, [tab, projects, search]);

  async function handleCreate({ name, description }) {
    // The project service creates the root folder too; ProjectPage still creates it if it's missing.
    const project = await createProject({ name, description });
    changes.current++;
    dispatch(upsertProject(project));
    setShowNew(false);
    toast.success("Project created");
    navigate(`/project/${project._id}`);
  }

  async function handleToggleStar(project) {
    try {
      const updated = await toggleStar(project._id);
      changes.current++;
      dispatch(upsertProject(updated));
    } catch (err) {
      toast.error(errorMessage(err, "Could not update the project"));
    }
  }

  async function handleDelete(project) {
    if (!window.confirm(`Delete "${project.name}" and all its files? This can't be undone.`)) return;
    try {
      await deleteProject(project._id);
      changes.current++;
      dispatch(removeProject(project._id));
      toast.success("Project deleted");
    } catch (err) {
      toast.error(errorMessage(err, "Could not delete the project"));
    }
  }

  function changeTab(next) {
    setTab(next);
    setMobileSidebarOpen(false);
  }

  const firstName = userData?.name?.split(" ")[0] || "there";

  return (
    <div className="flex h-full">
      {/* Desktop sidebar */}
      <aside className="hidden w-64 shrink-0 border-r border-line bg-panel md:flex md:flex-col">
        <Sidebar activeTab={tab} onTabChange={changeTab} />
      </aside>

      {/* Mobile drawer */}
      <AnimatePresence>
        {mobileSidebarOpen && (
          <div className="fixed inset-0 z-40 md:hidden">
            <m.div
              className="absolute inset-0 bg-black/50 backdrop-blur-sm"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={closeDrawer}
            />
            <m.aside
              ref={drawerRef}
              id="mobile-menu"
              role="dialog"
              aria-modal="true"
              aria-label="Menu"
              tabIndex={-1}
              className="absolute inset-y-0 left-0 flex w-[72%] max-w-[80vw] flex-col border-r border-line bg-panel outline-none"
              initial={{ x: "-100%" }}
              animate={{ x: 0 }}
              exit={{ x: "-100%" }}
              transition={{ type: "tween", duration: 0.22 }}
            >
              <div className="flex items-center justify-between border-b border-line px-4 py-3">
                <span className="font-medium">Menu</span>
                <button
                  onClick={closeDrawer}
                  aria-label="Close menu"
                  className="rounded-lg p-1.5 text-muted hover:bg-panel-2 hover:text-white"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
              <Sidebar activeTab={tab} onTabChange={changeTab} showLogo={false} />
            </m.aside>
          </div>
        )}
      </AnimatePresence>

      <main className="min-w-0 flex-1 overflow-y-auto">
        <div className="flex items-center justify-between border-b border-line px-4 py-3 md:hidden">
          <Logo size="sm" />
          <button
            onClick={() => setMobileSidebarOpen(true)}
            aria-label="Open menu"
            aria-expanded={mobileSidebarOpen}
            aria-controls="mobile-menu"
            className="rounded-lg p-2 text-muted hover:bg-panel-2 hover:text-white"
          >
            <Menu className="h-5 w-5" />
          </button>
        </div>

        <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
          <header className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h1 className="text-2xl font-semibold tracking-tight">Welcome back, {firstName}</h1>
              <p className="mt-1 text-sm text-muted">
                {tab === "starred" ? "Your starred projects" : "Pick up where you left off, or start something new."}
              </p>
            </div>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
              <div className="relative">
                <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-muted" />
                <input
                  type="search"
                  aria-label="Search projects"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search projects"
                  className="w-full rounded-lg border border-line bg-panel py-2 pr-3 pl-9 text-sm outline-none transition focus:border-accent sm:w-56"
                />
              </div>
              <button
                onClick={() => setShowNew(true)}
                className="bg-brand flex w-full items-center justify-center gap-2 rounded-lg px-4 py-2 text-sm font-medium text-white transition hover:opacity-90 sm:w-auto"
              >
                <Plus className="h-4 w-4" /> New project
              </button>
            </div>
          </header>

          <section className="mt-8" aria-busy={!projectsLoaded && !loadError}>
            {projectsLoaded && loadError && (
              <div
                role="status"
                className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-200"
              >
                <CloudOff className="h-4 w-4 shrink-0" />
                <span className="min-w-0 flex-1">Couldn't refresh your projects, so this list may be out of date. {loadError}</span>
                <button onClick={retry} className="rounded-md px-2 py-0.5 font-medium text-amber-100 hover:bg-amber-500/20">
                  Retry
                </button>
              </div>
            )}
            {!projectsLoaded ? (
              loadError ? (
                <LoadError message={loadError} onRetry={retry} />
              ) : (
                <>
                  <span className="sr-only">Loading projects…</span>
                  <SkeletonGrid />
                </>
              )
            ) : visible.length === 0 ? (
              <EmptyState starred={tab === "starred"} searching={Boolean(search.trim())} onCreate={() => setShowNew(true)} />
            ) : (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                {visible.map((project, i) => (
                  <ProjectCard
                    key={project._id}
                    project={project}
                    index={i}
                    appear={cardsAppear}
                    onToggleStar={handleToggleStar}
                    onDelete={handleDelete}
                  />
                ))}
              </div>
            )}
          </section>
        </div>
      </main>

      <NewProjectModal open={showNew} onClose={() => setShowNew(false)} onCreate={handleCreate} />
    </div>
  );
}
