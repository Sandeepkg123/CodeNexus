import { memo, useCallback, useEffect, useRef, useState } from "react";
import { useDispatch, useSelector } from "react-redux";
import { useNavigate } from "react-router-dom";
import { ArrowDown, Bot, CircleAlert, Coins, FileCheck2, Loader2, RotateCcw, Send, Sparkles, Square, User } from "lucide-react";

import ToolBadge, { TOOL_META } from "./ToolBadge.jsx";
import Markdown from "./Markdown.jsx";
import { SERVER_URL, notifySessionExpired } from "../utils/axios.js";
import { readEventStream } from "../utils/sse.js";
import { setCredits } from "../redux/userSlice.js";
import { useAuth } from "../hooks/useAuth.js";

// The server keeps only the last 6 user/assistant messages (api-design §6.1); don't send more.
const MAX_HISTORY_MESSAGES = 6;

// Credits one request costs (PRD default D5). Below this, the chat offers "Get credits" instead of Send.
const REQUEST_COST = 10;

const STREAM_LOST = "Connection lost before the AI finished. Your files may have changed.";

// Errors worth one click to try again: busy models, a failed or empty run.
const RETRYABLE = new Set(["AI_BUSY", "AI_FAILED", "AI_EMPTY"]);

// Within this many pixels of the bottom, new text keeps the chat scrolled down.
const PIN_THRESHOLD_PX = 80;

const SUGGESTIONS = [
  "Build a digital clock with HTML, CSS and JS",
  "Create a todo app with local storage",
  "Make a React landing page with Vite",
];

/** What the agent is doing, for the status line: "Writing index.html", "Editing App.jsx"… */
const STEP_LABELS = {
  get_tree: () => "Reading the project structure",
  get_file: (f) => (f ? `Reading ${f}` : "Reading a file"),
  edit_file: (f) => (f ? `Editing ${f}` : "Editing a file"),
  create_file: (f) => (f ? `Writing ${f}` : "Writing a file"),
  update_file: (f) => (f ? `Rewriting ${f}` : "Rewriting a file"),
  create_folder: (f) => (f ? `Creating folder ${f}` : "Creating a folder"),
  delete_file: (f) => (f ? `Deleting ${f}` : "Deleting a file"),
};
const stepLabel = (tool, file) => (STEP_LABELS[tool] ?? (() => "Working"))(file);
const lastSegment = (path) => (typeof path === "string" ? path.split("/").filter(Boolean).at(-1) : undefined);

const Bubble = memo(function Bubble({ message, onRetry }) {
  if (message.role === "error") {
    return (
      <div className="flex items-start gap-2 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-300">
        <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" />
        <div className="min-w-0 flex-1">
          {message.content}
          {message.action}
          {message.retry && onRetry && (
            <button
              onClick={() => onRetry(message.retry)}
              className="mt-1.5 flex items-center gap-1.5 rounded-md border border-red-400/40 px-2 py-0.5 text-xs font-medium text-red-200 hover:bg-red-500/20"
            >
              <RotateCcw className="h-3 w-3" /> Retry
            </button>
          )}
        </div>
      </div>
    );
  }
  if (message.role === "notice") {
    return <div className="pl-10 text-xs text-muted">{message.content}</div>;
  }
  const isUser = message.role === "user";
  return (
    <div className={`flex items-start gap-2 ${isUser ? "flex-row-reverse" : ""}`}>
      <div
        className={`grid h-8 w-8 shrink-0 place-items-center rounded-full ${
          isUser ? "bg-panel-2 text-slate-300" : "bg-gradient-to-br from-sky-500 to-violet-600 text-white"
        }`}
      >
        {isUser ? <User className="h-4 w-4" /> : <Bot className="h-4 w-4" />}
      </div>
      <div
        className={`min-w-0 max-w-[85%] rounded-2xl px-3.5 py-2 text-sm leading-relaxed ${
          isUser ? "whitespace-pre-wrap break-words rounded-tr-sm bg-accent/15 text-slate-100" : "rounded-tl-sm bg-panel-2 text-slate-200"
        }`}
      >
        {isUser ? message.content : <Markdown text={message.content} />}
        {message.streaming && <span className="ml-0.5 inline-block h-3.5 w-1.5 animate-pulse rounded-sm bg-accent/70 align-middle" />}
      </div>
    </div>
  );
});

