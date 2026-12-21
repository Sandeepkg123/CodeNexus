import { Link } from "react-router-dom";
import { m } from "motion/react";
import { formatDistanceToNow } from "date-fns";
import { FolderOpen, Star, Trash2 } from "lucide-react";
import { preloadProjectPage } from "../routes.js";

/**
 * The project name is a real link whose ::after covers the whole card, so a
 * click anywhere, Enter, middle-click and "Open in new tab" all work. The star
 * and delete buttons sit above that layer (z-10) instead of inside the <a>,
 * which can't contain buttons.
 */
export default function ProjectCard({ project, index = 0, appear = true, onToggleStar, onDelete }) {
  const updated = project.updatedAt ? formatDistanceToNow(new Date(project.updatedAt), { addSuffix: true }) : "";

  // Stop the click reaching the card's link (or star and delete would also open the project).
  const act = (fn) => (e) => {
    e.preventDefault();
    e.stopPropagation();
    fn(project);
  };

  return (
    <m.div
      initial={appear ? { opacity: 0, y: 12 } : false}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.25, delay: Math.min(index * 0.04, 0.3) }}
      onPointerEnter={preloadProjectPage}
      className="group relative flex flex-col rounded-xl border border-line bg-panel p-4 transition hover:-translate-y-0.5 hover:border-accent/50 hover:shadow-lg hover:shadow-sky-500/5 has-[a:focus-visible]:border-accent has-[a:focus-visible]:ring-2 has-[a:focus-visible]:ring-accent/40"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-panel-2 text-accent">
          <FolderOpen className="h-5 w-5" />
        </div>
        <div className="relative z-10 flex items-center gap-1">
          <button
            type="button"
            onClick={act(onToggleStar)}
            aria-label={`Star ${project.name}`}
            aria-pressed={Boolean(project.starred)}
            title={project.starred ? "Unstar" : "Star"}
            className="rounded-lg p-1.5 text-muted transition hover:bg-panel-2 hover:text-amber-400 focus-visible:outline-2 focus-visible:outline-accent"
          >
            <Star className={`h-4 w-4 ${project.starred ? "fill-amber-400 text-amber-400" : ""}`} />
          </button>
          <button
            type="button"
            onClick={act(onDelete)}
            aria-label={`Delete ${project.name}`}
            title="Delete project"
            className="rounded-lg p-1.5 text-muted transition hover:bg-panel-2 hover:text-red-400 focus-visible:outline-2 focus-visible:outline-accent"
          >
            <Trash2 className="h-4 w-4" />
          </button>
        </div>
      </div>
      <h3 className="mt-4 truncate font-medium">
        <Link
          to={`/project/${project._id}`}
          onFocus={preloadProjectPage}
          className="outline-none after:absolute after:inset-0 after:rounded-xl"
        >
          {project.name}
        </Link>
      </h3>
      <p className="mt-1 line-clamp-2 min-h-[2.5rem] text-sm text-muted">{project.description || "No description"}</p>
      <div className="mt-4 text-xs text-muted">Updated {updated}</div>
    </m.div>
  );
}
