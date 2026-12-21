import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useDispatch, useSelector } from "react-redux";
import { useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, Bot, Code2, Coins, Columns2, Eye, Files, PanelBottom, PanelLeft, PanelRight, SquareTerminal } from "lucide-react";
import toast from "react-hot-toast";

import FileExplorer from "../components/FileExplorer.jsx";
import SearchPanel from "../components/SearchPanel.jsx";
import QuickOpen from "../components/QuickOpen.jsx";
import ResizeHandle from "../components/ResizeHandle.jsx";
import EditorTabs from "../components/EditorTabs.jsx";
import CodeEditor from "../components/CodeEditor.jsx";
import ConflictBanner from "../components/ConflictBanner.jsx";
import Preview from "../components/Preview.jsx";
import AIChat from "../components/AIChat.jsx";
import BottomPanel from "../components/BottomPanel.jsx";
import FullScreenLoader from "../components/FullScreenLoader.jsx";
import { getProject } from "../features/project.js";
import { createFile, createFolder, createRootFolder, deleteFile, getFile, getTree, moveFile, updateFile } from "../features/file.js";
import { errorMessage } from "../utils/axios.js";
import { setCurrentProject } from "../redux/projectSlice.js";
import { useMediaQuery } from "../hooks/useMediaQuery.js";

/** The node with this id anywhere in the tree, or null. */
function findNode(nodes = [], id) {
  for (const node of nodes) {
    if (node._id === id) return node;
    const hit = findNode(node.children, id);
    if (hit) return hit;
  }
  return null;
}

function collectIds(node, out = new Set()) {
  out.add(node._id);
  node.children?.forEach((child) => collectIds(child, out));
  return out;
}

// Save a dirty tab this long after the last keystroke.
const AUTOSAVE_MS = 1000;

// Rebuild the preview this long after typing stops (unless it updates only on save).
const PREVIEW_DEBOUNCE_MS = 500;
const PREVIEW_ON_SAVE_KEY = "codenexus:previewOnSave";
const EMPTY_PREVIEW = { tree: [], overrides: {} };

const FORMAT_ON_SAVE_KEY = "codenexus:formatOnSave";
// Languages Monaco can format on its own (its css/html/json/typescript workers).
const FORMATTABLE = new Set(["html", "css", "scss", "less", "json", "javascript", "typescript"]);
const FORMAT_TIMEOUT_MS = 2000;

// Desktop panel sizes in px, saved per project. Limits keep the editor usable.
const LAYOUT_KEY = (projectId) => `codenexus:layout:${projectId}`;
const DEFAULT_LAYOUT = { explorer: 240, chat: 360, terminal: 256 };
const layoutLimits = () => ({
  explorer: [160, Math.max(200, Math.min(480, Math.round(window.innerWidth * 0.4)))],
  chat: [280, Math.max(320, Math.min(720, Math.round(window.innerWidth * 0.5)))],
  terminal: [120, Math.max(160, window.innerHeight - 240)],
});

function readLayout(projectId) {
  try {
    const saved = JSON.parse(localStorage.getItem(LAYOUT_KEY(projectId)) ?? "{}");
    const out = { ...DEFAULT_LAYOUT };
    for (const key of Object.keys(DEFAULT_LAYOUT)) if (Number.isFinite(saved?.[key])) out[key] = saved[key];
    return out;
  } catch {
    return { ...DEFAULT_LAYOUT };
  }
}

function readFlag(key, fallback) {
  try {
    const value = localStorage.getItem(key);
    return value === null ? fallback : value === "1";
  } catch {
    return fallback;
  }
}
function writeFlag(key, value) {
  try {
    localStorage.setItem(key, value ? "1" : "0");
  } catch {
    // Storage is full or blocked: the setting lasts for this visit only.
  }
}

// rev changes whenever a tab's text is replaced from the server, so its Monaco model gets refreshed.
let lastRev = 0;
const nextRev = () => ++lastRev;

const isDirty = (tab) => tab.content !== tab.savedContent;

/** Unsaved editor text by file id, which the preview shows in place of the saved content. */
function overridesOf(tabs) {
  const out = {};
  for (const t of tabs) if (isDirty(t) && !t.deleted) out[t.id] = t.content;
  return out;
}
const isNewer = (a, b) => Boolean(a && b) && Date.parse(a) > Date.parse(b);

/**
 * tab: { id, name, language, parentId, content, savedContent, updatedAt, saving, rev,
 *        conflict: null | { content, updatedAt } (the server's version), deleted: boolean }
 */
function toTab(file) {
  return {
    id: file._id,
    name: file.name,
    language: file.language,
    parentId: file.parentId ?? null,
    content: file.content ?? "",
    savedContent: file.content ?? "",
    updatedAt: file.updatedAt ?? null,
    saving: false,
    conflict: null,
    deleted: false,
    rev: nextRev(),
  };
}

/** Tabs whose file is gone: clean ones close, dirty ones stay open with the "deleted" banner. */
function markDeleted(tabs, isGone) {
  return tabs.flatMap((t) => {
    if (t.deleted || !isGone(t.id)) return [t];
    return isDirty(t) ? [{ ...t, deleted: true, conflict: null, saving: false }] : [];
  });
}

/** What the tab bar and the banner show: cheap to compare, and free of the text, which changes per keystroke. */
const summaryOf = (t) => ({ id: t.id, name: t.name, dirty: isDirty(t), saving: t.saving, conflict: Boolean(t.conflict), deleted: t.deleted });
const sameSummary = (a, b) =>
  a.name === b.name && a.dirty === b.dirty && a.saving === b.saving && a.conflict === b.conflict && a.deleted === b.deleted;

