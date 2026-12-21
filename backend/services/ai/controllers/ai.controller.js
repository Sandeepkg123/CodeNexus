// POST /chat: run the agent and stream its progress as Server-Sent Events.
//
//   event: start | tool_start | folder_created | file_created | file_updated |
//          file_deleted | message | done | error
//   data:  JSON
import crypto from "node:crypto";
import { AIMessage, ToolMessage } from "@langchain/core/messages";
import { GraphRecursionError } from "@langchain/langgraph";

import { isValidId } from "../../../shared/http.js";
import { createAgentGraph } from "../graph/graph.js";
import { buildHistory } from "../graph/history.js";
import { llmConfigError } from "../utils/llm.js";
import { assertProjectOwner, deductCredits, refundCredits } from "../utils/services.js";

const AI_CREDIT_COST = Number(process.env.AI_CREDIT_COST) || 10;
const AI_RECURSION_LIMIT = Number(process.env.AI_RECURSION_LIMIT) || 80;
const HEARTBEAT_MS = 15_000;
const MAX_MESSAGE_LENGTH = 4000;
const WRITE_EVENTS = new Set(["folder_created", "file_created", "file_updated", "file_deleted"]);
const WRITE_TOOLS = new Set(["create_folder", "create_file", "update_file", "edit_file", "delete_file"]);

// Runs in progress, so a graceful shutdown can stop them and refund first.
const activeRuns = new Set();
let shuttingDown = false;
// The abort reason a shutdown uses, to tell it apart from a client disconnect.
const SHUTDOWN = Symbol("shutdown");

/**
 * Graceful shutdown: abort every run. Each one refunds when no file was
 * written, sends an `error` event and ends its stream. Resolves when all of
 * them have finished. Chats that arrive afterwards get 503.
 */
export function abortActiveChats() {
  shuttingDown = true;
  const runs = [...activeRuns];
  if (runs.length) console.log(`[ai] shutdown: stopping ${runs.length} running chat request(s)`);
  for (const run of runs) run.abort.abort(SHUTDOWN);
  return Promise.allSettled(runs.map((run) => run.done));
}

const restarting = (res) =>
  res.status(503).json({ message: "The AI service is restarting. Please try again in a moment." });

function sendEvent(res, type, data) {
  if (res.writableEnded || res.destroyed) return false;
  res.write(`event: ${type}\ndata: ${JSON.stringify(data ?? {})}\n\n`);
  return true;
}

function textOf(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .filter((part) => part?.type === "text" && typeof part.text === "string")
      .map((part) => part.text)
      .join("");
  }
  return "";
}

/** tool_start args without bulky payloads: the browser only needs to know what is happening. */
function toolArgsSummary(args = {}) {
  const { content, edits, ...rest } = args;
  return {
    ...rest,
    ...(typeof content === "string" ? { contentLength: content.length } : {}),
    ...(Array.isArray(edits) ? { edits: edits.length } : {}),
  };
}

// The first quoted "path" or "name" value in a tool call's (still partial) JSON arguments.
const FILE_ARG = /"(?:path|name)"\s*:\s*"((?:[^"\\]|\\.){1,200})"/;

/**
 * Turns LangGraph "messages" chunks from the agent node into live SSE events:
 * delta (text as the model writes it) and tool_pending (a tool call is being
 * written, with the file name once it appears in the arguments).
 */
function createLiveStream(res, onText) {
  const calls = new Map(); // "<messageId>:<index>" -> { name, args, file }
  return function onChunk([message, metadata]) {
    if (metadata?.langgraph_node !== "agent" || message?._getType?.() !== "ai") return;
    const text = textOf(message.content);
    if (text) {
      onText();
      sendEvent(res, "delta", { id: message.id, content: text });
    }

    for (const chunk of message.tool_call_chunks ?? []) {
      const key = `${message.id}:${chunk.index ?? 0}`;
      let call = calls.get(key);
      if (!call) {
        call = { name: null, args: "", file: null };
        calls.set(key, call);
      }
      const announce = !call.name && chunk.name;
      if (chunk.name) call.name = chunk.name;
      if (chunk.args) call.args += chunk.args;
      const file = !call.file && call.args.match(FILE_ARG)?.[1];
      if (file) call.file = file;
      if ((announce || file) && call.name) {
        sendEvent(res, "tool_pending", { id: key, tool: call.name, ...(call.file ? { file: call.file } : {}) });
      }
    }
  };
}

