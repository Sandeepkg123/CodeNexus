// Conversation history handling.
import { AIMessage, HumanMessage, ToolMessage } from "@langchain/core/messages";

export const CLIENT_HISTORY_LIMIT = 6;
export const MAX_MESSAGES = Number(process.env.AI_MAX_MESSAGES) || 24;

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

/**
 * Keep the context small during a long agent run.
 *
 * Takes the last `max` messages and fixes their edges:
 * - The cut never starts on a ToolMessage. It moves back to the AIMessage
 *   whose tool_calls they answer. Providers reject tool results without that
 *   message, and a plain slice(-12) could orphan them.
 * - The latest user request is always kept. Without it the agent loses its task.
 */
export function trimHistory(messages, max = MAX_MESSAGES) {
  if (messages.length <= max) return messages;

  let start = messages.length - max;
  while (start > 0 && ToolMessage.isInstance(messages[start])) start--;

  let lastHuman = -1;
  messages.forEach((m, i) => {
    if (HumanMessage.isInstance(m)) lastHuman = i;
  });

  const tail = messages.slice(start);
  if (lastHuman >= 0 && lastHuman < start) return [messages[lastHuman], ...tail];
  return tail;
}
