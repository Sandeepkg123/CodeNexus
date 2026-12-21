import { memo, useCallback, useEffect, useRef, useState } from "react";
import Editor, { DiffEditor } from "@monaco-editor/react";
import { Code2, Loader2, RotateCcw } from "lucide-react";
import { loadedMonaco, loadMonaco } from "../utils/monaco.js";

// Start downloading the bundled Monaco as soon as the IDE code loads, alongside the project's API calls.
loadMonaco().catch(() => {});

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

/** "ready" once the bundled Monaco is configured; no <Editor> may mount before that, or it loads the CDN copy. */
function useMonacoReady() {
  const [state, setState] = useState(() => (loadedMonaco() ? "ready" : "loading"));
  useEffect(() => {
    if (state !== "loading") return;
    let cancelled = false;
    loadMonaco().then(
      () => !cancelled && setState("ready"),
      () => !cancelled && setState("failed")
    );
    return () => {
      cancelled = true;
    };
  }, [state]);
  return [state, () => setState("loading")];
}

/**
 * Theirs (the server's version, read-only, left) against mine (the tab, editable, right).
 * Edits on the right go into the tab like normal typing, and into the tab's own model, which the
 * hidden editor keeps (it is uncontrolled, so nothing else would copy them over).
 */
function ConflictDiff({ tab, content, onChange }) {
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
      modified={content}
      language={tab.language || "plaintext"}
      keepCurrentOriginalModel
      keepCurrentModifiedModel
      loading={spinner}
      options={DIFF_OPTIONS}
      onMount={(diff, monaco) => {
        diffRef.current = diff;
        const modified = diff.getModifiedEditor();
        listenerRef.current = modified.onDidChangeModelContent(() => {
          const value = modified.getValue();
          changeRef.current(idRef.current, value);
          const own = monaco.editor.getModel(monaco.Uri.parse(idRef.current));
          if (own && own.getValue() !== value) own.pushEditOperations([], [{ range: own.getFullModelRange(), text: value }], () => null);
        });
      }}
    />
  );
}

/**
 * Monaco for the active tab. Ctrl/Cmd+S saves it.
 * tab: { id, language, conflict }, without the text: the editor is uncontrolled, so typing never re-renders
 * it. getContent(id) gives the text when a model has to be created. Models are keyed by path = tab.id
 * (Monaco URI = monaco.Uri.parse(tab.id)); ProjectPage owns their lifetime through onMonaco(monaco) and
 * sets their text when a tab is reloaded from the server. compare shows the tab's conflict as a diff;
 * the editor stays mounted underneath.
 */
function CodeEditor({ tab, getContent, onChange, onSave, onMonaco, reveal, compare = false }) {
  const [monacoState, retryMonaco] = useMonacoReady();
  const editorRef = useRef(null);
  const revealRef = useRef(reveal);
  const revealed = useRef(null); // key of the last reveal applied
  const saveRef = useRef(onSave);
  const idRef = useRef(tab?.id);
  const monacoRef = useRef(onMonaco);
  const changeRef = useRef(onChange);

  useEffect(() => {
    saveRef.current = onSave;
    idRef.current = tab?.id;
    monacoRef.current = onMonaco;
    changeRef.current = onChange;
  }, [onSave, tab?.id, onMonaco, onChange]);

  // Stable, so the library doesn't re-subscribe to the model on every render.
  const handleChange = useCallback((value) => idRef.current && changeRef.current(idRef.current, value ?? ""), []);

  // reveal: { id, line?, column?, length?, focus, key }. Applied once the editor shows that file's model:
  // after the library switched models (its effects run before ours), or in onMount for the first file.
  const applyReveal = useCallback(() => {
    const r = revealRef.current;
    const editor = editorRef.current;
    const monaco = loadedMonaco();
    const model = editor?.getModel();
    if (!r || revealed.current === r.key || !model || !monaco || model.uri.toString() !== monaco.Uri.parse(r.id).toString()) return;
    revealed.current = r.key;
    if (r.line) {
      const line = Math.min(r.line, model.getLineCount());
      const range = new monaco.Range(line, r.column ?? 1, line, (r.column ?? 1) + (r.length ?? 0));
      editor.setSelection(range);
      editor.revealRangeInCenterIfOutsideViewport(range);
    }
    if (r.focus) editor.focus();
  }, []);
  useEffect(() => {
    revealRef.current = reveal;
    applyReveal();
  }, [reveal, tab?.id, monacoState, applyReveal]);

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

  if (monacoState !== "ready") {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 bg-canvas text-center text-sm text-muted">
        {monacoState === "failed" ? (
          <>
            <p className="px-6">The editor could not be loaded. Check your connection.</p>
            <button onClick={retryMonaco} className="flex items-center gap-1.5 rounded-lg border border-line px-3 py-1.5 text-xs text-slate-200 hover:bg-panel-2">
              <RotateCcw className="h-3.5 w-3.5" /> Retry
            </button>
          </>
        ) : (
          spinner
        )}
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
          defaultValue={getContent(tab.id)}
          onChange={handleChange}
          onMount={(editor, monaco) => {
            editorRef.current = editor;
            monacoRef.current?.(monaco, editor);
            applyReveal();
          }}
          loading={spinner}
          options={OPTIONS}
        />
      </div>
      {showDiff && (
        <div className="h-full">
          <ConflictDiff key={tab.id} tab={tab} content={getContent(tab.id)} onChange={onChange} />
        </div>
      )}
    </>
  );
}

export default memo(CodeEditor);
