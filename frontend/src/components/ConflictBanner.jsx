import { memo } from "react";
import { FileX2, TriangleAlert } from "lucide-react";

const BUTTON = "rounded border px-2 py-0.5 font-medium transition disabled:opacity-40";

/**
 * Slim bar above the editor for a tab that needs a decision:
 * - tab.conflict: the file changed on the server (the AI, a shell edit, or another tab) while this tab had unsaved edits.
 * - tab.deleted: the file was deleted while this tab had unsaved edits.
 * tab is the active tab's summary ({ conflict, deleted, saving } are booleans).
 */
function ConflictBanner({ tab, comparing, onReload, onKeepMine, onCompare, onSaveAsNew, onDiscard }) {
  if (!tab) return null;

  if (tab.deleted) {
    return (
      <div className="flex flex-wrap items-center gap-2 border-b border-red-500/30 bg-red-500/10 px-3 py-1.5 text-xs text-red-200">
        <FileX2 className="h-3.5 w-3.5 shrink-0" />
        <span className="min-w-0 flex-1">This file was deleted. Your unsaved changes are still here.</span>
        <button onClick={onSaveAsNew} disabled={tab.saving} className={`${BUTTON} border-red-400/40 hover:bg-red-500/20`}>
          Save as new file
        </button>
        <button onClick={onDiscard} className={`${BUTTON} border-line text-slate-300 hover:bg-panel-2`}>
          Discard
        </button>
      </div>
    );
  }

  if (!tab.conflict) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-200">
      <TriangleAlert className="h-3.5 w-3.5 shrink-0" />
      <span className="min-w-0 flex-1">This file was changed outside this tab (by the AI, the terminal or another tab).</span>
      <button onClick={onReload} disabled={tab.saving} className={`${BUTTON} border-amber-400/40 hover:bg-amber-500/20`}>
        Reload theirs
      </button>
      <button onClick={onKeepMine} disabled={tab.saving} className={`${BUTTON} border-amber-400/40 hover:bg-amber-500/20`}>
        Keep mine
      </button>
      <button
        onClick={onCompare}
        className={`${BUTTON} ${comparing ? "border-amber-400/60 bg-amber-500/20" : "border-line text-slate-300 hover:bg-panel-2"}`}
      >
        {comparing ? "Close compare" : "Compare"}
      </button>
    </div>
  );
}

export default memo(ConflictBanner);
