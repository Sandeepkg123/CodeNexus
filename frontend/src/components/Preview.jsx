import { memo, useEffect, useMemo, useRef, useState } from "react";
import { Eye, Maximize2, Minimize2, RefreshCw, Save, SquareTerminal, Zap } from "lucide-react";
import { CSS_MESSAGE, buildPreview, isBundledProject } from "../utils/preview.js";

/**
 * iframe preview of index.html with its CSS/JS inlined. input = { tree, overrides } (overrides: unsaved
 * editor text by file id) is a snapshot that ProjectPage refreshes 500 ms after typing stops, or only on
 * save when updateOnSave is on. When only stylesheets changed, the new CSS is posted into the running
 * page (see the shim in utils/preview.js) instead of reloading it, so the app's state survives.
 * onRefresh takes a fresh snapshot (the Reload button).
 */
function Preview({ input, updateOnSave, onToggleUpdateOnSave, onRefresh }) {
  const [fullscreen, setFullscreen] = useState(false);
  const result = useMemo(() => buildPreview(input.tree, input.overrides), [input]);
  const bundled = result.files && isBundledProject(result.files);
  const html = bundled ? null : result.html ?? null;

  // doc: the document given to the iframe; key remounts it (Reload). shown: what the page displays now,
  // the loaded document plus any CSS pushed since. loads: load events since doc was set; only the first
  // is our document (a later one means the page navigated or reloaded itself), so only then can CSS be pushed.
  const [doc, setDoc] = useState(() => ({ html, key: 0 }));
  const shown = useRef(html ? result : null);
  const loads = useRef(0);
  const iframeRef = useRef(null);

  useEffect(() => {
    if (!html) {
      shown.current = null;
      setDoc((d) => (d.html === null ? d : { html: null, key: d.key }));
      return;
    }
    const current = shown.current;
    if (current?.html === html) return;
    const frame = iframeRef.current?.contentWindow;
    if (frame && loads.current === 1 && current && current.skeleton === result.skeleton && current.styles.length === result.styles.length) {
      const styles = result.styles
        .map((s, index) => ({ index, file: s.file, css: s.css }))
        .filter((s) => s.css !== current.styles[s.index].css);
      // "*": the sandboxed page has an opaque origin. The shim checks the sender and the message shape.
      frame.postMessage({ type: CSS_MESSAGE, styles }, "*");
      shown.current = result;
      return;
    }
    shown.current = result;
    loads.current = 0;
    setDoc((d) => ({ html, key: d.key }));
  }, [html, result]);

  // Remount the iframe, and let the effect above load the freshest build into it.
  function reload() {
    onRefresh?.();
    loads.current = 0;
    shown.current = null;
    setDoc((d) => ({ html: d.html, key: d.key + 1 }));
  }

  let body;
  if (bundled) {
    body = (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-sm text-muted">
        <SquareTerminal className="h-10 w-10 text-accent opacity-80" />
        <p className="max-w-sm">
          This is a React + Vite project, which needs a dev server. In the terminal, run{" "}
          <code className="rounded bg-panel-2 px-1.5 py-0.5 text-slate-200">npm install && npm run dev</code> and open the
          URL it prints (for example <code className="rounded bg-panel-2 px-1.5 py-0.5 text-slate-200">localhost:5174</code>
          ). This works when the app runs on your own machine.
        </p>
      </div>
    );
  } else if (result.error) {
    body = (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-sm text-muted">
        <Eye className="h-10 w-10 opacity-40" />
        <p>Add an index.html to preview your project.</p>
      </div>
    );
  } else {
    body = (
      <iframe
        ref={iframeRef}
        key={doc.key}
        title="Preview"
        srcDoc={doc.html ?? html}
        onLoad={() => {
          loads.current += 1;
        }}
        // No allow-same-origin: previewed code can't read the app's cookies or storage.
        sandbox="allow-scripts allow-modals allow-forms allow-popups"
        className="h-full w-full bg-white"
      />
    );
  }

  const ModeIcon = updateOnSave ? Save : Zap;
  return (
    <div className={fullscreen ? "fixed inset-0 z-50 flex flex-col bg-canvas" : "flex h-full flex-col bg-canvas"}>
      <div className="flex items-center justify-between border-b border-line bg-panel px-3 py-1.5">
        <span className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-muted">
          <Eye className="h-4 w-4" /> Preview
        </span>
        <div className="flex items-center gap-0.5">
          <button
            role="switch"
            aria-checked={updateOnSave}
            aria-label="Update the preview only on save"
            onClick={onToggleUpdateOnSave}
            title={
              updateOnSave
                ? "Updates when you save (Ctrl+S) or files change. Click to update while you type."
                : "Updates while you type. Click to update only when you save (Ctrl+S)."
            }
            className="flex items-center gap-1 rounded px-1.5 py-1 text-[11px] text-muted hover:bg-panel-2 hover:text-white"
          >
            <ModeIcon className={`h-3.5 w-3.5 ${updateOnSave ? "" : "text-amber-300"}`} />
            {updateOnSave ? "On save" : "Live"}
          </button>
          <button onClick={reload} title="Reload" className="rounded p-1.5 text-muted hover:bg-panel-2 hover:text-white">
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
          <button
            onClick={() => setFullscreen((f) => !f)}
            title={fullscreen ? "Exit full screen" : "Full screen"}
            className="rounded p-1.5 text-muted hover:bg-panel-2 hover:text-white"
          >
            {fullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>
      <div className="min-h-0 flex-1">{body}</div>
    </div>
  );
}

export default memo(Preview);