function parseToolResult(content) {
  if (typeof content !== "string") return content;
  try {
    return JSON.parse(content);
  } catch {
    return null;
  }
}

export async function chat(req, res) {
  const userId = req.headers["x-user-id"];
  const { projectId, message, history = [] } = req.body ?? {};

  // Checks done before streaming answer with plain JSON.
  if (!isValidId(userId)) return res.status(401).json({ message: "Unauthorized" });
  if (!isValidId(projectId)) return res.status(400).json({ message: "projectId is required" });
  if (typeof message !== "string" || !message.trim()) {
    return res.status(400).json({ message: "message is required" });
  }
  if (message.length > MAX_MESSAGE_LENGTH) {
    return res.status(400).json({ message: `message must be at most ${MAX_MESSAGE_LENGTH} characters` });
  }
  const configError = llmConfigError();
  if (configError) {
    console.error(`[ai] not configured: ${configError}`);
    return res.status(503).json({ message: "AI is not configured on the server", code: "AI_NOT_CONFIGURED" });
  }
  if (shuttingDown) return restarting(res);

  // Registered before the charge, so a shutdown that starts during it still refunds.
  const abort = new AbortController();
  let finished;
  const run = { abort, done: new Promise((resolve) => (finished = resolve)) };
  activeRuns.add(run);
  try {
    await runChat({ res, userId, projectId, message, history, abort });
  } finally {
    activeRuns.delete(run);
    finished();
  }
}

