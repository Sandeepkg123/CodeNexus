// The agent graph: one agent node and one tool node in a loop.
//
//   START -> agent -(tool_calls)-> tools -> agent -> ... -(no tool_calls)-> END
import { END, MessagesAnnotation, START, StateGraph } from "@langchain/langgraph";
import { ToolNode } from "@langchain/langgraph/prebuilt";
import { AIMessage, SystemMessage } from "@langchain/core/messages";

import { getChatModel } from "../utils/llm.js";
import { SYSTEM_PROMPT } from "./prompt.js";
import { trimHistory } from "./history.js";
import { fileTools } from "./tools.js";

function shouldContinue(state) {
  const last = state.messages.at(-1);
  return AIMessage.isInstance(last) && last.tool_calls?.length ? "tools" : END;
}

/** Build a compiled graph whose tools are bound to one user's project. */
export function createAgentGraph({ projectId, userId }) {
  const tools = fileTools({ projectId, userId });
  const model = getChatModel().bindTools(tools);

  async function agent(state, config) {
    const messages = [new SystemMessage(SYSTEM_PROMPT), ...trimHistory(state.messages)];
    const response = await model.invoke(messages, { signal: config?.signal });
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
