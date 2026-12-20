import { useEffect, useRef } from "react";
import Editor from "@monaco-editor/react";
import { Code2, Loader2 } from "lucide-react";

const OPTIONS = {
  fontSize: 14,
  fontFamily: "JetBrains Mono, Fira Code, ui-monospace, monospace",
  minimap: { enabled: false },
  automaticLayout: true,
  scrollBeyondLastLine: false,
  tabSize: 2,
  wordWrap: "on",
  smoothScrolling: true,
  padding: { top: 12 },
};

/** Monaco for the active tab. Ctrl/Cmd+S saves it. */
export default function CodeEditor({ tab, onChange, onSave }) {
  const saveRef = useRef(onSave);
  const idRef = useRef(tab?.id);

  useEffect(() => {
    saveRef.current = onSave;
    idRef.current = tab?.id;
  }, [onSave, tab?.id]);

  // Listen on the whole page (capture phase), so Ctrl+S works wherever focus is
  // and never opens the browser's "Save page" dialog.
  useEffect(() => {
    function onKeyDown(e) {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (idRef.current) saveRef.current(idRef.current);
      }
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);

  if (!tab) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 bg-canvas text-center text-muted">
        <Code2 className="h-10 w-10 opacity-40" />
        <p className="px-6 text-sm">Open a file from the explorer, or ask the AI to create one.</p>
      </div>
    );
  }

  return (
    <Editor
      theme="vs-dark"
      path={tab.id}
      language={tab.language || "plaintext"}
      value={tab.content}
      onChange={(value) => onChange(tab.id, value ?? "")}
      loading={<Loader2 className="h-5 w-5 animate-spin text-muted" />}
      options={OPTIONS}
    />
  );
}
