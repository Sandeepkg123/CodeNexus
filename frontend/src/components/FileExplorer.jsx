import { memo, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Ellipsis, FilePlus2, Folder, FolderInput, FolderOpen, FolderPlus, Pencil, RefreshCw, Search, Trash2 } from "lucide-react";
import { fileIcon } from "../utils/fileIcons.js";
import { useDialog } from "../hooks/useDialog.js";

const DRAG_TYPE = "application/x-codenexus-node";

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
  const { expanded, toggle, activeFileId, onOpenFile, openMenu, openMenuFromButton, pending, setPending, onCreate, onRename, drag } = ctx;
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
      <div
        data-node-id={node._id}
        draggable={Boolean(drag)}
        onDragStart={(e) => drag?.start(e, node)}
        onDragEnd={() => drag?.end()}
        onDragOver={(e) => drag?.over(e, node)}
        onDrop={(e) => drag?.drop(e, node)}
        className={`group flex items-center transition ${
          drag?.targetId === node._id && isFolder
            ? "bg-accent/25 text-white ring-1 ring-inset ring-accent"
            : activeFileId === node._id
              ? "bg-accent/15 text-white"
              : "text-slate-300 hover:bg-panel-2"
        }`}
      >
        <button
          onClick={() => (isFolder ? toggle(node._id) : onOpenFile(node))}
          onContextMenu={(e) => openMenu(e, node)}
          aria-expanded={isFolder ? isOpen : undefined}
          style={{ paddingLeft: 8 + depth * 12 }}
          className="flex min-w-0 flex-1 items-center gap-1.5 py-1 pr-1 text-left text-sm"
        >
          {isFolder ? (
            isOpen ? <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted" /> : <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted" />
          ) : (
            <span className="w-3.5 shrink-0" />
          )}
          <Icon className={`h-4 w-4 shrink-0 ${color}`} />
          <span className="truncate">{node.name}</span>
        </button>
        {/* Always visible on touch screens (no hover there); on hover or keyboard focus otherwise. */}
        <button
          onClick={(e) => openMenuFromButton(e, node)}
          aria-label={`More actions for ${node.name}`}
          aria-haspopup="menu"
          title="More actions"
          className="mr-1 grid h-5 w-5 shrink-0 place-items-center rounded text-muted opacity-0 transition hover:bg-panel hover:text-white focus-visible:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100"
        >
          <Ellipsis className="h-3.5 w-3.5" />
        </button>
      </div>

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

/** id -> parent id, for every node in the tree. */
function parentMap(nodes, parent = null, out = new Map()) {
  for (const node of nodes ?? []) {
    out.set(node._id, parent);
    parentMap(node.children, node._id, out);
  }
  return out;
}

/**
 * File tree with a right-click menu, and a "⋯" button on each row that opens the same menu.
 * onCreate(type, parentId, name), onRename(node, name) and onDelete(node) return false on failure.
 * Folders open to show the active file and every id in reveal.ids (files the AI just created);
 * reveal is { ids, key } and key changes for each new request. onSearch switches to search in files.
 * onMove(node, folderId) moves a node (drag a row onto a folder or the empty area, or "Move to…").
 */
