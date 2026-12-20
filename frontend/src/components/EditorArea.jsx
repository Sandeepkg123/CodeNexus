import { useEffect, useRef } from "react";
import Editor from "@monaco-editor/react";
import { Code2, Loader2, Save, X } from "lucide-react";
import { fileIcon } from "../utils/fileIcons.js";

/**
 * Tabs plus the Monaco editor.
 * tab: { id, name, language, content, savedContent, saving }
 */
export default function EditorArea({ tabs, activeId, onSelect, onClose, onChange, onSave }) {
  const active = tabs.find((t) => t.id === activeId);
  const saveRef = useRef(onSave);
  const activeRef = useRef(activeId);

  useEffect(() => {
    saveRef.current = onSave;
    activeRef.current = activeId;
  }, [onSave, activeId]);

  // Ctrl/Cmd+S anywhere on the page saves the active tab instead of opening the browser's "Save page" dialog.
  useEffect(() => {
    function onKeyDown(e) {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (activeRef.current) saveRef.current(activeRef.current);
      }
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);

  if (!tabs.length) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 bg-canvas text-center text-muted">
        <Code2 className="h-10 w-10 opacity-40" />
        <p className="text-sm">Open a file from the explorer, or ask the AI to create one.</p>
      </div>
    );
  }

  const dirty = active && active.content !== active.savedContent;

  return (
    <div className="flex h-full flex-col bg-canvas">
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
                  {tabDirty ? (
                    <span className="h-2 w-2 rounded-full bg-slate-300 group-hover:hidden" />
                  ) : null}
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

      <div className="min-h-0 flex-1">
        {active && (
          <Editor
            theme="vs-dark"
            path={active.id}
            language={active.language || "plaintext"}
            value={active.content}
            onChange={(value) => onChange(active.id, value ?? "")}
            loading={<Loader2 className="h-5 w-5 animate-spin text-muted" />}
            options={{
              fontSize: 14,
              fontFamily: "JetBrains Mono, Fira Code, ui-monospace, monospace",
              minimap: { enabled: false },
              automaticLayout: true,
              scrollBeyondLastLine: false,
              tabSize: 2,
              wordWrap: "on",
              smoothScrolling: true,
              padding: { top: 12 },
            }}
          />
        )}
      </div>
    </div>
  );
}