/** Tab summaries that keep their identity (each one, and the array) while nothing in them changed. */
function useTabSummaries(tabs) {
  const previous = useRef([]);
  return useMemo(() => {
    const before = previous.current;
    const byId = new Map(before.map((s) => [s.id, s]));
    let unchanged = before.length === tabs.length;
    const next = tabs.map((t, i) => {
      const fresh = summaryOf(t);
      const old = byId.get(t.id);
      const summary = old && sameSummary(old, fresh) ? old : fresh;
      if (before[i] !== summary) unchanged = false;
      return summary;
    });
    if (unchanged) return before;
    previous.current = next;
    return next;
  }, [tabs]);
}

/** Fold a fresh server copy of a file into its tab, without ever overwriting unsaved edits. */
function mergeServerFile(tab, file) {
  if (tab.deleted) return tab;
  const server = { content: file.content ?? "", updatedAt: file.updatedAt ?? null };
  const meta = { name: file.name ?? tab.name, language: file.language ?? tab.language, parentId: file.parentId ?? tab.parentId };
  // Nothing new since we loaded or saved it, or since the conflict already shown.
  if (server.updatedAt && (server.updatedAt === tab.updatedAt || server.updatedAt === tab.conflict?.updatedAt)) return { ...tab, ...meta };
  if (!isDirty(tab)) {
    if (server.content === tab.content) return { ...tab, ...meta, updatedAt: server.updatedAt, conflict: null };
    return { ...toTab(file), saving: tab.saving };
  }
  // Same text as what the edits started from (only the timestamp moved): the edits still apply.
  if (server.content === tab.savedContent) return { ...tab, ...meta, updatedAt: server.updatedAt, conflict: null };
  // Someone else made exactly the same change.
  if (server.content === tab.content) return { ...tab, ...meta, savedContent: server.content, updatedAt: server.updatedAt, conflict: null };
  return { ...tab, ...meta, conflict: server };
}

/** The tree with one file's content replaced, so the preview shows a save without refetching the tree. */
function patchTreeContent(nodes, id, content) {
  return nodes.map((n) => {
    if (n._id === id) return { ...n, content };
    return n.children?.length ? { ...n, children: patchTreeContent(n.children, id, content) } : n;
  });
}

const ToggleButton = memo(function ToggleButton({ active, onClick, title, icon: Icon }) {
  return (
    <button
      onClick={onClick}
      title={title}
      className={`rounded-lg p-1.5 transition ${active ? "bg-panel-2 text-white" : "text-muted hover:bg-panel-2 hover:text-white"}`}
    >
      <Icon className="h-4 w-4" />
    </button>
  );
});

const VIEW_MODES = [
  { key: "code", label: "Code", icon: Code2 },
  { key: "split", label: "Split", icon: Columns2 },
  { key: "preview", label: "Preview", icon: Eye },
];

const MOBILE_TABS = [
  { key: "files", label: "Files", icon: Files },
  { key: "code", label: "Code", icon: Code2 },
  { key: "preview", label: "Preview", icon: Eye },
  { key: "ai", label: "AI", icon: Bot },
  { key: "terminal", label: "Terminal", icon: SquareTerminal },
];

