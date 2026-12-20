import { Loader2, Save, X } from "lucide-react";
import { fileIcon } from "../utils/fileIcons.js";

/**
 * Open-file tabs plus the Save button.
 * tab: { id, name, language, content, savedContent, saving }
 */
export default function EditorTabs({ tabs, activeId, onSelect, onClose, onSave }) {
  const active = tabs.find((t) => t.id === activeId);
  const dirty = active && active.content !== active.savedContent;

  return (
    <div className="flex items-stretch border-b border-line bg-panel">
      <div className="flex min-w-0 flex-1 overflow-x-auto">
        {tabs.map((tab) => {
          const { icon: Icon, color } = fileIcon(tab.name);
          const tabDirty = tab.content !== tab.savedContent;
          return (
            <div
              key={tab.id}
              onClick={() => onSelect(tab.id)}
              onAuxClick={(e) => e.button === 1 && onClose(tab.id)}
              className={`group flex shrink-0 cursor-pointer items-center gap-2 border-r border-line px-3 py-2 text-sm ${
                tab.id === activeId ? "bg-canvas text-white" : "text-muted hover:text-slate-200"
              }`}
            >
              <Icon className={`h-4 w-4 ${color}`} />
              <span className="max-w-40 truncate">{tab.name}</span>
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
      <button
        onClick={() => active && onSave(active.id)}
        disabled={!dirty || active?.saving}
        title="Save (Ctrl+S)"
        className="flex shrink-0 items-center gap-1.5 border-l border-line px-3 text-sm text-muted transition hover:text-white disabled:opacity-40"
      >
        {active?.saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
        <span className="hidden sm:inline">Save</span>
      </button>
    </div>
  );
}
