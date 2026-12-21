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

  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders?.();

  // Stop the graph (and the LLM calls we pay for) when the client goes away.
  const abort = new AbortController();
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

  /** Give the credits back if no file was changed. Returns whether the refund went through. */
  async function refundUnused() {
    if (wroteFiles) return false;
    const balance = await refundCredits({ userId, amount: AI_CREDIT_COST, referenceId: requestId });
    if (balance === null) return false;
    credits = balance;
    return true;
  }

  try {
    sendEvent(res, "start", { success: true, message: "AI started", requestId });

    const graph = createAgentGraph({ projectId, userId });
    const stream = await graph.stream(
      { messages: buildHistory(history, message) },
      { streamMode: "updates", recursionLimit: AI_RECURSION_LIMIT, signal: abort.signal }
    );

    for await (const chunk of stream) {
      if (disconnected) break;

      for (const msg of chunk.agent?.messages ?? []) {
        if (!AIMessage.isInstance(msg)) continue;
        const text = textOf(msg.content).trim();
        if (text) {
          finalMessage = text;
          sendEvent(res, "message", { content: text });
        }
        for (const call of msg.tool_calls ?? []) {
          sendEvent(res, "tool_start", { tool: call.name, args: call.args ?? {} });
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

    if (!disconnected) {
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
    if (disconnected || abort.signal.aborted) {
      console.log(`[ai] request ${requestId} aborted by client`);
      return;
    }

    const stepLimit = err instanceof GraphRecursionError || err?.name === "GraphRecursionError";
    console.error(`[ai] request ${requestId} failed:`, stepLimit ? "step limit reached" : err);

    // Refund when the run failed before changing any file. Otherwise the request counts as used.
    const refunded = await refundUnused();

    sendEvent(res, "error", {
      success: false,
      code: stepLimit ? "AI_STEP_LIMIT" : "AI_FAILED",
      message: stepLimit
        ? "The AI needed too many steps for this request. Try splitting it into smaller tasks."
        : "The AI request failed. Please try again.",
      refunded,
      credits,
    });
  } finally {
    clearInterval(heartbeat);
    if (!res.writableEnded) res.end();
  }
}
