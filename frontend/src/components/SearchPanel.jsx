import { memo, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Search, X } from "lucide-react";
import { fileIcon } from "../utils/fileIcons.js";
import { listFiles, searchInFiles } from "../utils/fileSearch.js";

const SEARCH_DELAY_MS = 150;

/**
 * Search in files (Ctrl+Shift+F), client-side and case-insensitive, over the tree's contents with the
 * open tabs' unsaved text on top (getText(fileId, saved)). Results are grouped by file; clicking a line
 * calls onOpenAt(fileId, { line, column, length }). focusKey changes when the panel should take focus.
 */
function SearchPanel({ tree, getText, onOpenAt, onClose, focusKey }) {
  const [query, setQuery] = useState("");
  const [term, setTerm] = useState(""); // query, applied after a short pause
  const [collapsed, setCollapsed] = useState(() => new Set());
  const inputRef = useRef(null);

  useEffect(() => {
    if (!focusKey) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [focusKey]);

  useEffect(() => {
    const timer = setTimeout(() => setTerm(query), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [query]);

  // Re-run when the term or the tree changes (saves patch the tree). focusKey: reopening re-reads unsaved text.
  const result = useMemo(() => {
    if (!term) return null;
    const files = listFiles(tree).map((f) => ({ ...f, content: getText(f.id, f.content) }));
    return searchInFiles(files, term);
  }, [term, tree, getText, focusKey]);

  function toggle(id) {
    setCollapsed((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  }

  return (
    <div className="flex h-full flex-col bg-panel">
      <div className="flex items-center justify-between border-b border-line px-3 py-2">
        <span className="text-xs font-semibold uppercase tracking-wider text-muted">Search</span>
        <button onClick={onClose} title="Back to files" className="rounded p-1 text-muted hover:bg-panel-2 hover:text-white">
          <X className="h-4 w-4" />
        </button>
      </div>
      <div className="border-b border-line p-2">
        <div className="flex items-center gap-1.5 rounded border border-line bg-canvas px-2 focus-within:border-accent">
          <Search className="h-3.5 w-3.5 shrink-0 text-muted" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") setTerm(query);
              if (e.key === "Escape") onClose();
            }}
            placeholder="Search in files"
            aria-label="Search in files"
            className="w-full bg-transparent py-1 text-sm outline-none placeholder:text-muted"
          />
        </div>
        {result && (
          <p className="mt-1.5 px-0.5 text-[11px] text-muted" aria-live="polite">
            {result.total
              ? `${result.total}${result.capped ? "+" : ""} result${result.total === 1 ? "" : "s"} in ${result.groups.length} file${result.groups.length === 1 ? "" : "s"}`
              : "No results"}
          </p>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-auto py-1 text-sm">
        {result?.groups.map(({ file, matches }) => {
          const { icon: Icon, color } = fileIcon(file.name);
          const open = !collapsed.has(file.id);
          const folder = file.path.slice(0, -file.name.length).replace(/\/$/, "");
          return (
            <div key={file.id}>
              <button
                onClick={() => toggle(file.id)}
                aria-expanded={open}
                className="flex w-full items-center gap-1.5 px-2 py-1 text-left text-slate-200 hover:bg-panel-2"
                title={file.path}
              >
                {open ? <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted" /> : <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted" />}
                <Icon className={`h-4 w-4 shrink-0 ${color}`} />
                <span className="shrink-0">{file.name}</span>
                <span className="min-w-0 flex-1 truncate text-xs text-muted">{folder}</span>
                <span className="shrink-0 rounded-full bg-panel-2 px-1.5 text-[10px] text-muted">{matches.length}</span>
              </button>
              {open &&
                matches.map((m) => (
                  <button
                    key={`${m.line}:${m.column}`}
                    onClick={() => onOpenAt(file.id, { line: m.line, column: m.column, length: m.length })}
                    title={`Line ${m.line}`}
                    className="flex w-full items-baseline gap-2 py-0.5 pl-9 pr-2 text-left font-mono text-xs text-slate-400 hover:bg-panel-2"
                  >
                    <span className="w-6 shrink-0 text-right text-[10px] text-muted">{m.line}</span>
                    <span className="min-w-0 truncate whitespace-pre">
                      {m.preview.slice(0, m.start)}
                      <mark className="rounded-sm bg-amber-400/30 text-amber-100">{m.preview.slice(m.start, m.start + m.length)}</mark>
                      {m.preview.slice(m.start + m.length)}
                    </span>
                  </button>
                ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export default memo(SearchPanel);
