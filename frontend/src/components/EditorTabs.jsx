import { memo } from "react";
import { Loader2, Save, TriangleAlert, WandSparkles, X } from "lucide-react";
import { fileIcon } from "../utils/fileIcons.js";

/**
 * Open-file tabs, the format-on-save toggle and the Save button.
 * tab: a summary, { id, name, dirty, saving, conflict, deleted } (booleans), never the text: typing re-renders
 * the tab bar only when a dirty flag flips.
 */
function EditorTabs({ tabs, activeId, onSelect, onClose, onSave, formatOnSave, onToggleFormat }) {
  const active = tabs.find((t) => t.id === activeId);
  const dirty = Boolean(active?.dirty);
  const blocked = Boolean(active?.conflict || active?.deleted);

  return (
    <div className="flex items-stretch border-b border-line bg-panel">
      <div className="flex min-w-0 flex-1 overflow-x-auto">
        {tabs.map((tab) => {
          const { icon: Icon, color } = fileIcon(tab.name);
          const tabDirty = tab.dirty;
          return (
            <div
              key={tab.id}
              onClick={() => onSelect(tab.id)}
              onAuxClick={(e) => e.button === 1 && onClose(tab.id)}
              title={tab.deleted ? "Deleted: your changes aren't saved" : tab.conflict ? "Changed elsewhere: choose which version to keep" : undefined}
              className={`group flex shrink-0 cursor-pointer items-center gap-2 border-r border-line px-3 py-2 text-sm ${
                tab.id === activeId ? "bg-canvas text-white" : "text-muted hover:text-slate-200"
              }`}
            >
              <Icon className={`h-4 w-4 ${color}`} />
              <span className={`max-w-40 truncate ${tab.deleted ? "text-red-300/80 line-through" : ""}`}>{tab.name}</span>
              {tab.conflict && !tab.deleted && <TriangleAlert className="h-3.5 w-3.5 shrink-0 text-amber-400" />}
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  onClose(tab.id);
                }}
                title="Close"
                className="grid h-4 w-4 place-items-center rounded hover:bg-panel-2"
              >
                {tabDirty && <span className="h-2 w-2 rounded-full bg-slate-300 group-hover:hidden" />}
                <X className={`h-3.5 w-3.5 ${tabDirty ? "hidden group-hover:block" : ""}`} />
              </button>
            </div>
          );
        })}
      </div>
      {onToggleFormat && (
        <button
          onClick={onToggleFormat}
          aria-pressed={formatOnSave}
          title={
            formatOnSave
              ? "Format on save is on: Ctrl+S formats HTML, CSS, JSON, JavaScript and TypeScript first (autosave doesn't). Click to turn off."
              : "Format on save is off. Click to format the file on Ctrl+S."
          }
          className={`flex shrink-0 items-center border-l border-line px-2.5 transition hover:text-white ${formatOnSave ? "text-accent" : "text-muted"}`}
        >
          <WandSparkles className="h-4 w-4" />
          <span className="sr-only">Format on save</span>
        </button>
      )}
      <button
        onClick={() => active && onSave(active.id)}
        disabled={!dirty || active?.saving || blocked}
        title="Save (Ctrl+S). Changes also save automatically."
        className="flex shrink-0 items-center gap-1.5 border-l border-line px-3 text-sm text-muted transition hover:text-white disabled:opacity-40"
      >
        {active?.saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
        <span className="hidden sm:inline">{active?.saving ? "Saving…" : dirty || blocked ? "Save" : "Saved"}</span>
      </button>
    </div>
  );
}

export default memo(EditorTabs);
