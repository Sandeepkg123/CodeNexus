import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useDispatch, useSelector } from "react-redux";
import { useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, Bot, Code2, Coins, Columns2, Eye, Files, PanelBottom, PanelLeft, PanelRight, SquareTerminal } from "lucide-react";
import toast from "react-hot-toast";

import FileExplorer from "../components/FileExplorer.jsx";
import EditorTabs from "../components/EditorTabs.jsx";
import CodeEditor from "../components/CodeEditor.jsx";
import Preview from "../components/Preview.jsx";
import AIChat from "../components/AIChat.jsx";
import BottomPanel from "../components/BottomPanel.jsx";
import FullScreenLoader from "../components/FullScreenLoader.jsx";
import { getProject } from "../features/project.js";
import { createFile, createFolder, createRootFolder, deleteFile, getFile, getTree, updateFile } from "../features/file.js";
import { errorMessage } from "../utils/axios.js";
import { setCurrentProject } from "../redux/projectSlice.js";
import { useMediaQuery } from "../hooks/useMediaQuery.js";

function collectIds(node, out = new Set()) {
  out.add(node._id);
  node.children?.forEach((child) => collectIds(child, out));
  return out;
}

function toTab(file) {
  return { id: file._id, name: file.name, language: file.language, content: file.content ?? "", savedContent: file.content ?? "", saving: false };
}