/** End-of-run card: every file the run touched, once, newest operation last. Clicking opens it. */
const ChangesCard = memo(function ChangesCard({ files, onOpen }) {
  return (
    <div className="ml-10 rounded-xl border border-line bg-panel-2/60 p-2.5 text-xs">
      <div className="mb-1.5 flex items-center gap-1.5 font-medium text-slate-200">
        <FileCheck2 className="h-3.5 w-3.5 text-emerald-400" />
        {files.length === 1 ? "1 file changed" : `${files.length} files changed`}
      </div>
      <ul className="space-y-0.5">
        {files.map((f) => {
          const meta = TOOL_META[f.op];
          const Icon = meta.icon;
          const canOpen = onOpen && f.op !== "file_deleted" && f.op !== "folder_created";
          return (
            <li key={f.id}>
              <button
                type="button"
                disabled={!canOpen}
                onClick={() => onOpen(f.id)}
                className="flex w-full items-center gap-2 rounded px-1.5 py-0.5 text-left enabled:hover:bg-panel disabled:cursor-default"
              >
                <Icon className={`h-3.5 w-3.5 shrink-0 ${meta.color}`} />
                <span className={`truncate ${f.op === "file_deleted" ? "text-muted line-through" : "text-slate-300"}`}>{f.name}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
});

/**
 * Chat with the coding agent. Streams events from POST /api/ai/chat: the
 * model's text arrives as `delta` events while it is written, and live steps
 * (`tool_pending`, `tool_start`) drive the status line.
 * onFilesChanged(fileIds) runs after each file operation so the IDE can reload the tree and open tabs;
 * onFilesChanged(null) means "something may have changed": reload the tree and re-check every open tab.
 * onNavigate(path), when given, replaces navigate() so the IDE can warn about unsaved changes first.
 * onOpenFile(fileId) opens a file in the editor; fileNameOf(fileId) names a file for the status line.
 * description (the project's) pre-fills the empty chat's input, for the user to edit and send.
 */
function AIChat({ projectId, description, onFilesChanged, onNavigate, onOpenFile, fileNameOf }) {
  const dispatch = useDispatch();
  const routerNavigate = useNavigate();
  const navigate = onNavigate ?? routerNavigate;
  const { refreshUser } = useAuth();
  const credits = useSelector((state) => state.user.userData?.credits);
  // Unknown (not loaded) counts as enough: the server has the last word (402 INSUFFICIENT_CREDITS).
  const outOfCredits = Number.isFinite(credits) && credits < REQUEST_COST;
  const [messages, setMessages] = useState([]);
  // The chat starts empty, so the project's description is a ready-made first request. Never sent by itself,
  // and left out without enough credits, so the placeholder can say why sending is off.
  const [input, setInput] = useState(() => (outOfCredits ? "" : (description?.trim() ?? "")));
  const [loading, setLoading] = useState(false);
  const [step, setStep] = useState(null); // status line while loading
  const [pinned, setPinned] = useState(true); // follow new output
  const abortRef = useRef(null);
  const listRef = useRef(null);
  const pinnedRef = useRef(true);

  // Streamed text is buffered and applied once per animation frame, not once per chunk.
  const pendingDelta = useRef(null); // { id, text }
  const frame = useRef(0);

  const flushDelta = useCallback(() => {
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    const pending = pendingDelta.current;
    if (!pending) return;
    pendingDelta.current = null;
    setMessages((prev) => {
      const last = prev.at(-1);
      if (last?.role === "assistant" && last.streaming) {
        // A new id is a new model attempt (the fallback chain switched models): start that bubble over.
        const content = last.id === pending.id ? last.content + pending.text : pending.text;
        return [...prev.slice(0, -1), { ...last, id: pending.id, content }];
      }
      return [...prev, { role: "assistant", id: pending.id, content: pending.text, streaming: true }];
    });
  }, []);

  useEffect(
    () => () => {
      abortRef.current?.abort();
      cancelAnimationFrame(frame.current);
    },
    []
  );

  // Follow the output only while the user is at the bottom; scrolling up to read stops it.
  useEffect(() => {
    const list = listRef.current;
    if (list && pinnedRef.current) list.scrollTop = list.scrollHeight;
  }, [messages, loading, step]);

  function onScroll() {
    const list = listRef.current;
    if (!list) return;
    const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < PIN_THRESHOLD_PX;
    if (atBottom !== pinnedRef.current) {
      pinnedRef.current = atBottom;
      setPinned(atBottom);
    }
  }

  function jumpToLatest() {
    pinnedRef.current = true;
    setPinned(true);
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: "smooth" });
  }

  function push(message) {
    setMessages((prev) => [...prev, message]);
  }

  async function send(text) {
    const message = (text ?? input).trim();
    if (!message || loading || outOfCredits) return;

    // History sent to the server: plain user/assistant turns, before this message.
    const history = messages
      .filter((m) => (m.role === "user" || m.role === "assistant") && m.content)
      .slice(-MAX_HISTORY_MESSAGES)
      .map(({ role, content }) => ({ role, content }));

    push({ role: "user", content: message });
    if (text === undefined) setInput("");
    setLoading(true);
    setStep("Thinking");
    pinnedRef.current = true;
    setPinned(true);

    const controller = new AbortController();
    abortRef.current = controller;
    // started: the event stream opened. finished: it ended with done or error, as every complete run does.
    let started = false;
    let finished = false;
    // Files this run touched: id -> { id, name, op }. Shown as one card when the run ends.
    const changed = new Map();

    function onEvent(type, data) {
      if (type === "delta") {
        if (!data?.content) return;
        const pending = pendingDelta.current;
        if (pending && pending.id !== data.id) flushDelta();
        if (pendingDelta.current) pendingDelta.current.text += data.content;
        else pendingDelta.current = { id: data.id, text: data.content };
        if (!frame.current) frame.current = requestAnimationFrame(flushDelta);
        setStep((s) => (s === "Thinking" ? "Writing a reply" : s));
        return;
      }
      // Every other event lands after the text before it.
      flushDelta();

      // done and error carry the balance after the deduction (or refund).
      if (Number.isFinite(data?.credits)) dispatch(setCredits(data.credits));

      if (type === "tool_pending") {
        setStep(stepLabel(data.tool, lastSegment(data.file)));
        return;
      }
      if (type === "tool_start") {
        const args = data.args ?? {};
        const file = lastSegment(args.path) ?? args.name ?? (args.fileId ? fileNameOf?.(args.fileId) : undefined);
        setStep(stepLabel(data.tool, file));
        return;
      }
      if (TOOL_META[type]) {
        const target = data.file || data.folder;
        push({ role: "tool", toolType: type, detail: target?.name, fileId: type === "file_created" || type === "file_updated" ? target?.id : null });
        if (target?.id) {
          const previous = changed.get(target.id);
          // A file created and then edited in one run is still "created".
          const op = previous?.op === "file_created" && type === "file_updated" ? "file_created" : type;
          changed.delete(target.id); // re-insert, so the card lists files in the order they were last touched
          changed.set(target.id, { id: target.id, name: target.name, op });
        }
        const ids = [target?.id, ...(data.createdFolders ?? []).map((f) => f.id)].filter(Boolean);
        onFilesChanged?.(ids);
        setStep("Thinking");
        return;
      }
      if (type === "message" && data.content) {
        setMessages((prev) => {
          const last = prev.at(-1);
          if (last?.role === "assistant") return [...prev.slice(0, -1), { ...last, content: data.content, streaming: false }];
          return [...prev, { role: "assistant", content: data.content }];
        });
        return;
      }
      if (type === "done") {
        const files = [...changed.values()].filter((f) => f.op !== "folder_created");
        if (files.length) push({ role: "changes", files });
        return;
      }
      if (type === "error") {
        push({
          role: "error",
          content: data.message || "The AI request failed.",
          action: data.refunded ? <span className="text-red-300/80"> Your credits were refunded.</span> : null,
          retry: RETRYABLE.has(data.code) ? message : null,
        });
      }
    }

    try {
      const res = await fetch(`${SERVER_URL}/api/ai/chat`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
        body: JSON.stringify({ projectId, message, history }),
        signal: controller.signal,
      });

      if (res.status === 401) {
        notifySessionExpired();
        push({ role: "error", content: "Your session expired. Please sign in again." });
        return;
      }
      if (!res.ok || !res.headers.get("content-type")?.includes("text/event-stream")) {
        const body = await res.json().catch(() => ({}));
        if (body.code === "INSUFFICIENT_CREDITS") {
          push({
            role: "error",
            content: "You're out of credits. ",
            action: (
              <button onClick={() => navigate("/plan")} className="font-medium text-sky-300 underline underline-offset-2">
                Get more credits
              </button>
            ),
          });
        } else {
          push({ role: "error", content: body.message || `Request failed (${res.status})`, retry: res.status >= 500 ? message : null });
        }
        return;
      }

      started = true;
      await readEventStream(res, (type, data) => {
        if (type === "done" || type === "error") finished = true;
        onEvent(type, data);
      });
      flushDelta();
      if (!finished) push({ role: "error", content: STREAM_LOST, retry: message });
    } catch (err) {
      flushDelta();
      if (err.name === "AbortError") push({ role: "notice", content: "Stopped. Files already written are kept." });
      else if (started && !finished) push({ role: "error", content: STREAM_LOST, retry: message });
      else if (!finished) push({ role: "error", content: "Connection to the AI was lost. Please try again.", retry: message });
    } finally {
      // A bubble left mid-stream (Stop, a dropped connection) is no longer being written.
      setMessages((prev) => prev.map((m) => (m.streaming ? { ...m, streaming: false } : m)));
      abortRef.current = null;
      setLoading(false);
      setStep(null);
      // Always re-read the balance: Stop or a dropped stream ends without a done/error event.
      refreshUser();
      // A run cut short may have written files whose events never arrived: re-check the tree and open tabs.
      if (started && !finished) onFilesChanged?.(null);
    }
  }

  return (
    <div className="flex h-full flex-col bg-panel">
      <div className="flex items-center gap-2 border-b border-line px-3 py-2">
        <Sparkles className="h-4 w-4 text-accent" />
        <span className="text-xs font-semibold uppercase tracking-wider text-muted">AI assistant</span>
      </div>

      <div className="relative min-h-0 flex-1">
        <div ref={listRef} onScroll={onScroll} className="h-full space-y-3 overflow-y-auto p-3" aria-live="polite">
          {messages.length === 0 && (
            <div className="flex h-full flex-col items-center justify-center gap-4 px-2 text-center">
              <div className="grid h-12 w-12 place-items-center rounded-2xl bg-gradient-to-br from-sky-500 to-violet-600 text-white">
                <Bot className="h-6 w-6" />
              </div>
              <div>
                <p className="font-medium">What should we build?</p>
                <p className="mt-1 text-xs text-muted">
                  The AI creates and edits files in this project. Each request uses {REQUEST_COST} credits.
                </p>
              </div>
              <div className="flex flex-wrap justify-center gap-1.5">
                {SUGGESTIONS.map((s) => (
                  <button
                    key={s}
                    onClick={() => send(s)}
                    disabled={outOfCredits}
                    title={outOfCredits ? "Not enough credits" : "Send this request"}
                    className="rounded-full border border-line bg-panel-2 px-2.5 py-1 text-[11px] text-slate-300 transition enabled:hover:border-accent/50 enabled:hover:text-white disabled:opacity-40"
                  >
                    {s}
                  </button>
                ))}
              </div>
            </div>
          )}

          {messages.map((m, i) => {
            if (m.role === "tool") return <ToolBadge key={i} toolType={m.toolType} detail={m.detail} fileId={m.fileId} onOpen={onOpenFile} />;
            if (m.role === "changes") return <ChangesCard key={i} files={m.files} onOpen={onOpenFile} />;
            return <Bubble key={i} message={m} onRetry={m.role === "error" && !loading && !outOfCredits ? send : undefined} />;
          })}

          {loading && (
            <div className="flex items-center gap-2 pl-10 text-xs text-muted">
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
              <span className="truncate">{step ?? "Working"}…</span>
            </div>
          )}
        </div>

        {!pinned && messages.length > 0 && (
          <button
            onClick={jumpToLatest}
            title="Jump to the latest message"
            className="absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-1 rounded-full border border-line bg-panel-2 px-3 py-1 text-xs text-slate-200 shadow-lg hover:border-accent/50"
          >
            <ArrowDown className="h-3.5 w-3.5" /> Latest
          </button>
        )}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
        className="border-t border-line p-3"
      >
        <div className="flex items-end gap-2 rounded-xl border border-line bg-canvas p-2 focus-within:border-accent">
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                send();
              }
            }}
            rows={2}
            maxLength={4000}
            placeholder={
              outOfCredits
                ? `Not enough credits: a request costs ${REQUEST_COST}, you have ${credits}.`
                : "Ask the AI to build or change something…"
            }
            className="max-h-40 flex-1 resize-none bg-transparent px-1 text-sm outline-none placeholder:text-muted"
          />
          {loading ? (
            <button
              type="button"
              onClick={() => abortRef.current?.abort()}
              title="Stop"
              className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-panel-2 text-slate-200 hover:text-red-400"
            >
              <Square className="h-4 w-4" />
            </button>
          ) : outOfCredits ? (
            <button
              type="button"
              onClick={() => navigate("/plan")}
              title={`You need ${REQUEST_COST} credits per request`}
              className="bg-brand flex h-9 shrink-0 items-center gap-1.5 rounded-lg px-3 text-xs font-medium text-white"
            >
              <Coins className="h-4 w-4" /> Get credits
            </button>
          ) : (
            <button
              type="submit"
              disabled={!input.trim()}
              title="Send (Enter)"
              className="bg-brand grid h-9 w-9 shrink-0 place-items-center rounded-lg text-white disabled:opacity-40"
            >
              <Send className="h-4 w-4" />
            </button>
          )}
        </div>
      </form>
    </div>
  );
}

// Memoized: the IDE re-renders on every keystroke, the chat only when its own props change.
export default memo(AIChat);