function FileExplorer({ tree, activeFileId, reveal, onOpenFile, onCreate, onRename, onDelete, onMove, onRefresh, onSearch }) {
  const root = tree?.[0];
  const [expanded, setExpanded] = useState(() => new Set());
  const [menu, setMenu] = useState(null); // { x, y, node, fromButton }
  const [pending, setPending] = useState(null); // { mode: "file" | "folder" | "rename", parentId?, node? }
  const parents = useMemo(() => parentMap(tree), [tree]);
  const listRef = useRef(null);
  const menuRef = useRef(null);
  const menuOpener = useRef(null);
  const [dragging, setDragging] = useState(null); // the node being dragged
  const [dropTargetId, setDropTargetId] = useState(null); // folder that would receive it
  const [moving, setMoving] = useState(null); // node shown in the "Move to…" picker

  // Open every folder above these ids (the root's children are always shown).
  function expandTo(ids) {
    const add = [];
    for (const id of ids) {
      for (let p = parents.get(id); p && p !== root?._id; p = parents.get(p)) add.push(p);
    }
    if (add.length) setExpanded((prev) => (add.every((id) => prev.has(id)) ? prev : new Set([...prev, ...add])));
  }

  // The active file: open its folders and scroll it into view, once per newly active file (as soon as
  // the tree has it). Later tree updates (saves, AI edits) leave folders the user closed alone.
  const shownActive = useRef(null);
  useEffect(() => {
    if (!activeFileId || shownActive.current === activeFileId || !parents.has(activeFileId)) return;
    shownActive.current = activeFileId;
    expandTo([activeFileId]);
    requestAnimationFrame(() =>
      listRef.current?.querySelector(`[data-node-id="${CSS.escape(String(activeFileId))}"]`)?.scrollIntoView({ block: "nearest" })
    );
  }, [activeFileId, parents]);

  // Files the AI created: show where they landed, once per request (when the tree has them).
  const shownReveal = useRef(null);
  useEffect(() => {
    if (!reveal?.ids?.length || shownReveal.current === reveal.key) return;
    const known = reveal.ids.filter((id) => parents.has(id));
    if (!known.length) return;
    shownReveal.current = reveal.key;
    expandTo(known);
  }, [reveal, parents]);

  useEffect(() => {
    if (!menu) return;
    // Keyboard users who opened it with the "⋯" button land on the first item.
    if (menu.fromButton) menuRef.current?.querySelector("button")?.focus();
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

  // The "⋯" button: the menu opens below it, right-aligned; a second click closes it.
  function openMenuFromButton(e, node) {
    e.preventDefault();
    e.stopPropagation();
    if (menu?.node._id === node._id && menu.fromButton) return setMenu(null);
    const rect = e.currentTarget.getBoundingClientRect();
    menuOpener.current = e.currentTarget;
    setMenu({
      x: Math.max(4, Math.min(rect.right - 176, window.innerWidth - 190)),
      y: Math.min(rect.bottom + 4, window.innerHeight - 170),
      node,
      fromButton: true,
    });
  }

  function closeMenuWithKeys(e) {
    const items = [...(menuRef.current?.querySelectorAll("button") ?? [])];
    const at = items.indexOf(document.activeElement);
    if (e.key === "Escape") {
      e.preventDefault();
      setMenu(null);
      menuOpener.current?.focus();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      items[(at + step + items.length) % items.length]?.focus();
    }
  }

  function startCreate(mode, parent = root) {
    if (!parent) return;
    if (parent._id !== root._id) setExpanded((prev) => new Set(prev).add(parent._id));
    setPending({ mode, parentId: parent._id });
  }

  // Where node can go: any folder except its current parent, itself and anything inside it.
  function canMoveInto(node, folderId) {
    if (!node || !folderId || folderId === parents.get(node._id)) return false;
    for (let id = folderId; id; id = parents.get(id)) if (id === node._id) return false;
    return true;
  }

  // Dropping on a file means its folder; on the empty area, the root.
  const folderOf = (node) => (node.type === "folder" ? node._id : parents.get(node._id));

  function dropOn(e, folderId) {
    if (!dragging) return;
    e.preventDefault();
    e.stopPropagation();
    const node = dragging;
    setDragging(null);
    setDropTargetId(null);
    if (canMoveInto(node, folderId)) {
      if (folderId !== root?._id) setExpanded((prev) => new Set(prev).add(folderId));
      onMove(node, folderId);
    }
  }

  const drag = onMove && {
    targetId: dropTargetId,
    start(e, node) {
      if (node._id === root?._id) return e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData(DRAG_TYPE, node._id);
      setDragging(node);
    },
    end() {
      setDragging(null);
      setDropTargetId(null);
    },
    over(e, node) {
      if (!dragging) return;
      const folderId = folderOf(node);
      e.stopPropagation();
      if (canMoveInto(dragging, folderId)) {
        e.preventDefault(); // allows the drop
        e.dataTransfer.dropEffect = "move";
        if (dropTargetId !== folderId) setDropTargetId(folderId);
      } else if (dropTargetId !== null) setDropTargetId(null);
    },
    drop(e, node) {
      dropOn(e, folderOf(node));
    },
  };

  function startMove(node) {
    setMenu(null);
    // Focus the row first, so closing the picker returns focus to it.
    listRef.current?.querySelector(`[data-node-id="${CSS.escape(String(node._id))}"] button`)?.focus();
    setMoving(node);
  }

  const ctx = { expanded, toggle, activeFileId, onOpenFile, openMenu, openMenuFromButton, pending, setPending, onCreate, onRename, drag };
  const menuTarget = menu?.node;
  const targetFolder = menuTarget?.type === "folder" ? menuTarget : root;
  // The "⋯" menu of a file offers only what applies to it; right-click keeps "new" (in the root) too.
  const showCreate = !menu?.fromButton || menuTarget?.type === "folder";

  return (
    <div className="flex h-full flex-col bg-panel">
      <div className="flex items-center justify-between border-b border-line px-3 py-2">
        <span className="truncate text-xs font-semibold uppercase tracking-wider text-muted" title={root?.name}>
          {root?.name || "Explorer"}
        </span>
        <div className="flex items-center gap-0.5">
          {onSearch && (
            <button onClick={onSearch} title="Search in files (Ctrl+Shift+F)" className="rounded p-1 text-muted hover:bg-panel-2 hover:text-white">
              <Search className="h-3.5 w-3.5" />
            </button>
          )}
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

      <div
        ref={listRef}
        className={`flex-1 overflow-auto py-1 transition ${dropTargetId && dropTargetId === root?._id ? "bg-accent/10 ring-1 ring-inset ring-accent/60" : ""}`}
        onContextMenu={(e) => root && openMenu(e, root)}
        onDragOver={(e) => root && drag?.over(e, root)}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) setDropTargetId(null);
        }}
        onDrop={(e) => root && dropOn(e, root._id)}
      >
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
          ref={menuRef}
          role="menu"
          style={{ left: menu.x, top: menu.y }}
          className="fixed z-50 w-44 overflow-hidden rounded-lg border border-line bg-panel-2 py-1 text-sm shadow-xl"
          onClick={(e) => e.stopPropagation()}
          onKeyDown={closeMenuWithKeys}
        >
          {showCreate && (
            <>
              <MenuItem icon={FilePlus2} label="New file" onClick={() => { setMenu(null); startCreate("file", targetFolder); }} />
              <MenuItem icon={FolderPlus} label="New folder" onClick={() => { setMenu(null); startCreate("folder", targetFolder); }} />
            </>
          )}
          {menuTarget && menuTarget._id !== root?._id && (
            <>
              {showCreate && <div className="my-1 border-t border-line" />}
              <MenuItem icon={Pencil} label="Rename" onClick={() => { setMenu(null); setPending({ mode: "rename", node: menuTarget }); }} />
              {onMove && <MenuItem icon={FolderInput} label="Move to…" onClick={() => startMove(menuTarget)} />}
              <MenuItem icon={Trash2} label="Delete" danger onClick={() => { setMenu(null); onDelete(menuTarget); }} />
            </>
          )}
        </div>
      )}

      {moving && root && (
        <MovePicker
          node={moving}
          root={root}
          canMoveInto={canMoveInto}
          onPick={(folderId) => {
            const node = moving;
            setMoving(null);
            if (folderId !== root._id) setExpanded((prev) => new Set(prev).add(folderId));
            onMove(node, folderId);
          }}
          onClose={() => setMoving(null)}
        />
      )}
    </div>
  );
}

