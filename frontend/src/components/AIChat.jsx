import { useEffect, useRef, useState } from "react";
import { useDispatch } from "react-redux";
import { useNavigate } from "react-router-dom";
import { Bot, CircleAlert, Loader2, Send, Sparkles, Square, User } from "lucide-react";

import ToolBadge, { TOOL_META } from "./ToolBadge.jsx";
import { SERVER_URL, notifySessionExpired } from "../utils/axios.js";
import { readEventStream } from "../utils/sse.js";
import { setCredits } from "../redux/userSlice.js";
import { useAuth } from "../hooks/useAuth.js";

// The server keeps only the last 6 user/assistant messages (api-design §6.1); don't send more.
const MAX_HISTORY_MESSAGES = 6;

const STREAM_LOST = "Connection lost before the AI finished. Your files may have changed.";

const SUGGESTIONS = [
  "Build a digital clock with HTML, CSS and JS",
  "Create a todo app with local storage",
  "Make a React landing page with Vite",
];

/** Light formatting for AI text: `code` spans and line breaks. */
function RichText({ text }) {
  const parts = text.split(/(`[^`\n]+`)/g);
  return (
    <div className="chat-content whitespace-pre-wrap break-words">
      {parts.map((part, i) => (part.startsWith("`") && part.endsWith("`") ? <code key={i}>{part.slice(1, -1)}</code> : part))}
    </div>
  );
}

function Bubble({ message }) {
  const isUser = message.role === "user";
  if (message.role === "error") {
    return (
      <div className="flex items-start gap-2 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-300">
        <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" />
        <div>
          {message.content}
          {message.action}
        </div>
      </div>
    );
  }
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
        className={`max-w-[85%] rounded-2xl px-3.5 py-2 text-sm leading-relaxed ${
          isUser ? "rounded-tr-sm bg-accent/15 text-slate-100" : "rounded-tl-sm bg-panel-2 text-slate-200"
        }`}
      >
        <RichText text={message.content} />
      </div>
    </div>
  );
}

/**
 * Chat with the coding agent. Streams events from POST /api/ai/chat.
 * onFilesChanged(fileIds) runs after each file operation so the IDE can reload the tree and open tabs;
 * onFilesChanged(null) means "something may have changed": reload the tree and re-check every open tab.
 * onNavigate(path), when given, replaces navigate() so the IDE can warn about unsaved changes first.
 */
export default function AIChat({ projectId, onFilesChanged, onNavigate }) {
  const dispatch = useDispatch();
  const routerNavigate = useNavigate();
  const navigate = onNavigate ?? routerNavigate;
  const { refreshUser } = useAuth();
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const abortRef = useRef(null);
  const listRef = useRef(null);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, loading]);

  useEffect(() => () => abortRef.current?.abort(), []);

  function push(message) {
    setMessages((prev) => [...prev, message]);
  }

  function onEvent(type, data) {
    // done and error carry the balance after the deduction (or refund).
    if (Number.isFinite(data?.credits)) dispatch(setCredits(data.credits));

    if (TOOL_META[type]) {
      const target = data.file || data.folder;
      push({ role: "tool", toolType: type, detail: target?.name });
      onFilesChanged?.(target?.id ? [target.id] : []);
      return;
    }
    if (type === "message" && data.content) {
      setMessages((prev) => {
        const last = prev.at(-1);
        if (last?.role === "assistant") return [...prev.slice(0, -1), { ...last, content: data.content }];
        return [...prev, { role: "assistant", content: data.content }];
      });
      return;
    }
    if (type === "error") {
      push({
        role: "error",
        content: data.message || "The AI request failed.",
        action: data.refunded ? <span className="text-red-300/80"> Your credits were refunded.</span> : null,
      });
    }
  }

  async function send(text) {
    const message = (text ?? input).trim();
    if (!message || loading) return;

    // History sent to the server: plain user/assistant turns, before this message.
    const history = messages
      .filter((m) => (m.role === "user" || m.role === "assistant") && m.content)
      .slice(-MAX_HISTORY_MESSAGES)
      .map(({ role, content }) => ({ role, content }));

    push({ role: "user", content: message });
    setInput("");
    setLoading(true);
    const controller = new AbortController();
    abortRef.current = controller;
    // started: the event stream opened. finished: it ended with done or error, as every complete run does.
    let started = false;
    let finished = false;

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
          push({ role: "error", content: body.message || `Request failed (${res.status})` });
        }
        return;
      }

      started = true;
      await readEventStream(res, (type, data) => {
        if (type === "done" || type === "error") finished = true;
        onEvent(type, data);
      });
      if (!finished) push({ role: "error", content: STREAM_LOST });
    } catch (err) {
      if (err.name === "AbortError") push({ role: "error", content: "Stopped." });
      else if (started && !finished) push({ role: "error", content: STREAM_LOST });
      else if (!finished) push({ role: "error", content: "Connection to the AI was lost. Please try again." });
    } finally {
      abortRef.current = null;
      setLoading(false);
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

      <div ref={listRef} className="flex-1 space-y-3 overflow-y-auto p-3">
        {messages.length === 0 && (
          <div className="flex h-full flex-col items-center justify-center gap-4 px-2 text-center">
            <div className="grid h-12 w-12 place-items-center rounded-2xl bg-gradient-to-br from-sky-500 to-violet-600 text-white">
              <Bot className="h-6 w-6" />
            </div>
            <div>
              <p className="font-medium">What should we build?</p>
              <p className="mt-1 text-xs text-muted">The AI creates and edits files in this project. Each request uses 10 credits.</p>
            </div>
            <div className="w-full space-y-2">
              {SUGGESTIONS.map((s) => (
                <button
                  key={s}
                  onClick={() => send(s)}
                  className="w-full rounded-lg border border-line bg-panel-2 px-3 py-2 text-left text-xs text-slate-300 transition hover:border-accent/50"
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((m, i) =>
          m.role === "tool" ? <ToolBadge key={i} toolType={m.toolType} detail={m.detail} /> : <Bubble key={i} message={m} />
        )}

        {loading && (
          <div className="flex items-center gap-2 pl-10 text-xs text-muted">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> AI is working…
          </div>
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
            placeholder="Ask the AI to build or change something…"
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
