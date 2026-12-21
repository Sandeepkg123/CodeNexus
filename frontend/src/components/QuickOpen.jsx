import { memo, useEffect, useMemo, useRef, useState } from "react";
import { Search } from "lucide-react";
import { fileIcon } from "../utils/fileIcons.js";
import { listFiles, quickOpenMatches } from "../utils/fileSearch.js";

/** text with the characters at positions in bold. */
function Highlighted({ text, positions }) {
  if (!positions?.length) return text;
  const marked = new Set(positions);
  return [...text].map((ch, i) =>
    marked.has(i) ? (
      <span key={i} className="font-semibold text-accent">
        {ch}
      </span>
    ) : (
      ch
    )
  );
}

/**
 * Ctrl+P / Cmd+P: fuzzy file-name search over the tree. Arrow keys move, Enter opens, Esc closes.
 * Mounted only while open. onPick(fileId) opens the file.
 */
function QuickOpen({ tree, onPick, onClose }) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const inputRef = useRef(null);
  const listRef = useRef(null);
  const files = useMemo(() => listFiles(tree), [tree]);
  const results = useMemo(() => quickOpenMatches(files, query), [files, query]);
  const index = Math.min(selected, Math.max(results.length - 1, 0));

  useEffect(() => inputRef.current?.focus(), []);
  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${index}"]`)?.scrollIntoView({ block: "nearest" });
  }, [index]);

  function pick(hit) {
    if (!hit) return;
    onClose();
    onPick(hit.file.id);
  }

  function onKeyDown(e) {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!results.length) return;
      const step = e.key === "ArrowDown" ? 1 : -1;
      setSelected((index + step + results.length) % results.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      pick(results[index]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex justify-center bg-black/40 px-3 pt-[12vh]" onMouseDown={onClose}>
      <div
        role="dialog"
        aria-label="Go to file"
        className="flex h-fit max-h-[60vh] w-full max-w-lg flex-col overflow-hidden rounded-xl border border-line bg-panel shadow-2xl"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b border-line px-3">
          <Search className="h-4 w-4 shrink-0 text-muted" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelected(0);
            }}
            onKeyDown={onKeyDown}
            placeholder="Go to file…"
            role="combobox"
            aria-expanded="true"
            aria-controls="quick-open-list"
            aria-activedescendant={results.length ? `quick-open-${index}` : undefined}
            className="w-full bg-transparent py-2.5 text-sm outline-none placeholder:text-muted"
          />
          <kbd className="shrink-0 rounded border border-line px-1.5 text-[10px] text-muted">Esc</kbd>
        </div>
        <ul ref={listRef} id="quick-open-list" role="listbox" className="min-h-0 overflow-y-auto py-1">
          {results.map((hit, i) => {
            const { icon: Icon, color } = fileIcon(hit.file.name);
            const folder = hit.file.path.slice(0, -hit.file.name.length).replace(/\/$/, "");
            return (
              <li
                key={hit.file.id}
                id={`quick-open-${i}`}
                data-index={i}
                role="option"
                aria-selected={i === index}
                onMouseMove={() => i !== index && setSelected(i)}
                onClick={() => pick(hit)}
                className={`flex cursor-pointer items-center gap-2 px-3 py-1.5 text-sm ${i === index ? "bg-accent/15 text-white" : "text-slate-300"}`}
              >
                <Icon className={`h-4 w-4 shrink-0 ${color}`} />
                <span className="shrink-0">
                  <Highlighted text={hit.file.name} positions={hit.nameMatch ? hit.positions : null} />
                </span>
                <span className="min-w-0 truncate text-xs text-muted">
                  {hit.nameMatch ? folder : <Highlighted text={hit.file.path} positions={hit.positions} />}
                </span>
              </li>
            );
          })}
          {!results.length && <li className="px-3 py-4 text-center text-xs text-muted">No matching files</li>}
        </ul>
      </div>
    </div>
  );
}

export default memo(QuickOpen);