export default memo(FileExplorer);

/** Every folder of the tree with its path, root first: [{ id, path, depth }]. */
function folderList(root) {
  const out = [{ id: root._id, path: root.name, depth: 0 }];
  const walk = (nodes, prefix, depth) => {
    for (const node of nodes ?? []) {
      if (node.type !== "folder") continue;
      const path = `${prefix}/${node.name}`;
      out.push({ id: node._id, path, depth });
      walk(node.children, path, depth + 1);
    }
  };
  walk(root.children, root.name, 1);
  return out;
}

/** "Move to…": pick the destination folder (for touch screens and the keyboard). */
function MovePicker({ node, root, canMoveInto, onPick, onClose }) {
  const ref = useRef(null);
  useDialog(ref, true, onClose);
  const folders = useMemo(() => folderList(root).filter((f) => canMoveInto(node, f.id)), [root, node, canMoveInto]);

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/50 p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby="move-picker-title"
        tabIndex={-1}
        className="flex max-h-[70vh] w-full max-w-sm flex-col rounded-xl border border-line bg-panel shadow-2xl outline-none"
      >
        <div className="border-b border-line px-4 py-3">
          <h2 id="move-picker-title" className="truncate text-sm font-semibold text-white">
            Move “{node.name}” to…
          </h2>
        </div>
        <div className="flex-1 overflow-auto py-1">
          {folders.length ? (
            folders.map((f, i) => (
              <button
                key={f.id}
                data-autofocus={i === 0 ? "" : undefined}
                onClick={() => onPick(f.id)}
                title={f.path}
                style={{ paddingLeft: 12 + f.depth * 12 }}
                className="flex w-full items-center gap-2 py-1.5 pr-3 text-left text-sm text-slate-200 outline-none transition hover:bg-panel-2 focus-visible:bg-panel-2"
              >
                <Folder className="h-4 w-4 shrink-0 text-sky-400" />
                <span className="truncate">{f.depth === 0 ? `${f.path} (top level)` : f.path.split("/").pop()}</span>
              </button>
            ))
          ) : (
            <p className="px-4 py-6 text-center text-xs text-muted">No other folder to move it to. Create a folder first.</p>
          )}
        </div>
        <div className="flex justify-end border-t border-line px-3 py-2">
          <button onClick={onClose} className="rounded-md px-3 py-1.5 text-sm text-muted hover:bg-panel-2 hover:text-white">
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}

function MenuItem({ icon: Icon, label, onClick, danger }) {
  return (
    <button
      role="menuitem"
      onClick={onClick}
      className={`flex w-full items-center gap-2 px-3 py-1.5 text-left outline-none transition hover:bg-panel focus-visible:bg-panel ${danger ? "text-red-400" : "text-slate-200"}`}
    >
      <Icon className="h-4 w-4" />
      {label}
    </button>
  );
}
