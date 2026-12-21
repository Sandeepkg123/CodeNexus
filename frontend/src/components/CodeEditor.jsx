import { useEffect, useRef } from "react";
import Editor, { DiffEditor } from "@monaco-editor/react";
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

const DIFF_OPTIONS = { ...OPTIONS, originalEditable: false, renderSideBySide: true, useInlineViewWhenSpaceIsLimited: true };

const spinner = <Loader2 className="h-5 w-5 animate-spin text-muted" />;

/**
 * Theirs (the server's version, read-only, left) against mine (the tab, editable, right).
 * Edits on the right go into the tab like normal typing.
 */
function ConflictDiff({ tab, onChange }) {
  const diffRef = useRef(null);
  const listenerRef = useRef(null);
  const changeRef = useRef(onChange);
  const idRef = useRef(tab.id);

  useEffect(() => {
    changeRef.current = onChange;
    idRef.current = tab.id;
  }, [onChange, tab.id]);

  // Detach and dispose the two diff models ourselves: the library disposes them before the
  // diff editor, which makes Monaco complain. These models are the diff's own, never the tab's.
  useEffect(
    () => () => {
      listenerRef.current?.dispose();
      const diff = diffRef.current;
      if (!diff) return;
      const models = diff.getModel();
      diff.setModel(null);
      models?.original?.dispose();
      models?.modified?.dispose();
      diffRef.current = null;
    },
    []
  );

  return (
    <DiffEditor
      theme="vs-dark"
      original={tab.conflict?.content ?? ""}
      modified={tab.content}
      language={tab.language || "plaintext"}
      keepCurrentOriginalModel
      keepCurrentModifiedModel
      loading={spinner}
      options={DIFF_OPTIONS}
      onMount={(diff) => {
        diffRef.current = diff;
        const modified = diff.getModifiedEditor();
        listenerRef.current = modified.onDidChangeModelContent(() => changeRef.current(idRef.current, modified.getValue()));
      }}
    />
  );
}

/**
 * Monaco for the active tab. Ctrl/Cmd+S saves it.
 * Models are keyed by path = tab.id (Monaco URI = monaco.Uri.parse(tab.id)); ProjectPage owns their lifetime
 * through onMonaco(monaco). compare shows the tab's conflict as a diff; the editor stays mounted underneath.
 */
export default function CodeEditor({ tab, onChange, onSave, onMonaco, compare = false }) {
  const saveRef = useRef(onSave);
  const idRef = useRef(tab?.id);
  const monacoRef = useRef(onMonaco);

  useEffect(() => {
    saveRef.current = onSave;
    idRef.current = tab?.id;
    monacoRef.current = onMonaco;
  }, [onSave, tab?.id, onMonaco]);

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

  const showDiff = compare && Boolean(tab.conflict);
  return (
    <>
      {/* Hidden, not unmounted, while comparing: unmounting would dispose the tab's model and its undo history. */}
      <div className={showDiff ? "hidden" : "h-full"}>
        <Editor
          theme="vs-dark"
          path={tab.id}
          language={tab.language || "plaintext"}
          value={tab.content}
          onChange={(value) => onChange(tab.id, value ?? "")}
          onMount={(_editor, monaco) => monacoRef.current?.(monaco)}
          loading={spinner}
          options={OPTIONS}
        />
      </div>
      {showDiff && (
        <div className="h-full">
          <ConflictDiff key={tab.id} tab={tab} onChange={onChange} />
        </div>
      )}
    </>
  );
}
