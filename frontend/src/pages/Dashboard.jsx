import { useEffect, useMemo, useState } from "react";
import { useDispatch, useSelector } from "react-redux";
import { useNavigate } from "react-router-dom";
import { AnimatePresence, m } from "motion/react";
import { FolderPlus, Loader2, Menu, Plus, Search, Star, X } from "lucide-react";
import toast from "react-hot-toast";

import Sidebar from "../components/Sidebar.jsx";
import ProjectCard from "../components/ProjectCard.jsx";
import NewProjectModal from "../components/NewProjectModal.jsx";
import Logo from "../components/Logo.jsx";
import {
  createProject,
  deleteProject,
  getAllProjects,
  getStarredProjects,
  toggleStar,
} from "../features/project.js";
import { errorMessage } from "../utils/axios.js";
import { canPrefetch, onIdle } from "../utils/idle.js";
import { preloadProjectPage } from "../routes.js";
import { removeProject, setProjects, setStarredProjects, upsertProject } from "../redux/projectSlice.js";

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

export default function Dashboard() {
  const dispatch = useDispatch();
  const navigate = useNavigate();
  const userData = useSelector((state) => state.user.userData);
  const { projects, starredProjects } = useSelector((state) => state.project);

  const [tab, setTab] = useState("all");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [showNew, setShowNew] = useState(false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);

  // Fetch the IDE's chunk while the dashboard sits idle, so opening a project is instant.
  useEffect(() => (canPrefetch() ? onIdle(preloadProjectPage) : undefined), []);

  useEffect(() => {
    if (!userData?._id) return;
    let cancelled = false;
    setLoading(true);
    Promise.all([getAllProjects(), getStarredProjects()])
      .then(([all, starred]) => {
        if (cancelled) return;
        dispatch(setProjects(all));
        dispatch(setStarredProjects(starred));
      })
      .catch((err) => toast.error(errorMessage(err, "Could not load projects")))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [dispatch, userData?._id]);

  const visible = useMemo(() => {
    const list = tab === "starred" ? starredProjects : projects;
    const q = search.trim().toLowerCase();
    return q ? list.filter((p) => p.name.toLowerCase().includes(q)) : list;
  }, [tab, projects, starredProjects, search]);

  async function handleCreate({ name, description }) {
    // The project service creates the root folder too; ProjectPage still creates it if it's missing.
    const project = await createProject({ name, description });
    dispatch(upsertProject(project));
    setShowNew(false);
    toast.success("Project created");
    navigate(`/project/${project._id}`);
  }

  async function handleToggleStar(project) {
    try {
      dispatch(upsertProject(await toggleStar(project._id)));
    } catch (err) {
      toast.error(errorMessage(err, "Could not update the project"));
    }
  }

  async function handleDelete(project) {
    if (!window.confirm(`Delete "${project.name}" and all its files? This can't be undone.`)) return;
    try {
      await deleteProject(project._id);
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
              onClick={() => setMobileSidebarOpen(false)}
            />
            <m.aside
              className="absolute inset-y-0 left-0 flex w-[72%] max-w-[80vw] flex-col border-r border-line bg-panel"
              initial={{ x: "-100%" }}
              animate={{ x: 0 }}
              exit={{ x: "-100%" }}
              transition={{ type: "tween", duration: 0.22 }}
            >
              <div className="flex items-center justify-between border-b border-line px-4 py-3">
                <span className="font-medium">Menu</span>
                <button onClick={() => setMobileSidebarOpen(false)} className="rounded-lg p-1.5 text-muted hover:bg-panel-2 hover:text-white">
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
          <button onClick={() => setMobileSidebarOpen(true)} className="rounded-lg p-2 text-muted hover:bg-panel-2 hover:text-white">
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

          <section className="mt-8">
            {loading ? (
              <div className="flex items-center gap-2 text-sm text-muted">
                <Loader2 className="h-4 w-4 animate-spin" /> Loading projects…
              </div>
            ) : visible.length === 0 ? (
              <EmptyState starred={tab === "starred"} searching={Boolean(search.trim())} onCreate={() => setShowNew(true)} />
            ) : (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                {visible.map((project, i) => (
                  <ProjectCard
                    key={project._id}
                    project={project}
                    index={i}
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
