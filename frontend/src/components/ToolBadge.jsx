import { memo } from "react";
import { motion } from "motion/react";
import { FileMinus, FilePen, FilePlus2, FolderPlus } from "lucide-react";

export const TOOL_META = {
  folder_created: { icon: FolderPlus, color: "text-sky-400", label: "Created folder" },
  file_created: { icon: FilePlus2, color: "text-emerald-400", label: "Created file" },
  file_updated: { icon: FilePen, color: "text-amber-400", label: "Updated file" },
  file_deleted: { icon: FileMinus, color: "text-red-400", label: "Deleted file" },
};

const BADGE = "inline-flex max-w-full items-center gap-2 rounded-full border border-line bg-panel-2 px-3 py-1 text-xs";

/** One file operation in the chat. With onOpen (a file that still exists), clicking opens the file. */
function ToolBadge({ toolType, detail, fileId, onOpen }) {
  const meta = TOOL_META[toolType];
  if (!meta) return null;
  const Icon = meta.icon;
  const clickable = Boolean(onOpen && fileId);
  const body = (
    <>
      <Icon className={`h-3.5 w-3.5 shrink-0 ${meta.color}`} />
      <span className="shrink-0 text-slate-300">{meta.label}</span>
      {detail && (
        <span className={`truncate ${clickable ? "text-slate-200 underline-offset-2 group-hover:underline" : "text-muted"}`}>· {detail}</span>
      )}
    </>
  );
  return (
    <motion.div initial={{ opacity: 0, x: -6 }} animate={{ opacity: 1, x: 0 }} className="ml-10 max-w-[85%]">
      {clickable ? (
        <button type="button" onClick={() => onOpen(fileId)} title={`Open ${detail}`} className={`group ${BADGE} transition hover:border-accent/50`}>
          {body}
        </button>
      ) : (
        <div className={BADGE}>{body}</div>
      )}
    </motion.div>
  );
}

export default memo(ToolBadge);
