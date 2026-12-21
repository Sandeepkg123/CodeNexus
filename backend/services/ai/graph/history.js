// Conversation history handling.
import { AIMessage, HumanMessage, ToolMessage } from "@langchain/core/messages";

export const CLIENT_HISTORY_LIMIT = 6;
export const MAX_MESSAGES = Number(process.env.AI_MAX_MESSAGES) || 24;
/** Characters of message text plus tool-call arguments sent to the model per step. */
export const MAX_CONTEXT_CHARS = Number(process.env.AI_MAX_CONTEXT_CHARS) || 120_000;
// The newest messages are sent untouched. In older ones, tool-call argument
// strings longer than LONG_ARG_CHARS (a whole file the agent already wrote)
// are replaced by "<N chars omitted>".
const KEEP_FULL_RECENT = 4;
const LONG_ARG_CHARS = 1000;

/** Turn the client's { role, content } history plus the new message into LangChain messages. */
export function buildHistory(history, message) {
  const items = Array.isArray(history) ? history : [];
  const messages = items
    .filter(
      (m) =>
        m &&
        (m.role === "user" || m.role === "assistant") &&
        typeof m.content === "string" &&
        m.content.trim()
    )
    .slice(-CLIENT_HISTORY_LIMIT)
    .map((m) => (m.role === "user" ? new HumanMessage(m.content) : new AIMessage(m.content)));
  messages.push(new HumanMessage(message.trim()));
  return messages;
}

function contentChars(content) {
  if (typeof content === "string") return content.length;
  if (!Array.isArray(content)) return 0;
  let n = 0;
  for (const part of content) {
    if (typeof part === "string") n += part.length;
    else if (typeof part?.text === "string") n += part.text.length;
    else n += JSON.stringify(part ?? "").length;
  }
  return n;
}

/** What one message costs in the context: its text plus its tool-call arguments as JSON. */
export function messageChars(m) {
  let n = contentChars(m.content);
  if (AIMessage.isInstance(m)) {
    for (const call of m.tool_calls ?? []) n += (call.name?.length ?? 0) + JSON.stringify(call.args ?? {}).length;
  }
  return n;
}

function hasLongString(value) {
  if (typeof value === "string") return value.length > LONG_ARG_CHARS;
  if (Array.isArray(value)) return value.some(hasLongString);
  if (value && typeof value === "object") return Object.values(value).some(hasLongString);
  return false;
}

function shrink(value) {
  if (typeof value === "string") return value.length > LONG_ARG_CHARS ? `<${value.length} chars omitted>` : value;
  if (Array.isArray(value)) return value.map(shrink);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, shrink(v)]));
  }
  return value;
}

/**
 * A copy of an AIMessage whose long tool-call argument strings are replaced by
 * "<N chars omitted>". Keys, ids and short fields (fileId, path, name) stay, so
 * the call still pairs with its ToolMessage. The graph state is never mutated.
 */
function withShortArgs(m) {
  if (!AIMessage.isInstance(m) || !m.tool_calls?.some((call) => hasLongString(call.args))) return m;
  // ChatOpenAI sends tool_calls when present; drop the raw provider copy so the full text can't leak back in.
  const { tool_calls: _raw, ...additional_kwargs } = m.additional_kwargs ?? {};
  return new AIMessage({
    id: m.id,
    name: m.name,
    content: m.content,
    tool_calls: m.tool_calls.map((call) => ({ ...call, args: shrink(call.args ?? {}) })),
    invalid_tool_calls: m.invalid_tool_calls ?? [],
    additional_kwargs,
    usage_metadata: m.usage_metadata,
  });
}

/**
 * Keep the context small during a long agent run.
 *
 * Messages are handled in whole units: a HumanMessage, an AIMessage with no
 * tool calls, or an AIMessage with tool_calls together with the ToolMessages
 * that answer it. Cuts happen only between units, so the model never sees a
 * tool result without its call or a call without its results (providers
 * reject both; a plain slice(-12) could orphan them).
 *
 * 1. Long tool-call arguments in messages older than the last 4 are shortened.
 * 2. At most `max` messages are kept (moved back to a unit boundary).
 * 3. Whole units are dropped from the front until the total is under `maxChars`.
 *
 * Always kept, even over budget: the latest user request (without it the agent
 * loses its task) and the newest unit (the tool results the agent just got).
 */
export function trimHistory(messages, max = MAX_MESSAGES, maxChars = MAX_CONTEXT_CHARS) {
  const count = messages.length;
  if (count === 0) return messages;

  const cutoff = count - KEEP_FULL_RECENT;
  const msgs = messages.map((m, i) => (i < cutoff ? withShortArgs(m) : m));

  let lastHuman = -1;
  msgs.forEach((m, i) => {
    if (HumanMessage.isInstance(m)) lastHuman = i;
  });

  // Start of the newest unit: the cut never goes past it.
  let floor = count - 1;
  while (floor > 0 && ToolMessage.isInstance(msgs[floor])) floor--;

  let start = Math.max(0, count - max);
  while (start > 0 && ToolMessage.isInstance(msgs[start])) start--;
  start = Math.min(start, floor);

  const suffix = new Array(count + 1).fill(0);
  for (let i = count - 1; i >= 0; i--) suffix[i] = suffix[i + 1] + messageChars(msgs[i]);
  const keptChars = (s) => suffix[s] + (lastHuman >= 0 && lastHuman < s ? suffix[lastHuman] - suffix[lastHuman + 1] : 0);

  while (start < floor && keptChars(start) > maxChars) {
    start++;
    while (start < floor && ToolMessage.isInstance(msgs[start])) start++;
  }

  const tail = msgs.slice(start);
  if (lastHuman >= 0 && lastHuman < start) return [msgs[lastHuman], ...tail];
  return tail;
}
