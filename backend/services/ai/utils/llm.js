// The one place that decides which LLM the agent uses.
//
// LLM_PROVIDER is an ordered, comma-separated list of providers. Every model
// of the first provider is tried in order, then every model of the next one:
//   LLM_PROVIDER=omniroute,groq   (default)
//   LLM_PROVIDER=mock             (local development only: a scripted model)
// Both providers speak the OpenAI chat-completions API, so each model is a
// ChatOpenAI pointed at the provider's base URL. When a model fails, the next
// one in the chain answers the same agent step (see FallbackChatModel).
import { ChatOpenAI } from "@langchain/openai";
import { createMockModel } from "./mockLlm.js";

const PROVIDERS = {
  omniroute: {
    baseURL: () => process.env.OMNIROUTE_BASE_URL,
    apiKey: () => process.env.OMNIROUTE_API_KEY,
    models: () => process.env.OMNIROUTE_MODELS,
    keyName: "OMNIROUTE_API_KEY",
    urlName: "OMNIROUTE_BASE_URL",
    modelsName: "OMNIROUTE_MODELS",
  },
  groq: {
    baseURL: () => process.env.GROQ_BASE_URL || "https://api.groq.com/openai/v1",
    apiKey: () => process.env.GROQ_API_KEY,
    models: () => process.env.GROQ_MODELS || "openai/gpt-oss-120b",
    keyName: "GROQ_API_KEY",
    urlName: "GROQ_BASE_URL",
    modelsName: "GROQ_MODELS",
  },
};

export const LLM_PROVIDER = (process.env.LLM_PROVIDER || "omniroute,groq").toLowerCase();
const PROVIDER_NAMES = LLM_PROVIDER.split(",").map((p) => p.trim()).filter(Boolean);
const LLM_TIMEOUT_MS = Number(process.env.LLM_TIMEOUT_MS) || 120_000;

// How long a failed model (or provider) moves to the back of the chain.
const COOLDOWN_MODEL_BROKEN_MS = 10 * 60_000; // missing model, unsupported request shape
const COOLDOWN_TRANSIENT_MS = 60_000; // rate limit, upstream 5xx, provider unreachable

const splitList = (value) => (value || "").split(",").map((v) => v.trim()).filter(Boolean);

/** The configured chain as [{ provider, model, baseURL, apiKey }], plus warnings. */
function resolveChain() {
  const chain = [];
  const warnings = [];
  for (const name of PROVIDER_NAMES) {
    const p = PROVIDERS[name];
    if (!p) continue; // reported by llmConfigError()
    const baseURL = p.baseURL();
    const apiKey = p.apiKey();
    const models = splitList(p.models());
    if (!baseURL) warnings.push(`${name} skipped: ${p.urlName} is not set`);
    else if (!apiKey) warnings.push(`${name} skipped: ${p.keyName} is not set`);
    else if (!models.length) warnings.push(`${name} skipped: ${p.modelsName} is empty`);
    else for (const model of models) chain.push({ provider: name, model, baseURL, apiKey });
  }
  return { chain, warnings };
}

/** Returns null when the AI is usable, or a reason it isn't. */
export function llmConfigError() {
  if (PROVIDER_NAMES.includes("mock")) {
    if (PROVIDER_NAMES.length > 1) return 'LLM_PROVIDER "mock" cannot be combined with other providers';
    return process.env.NODE_ENV === "production" ? "The mock LLM provider is disabled in production" : null;
  }
  const unknown = PROVIDER_NAMES.filter((name) => !PROVIDERS[name]);
  if (unknown.length) return `Unknown LLM_PROVIDER "${unknown.join(",")}" (use omniroute, groq or mock)`;
  if (!resolveChain().chain.length) return "No LLM models are configured (set OMNIROUTE_* or GROQ_*)";
  return null;
}

/** Startup summary: the chain in order, and why any provider was skipped. */
export function describeLlm() {
  if (PROVIDER_NAMES.includes("mock")) return { chain: ["mock"], warnings: [] };
  const { chain, warnings } = resolveChain();
  return { chain: chain.map((e) => `${e.provider}:${e.model}`), warnings };
}

