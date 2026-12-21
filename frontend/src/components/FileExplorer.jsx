import { memo, useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight, FilePlus2, Folder, FolderOpen, FolderPlus, Pencil, RefreshCw, Trash2 } from "lucide-react";
import { fileIcon } from "../utils/fileIcons.js";

const INVALID_NAME = /[/\\]/;

/** Inline text input used for "new file", "new folder" and "rename". */
function NameInput({ initial = "", depth, icon: Icon, onSubmit, onCancel }) {
  const [value, setValue] = useState(initial);
  const [error, setError] = useState("");
  const ref = useRef(null);
  const done = useRef(false);

  useEffect(() => {
    ref.current?.focus();
    const dot = initial.lastIndexOf(".");
    ref.current?.setSelectionRange(0, dot > 0 ? dot : initial.length);
  }, [initial]);

  async function submit() {
    if (done.current) return;
    const name = value.trim();
    if (!name || name === initial) return onCancel();
    if (name === "." || name === ".." || INVALID_NAME.test(name)) return setError("Names can't contain / or \\");
    done.current = true;
    const ok = await onSubmit(name);
    if (ok === false) {
      done.current = false;
      ref.current?.focus();
    }
  }

  return (
    <div style={{ paddingLeft: 8 + depth * 12 }} className="py-0.5 pr-2">
      <div className="flex items-center gap-1.5">
        {Icon && <Icon className="h-4 w-4 shrink-0 text-muted" />}
        <input
          ref={ref}
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            setError("");
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") submit();
            if (e.key === "Escape") {
              done.current = true; // the blur that follows unmounting must not submit
              onCancel();
            }
          }}
          onBlur={submit}
          className="w-full rounded border border-accent bg-canvas px-1.5 py-0.5 text-sm outline-none"
        />
      </div>
      {error && <div className="mt-1 text-xs text-red-400">{error}</div>}
    </div>
  );
}