/** The IDE's top bar. Memoized with stable props, so typing in the editor doesn't re-render it. */
const TopBar = memo(function TopBar({ name, viewMode, onViewMode, showExplorer, showTerminal, showChat, onToggle, credits, onLeave }) {
  return (
    <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line bg-panel px-2 sm:px-3">
      <button onClick={() => onLeave("/dashboard")} title="Back to dashboard" className="rounded-lg p-1.5 text-muted hover:bg-panel-2 hover:text-white">
        <ArrowLeft className="h-4 w-4" />
      </button>
      <div className="min-w-0 flex-1 truncate font-medium">{name}</div>

      <div className="hidden items-center rounded-lg border border-line p-0.5 md:flex">
        {VIEW_MODES.map(({ key, label, icon: Icon }) => (
          <button
            key={key}
            onClick={() => onViewMode(key)}
            className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs transition ${
              viewMode === key ? "bg-panel-2 text-white" : "text-muted hover:text-white"
            }`}
          >
            <Icon className="h-3.5 w-3.5" />
            {label}
          </button>
        ))}
      </div>

      <div className="hidden items-center gap-0.5 md:flex">
        <ToggleButton active={showExplorer} onClick={() => onToggle("explorer")} title="Toggle explorer" icon={PanelLeft} />
        <ToggleButton active={showTerminal} onClick={() => onToggle("terminal")} title="Toggle terminal" icon={PanelBottom} />
        <ToggleButton active={showChat} onClick={() => onToggle("chat")} title="Toggle AI chat" icon={PanelRight} />
      </div>

      <button
        onClick={() => onLeave("/plan")}
        title="AI credits"
        className="flex items-center gap-1.5 rounded-lg border border-line px-2.5 py-1 text-xs text-slate-300 hover:border-amber-400/50"
      >
        <Coins className="h-3.5 w-3.5 text-amber-400" />
        {credits}
      </button>
    </header>
  );
});

const MobileNav = memo(function MobileNav({ active, onSelect }) {
  return (
    <nav className="grid shrink-0 grid-cols-5 border-t border-line bg-panel">
      {MOBILE_TABS.map(({ key, label, icon: Icon }) => (
        <button
          key={key}
          onClick={() => onSelect(key)}
          className={`flex flex-col items-center gap-0.5 py-2 text-[11px] ${active === key ? "text-accent" : "text-muted"}`}
        >
          <Icon className="h-4 w-4" />
          {label}
        </button>
      ))}
    </nav>
  );
});

export default function ProjectPage() {
  const { id: projectId } = useParams();
  const navigate = useNavigate();
  const dispatch = useDispatch();
  const project = useSelector((state) => state.project.currentProject);
  const credits = useSelector((state) => state.user.userData?.credits ?? 0);

  const [loading, setLoading] = useState(true);
  const [tree, setTree] = useState([]);
  const [tabs, setTabs] = useState([]);
  const [activeId, setActiveId] = useState(null);
  const [viewMode, setViewMode] = useState("code");
  // Panels start open.
  const [showExplorer, setShowExplorer] = useState(true);
  const [showChat, setShowChat] = useState(true);
  const [showTerminal, setShowTerminal] = useState(true);
  const [mobileTab, setMobileTab] = useState("ai");
  const isDesktop = useMediaQuery("(min-width: 768px)");

  const [compareId, setCompareId] = useState(null);

  // Opening a file asks the editor to focus it, and search results also select a range: { id, line?, column?, length?, key }.
  const [reveal, setReveal] = useState(null);
  const isDesktopRef = useRef(isDesktop);
  isDesktopRef.current = isDesktop;

  const [formatOnSave, setFormatOnSave] = useState(() => readFlag(FORMAT_ON_SAVE_KEY, true));
  const formatOnSaveRef = useRef(formatOnSave);
  const toggleFormatOnSave = useCallback(() => {
    const next = !formatOnSaveRef.current;
    formatOnSaveRef.current = next;
    writeFlag(FORMAT_ON_SAVE_KEY, next);
    setFormatOnSave(next);
  }, []);

  // Explorer or search in the left panel; quick open (Ctrl+P) on top.
  const [sideView, setSideView] = useState("files");
  const [searchFocus, setSearchFocus] = useState(0);
  const [quickOpen, setQuickOpen] = useState(false);
  // Folders to open in the explorer, for files the AI just created: { ids, key }.
  const [explorerReveal, setExplorerReveal] = useState(null);

  const [layout, setLayout] = useState(() => readLayout(projectId));
  const layoutRef = useRef(layout);
  useEffect(() => {
    layoutRef.current = readLayout(projectId);
    setLayout(layoutRef.current);
  }, [projectId]);
  const resizePanel = useMemo(() => {
    const make = (key) => (size) => {
      if (layoutRef.current[key] === size) return;
      layoutRef.current = { ...layoutRef.current, [key]: size };
      setLayout(layoutRef.current);
    };
    return { explorer: make("explorer"), chat: make("chat"), terminal: make("terminal") };
  }, []);
  const saveLayout = useCallback(() => {
    try {
      localStorage.setItem(LAYOUT_KEY(projectId), JSON.stringify(layoutRef.current));
    } catch {
      // Storage full or blocked: the sizes last for this visit.
    }
  }, [projectId]);
  const togglePanel = useCallback((panel) => {
    if (panel === "explorer") setShowExplorer((v) => !v);
    else if (panel === "terminal") setShowTerminal((v) => !v);
    else if (panel === "chat") setShowChat((v) => !v);
  }, []);

  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;
  const treeRef = useRef(tree); // set by applyTree, together with the state
  // The load effect below must re-run only for a new project: its cleanup saves and frees models.
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;

  // Every tab change goes through here: the ref is updated at once (callbacks read it before the next
  // render, e.g. Ctrl+S right after typing), then React state. Updaters must stay pure.
  const applyTabs = useCallback((updater) => {
    tabsRef.current = updater(tabsRef.current);
    setTabs(updater);
  }, []);
  const patchTab = useCallback(
    (id, patch) => applyTabs((prev) => prev.map((t) => (t.id === id ? { ...t, ...patch } : t))),
    [applyTabs]
  );

  // Monaco models, keyed by tab id. CodeEditor hands over the monaco instance when the editor mounts.
  const monacoRef = useRef(null);
  const editorRef = useRef(null); // the main code editor (one instance, models switch under it)
  const handleMonaco = useCallback((monaco, editor) => {
    monacoRef.current = monaco;
    if (editor) editorRef.current = editor;
  }, []);
  const modelRevs = useRef(new Map()); // tab id -> the rev its model was last checked at
  const modelFor = useCallback((id) => {
    const monaco = monacoRef.current;
    return monaco ? monaco.editor.getModel(monaco.Uri.parse(id)) : null;
  }, []);

  // Autosave timers and in-flight saves, per tab id. saveTabRef lets timers call the latest saveTab.
  const autosaveTimers = useRef(new Map());
  const savesInFlight = useRef(new Map());
  const saveTabRef = useRef(null);
  const clearAutosave = useCallback((id) => {
    clearTimeout(autosaveTimers.current.get(id));
    autosaveTimers.current.delete(id);
  }, []);
  const scheduleAutosave = useCallback(
    (id) => {
      clearAutosave(id);
      autosaveTimers.current.set(
        id,
        setTimeout(() => {
          autosaveTimers.current.delete(id);
          saveTabRef.current?.(id);
        }, AUTOSAVE_MS)
      );
    },
    [clearAutosave]
  );

  // Bumped after every file change, so the terminal re-syncs its copy of the project.
  // Re-syncs the terminal's copy of the project: key changes on every change; ids lists what a save
  // changed (only those are synced), undefined means the whole project.
  const [terminalSync, setTerminalSync] = useState({ key: 0, ids: undefined });

  // Preview input: a snapshot of the tree and the unsaved text, taken 500 ms after the last change, or
  // only on save (Ctrl+S, the Save button) and when files change outside the editor when previewOnSave is on.
  const [previewOnSave, setPreviewOnSave] = useState(() => readFlag(PREVIEW_ON_SAVE_KEY, false));
  const previewOnSaveRef = useRef(previewOnSave);
  const [previewInput, setPreviewInput] = useState(EMPTY_PREVIEW);
  const previewTimer = useRef(0);
  const refreshPreview = useCallback(() => {
    clearTimeout(previewTimer.current);
    previewTimer.current = 0;
    setPreviewInput({ tree: treeRef.current, overrides: overridesOf(tabsRef.current) });
  }, []);
  const togglePreviewOnSave = useCallback(() => {
    const next = !previewOnSaveRef.current;
    previewOnSaveRef.current = next;
    writeFlag(PREVIEW_ON_SAVE_KEY, next);
    setPreviewOnSave(next);
    refreshPreview();
  }, [refreshPreview]);
  useEffect(() => () => clearTimeout(previewTimer.current), []);

  // Every tree change goes through here, so treeRef is current at once (a preview snapshot may follow).
  const applyTree = useCallback((updater) => {
    treeRef.current = typeof updater === "function" ? updater(treeRef.current) : updater;
    setTree(treeRef.current);
  }, []);

  const reloadTree = useCallback(async () => {
    const next = await getTree(projectId);
    applyTree(next);
    setTerminalSync((s) => ({ key: s.key + 1, ids: undefined }));
    // Files changed outside the editor (the AI, create, rename, delete): show it in either preview mode.
    if (previewOnSaveRef.current) refreshPreview();
    return next;
  }, [projectId, applyTree, refreshPreview]);

  // Load the project and its tree; create the root folder if it's missing.
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    applyTabs(() => []);
    setActiveId(null);
    (async () => {
      try {
        const p = await getProject(projectId);
        if (cancelled) return;
        dispatch(setCurrentProject(p));
        let t = await getTree(projectId);
        if (!t.length) {
          await createRootFolder({ projectId, name: p.name });
          t = await getTree(projectId);
        }
        if (!cancelled) {
          applyTree(t);
          refreshPreview();
        }
      } catch (err) {
        if (cancelled) return;
        toast.error(err.response?.status === 404 ? "Project not found" : errorMessage(err, "Could not open the project"));
        navigateRef.current("/dashboard", { replace: true });
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
      // Leaving the project (Back button included): send whatever still waits for autosave,
      // then free this project's Monaco models.
      for (const id of autosaveTimers.current.keys()) clearAutosave(id);
      for (const t of tabsRef.current) if (isDirty(t) && !t.conflict && !t.deleted) saveTabRef.current?.(t.id);
      for (const id of modelRevs.current.keys()) modelFor(id)?.dispose();
      modelRevs.current.clear();
      dispatch(setCurrentProject(null));
    };
  }, [projectId, dispatch, applyTabs, applyTree, refreshPreview, clearAutosave, modelFor]);

  // Keep Monaco models in step with the tabs: dispose the models of closed tabs, and give a model
  // fresh text when its tab was (re)loaded from the server. This runs after CodeEditor has switched
  // its path, so a model is never disposed while the editor still shows it.
  useEffect(() => {
    const revs = modelRevs.current;
    const open = new Set(tabs.map((t) => t.id));
    for (const id of [...revs.keys()]) {
      if (open.has(id)) continue;
      modelFor(id)?.dispose();
      revs.delete(id);
    }
    for (const t of tabs) {
      if (revs.get(t.id) === t.rev) continue;
      revs.set(t.id, t.rev);
      const model = modelFor(t.id);
      if (model && model.getValue() !== t.content) model.setValue(t.content);
    }
  }, [tabs, modelFor]);

  // Switching tabs saves the one you're leaving.
  const selectTab = useCallback((id) => {
    const previous = activeIdRef.current;
    if (previous && previous !== id) saveTabRef.current?.(previous);
    setActiveId(id);
  }, []);

  // Show a tab in the editor and focus it (not on phones, where that would pop up the keyboard).
  // at: { line, column, length } selects that text, for search results.
  const focusTab = useCallback(
    (id, at) => {
      selectTab(id);
      setReveal({ id, ...at, focus: isDesktopRef.current, key: Date.now() + Math.random() });
    },
    [selectTab]
  );

  const openFile = useCallback(
    async (node, at) => {
      setMobileTab("code");
      if (tabsRef.current.some((t) => t.id === node._id)) return focusTab(node._id, at);
      try {
        const file = await getFile(node._id);
        applyTabs((prev) => (prev.some((t) => t.id === file._id) ? prev : [...prev, toTab(file)]));
        focusTab(file._id, at);
      } catch (err) {
        toast.error(errorMessage(err, "Could not open the file"));
      }
    },
    [applyTabs, focusTab]
  );

  const removeTab = useCallback(
    (id) => {
      const current = tabsRef.current;
      const index = current.findIndex((t) => t.id === id);
      if (index < 0) return;
      clearAutosave(id);
      const next = current.filter((t) => t.id !== id);
      applyTabs(() => next);
      if (activeIdRef.current === id) setActiveId(next[Math.min(index, next.length - 1)]?.id ?? null);
    },
    [applyTabs, clearAutosave]
  );

  const closeTab = useCallback(
    (id) => {
      const tab = tabsRef.current.find((t) => t.id === id);
      if (!tab) return;
      if (isDirty(tab) && !window.confirm(`Discard unsaved changes to ${tab.name}?`)) return;
      removeTab(id);
    },
    [removeTab]
  );

  // If the active tab disappears (deleted by the AI or from the explorer), fall back to another one.
  useEffect(() => {
    if (activeId && !tabs.some((t) => t.id === activeId)) setActiveId(tabs[0]?.id ?? null);
  }, [tabs, activeId]);

  const changeTab = useCallback(
    (id, content) => {
      // applyTabs updates the ref now, not on the next render: Ctrl+S right after typing must save the new text.
      applyTabs((prev) => prev.map((t) => (t.id === id && t.content !== content ? { ...t, content } : t)));
      const tab = tabsRef.current.find((t) => t.id === id);
      if (tab && isDirty(tab) && !tab.conflict && !tab.deleted) scheduleAutosave(id);
      else clearAutosave(id);
    },
    [applyTabs, scheduleAutosave, clearAutosave]
  );

  /**
   * Save a tab. Sends baseUpdatedAt so the server refuses (409 FILE_CHANGED) to overwrite a newer version.
   * force: "Keep mine" for a conflict tab, based on the version in the conflict.
   * Resolves true when the tab ends up saved. Concurrent calls for one tab share one request.
   */
  const saveTab = useCallback(
    (id, { force = false, retried = false } = {}) => {
      const inFlight = savesInFlight.current.get(id);
      if (inFlight) return force ? inFlight.then(() => saveTabRef.current(id, { force })) : inFlight;

      const tab = tabsRef.current.find((t) => t.id === id);
      if (!tab || tab.deleted) return Promise.resolve(false);
      if (!force && (tab.conflict || !isDirty(tab))) return Promise.resolve(!tab.conflict);

      const content = tab.content;
      const baseUpdatedAt = (force ? tab.conflict?.updatedAt : null) ?? tab.updatedAt ?? undefined;
      clearAutosave(id);
      patchTab(id, { saving: true });

      let retry = false;
      const request = (async () => {
        try {
          const updated = await updateFile(id, { content, baseUpdatedAt });
          const savedAt = updated?.updatedAt ?? null;
          applyTabs((prev) =>
            prev.map((t) =>
              t.id === id
                ? {
                    ...t,
                    savedContent: content,
                    updatedAt: savedAt ?? t.updatedAt,
                    saving: false,
                    // A conflict newer than this save (the AI wrote after it) still needs the user.
                    conflict: t.conflict && isNewer(t.conflict.updatedAt, savedAt) ? t.conflict : null,
                  }
                : t
            )
          );
          applyTree((prev) => patchTreeContent(prev, id, content));
          setTerminalSync((s) => ({ key: s.key + 1, ids: [id] }));
          // The user kept typing during the request: save the rest after the next pause.
          const after = tabsRef.current.find((t) => t.id === id);
          if (after && isDirty(after) && !after.conflict) scheduleAutosave(id);
          return true;
        } catch (err) {
          const status = err.response?.status;
          const data = err.response?.data;
          if (status === 409 && data?.code === "FILE_CHANGED") {
            const current = { content: data.current?.content ?? "", updatedAt: data.current?.updatedAt ?? null };
            const latest = tabsRef.current.find((t) => t.id === id);
            if (latest && current.content === content) {
              // The server already has exactly this text.
              patchTab(id, { saving: false, savedContent: content, updatedAt: current.updatedAt, conflict: null });
            } else if (latest && current.content === latest.savedContent && !retried) {
              // Only the timestamp moved (e.g. a rename): the edits still apply, so save again on the new base.
              patchTab(id, { saving: false, updatedAt: current.updatedAt, conflict: null });
              retry = true;
            } else {
              patchTab(id, { saving: false, conflict: current });
              toast.error(`"${tab.name}" was changed elsewhere. Choose which version to keep.`, { id: `conflict-${id}` });
            }
          } else if (status === 404) {
            // Deleted on the server: keep the text and offer "Save as new file".
            patchTab(id, { saving: false, deleted: true, conflict: null });
          } else {
            patchTab(id, { saving: false });
            // A 401 already shows "session expired". Autosave doesn't retry on its own, so this can't spam.
            if (status !== 401) toast.error(errorMessage(err, "Could not save the file"), { id: `save-${id}` });
          }
          return false;
        } finally {
          savesInFlight.current.delete(id);
        }
      })();
      savesInFlight.current.set(id, request);
      return request.then((ok) => (retry ? saveTabRef.current(id, { retried: true }) : ok));
    },
    [applyTabs, applyTree, patchTab, clearAutosave, scheduleAutosave]
  );
  saveTabRef.current = saveTab;

  // Format the file with Monaco's formatter, if it is the one in the editor and its language has one.
  // Never blocks the save: no formatter, an error or a slow worker just means saving as is.
  const formatDocument = useCallback(async (id) => {
    const editor = editorRef.current;
    const monaco = monacoRef.current;
    const model = editor?.getModel();
    if (!monaco || !model || model.uri.toString() !== monaco.Uri.parse(id).toString()) return;
    if (!FORMATTABLE.has(model.getLanguageId())) return;
    const action = editor.getAction("editor.action.formatDocument");
    if (!action) return;
    try {
      await Promise.race([action.run(), new Promise((resolve) => setTimeout(resolve, FORMAT_TIMEOUT_MS))]);
    } catch {
      // Save unformatted.
    }
  }, []);

  // Ctrl+S and the Save button: format (if on), then save. Explain why a tab that needs a decision
  // doesn't save. Autosave never formats, so the text doesn't jump while you type.
  const manualSave = useCallback(
    async (id) => {
      const tab = tabsRef.current.find((t) => t.id === id);
      const blocked = tab?.deleted || tab?.conflict;
      if (tab && !blocked && formatOnSaveRef.current) await formatDocument(id);
      // An explicit save always updates the preview, which is all that "update on save" waits for.
      if (previewOnSaveRef.current) refreshPreview();
      if (tab?.deleted) return toast("This file was deleted. Use \"Save as new file\" to keep your changes.", { id: "save-hint" });
      if (tab?.conflict) return toast("This file changed elsewhere. Choose \"Reload theirs\" or \"Keep mine\".", { id: "save-hint" });
      saveTab(id);
    },
    [saveTab, refreshPreview, formatDocument]
  );

  // Ctrl/Cmd+P: quick open. Ctrl/Cmd+Shift+F: search in files. Capture phase, so they work in Monaco
  // too and the browser's print dialog never opens.
  const openSearch = useCallback(() => {
    setSideView("search");
    setShowExplorer(true);
    setMobileTab("files");
    setSearchFocus((k) => k + 1);
  }, []);
  const closeSearch = useCallback(() => setSideView("files"), []);
  const closeQuickOpen = useCallback(() => setQuickOpen(false), []);
  useEffect(() => {
    function onKeyDown(e) {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const key = e.key.toLowerCase();
      if (key === "p" && !e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        setQuickOpen(true);
      } else if (key === "f" && e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        openSearch();
      }
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [openSearch]);

  // Closing or reloading the browser tab with unsaved edits asks first. Reads the ref, which
  // changeTab updates synchronously, so even the keystroke just before closing counts.
  useEffect(() => {
    function onBeforeUnload(e) {
      if (!tabsRef.current.some(isDirty)) return;
      e.preventDefault();
      e.returnValue = "";
    }
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, []);

  // In-app navigation away from the IDE: save what can be saved, and ask only if something is still unsaved.
  // (The browser's Back button can't be intercepted with <BrowserRouter>; leaving still sends pending saves.)
  const leaving = useRef(false);
  const leave = useCallback(
    async (path) => {
      if (leaving.current) return;
      leaving.current = true;
      try {
        const saves = Promise.all(
          tabsRef.current.filter((t) => isDirty(t) && !t.conflict && !t.deleted).map((t) => saveTabRef.current(t.id))
        );
        // Don't let a hung request freeze the button: after 3 s, fall through to the prompt.
        await Promise.race([saves, new Promise((resolve) => setTimeout(resolve, 3000))]);
        if (tabsRef.current.some(isDirty) && !window.confirm("You have unsaved changes. Leave anyway?")) return;
        navigate(path);
      } finally {
        leaving.current = false;
      }
    },
    [navigate]
  );

  const handleCreate = useCallback(async (type, parentId, name) => {
    try {
      const created =
        type === "folder" ? await createFolder({ projectId, parentId, name }) : await createFile({ projectId, parentId, name });
      await reloadTree();
      if (type !== "folder") openFile(created);
      return true;
    } catch (err) {
      toast.error(errorMessage(err, `Could not create the ${type}`));
      return false;
    }
  }, [projectId, reloadTree, openFile]);

  const handleRename = useCallback(async (node, name) => {
    try {
      const updated = await updateFile(node._id, { name });
      await reloadTree();
      // A rename moves updatedAt too; keep it, or the tab's next save would look stale (409).
      applyTabs((prev) =>
        prev.map((t) =>
          t.id === node._id ? { ...t, name: updated.name, language: updated.language, updatedAt: updated.updatedAt ?? t.updatedAt } : t
        )
      );
      return true;
    } catch (err) {
      toast.error(errorMessage(err, "Could not rename"));
      return false;
    }
  }, [reloadTree, applyTabs]);

  const handleDelete = useCallback(async (node) => {
    const what = node.type === "folder" ? `the folder "${node.name}" and everything in it` : `"${node.name}"`;
    if (!window.confirm(`Delete ${what}?`)) return;
    try {
      await deleteFile(node._id);
      const removed = collectIds(node);
      applyTabs((prev) => markDeleted(prev, (id) => removed.has(id)));
      await reloadTree();
      toast.success("Deleted");
    } catch (err) {
      toast.error(errorMessage(err, "Could not delete"));
    }
  }, [applyTabs, reloadTree]);
  const handleMove = useCallback(async (node, parentId) => {
    try {
      await moveFile(node._id, parentId);
      await reloadTree(); // also re-syncs the terminal and refreshes the preview
    } catch (err) {
      toast.error(errorMessage(err, `Could not move "${node.name}"`));
      reloadTree().catch(() => {});
    }
  }, [reloadTree]);
  const refreshTree = useCallback(() => reloadTree().catch(() => toast.error("Could not refresh")), [reloadTree]);

  // The AI or the terminal changed files: refresh the tree (debounced), reload untouched open tabs, flag edited ones
  // as conflicts, and handle deleted ones. ids === null means "unknown": re-check every open tab.
  const aiTimer = useRef(null);
  const aiChanged = useRef(new Set());
  const aiCheckAll = useRef(false);
  const handleAiFilesChanged = useCallback(
    (ids) => {
      if (ids == null) aiCheckAll.current = true;
      else ids.forEach((id) => aiChanged.current.add(id));
      clearTimeout(aiTimer.current);
      aiTimer.current = setTimeout(async () => {
        const changed = aiChanged.current;
        const checkAll = aiCheckAll.current;
        aiChanged.current = new Set();
        aiCheckAll.current = false;
        try {
          // Only tabs open before the tree request can be judged by it.
          const before = new Set(tabsRef.current.map((t) => t.id));
          const known = new Set();
          treeRef.current.forEach((n) => collectIds(n, known));
          const next = await reloadTree();
          const live = new Set();
          next.forEach((n) => collectIds(n, live));
          // New in the tree (the AI created them): open their folders in the explorer.
          const created = [...live].filter((id) => !known.has(id));
          if (created.length) setExplorerReveal({ ids: created, key: Date.now() });
          applyTabs((prev) => markDeleted(prev, (id) => before.has(id) && !live.has(id)));

          const targets = tabsRef.current.filter((t) => !t.deleted && live.has(t.id) && (checkAll || changed.has(t.id)));
          await Promise.all(
            targets.map(async ({ id }) => {
              const file = await getFile(id).catch(() => null);
              if (!file) return;
              // Decide inside the updater: a keystroke may have landed while getFile was in flight.
              applyTabs((prev) => prev.map((t) => (t.id === id ? mergeServerFile(t, file) : t)));
            })
          );
        } catch {
          // The next event will retry.
        }
      }, 250);
    },
    [reloadTree, applyTabs]
  );
  useEffect(() => () => clearTimeout(aiTimer.current), []);

  // Conflict banner: take the server's version.
  const reloadTheirs = useCallback((id) => {
    clearAutosave(id);
    setCompareId(null);
    applyTabs((prev) =>
      prev.map((t) =>
        t.id === id && t.conflict
          ? { ...t, content: t.conflict.content, savedContent: t.conflict.content, updatedAt: t.conflict.updatedAt, conflict: null, rev: nextRev() }
          : t
      )
    );
  }, [applyTabs, clearAutosave]);

  // Conflict banner: overwrite the server's version with this tab.
  const keepMine = useCallback((id) => {
    setCompareId(null);
    saveTab(id, { force: true });
  }, [saveTab]);

  // Deleted banner: create the file again (same name, same folder if it still exists, else the root).
  const saveAsNewFile = useCallback(async (id) => {
    const tab = tabsRef.current.find((t) => t.id === id);
    if (!tab?.deleted || tab.saving) return;
    const folders = new Set();
    const walk = (nodes) =>
      nodes.forEach((n) => {
        if (n.type === "folder") folders.add(String(n._id));
        if (n.children) walk(n.children);
      });
    walk(treeRef.current);
    const root = treeRef.current[0]?._id ?? null;
    const parentId = tab.parentId && folders.has(String(tab.parentId)) ? tab.parentId : root;
    const content = tab.content;
    patchTab(id, { saving: true });
    try {
      const created = await createFile({ projectId, parentId, name: tab.name, content, language: tab.language });
      applyTabs((prev) =>
        prev.map((t) =>
          t.id === id
            ? {
                ...t,
                id: created._id,
                name: created.name ?? t.name,
                language: created.language ?? t.language,
                parentId: created.parentId ?? parentId,
                savedContent: content,
                updatedAt: created.updatedAt ?? null,
                saving: false,
                deleted: false,
                conflict: null,
                rev: nextRev(),
              }
            : t
        )
      );
      if (activeIdRef.current === id) setActiveId(created._id);
      const after = tabsRef.current.find((t) => t.id === created._id);
      if (after && isDirty(after)) scheduleAutosave(created._id);
      toast.success(`Saved ${created.name ?? tab.name}`);
      await reloadTree().catch(() => {});
    } catch (err) {
      patchTab(id, { saving: false });
      toast.error(errorMessage(err, "Could not save the file"));
    }
  }, [projectId, applyTabs, patchTab, scheduleAutosave, reloadTree]);

  // The banner acts on the active tab; these read it when clicked, so they never change.
  const bannerActions = useMemo(
    () => ({
      onReload: () => reloadTheirs(activeIdRef.current),
      onKeepMine: () => keepMine(activeIdRef.current),
      onCompare: () => setCompareId((c) => (c === activeIdRef.current ? null : activeIdRef.current)),
      onSaveAsNew: () => saveAsNewFile(activeIdRef.current),
      onDiscard: () => removeTab(activeIdRef.current),
    }),
    [reloadTheirs, keepMine, saveAsNewFile, removeTab]
  );

  // Live preview: rebuild 500 ms after the last change to the text or the files.
  useEffect(() => {
    if (previewOnSaveRef.current) return;
    clearTimeout(previewTimer.current);
    previewTimer.current = setTimeout(refreshPreview, PREVIEW_DEBOUNCE_MS);
  }, [tree, tabs, refreshPreview]);

  // For the chat: open a file by id (its badges and changes card), and name a file for its status line.
  const openFileById = useCallback((id) => openFile({ _id: id }), [openFile]);
  const fileNameOf = useCallback((id) => findNode(treeRef.current, id)?.name, []);

  // Children get only what they display, so a keystroke (which changes tabs) re-renders none of them,
  // unless it flips a tab's dirty flag. The editor reads the text from tabsRef, and Monaco keeps it.
  const tabSummaries = useTabSummaries(tabs);
  const activeSummary = tabSummaries.find((t) => t.id === activeId);
  const activeTab = tabs.find((t) => t.id === activeId);
  const editorTab = useMemo(
    () => (activeTab ? { id: activeTab.id, language: activeTab.language, conflict: activeTab.conflict } : undefined),
    [activeTab?.id, activeTab?.language, activeTab?.conflict]
  );
  const getTabContent = useCallback((id) => tabsRef.current.find((t) => t.id === id)?.content ?? "", []);
  // Search in files sees unsaved text too.
  const getSearchText = useCallback((id, saved) => tabsRef.current.find((t) => t.id === id && !t.deleted)?.content ?? saved, []);
  const openSearchResult = useCallback((id, at) => openFile({ _id: id }, at), [openFile]);
  const quickOpenFile = useCallback((id) => openFile({ _id: id }), [openFile]);

  if (loading || !project) return <FullScreenLoader label="Opening project…" />;

  // Files and search share the left panel; both stay mounted (search keeps its query and results).
  const explorer = (
    <>
      <div className={sideView === "files" ? "h-full" : "hidden"}>
        <FileExplorer
          tree={tree}
          activeFileId={activeId}
          reveal={explorerReveal}
          onOpenFile={openFile}
          onCreate={handleCreate}
          onRename={handleRename}
          onDelete={handleDelete}
          onMove={handleMove}
          onRefresh={refreshTree}
          onSearch={openSearch}
        />
      </div>
      <div className={sideView === "search" ? "h-full" : "hidden"}>
        <SearchPanel tree={tree} getText={getSearchText} onOpenAt={openSearchResult} onClose={closeSearch} focusKey={searchFocus} />
      </div>
    </>
  );
  const editor = (
    <>
      {tabs.length > 0 && (
        <EditorTabs
          tabs={tabSummaries}
          activeId={activeId}
          onSelect={focusTab}
          onClose={closeTab}
          onSave={manualSave}
          formatOnSave={formatOnSave}
          onToggleFormat={toggleFormatOnSave}
        />
      )}
      <ConflictBanner tab={activeSummary} comparing={compareId === activeId} {...bannerActions} />
      <div className="min-h-0 flex-1">
        <CodeEditor
          tab={editorTab}
          getContent={getTabContent}
          onChange={changeTab}
          onSave={manualSave}
          onMonaco={handleMonaco}
          reveal={reveal}
          compare={compareId === activeId && Boolean(editorTab?.conflict)}
        />
      </div>
    </>
  );
  const preview = (
    <Preview input={previewInput} updateOnSave={previewOnSave} onToggleUpdateOnSave={togglePreviewOnSave} onRefresh={refreshPreview} />
  );
  const chat = (
    <AIChat
      projectId={projectId}
      description={project.description}
      onFilesChanged={handleAiFilesChanged}
      onNavigate={leave}
      onOpenFile={openFileById}
      fileNameOf={fileNameOf}
    />
  );

  // One element tree for both layouts. Toggles and the breakpoint only change classes,
  // so the chat (and an AI request in flight) and the terminal's shell are never unmounted.
  const mobilePanel = (key) => (mobileTab === key ? "absolute inset-0 flex flex-col" : "hidden");
  // Desktop panel sizes are dynamic (drag handles), so they are inline styles; mobile has none.
  const panelClass = isDesktop
    ? {
        explorer: showExplorer ? "relative shrink-0 border-r border-line" : "hidden",
        editor: viewMode !== "preview" ? "flex min-w-0 flex-1 flex-col" : "hidden",
        preview: viewMode !== "code" ? `min-w-0 flex-1 ${viewMode === "split" ? "border-l border-line" : ""}` : "hidden",
        terminal: showTerminal ? "relative shrink-0 border-t border-line" : "hidden",
        chat: showChat ? "relative shrink-0 border-l border-line" : "hidden",
      }
    : {
        explorer: mobilePanel("files"),
        editor: mobilePanel("code"),
        preview: mobilePanel("preview"),
        // Invisible rather than display:none, so xterm can still measure itself.
        terminal: mobileTab === "terminal" ? "absolute inset-0" : "invisible absolute inset-0",
        chat: mobilePanel("ai"),
      };
  const previewVisible = isDesktop ? viewMode !== "code" : mobileTab === "preview";
  const limits = layoutLimits();
  const size = (key) => Math.min(limits[key][1], Math.max(limits[key][0], layout[key]));
  const handle = (key, props) =>
    isDesktop && (
      <ResizeHandle
        value={size(key)}
        min={limits[key][0]}
        max={limits[key][1]}
        defaultValue={DEFAULT_LAYOUT[key]}
        onChange={resizePanel[key]}
        onCommit={saveLayout}
        {...props}
      />
    );

  return (
    <div className="flex h-full flex-col">
      <TopBar
        name={project.name}
        viewMode={viewMode}
        onViewMode={setViewMode}
        showExplorer={showExplorer}
        showTerminal={showTerminal}
        showChat={showChat}
        onToggle={togglePanel}
        credits={credits}
        onLeave={leave}
      />

      <div className={isDesktop ? "flex min-h-0 flex-1" : "relative min-h-0 flex-1"}>
        <aside className={panelClass.explorer} style={isDesktop ? { width: size("explorer") } : undefined}>
          {explorer}
          {handle("explorer", { axis: "x", sign: 1, label: "Resize explorer", className: "-right-1" })}
        </aside>

        <div className={isDesktop ? "flex min-w-0 flex-1 flex-col" : "contents"}>
          <div className={isDesktop ? "flex min-h-0 flex-1" : "contents"}>
            <div className={`bg-canvas ${panelClass.editor}`}>{editor}</div>
            <div className={panelClass.preview}>{previewVisible && preview}</div>
          </div>
          <div className={panelClass.terminal} style={isDesktop ? { height: size("terminal") } : undefined}>
            <BottomPanel syncKey={terminalSync.key} changedIds={terminalSync.ids} onFilesChanged={handleAiFilesChanged} />
            {handle("terminal", { axis: "y", sign: -1, label: "Resize terminal", className: "-top-1" })}
          </div>
        </div>

        <aside className={panelClass.chat} style={isDesktop ? { width: size("chat") } : undefined}>
          {chat}
          {handle("chat", { axis: "x", sign: -1, label: "Resize AI chat", className: "-left-1" })}
        </aside>
      </div>

      {quickOpen && <QuickOpen tree={tree} onPick={quickOpenFile} onClose={closeQuickOpen} />}

      {!isDesktop && <MobileNav active={mobileTab} onSelect={setMobileTab} />}
    </div>
  );
}