async function runChat({ res, userId, projectId, message, history, abort }) {
  const requestId = crypto.randomUUID();
  let credits;
  try {
    await assertProjectOwner({ projectId, userId });
    // Pay before the AI runs. A failed deduction must never run the AI for free.
    credits = await deductCredits({ userId, amount: AI_CREDIT_COST, referenceId: requestId });
  } catch (err) {
    const status = err.status || 500;
    return res.status(status).json(err.code ? { message: err.message, code: err.code } : { message: err.message });
  }
  if (abort.signal.aborted) {
    // The server began shutting down while the credits were being deducted.
    await refundCredits({ userId, amount: AI_CREDIT_COST, referenceId: requestId });
    return restarting(res);
  }

  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders?.();

  // Stop the graph (and the LLM calls we pay for) when the client goes away.
  let disconnected = false;
  res.on("close", () => {
    if (!res.writableEnded) {
      disconnected = true;
      abort.abort();
    }
  });

  // Keep CloudFront (30 s origin read timeout) and the ALB from closing a quiet stream.
  const heartbeat = setInterval(() => {
    if (!res.writableEnded && !res.destroyed) res.write(": ping\n\n");
  }, HEARTBEAT_MS);

  let wroteFiles = false;
  let finalMessage = "";
  // Something was delivered: text the user has seen (a delta or a message), or a
  // write tool that started (the file service may have written before Stop arrived).
  let delivered = false;

  /** Give the credits back if no file was changed. Returns whether the refund went through. */
  async function refundUnused() {
    if (wroteFiles) return false;
    const balance = await refundCredits({ userId, amount: AI_CREDIT_COST, referenceId: requestId });
    if (balance === null) return false;
    credits = balance;
    return true;
  }

  /**
   * The user pressed Stop (or closed the tab). Refund only when the run had given
   * nothing yet: no text shown and no file write started. Otherwise Stop would be
   * a way to get answers for free. The client re-reads its balance after Stop.
   */
  async function refundStopped() {
    const refunded = !delivered && (await refundUnused());
    console.log(`[ai] request ${requestId} aborted by client${refunded ? " (refunded)" : ""}`);
  }

  try {
    sendEvent(res, "start", { success: true, message: "AI started", requestId });

    const graph = createAgentGraph({ projectId, userId });
    const stream = await graph.stream(
      { messages: buildHistory(history, message) },
      { streamMode: ["updates", "messages"], recursionLimit: AI_RECURSION_LIMIT, signal: abort.signal }
    );
    const onLiveChunk = createLiveStream(res, () => {
      delivered = true;
    });

    for await (const [mode, chunk] of stream) {
      if (disconnected || abort.signal.aborted) break;
      if (mode === "messages") {
        onLiveChunk(chunk);
        continue;
      }

      for (const msg of chunk.agent?.messages ?? []) {
        if (!AIMessage.isInstance(msg)) continue;
        const text = textOf(msg.content).trim();
        if (text) {
          finalMessage = text;
          delivered = true;
          sendEvent(res, "message", { content: text });
        }
        for (const call of msg.tool_calls ?? []) {
          if (WRITE_TOOLS.has(call.name)) delivered = true;
          sendEvent(res, "tool_start", { id: call.id, tool: call.name, args: toolArgsSummary(call.args) });
        }
      }

      for (const msg of chunk.tools?.messages ?? []) {
        if (!ToolMessage.isInstance(msg)) continue;
        const result = parseToolResult(msg.content);
        if (result?.success && WRITE_EVENTS.has(result.operation)) {
          wroteFiles = true;
          sendEvent(res, result.operation, result);
        }
      }
    }

    // A shutdown abort that ended the stream without throwing takes the shutdown path below.
    if (abort.signal.reason === SHUTDOWN && !disconnected) throw abort.signal.reason;

    if (disconnected) {
      await refundStopped();
    } else {
      if (!finalMessage && !wroteFiles) {
        // Nothing said and nothing written (e.g. the model kept sending unreadable
        // tool calls). Don't charge for it, and don't end in a silent "done".
        console.warn(`[ai] request ${requestId} produced no answer and no file changes`);
        const refunded = await refundUnused();
        sendEvent(res, "error", {
          success: false,
          code: "AI_EMPTY",
          message: refunded
            ? "The AI finished without an answer. Your credits were refunded. Please try again."
            : "The AI finished without an answer. Please try again.",
          refunded,
          credits,
        });
      } else {
        sendEvent(res, "done", { success: true, message: "done", finalMessage, credits });
      }
    }
  } catch (err) {
    if (abort.signal.reason === SHUTDOWN && !disconnected) {
      // Graceful shutdown: a failure the user didn't cause. Refund unless a file
      // was written (as for any failed run), and tell the client.
      const refunded = await refundUnused();
      console.log(`[ai] request ${requestId} stopped by shutdown${refunded ? " (refunded)" : ""}`);
      sendEvent(res, "error", {
        success: false,
        code: "AI_FAILED",
        message: refunded
          ? "The AI service restarted during your request. Your credits were refunded. Please try again."
          : "The AI service restarted during your request. Please try again.",
        refunded,
        credits,
      });
      return;
    }
    if (disconnected || abort.signal.aborted) {
      await refundStopped();
      return;
    }

    const stepLimit = err instanceof GraphRecursionError || err?.name === "GraphRecursionError";
    console.error(`[ai] request ${requestId} failed:`, stepLimit ? "step limit reached" : err);

    // Refund when the run failed before changing any file. Otherwise the request counts as used.
    const refunded = await refundUnused();

    const busy = !stepLimit && err?.allBusy === true;
    sendEvent(res, "error", {
      success: false,
      code: stepLimit ? "AI_STEP_LIMIT" : busy ? "AI_BUSY" : "AI_FAILED",
      message: stepLimit
        ? "The AI needed too many steps for this request. Try splitting it into smaller tasks."
        : busy
          ? "All AI models are busy right now. Please try again in a minute."
          : "The AI request failed. Please try again.",
      refunded,
      credits,
    });
  } finally {
    clearInterval(heartbeat);
    if (!res.writableEnded) res.end();
  }
}
