// The agent graph: one agent node and one tool node in a loop.
//
//   START -> agent -(tool_calls)-> tools -> agent -> ... -(no tool_calls)-> END
import { END, MessagesAnnotation, START, StateGraph } from "@langchain/langgraph";
import { ToolNode } from "@langchain/langgraph/prebuilt";
import { AIMessage, HumanMessage, SystemMessage } from "@langchain/core/messages";

import { getChatModel } from "../utils/llm.js";
import { SYSTEM_PROMPT } from "./prompt.js";
import { trimHistory } from "./history.js";
import { fileTools } from "./tools.js";

// How many times one agent step asks the model again when its tool call
// couldn't be parsed (cut-off or malformed JSON arguments).
const MAX_TOOL_CALL_REPAIRS = 2;

/** The model tried to call tools, but none of the calls could be parsed. */
function onlyInvalidToolCalls(message) {
  return Boolean(message.invalid_tool_calls?.length) && !message.tool_calls?.length;
}

function repairRequest(message) {
  const problems = message.invalid_tool_calls
    .map((call) => `${call.name || "unknown tool"}: ${call.error || "the arguments are not valid JSON"}`)
    .join("; ");
  return new HumanMessage(
    `Your last tool call could not be read (${problems}). ` +
      "Call the tool again with complete, valid JSON arguments. For a large file, keep the content complete."
  );
}

function shouldContinue(state) {
  const last = state.messages.at(-1);
  return AIMessage.isInstance(last) && last.tool_calls?.length ? "tools" : END;
}

/** Build a compiled graph whose tools are bound to one user's project. */
export function createAgentGraph({ projectId, userId, chatModel = getChatModel() }) {
  const tools = fileTools({ projectId, userId });
  const model = chatModel.bindTools(tools);

  async function agent(state, config) {
    const messages = [new SystemMessage(SYSTEM_PROMPT), ...trimHistory(state.messages)];
    // Pass the node's whole config (callbacks included), so LangGraph's
    // "messages" stream mode receives every chunk the model streams.
    const options = config ?? {};
    let response = await model.invoke(messages, options);
    // An unreadable tool call used to end the run silently (shouldContinue saw
    // no tool_calls). Ask again with the parse error instead. The broken reply
    // never enters the history, so no provider sees a dangling tool call.
    for (let attempt = 0; attempt < MAX_TOOL_CALL_REPAIRS && onlyInvalidToolCalls(response); attempt++) {
      console.warn(`[ai] unreadable tool call (${response.invalid_tool_calls.length}), asking the model again`);
      response = await model.invoke([...messages, repairRequest(response)], options);
    }
    return { messages: [response] };
  }

  return new StateGraph(MessagesAnnotation)
    .addNode("agent", agent)
    .addNode("tools", new ToolNode(tools))
    .addEdge(START, "agent")
    .addConditionalEdges("agent", shouldContinue, ["tools", END])
    .addEdge("tools", "agent")
    .compile();
}