function TreeNode({ node, depth, ctx }) {
  const { expanded, toggle, activeFileId, onOpenFile, openMenu, pending, setPending, onCreate, onRename } = ctx;
  const isFolder = node.type === "folder";
  const isOpen = expanded.has(node._id);
  const renaming = pending?.mode === "rename" && pending.node._id === node._id;
  const creatingHere = pending && pending.mode !== "rename" && pending.parentId === node._id;
  const { icon: Icon, color } = isFolder ? { icon: isOpen ? FolderOpen : Folder, color: "text-sky-400" } : fileIcon(node.name);

  if (renaming) {
    return (
      <NameInput
        initial={node.name}
        depth={depth}
        icon={Icon}
        onCancel={() => setPending(null)}
        onSubmit={async (name) => {
          const ok = await onRename(node, name);
          if (ok !== false) setPending(null);
          return ok;
        }}
      />
    );
  }

  return (
    <div>
      <button
        onClick={() => (isFolder ? toggle(node._id) : onOpenFile(node))}
        onContextMenu={(e) => openMenu(e, node)}
        style={{ paddingLeft: 8 + depth * 12 }}
        className={`flex w-full items-center gap-1.5 py-1 pr-2 text-left text-sm transition ${
          activeFileId === node._id ? "bg-accent/15 text-white" : "text-slate-300 hover:bg-panel-2"
        }`}
      >
        {isFolder ? (
          isOpen ? <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted" /> : <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted" />
        ) : (
          <span className="w-3.5 shrink-0" />
        )}
        <Icon className={`h-4 w-4 shrink-0 ${color}`} />
        <span className="truncate">{node.name}</span>
      </button>

      {isFolder && (isOpen || creatingHere) && (
        <div>
          {creatingHere && (
            <NameInput
              depth={depth + 1}
              icon={pending.mode === "folder" ? Folder : FilePlus2}
              onCancel={() => setPending(null)}
              onSubmit={async (name) => {
                const ok = await onCreate(pending.mode, node._id, name);
                if (ok !== false) setPending(null);
                return ok;
              }}
            />
          )}
          {node.children?.map((child) => (
            <TreeNode key={child._id} node={child} depth={depth + 1} ctx={ctx} />
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * File tree with a right-click menu.
 * onCreate(type, parentId, name), onRename(node, name) and onDelete(node) return false on failure.
 */
function FileExplorer({ tree, activeFileId, onOpenFile, onCreate, onRename, onDelete, onRefresh }) {
  const root = tree?.[0];
  const [expanded, setExpanded] = useState(() => new Set());
  const [menu, setMenu] = useState(null); // { x, y, node }
  const [pending, setPending] = useState(null); // { mode: "file" | "folder" | "rename", parentId?, node? }

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener("click", close);
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
    };
  }, [menu]);

  function toggle(id) {
    setExpanded((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  }

  function openMenu(e, node) {
    e.preventDefault();
    e.stopPropagation();
    setMenu({ x: Math.min(e.clientX, window.innerWidth - 190), y: Math.min(e.clientY, window.innerHeight - 170), node });
  }

  function startCreate(mode, parent = root) {
    if (!parent) return;
    if (parent._id !== root._id) setExpanded((prev) => new Set(prev).add(parent._id));
    setPending({ mode, parentId: parent._id });
  }

  const ctx = { expanded, toggle, activeFileId, onOpenFile, openMenu, pending, setPending, onCreate, onRename };
  const menuTarget = menu?.node;
  const targetFolder = menuTarget?.type === "folder" ? menuTarget : root;

  return (
    <div className="flex h-full flex-col bg-panel">
      <div className="flex items-center justify-between border-b border-line px-3 py-2">
        <span className="truncate text-xs font-semibold uppercase tracking-wider text-muted" title={root?.name}>
          {root?.name || "Explorer"}
        </span>
        <div className="flex items-center gap-0.5">
          <button onClick={() => startCreate("file")} title="New file" className="rounded p-1 text-muted hover:bg-panel-2 hover:text-white">
            <FilePlus2 className="h-4 w-4" />
          </button>
          <button onClick={() => startCreate("folder")} title="New folder" className="rounded p-1 text-muted hover:bg-panel-2 hover:text-white">
            <FolderPlus className="h-4 w-4" />
          </button>
          <button onClick={onRefresh} title="Refresh" className="rounded p-1 text-muted hover:bg-panel-2 hover:text-white">
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-auto py-1" onContextMenu={(e) => root && openMenu(e, root)}>
        {root && pending && pending.mode !== "rename" && pending.parentId === root._id && (
          <NameInput
            depth={0}
            icon={pending.mode === "folder" ? Folder : FilePlus2}
            onCancel={() => setPending(null)}
            onSubmit={async (name) => {
              const ok = await onCreate(pending.mode, root._id, name);
              if (ok !== false) setPending(null);
              return ok;
            }}
          />
        )}
        {root?.children?.map((node) => (
          <TreeNode key={node._id} node={node} depth={0} ctx={ctx} />
        ))}
        {root && !root.children?.length && !pending && (
          <p className="px-4 py-6 text-center text-xs text-muted">No files yet. Create one, or ask the AI to build something.</p>
        )}
      </div>

      {menu && (
        <div
          style={{ left: menu.x, top: menu.y }}
          className="fixed z-50 w-44 overflow-hidden rounded-lg border border-line bg-panel-2 py-1 text-sm shadow-xl"
          onClick={(e) => e.stopPropagation()}
        >
          <MenuItem icon={FilePlus2} label="New file" onClick={() => { setMenu(null); startCreate("file", targetFolder); }} />
          <MenuItem icon={FolderPlus} label="New folder" onClick={() => { setMenu(null); startCreate("folder", targetFolder); }} />
          {menuTarget && menuTarget._id !== root?._id && (
            <>
              <div className="my-1 border-t border-line" />
              <MenuItem icon={Pencil} label="Rename" onClick={() => { setMenu(null); setPending({ mode: "rename", node: menuTarget }); }} />
              <MenuItem icon={Trash2} label="Delete" danger onClick={() => { setMenu(null); onDelete(menuTarget); }} />
            </>
          )}
        </div>
      )}
    </div>
  );
}

export default memo(FileExplorer);

function MenuItem({ icon: Icon, label, onClick, danger }) {
  return (
    <button
      onClick={onClick}
      className={`flex w-full items-center gap-2 px-3 py-1.5 text-left transition hover:bg-panel ${danger ? "text-red-400" : "text-slate-200"}`}
    >
      <Icon className="h-4 w-4" />
      {label}
    </button>
  );
}