function ToggleButton({ active, onClick, title, icon: Icon }) {
  return (
    <button
      onClick={onClick}
      title={title}
      className={`rounded-lg p-1.5 transition ${active ? "bg-panel-2 text-white" : "text-muted hover:bg-panel-2 hover:text-white"}`}
    >
      <Icon className="h-4 w-4" />
    </button>
  );
}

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

  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;

  // Bumped after every file change, so the terminal re-syncs its copy of the project.
  const [filesVersion, setFilesVersion] = useState(0);

  const reloadTree = useCallback(async () => {
    const next = await getTree(projectId);
    setTree(next);
    setFilesVersion((v) => v + 1);
    return next;
  }, [projectId]);

  // Load the project and its tree; create the root folder if it's missing.
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setTabs([]);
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
        if (!cancelled) setTree(t);
      } catch (err) {
        if (cancelled) return;
        toast.error(err.response?.status === 404 ? "Project not found" : errorMessage(err, "Could not open the project"));
        navigate("/dashboard", { replace: true });
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
      dispatch(setCurrentProject(null));
    };
  }, [projectId, dispatch, navigate]);

  const openFile = useCallback(async (node) => {
    setMobileTab("code");
    if (tabsRef.current.some((t) => t.id === node._id)) return setActiveId(node._id);
    try {
      const file = await getFile(node._id);
      setTabs((prev) => (prev.some((t) => t.id === file._id) ? prev : [...prev, toTab(file)]));
      setActiveId(file._id);
    } catch (err) {
      toast.error(errorMessage(err, "Could not open the file"));
    }
  }, []);

  function closeTab(id) {
    const current = tabsRef.current;
    const index = current.findIndex((t) => t.id === id);
    const tab = current[index];
    if (!tab) return;
    if (tab.content !== tab.savedContent && !window.confirm(`Discard unsaved changes to ${tab.name}?`)) return;
    const next = current.filter((t) => t.id !== id);
    setTabs(next);
    if (activeId === id) setActiveId(next[Math.min(index, next.length - 1)]?.id ?? null);
  }

  // If the active tab disappears (deleted by the AI or from the explorer), fall back to another one.
  useEffect(() => {
    if (activeId && !tabs.some((t) => t.id === activeId)) setActiveId(tabs[0]?.id ?? null);
  }, [tabs, activeId]);

  const changeTab = useCallback((id, content) => {
    // Update the ref now, not on the next render: Ctrl+S right after typing must save the new text.
    tabsRef.current = tabsRef.current.map((t) => (t.id === id ? { ...t, content } : t));
    setTabs((prev) => prev.map((t) => (t.id === id ? { ...t, content } : t)));
  }, []);

  const saveTab = useCallback(
    async (id) => {
      const tab = tabsRef.current.find((t) => t.id === id);
      if (!tab || tab.content === tab.savedContent || tab.saving) return;
      setTabs((prev) => prev.map((t) => (t.id === id ? { ...t, saving: true } : t)));
      try {
        await updateFile(id, { content: tab.content });
        setTabs((prev) => prev.map((t) => (t.id === id ? { ...t, savedContent: tab.content, saving: false } : t)));
        reloadTree();
      } catch (err) {
        setTabs((prev) => prev.map((t) => (t.id === id ? { ...t, saving: false } : t)));
        toast.error(errorMessage(err, "Could not save the file"));
      }
    },
    [reloadTree]
  );

  async function handleCreate(type, parentId, name) {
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
  }

  async function handleRename(node, name) {
    try {
      const updated = await updateFile(node._id, { name });
      await reloadTree();
      setTabs((prev) => prev.map((t) => (t.id === node._id ? { ...t, name: updated.name, language: updated.language } : t)));
      return true;
    } catch (err) {
      toast.error(errorMessage(err, "Could not rename"));
      return false;
    }
  }

  async function handleDelete(node) {
    const what = node.type === "folder" ? `the folder "${node.name}" and everything in it` : `"${node.name}"`;
    if (!window.confirm(`Delete ${what}?`)) return;
    try {
      await deleteFile(node._id);
      const removed = collectIds(node);
      setTabs((prev) => prev.filter((t) => !removed.has(t.id)));
      await reloadTree();
      toast.success("Deleted");
    } catch (err) {
      toast.error(errorMessage(err, "Could not delete"));
    }
  }

  // The AI changed files: refresh the tree (debounced), reload untouched open tabs, close deleted ones.
  const aiTimer = useRef(null);
  const aiChanged = useRef(new Set());
  const handleAiFilesChanged = useCallback(
    (ids) => {
      ids.forEach((id) => aiChanged.current.add(id));
      clearTimeout(aiTimer.current);
      aiTimer.current = setTimeout(async () => {
        const changed = aiChanged.current;
        aiChanged.current = new Set();
        try {
          const next = await reloadTree();
          const live = new Set();
          next.forEach((n) => collectIds(n, live));
          setTabs((prev) => prev.filter((t) => live.has(t.id)));
          for (const tab of tabsRef.current) {
            if (!changed.has(tab.id) || !live.has(tab.id) || tab.content !== tab.savedContent) continue;
            const file = await getFile(tab.id);
            setTabs((prev) => prev.map((t) => (t.id === tab.id ? { ...toTab(file) } : t)));
          }
        } catch {
          // The next event will retry.
        }
      }, 250);
    },
    [reloadTree]
  );
  useEffect(() => () => clearTimeout(aiTimer.current), []);

  // Unsaved editor changes show up in the preview immediately.
  const overrides = useMemo(() => {
    const out = {};
    for (const t of tabs) if (t.content !== t.savedContent) out[t.id] = t.content;
    return out;
  }, [tabs]);

  if (loading || !project) return <FullScreenLoader label="Opening project…" />;

  const explorer = (
    <FileExplorer
      tree={tree}
      activeFileId={activeId}
      onOpenFile={openFile}
      onCreate={handleCreate}
      onRename={handleRename}
      onDelete={handleDelete}
      onRefresh={() => reloadTree().catch(() => toast.error("Could not refresh"))}
    />
  );
  const editor = (
    <>
      {tabs.length > 0 && <EditorTabs tabs={tabs} activeId={activeId} onSelect={setActiveId} onClose={closeTab} onSave={saveTab} />}
      <div className="min-h-0 flex-1">
        <CodeEditor tab={tabs.find((t) => t.id === activeId)} onChange={changeTab} onSave={saveTab} />
      </div>
    </>
  );
  const preview = <Preview tree={tree} overrides={overrides} />;
  const chat = <AIChat projectId={projectId} onFilesChanged={handleAiFilesChanged} />;

  // One element tree for both layouts. Toggles and the breakpoint only change classes,
  // so the chat (and an AI request in flight) and the terminal's shell are never unmounted.
  const mobilePanel = (key) => (mobileTab === key ? "absolute inset-0 flex flex-col" : "hidden");
  const panelClass = isDesktop
    ? {
        explorer: showExplorer ? "w-60 shrink-0 border-r border-line" : "hidden",
        editor: viewMode !== "preview" ? "flex min-w-0 flex-1 flex-col" : "hidden",
        preview: viewMode !== "code" ? `min-w-0 flex-1 ${viewMode === "split" ? "border-l border-line" : ""}` : "hidden",
        terminal: showTerminal ? "h-64 shrink-0 border-t border-line" : "hidden",
        chat: showChat ? "w-[360px] shrink-0 border-l border-line" : "hidden",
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

  return (
    <div className="flex h-full flex-col">
      {/* Top bar */}
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line bg-panel px-2 sm:px-3">
        <button onClick={() => navigate("/dashboard")} title="Back to dashboard" className="rounded-lg p-1.5 text-muted hover:bg-panel-2 hover:text-white">
          <ArrowLeft className="h-4 w-4" />
        </button>
        <div className="min-w-0 flex-1 truncate font-medium">{project.name}</div>

        <div className="hidden items-center rounded-lg border border-line p-0.5 md:flex">
          {VIEW_MODES.map(({ key, label, icon: Icon }) => (
            <button
              key={key}
              onClick={() => setViewMode(key)}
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
          <ToggleButton active={showExplorer} onClick={() => setShowExplorer((v) => !v)} title="Toggle explorer" icon={PanelLeft} />
          <ToggleButton active={showTerminal} onClick={() => setShowTerminal((v) => !v)} title="Toggle terminal" icon={PanelBottom} />
          <ToggleButton active={showChat} onClick={() => setShowChat((v) => !v)} title="Toggle AI chat" icon={PanelRight} />
        </div>

        <button
          onClick={() => navigate("/plan")}
          title="AI credits"
          className="flex items-center gap-1.5 rounded-lg border border-line px-2.5 py-1 text-xs text-slate-300 hover:border-amber-400/50"
        >
          <Coins className="h-3.5 w-3.5 text-amber-400" />
          {credits}
        </button>
      </header>

      <div className={isDesktop ? "flex min-h-0 flex-1" : "relative min-h-0 flex-1"}>
        <aside className={panelClass.explorer}>{explorer}</aside>

        <div className={isDesktop ? "flex min-w-0 flex-1 flex-col" : "contents"}>
          <div className={isDesktop ? "flex min-h-0 flex-1" : "contents"}>
            <div className={`bg-canvas ${panelClass.editor}`}>{editor}</div>
            <div className={panelClass.preview}>{previewVisible && preview}</div>
          </div>
          <div className={panelClass.terminal}>
            <BottomPanel syncKey={filesVersion} />
          </div>
        </div>

        <aside className={panelClass.chat}>{chat}</aside>
      </div>

      {!isDesktop && (
        <nav className="grid shrink-0 grid-cols-5 border-t border-line bg-panel">
          {MOBILE_TABS.map(({ key, label, icon: Icon }) => (
            <button
              key={key}
              onClick={() => setMobileTab(key)}
              className={`flex flex-col items-center gap-0.5 py-2 text-[11px] ${mobileTab === key ? "text-accent" : "text-muted"}`}
            >
              <Icon className="h-4 w-4" />
              {label}
            </button>
          ))}
        </nav>
      )}
    </div>
  );
}
