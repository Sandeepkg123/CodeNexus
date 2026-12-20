// The one place that decides which LLM the agent uses.
// Default: OpenRouter (OpenAI-compatible API) with LLM_MODEL.
import { ChatOpenAI } from "@langchain/openai";
import { createMockModel } from "./mockLlm.js";

export const LLM_PROVIDER = (process.env.LLM_PROVIDER || "openrouter").toLowerCase();
export const LLM_MODEL = process.env.LLM_MODEL || "deepseek/deepseek-chat";

/** Returns null when the AI is usable, or a reason it isn't. */
export function llmConfigError() {
  if (LLM_PROVIDER === "mock") {
    return process.env.NODE_ENV === "production" ? "The mock LLM provider is disabled in production" : null;
  }
  if (LLM_PROVIDER !== "openrouter") return `Unknown LLM_PROVIDER "${LLM_PROVIDER}"`;
  if (!process.env.OPENROUTER_API_KEY) return "OPENROUTER_API_KEY is not set";
  return null;
}

let model = null;

/** A chat model that supports bindTools(). Call llmConfigError() first. */
export function getChatModel() {
  if (model) return model;
  if (LLM_PROVIDER === "mock") {
    model = createMockModel();
    return model;
  }
  model = new ChatOpenAI({
    model: LLM_MODEL,
    apiKey: process.env.OPENROUTER_API_KEY,
    temperature: 0.2,
    maxRetries: 2,
    configuration: {
      baseURL: process.env.OPENROUTER_BASE_URL || "https://openrouter.ai/api/v1",
      defaultHeaders: { "X-Title": "CodeNexus" },
    },
  });
  return model;
}
