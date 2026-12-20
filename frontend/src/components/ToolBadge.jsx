import { motion } from "motion/react";
import { FileMinus, FilePen, FilePlus2, FolderPlus } from "lucide-react";

export const TOOL_META = {
  folder_created: { icon: FolderPlus, color: "text-sky-400", label: "Created folder" },
  file_created: { icon: FilePlus2, color: "text-emerald-400", label: "Created file" },
  file_updated: { icon: FilePen, color: "text-amber-400", label: "Updated file" },
  file_deleted: { icon: FileMinus, color: "text-red-400", label: "Deleted file" },
};

export default function ToolBadge({ toolType, detail }) {
  const meta = TOOL_META[toolType];
  if (!meta) return null;
  const Icon = meta.icon;
  return (
    <motion.div
      initial={{ opacity: 0, x: -6 }}
      animate={{ opacity: 1, x: 0 }}
      className="ml-10 inline-flex max-w-[85%] items-center gap-2 rounded-full border border-line bg-panel-2 px-3 py-1 text-xs"
    >
      <Icon className={`h-3.5 w-3.5 shrink-0 ${meta.color}`} />
      <span className="text-slate-300">{meta.label}</span>
      {detail && <span className="truncate text-muted">· {detail}</span>}
    </motion.div>
  );
}