/** What a failure means for the rest of the chain. */
export function classifyLlmError(err, signal) {
  if (signal?.aborted || err?.name === "AbortError") return "abort";
  // The request itself is at fault, so every model would reject it.
  if (err?.name === "ContextOverflowError" || err?.lc_error_code === "INVALID_TOOL_RESULTS") return "request";
  const status = typeof err?.status === "number" ? err.status : undefined;
  if (status === undefined || status === 401) return "provider"; // timeout, network, bad key
  // Groq checks tool arguments itself and rejects one bad generation with
  // 400 tool_use_failed. The model works, so don't park it for long.
  if (status === 429 || status >= 500 || err?.code === "tool_use_failed") return "transient";
  return "model"; // 400, 403, 404, 422: this model can't serve the request
}

const describeError = (err) =>
  typeof err?.status === "number" ? String(err.status) : err?.cause?.code || err?.code || err?.name || "error";

/**
 * A chat model made of an ordered list of models. Each invoke() tries them in
 * order and returns the first answer. entries: [{ name, provider, model }],
 * where model is anything with bindTools() (a ChatOpenAI, or a test stub).
 */
export class FallbackChatModel {
  constructor(entries, { now = () => Date.now(), log = console } = {}) {
    if (!entries.length) throw new Error("FallbackChatModel needs at least one model");
    this.entries = entries;
    this.now = now;
    this.log = log;
    this.cooldownUntil = new Map(); // "provider:model" or "provider:*" -> timestamp
  }

  coolDown(key, ms) {
    this.cooldownUntil.set(key, this.now() + ms);
  }

  isCooling(entry) {
    const t = this.now();
    return (
      (this.cooldownUntil.get(entry.name) ?? 0) > t ||
      (this.cooldownUntil.get(`${entry.provider}:*`) ?? 0) > t
    );
  }

  /** Healthy models first, in configured order, then the cooling ones (never dropped). */
  order() {
    const healthy = this.entries.filter((e) => !this.isCooling(e));
    const cooling = this.entries.filter((e) => this.isCooling(e));
    return [...healthy, ...cooling];
  }

  bindTools(tools) {
    const bound = new Map(this.entries.map((e) => [e.name, e.model.bindTools(tools)]));
    return {
      invoke: (messages, options = {}) => this.invokeChain(bound, messages, options),
    };
  }

  async invokeChain(bound, messages, options) {
    const signal = options.signal;
    const failures = [];
    const skippedProviders = new Set();
    const order = this.order();

    for (let i = 0; i < order.length; i++) {
      const entry = order[i];
      if (skippedProviders.has(entry.provider)) continue;
      try {
        const response = await bound.get(entry.name).invoke(messages, options);
        if (failures.length) this.log.log(`[ai] answered by ${entry.name} after ${failures.length} failed model(s)`);
        return response;
      } catch (err) {
        const kind = classifyLlmError(err, signal);
        if (kind === "abort" || kind === "request") throw err;

        failures.push(`${entry.name} → ${describeError(err)}`);
        if (kind === "provider") {
          skippedProviders.add(entry.provider);
          this.coolDown(`${entry.provider}:*`, COOLDOWN_TRANSIENT_MS);
        } else {
          this.coolDown(entry.name, kind === "model" ? COOLDOWN_MODEL_BROKEN_MS : COOLDOWN_TRANSIENT_MS);
        }
        const next = order.slice(i + 1).find((e) => !skippedProviders.has(e.provider));
        const reason = kind === "provider" ? `${describeError(err)}, skipping the rest of ${entry.provider}` : describeError(err);
        this.log.warn(`[ai] ${entry.name} failed (${reason})${next ? ` → trying ${next.name}` : ""}`);
      }
    }

    const error = new Error(`All LLM models failed: ${failures.join("; ")}`);
    error.name = "LlmChainError";
    throw error;
  }
}

export function createOpenAiCompatible({ model, baseURL, apiKey }) {
  return new ChatOpenAI({
    model,
    apiKey,
    // The chain is the retry: fail fast and let the next model answer.
    maxRetries: 0,
    timeout: LLM_TIMEOUT_MS,
    // LangChain switches some model names to the Responses API on its own.
    // OmniRoute and Groq are used through chat completions only.
    useResponsesApi: false,
    // No temperature: some reasoning models reject any value but the default.
    configuration: { baseURL, defaultHeaders: { "X-Title": "CodeNexus" } },
  });
}

let model = null;

/** A chat model that supports bindTools(). Call llmConfigError() first. */
export function getChatModel() {
  if (model) return model;
  if (PROVIDER_NAMES.includes("mock")) {
    model = createMockModel();
    return model;
  }
  const entries = resolveChain().chain.map((e) => ({
    name: `${e.provider}:${e.model}`,
    provider: e.provider,
    model: createOpenAiCompatible(e),
  }));
  model = new FallbackChatModel(entries);
  return model;
}
