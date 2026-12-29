import crypto from "node:crypto";
import { spawn } from "node:child_process";
import type {
  AIModelDiscoveryResult,
  AIModelInfo,
  AIProviderConfig,
  AIProviderKind,
  AIProviderTestResult,
  AISettings,
  AgentRole,
  AgentRun,
  AgentStep,
  ModProject,
  Profile,
  ProviderErrorKind,
  ProviderWorkspaceAccess,
} from "../shared/types";
import { fail, nowIso } from "./http";
import { getAdapterForProject } from "./adapters";
import { defaultInstallRoot } from "./adapters/generic";
import { buildMashForgeContract, renderContractMarkdown } from "./agents/contract";
import { getAgentRole, isAgentRole, rolePrompt } from "./agents/roles";
import { resolveGame } from "./library";
import type { ModManager } from "./mods";
import type { Store } from "./store";
import type { WsHub } from "./ws";

export interface AIManagerOptions {
  store: Store;
  hub: WsHub;
  mods: ModManager;
  scanRoots?: import("./gameScan").ScanRoots;
}

export interface ProviderInput {
  id?: string;
  name?: string;
  kind?: AIProviderKind;
  baseUrl?: string;
  model?: string;
  apiKey?: string;
  clearApiKey?: boolean;
  headers?: Record<string, string>;
  temperature?: number;
  maxTokens?: number;
  contextLimit?: number;
  timeoutMs?: number;
  maxRetries?: number;
  workspaceAccess?: ProviderWorkspaceAccess;
  enabled?: boolean;
}

interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  toolCalls?: { id: string; name: string; arguments: string }[];
  toolCallId?: string;
}

interface ChatResult {
  text: string;
  toolCalls: { id: string; name: string; arguments: string }[];
}

interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

const PROVIDER_KINDS: AIProviderKind[] = ["openai", "openai-compatible", "anthropic", "ollama", "lmstudio"];

const DEFAULT_BASE_URLS: Record<AIProviderKind, string> = {
  openai: "https://api.openai.com/v1",
  "openai-compatible": "",
  anthropic: "https://api.anthropic.com",
  ollama: "http://127.0.0.1:11434/v1",
  lmstudio: "http://127.0.0.1:1234/v1",
};

const WORKSPACE_ACCESS: ProviderWorkspaceAccess[] = ["project", "read-only", "none"];

export class ProviderError extends Error {
  kind: ProviderErrorKind;
  code: string;
  status: number | null;
  retryable: boolean;
  suggestion: string;
  constructor(kind: ProviderErrorKind, message: string, options: { code?: string; status?: number | null; retryable?: boolean; suggestion?: string } = {}) {
    super(message);
    this.name = "ProviderError";
    this.kind = kind;
    this.code = options.code || kind.toUpperCase().replace(/-/g, "_");
    this.status = options.status ?? null;
    this.retryable = options.retryable ?? false;
    this.suggestion = options.suggestion || "";
  }
}

function suggestionForKind(kind: ProviderErrorKind, provider?: AIProviderConfig): string {
  switch (kind) {
    case "auth":
      return "Check the API key and provider permissions, then test the provider again.";
    case "quota":
      return "The provider reports a quota or billing limit. Add credits, switch to another configured provider, or use Copy to Agent (no provider needed).";
    case "rate-limit":
      return "The provider is rate limiting requests. Retry shortly, reduce context, or use an explicitly configured fallback provider or Copy to Agent.";
    case "unavailable":
      return provider?.kind === "ollama" || provider?.kind === "lmstudio"
        ? "The local provider is not reachable. Start Ollama or LM Studio and check the base URL."
        : "The provider is unavailable. Check the base URL and network, or use an explicitly configured fallback provider or Copy to Agent.";
    case "model":
      return "The model was not found. Discover models from the provider or check the model name.";
    case "context":
      return "The request exceeded the model context limit. Lower the context limit, shorten the prompt, or use a model with a larger context window.";
    case "timeout":
      return "The provider timed out. Increase the timeout, use a smaller model/context, or use an explicitly configured fallback provider or Copy to Agent.";
    case "network":
      return "Network error reaching the provider. Check the base URL, firewall, or local provider process.";
    case "invalid-response":
      return "The provider returned an unexpected response. Check that the base URL and provider kind match the endpoint.";
    default:
      return "Check the provider configuration, or use Copy to Agent (no provider needed).";
  }
}

export function classifyProviderError(err: unknown, provider?: AIProviderConfig): ProviderError {
  if (err instanceof ProviderError) {
    if (!err.suggestion) err.suggestion = suggestionForKind(err.kind, provider);
    return err;
  }
  const message = err instanceof Error ? err.message : String(err);
  const name = err instanceof Error ? err.name : "";
  if (name === "TimeoutError" || name === "AbortError" || /timed out|timeout/i.test(message)) {
    return new ProviderError("timeout", message || "Provider request timed out", { retryable: true, suggestion: suggestionForKind("timeout", provider) });
  }
  const httpMatch = /^Provider HTTP (\d{3}):\s*([\s\S]*)$/.exec(message);
  if (httpMatch) {
    const status = Number(httpMatch[1]);
    const body = httpMatch[2] || "";
    const lower = body.toLowerCase();
    let kind: ProviderErrorKind = "unknown";
    let retryable = false;
    if (status === 401 || status === 403) kind = "auth";
    else if (status === 402 || /insufficient_quota|quota|billing|credit|payment required|exceeded your current quota/.test(lower)) kind = "quota";
    else if (status === 429) {
      kind = "rate-limit";
      retryable = true;
    } else if (status === 404) kind = /model/.test(lower) ? "model" : "unavailable";
    else if (status === 400 && /context|token|too long|maximum context|max_tokens/.test(lower)) kind = "context";
    else if (status === 400 && /model/.test(lower)) kind = "model";
    else if (status >= 500) {
      kind = "unavailable";
      retryable = true;
    } else if (/model/.test(lower) && /not found|does not exist|unknown|invalid/.test(lower)) kind = "model";
    return new ProviderError(kind, message, {
      code: `HTTP_${status}`,
      status,
      retryable,
      suggestion: suggestionForKind(kind, provider),
    });
  }
  if (/invalid json|did not contain choices|unexpected response/i.test(message)) {
    return new ProviderError("invalid-response", message, { suggestion: suggestionForKind("invalid-response", provider) });
  }
  if (/fetch failed|econnrefused|enotfound|econnreset|etimedout|socket|network|connect/i.test(message)) {
    return new ProviderError("unavailable", message, { retryable: true, suggestion: suggestionForKind("unavailable", provider) });
  }
  return new ProviderError("unknown", message, { suggestion: suggestionForKind("unknown", provider) });
}

function estimateTokens(messages: ChatMessage[]): number {
  const chars = messages.reduce((sum, message) => sum + message.content.length + (message.toolCalls ? JSON.stringify(message.toolCalls).length : 0), 0);
  return Math.ceil(chars / 4);
}

export function enforceContextLimit(messages: ChatMessage[], contextLimit?: number): ChatMessage[] {
  if (!contextLimit || contextLimit <= 0) return messages;
  const maxChars = Math.max(500, Math.floor(contextLimit * 4 * 0.85));
  const note = `\n[Context was trimmed to fit the configured limit of ${contextLimit} tokens.]`;
  const target = Math.max(120, maxChars - note.length);
  let current = messages;
  const totalChars = () => current.reduce((sum, message) => sum + message.content.length + (message.toolCalls ? JSON.stringify(message.toolCalls).length : 0), 0);
  if (totalChars() <= maxChars) return messages;
  const next = messages.map((message) => ({ ...message, content: message.content }));
  current = next;
  const trimOldest = (role: ChatMessage["role"], keepChars: number) => {
    for (const message of next) {
      if (totalChars() <= target) return;
      if (message.role !== role) continue;
      if (message.content.length <= keepChars) continue;
      message.content = `${message.content.slice(0, keepChars)}\n[trimmed to fit the configured context limit]`;
    }
  };
  trimOldest("tool", 600);
  trimOldest("assistant", 1200);
  trimOldest("user", 2000);
  trimOldest("system", 4000);
  if (totalChars() > target) {
    const last = next[next.length - 1];
    if (last) {
      const others = totalChars() - last.content.length;
      const budget = Math.max(80, target - others - 60);
      if (last.content.length > budget) last.content = `${last.content.slice(0, budget)}\n[trimmed to fit the configured context limit]`;
    }
  }
  if (totalChars() > target) {
    const system = next.find((message) => message.role === "system");
    if (system) {
      const others = totalChars() - system.content.length;
      const budget = Math.max(80, target - others - 60);
      if (system.content.length > budget) system.content = `${system.content.slice(0, budget)}\n[trimmed to fit the configured context limit]`;
    }
  }
  if (totalChars() > target) {
    for (const message of next) {
      if (totalChars() <= target) break;
      if (message.role === "system") continue;
      const excess = totalChars() - target;
      if (message.content.length > excess + 20) {
        message.content = `${message.content.slice(0, Math.max(20, message.content.length - excess - 20))}\n[trimmed]`;
      }
    }
  }
  const system = next.find((message) => message.role === "system");
  if (system && !system.content.includes("trimmed to fit the configured limit")) {
    const room = maxChars - totalChars();
    if (room >= note.length) {
      system.content += note;
    } else {
      const keep = Math.max(0, system.content.length - (note.length - room));
      system.content = `${system.content.slice(0, keep)}${note}`;
    }
  }
  return next;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function providerTimeout(provider: AIProviderConfig): number {
  return typeof provider.timeoutMs === "number" && provider.timeoutMs >= 1000 ? provider.timeoutMs : 180_000;
}

function openaiModelsUrl(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, "");
  if (trimmed.endsWith("/models")) return trimmed;
  if (/\/v\d+$/.test(trimmed)) return `${trimmed}/models`;
  return `${trimmed}/v1/models`;
}

function ollamaTagsUrl(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, "");
  if (trimmed.endsWith("/api/tags")) return trimmed;
  const root = trimmed.replace(/\/v1$/, "");
  return `${root}/api/tags`;
}

function lmstudioModelsUrl(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, "");
  if (trimmed.endsWith("/api/v0/models")) return trimmed;
  const root = trimmed.replace(/\/v1$/, "");
  return `${root}/api/v0/models`;
}

const AGENT_TOOLS: ToolDefinition[] = [
  {
    name: "list_files",
    description: "List every file in the current mod project.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "read_file",
    description: "Read a UTF-8 text file from the mod project.",
    parameters: {
      type: "object",
      properties: { path: { type: "string", description: "Project-relative path" } },
      required: ["path"],
      additionalProperties: false,
    },
  },
  {
    name: "write_file",
    description: "Create or overwrite a UTF-8 text file in the mod project. Use this for real multi-file edits.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Project-relative path" },
        content: { type: "string", description: "Full file contents" },
      },
      required: ["path", "content"],
      additionalProperties: false,
    },
  },
  {
    name: "delete_file",
    description: "Delete a file from the mod project.",
    parameters: {
      type: "object",
      properties: { path: { type: "string", description: "Project-relative path" } },
      required: ["path"],
      additionalProperties: false,
    },
  },
  {
    name: "run_command",
    description: "Run a build or test command inside the mod project folder. Returns exit code and output.",
    parameters: {
      type: "object",
      properties: {
        command: { type: "string", description: "Command line to run in the project folder" },
      },
      required: ["command"],
      additionalProperties: false,
    },
  },
  {
    name: "validate_project",
    description: "Validate the project manifest, files, dependencies, and game compatibility.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "build_project",
    description: "Run the game adapter build step (for example zip a resource pack or build a SMAPI mod).",
    parameters: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "finish",
    description: "Finish the run and report what changed.",
    parameters: {
      type: "object",
      properties: { summary: { type: "string", description: "Short summary of changes and test results" } },
      required: ["summary"],
      additionalProperties: false,
    },
  },
];

function sanitizeProvider(provider: AIProviderConfig): AIProviderConfig {
  const key = provider.apiKey || "";
  return {
    ...provider,
    apiKey: "",
    hasApiKey: Boolean(key),
    apiKeyPreview: key ? `${key.slice(0, 4)}…${key.slice(-4)}` : null,
  };
}

function normalizeBaseUrl(kind: AIProviderKind, raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return DEFAULT_BASE_URLS[kind];
  return trimmed;
}

function openaiUrl(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, "");
  if (trimmed.endsWith("/chat/completions")) return trimmed;
  if (/\/v\d+$/.test(trimmed)) return `${trimmed}/chat/completions`;
  return `${trimmed}/v1/chat/completions`;
}

function anthropicUrl(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, "");
  if (trimmed.endsWith("/v1/messages")) return trimmed;
  if (trimmed.endsWith("/v1")) return `${trimmed}/messages`;
  return `${trimmed}/v1/messages`;
}

function parseArgs(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw || "{}") as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

async function chatOpenAI(provider: AIProviderConfig, messages: ChatMessage[], tools: ToolDefinition[]): Promise<ChatResult> {
  const url = openaiUrl(normalizeBaseUrl(provider.kind, provider.baseUrl));
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(provider.headers || {}),
  };
  if (provider.apiKey) headers.Authorization = `Bearer ${provider.apiKey}`;
  const body: Record<string, unknown> = {
    model: provider.model,
    messages: messages.map((message) => {
      if (message.role === "assistant") {
        return {
          role: "assistant",
          content: message.content || null,
          ...(message.toolCalls && message.toolCalls.length > 0
            ? {
                tool_calls: message.toolCalls.map((call) => ({
                  id: call.id,
                  type: "function",
                  function: { name: call.name, arguments: call.arguments },
                })),
              }
            : {}),
        };
      }
      if (message.role === "tool") {
        return { role: "tool", tool_call_id: message.toolCallId, content: message.content };
      }
      return { role: message.role, content: message.content };
    }),
  };
  if (tools.length > 0) {
    body.tools = tools.map((tool) => ({
      type: "function",
      function: { name: tool.name, description: tool.description, parameters: tool.parameters },
    }));
    body.tool_choice = "auto";
  }
  if (typeof provider.temperature === "number") body.temperature = provider.temperature;
  if (typeof provider.maxTokens === "number") body.max_tokens = provider.maxTokens;
  const res = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(providerTimeout(provider)),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Provider HTTP ${res.status}: ${text.slice(0, 500)}`);
  let data: any;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`Provider returned invalid JSON: ${text.slice(0, 300)}`);
  }
  const message = data?.choices?.[0]?.message;
  if (!message) throw new Error("Provider response did not contain choices[0].message");
  const toolCalls = Array.isArray(message.tool_calls)
    ? message.tool_calls
        .filter((call: any) => call && call.function && typeof call.function.name === "string")
        .map((call: any) => ({
          id: typeof call.id === "string" ? call.id : crypto.randomUUID(),
          name: call.function.name,
          arguments: typeof call.function.arguments === "string" ? call.function.arguments : JSON.stringify(call.function.arguments ?? {}),
        }))
    : [];
  return { text: typeof message.content === "string" ? message.content : "", toolCalls };
}

async function chatAnthropic(provider: AIProviderConfig, messages: ChatMessage[], tools: ToolDefinition[]): Promise<ChatResult> {
  const url = anthropicUrl(normalizeBaseUrl(provider.kind, provider.baseUrl));
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "anthropic-version": "2023-06-01",
    ...(provider.headers || {}),
  };
  if (provider.apiKey) headers["x-api-key"] = provider.apiKey;
  const system = messages.filter((message) => message.role === "system").map((message) => message.content).join("\n\n");
  const converted: any[] = [];
  for (const message of messages) {
    if (message.role === "system") continue;
    if (message.role === "tool") {
      const block = { type: "tool_result", tool_use_id: message.toolCallId, content: message.content };
      const last = converted[converted.length - 1];
      if (last && last.role === "user" && Array.isArray(last.content)) last.content.push(block);
      else converted.push({ role: "user", content: [block] });
      continue;
    }
    if (message.role === "assistant") {
      const blocks: any[] = [];
      if (message.content) blocks.push({ type: "text", text: message.content });
      for (const call of message.toolCalls || []) {
        blocks.push({ type: "tool_use", id: call.id, name: call.name, input: parseArgs(call.arguments) });
      }
      if (blocks.length > 0) converted.push({ role: "assistant", content: blocks });
      continue;
    }
    converted.push({ role: "user", content: [{ type: "text", text: message.content }] });
  }
  const body: Record<string, unknown> = {
    model: provider.model,
    max_tokens: provider.maxTokens || 4096,
    system,
    messages: converted,
  };
  if (tools.length > 0) {
    body.tools = tools.map((tool) => ({ name: tool.name, description: tool.description, input_schema: tool.parameters }));
  }
  if (typeof provider.temperature === "number") body.temperature = provider.temperature;
  const res = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(providerTimeout(provider)),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Provider HTTP ${res.status}: ${text.slice(0, 500)}`);
  let data: any;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`Provider returned invalid JSON: ${text.slice(0, 300)}`);
  }
  const blocks = Array.isArray(data?.content) ? data.content : [];
  const textParts: string[] = [];
  const toolCalls: ChatResult["toolCalls"] = [];
  for (const block of blocks) {
    if (block?.type === "text" && typeof block.text === "string") textParts.push(block.text);
    if (block?.type === "tool_use" && typeof block.name === "string") {
      toolCalls.push({
        id: typeof block.id === "string" ? block.id : crypto.randomUUID(),
        name: block.name,
        arguments: JSON.stringify(block.input ?? {}),
      });
    }
  }
  return { text: textParts.join("\n"), toolCalls };
}

async function chatCompletion(provider: AIProviderConfig, messages: ChatMessage[], tools: ToolDefinition[]): Promise<ChatResult> {
  const limited = enforceContextLimit(messages, provider.contextLimit);
  const maxRetries = Math.max(0, Math.min(5, provider.maxRetries ?? 0));
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      if (provider.kind === "anthropic") return await chatAnthropic(provider, limited, tools);
      return await chatOpenAI(provider, limited, tools);
    } catch (err) {
      const classified = classifyProviderError(err, provider);
      lastError = classified;
      if (!classified.retryable || attempt >= maxRetries) throw classified;
      await sleep(Math.min(2000, 300 * 2 ** attempt));
    }
  }
  throw lastError;
}

function runShell(command: string, cwd: string, timeoutMs = 90_000): Promise<{ exitCode: number | null; output: string }> {
  return new Promise((resolve) => {
    let output = "";
    let settled = false;
    const child = spawn(command, { cwd, shell: true, windowsHide: true });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        child.kill();
      } catch {
        // ignore
      }
      resolve({ exitCode: null, output: `${output}\n[timed out after ${timeoutMs}ms]`.trim() });
    }, timeoutMs);
    child.stdout?.on("data", (chunk) => {
      output += chunk.toString();
      if (output.length > 30_000) output = output.slice(-30_000);
    });
    child.stderr?.on("data", (chunk) => {
      output += chunk.toString();
      if (output.length > 30_000) output = output.slice(-30_000);
    });
    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ exitCode: null, output: `${output}\n${err.message}`.trim() });
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ exitCode: code, output: output.trim() });
    });
  });
}

export class AIManager {
  private readonly store: Store;
  private readonly hub: WsHub;
  private readonly mods: ModManager;
  private readonly scanRoots?: import("./gameScan").ScanRoots;
  private readonly cancelled = new Set<string>();

  constructor(options: AIManagerOptions) {
    this.store = options.store;
    this.hub = options.hub;
    this.mods = options.mods;
    this.scanRoots = options.scanRoots;
  }

  listProviders(profileId: string): AIProviderConfig[] {
    return this.store.getAIProviders(profileId).map(sanitizeProvider);
  }

  private rawProvider(profileId: string, id: string): AIProviderConfig | undefined {
    return this.store.getAIProviders(profileId).find((provider) => provider.id === id);
  }

  upsertProvider(profileId: string, input: ProviderInput): AIProviderConfig {
    const providers = this.store.getAIProviders(profileId);
    const existing = input.id ? providers.find((provider) => provider.id === input.id) : undefined;
    const kind = (input.kind ?? existing?.kind ?? "openai-compatible") as AIProviderKind;
    if (!PROVIDER_KINDS.includes(kind)) fail(400, "INVALID_INPUT", `kind must be one of ${PROVIDER_KINDS.join(", ")}`);
    const baseUrl = normalizeBaseUrl(kind, input.baseUrl ?? existing?.baseUrl ?? "");
    if (!baseUrl) fail(400, "INVALID_INPUT", "baseUrl is required for this provider kind");
    try {
      const parsed = new URL(baseUrl);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("bad protocol");
    } catch {
      fail(400, "INVALID_INPUT", "baseUrl must be a valid http(s) URL");
    }
    const model = (input.model ?? existing?.model ?? "").trim();
    if (!model) fail(400, "INVALID_INPUT", "model is required");
    const now = nowIso();
    const apiKey = input.clearApiKey ? "" : input.apiKey !== undefined ? input.apiKey.trim() : existing?.apiKey || "";
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(input.headers ?? existing?.headers ?? {})) {
      if (typeof value === "string" && key.trim()) headers[key.trim()] = value;
    }
    const workspaceAccess: ProviderWorkspaceAccess =
      input.workspaceAccess && WORKSPACE_ACCESS.includes(input.workspaceAccess)
        ? input.workspaceAccess
        : existing?.workspaceAccess || "project";
    const provider: AIProviderConfig = {
      id: existing?.id || crypto.randomUUID(),
      name: (input.name ?? existing?.name ?? `${kind} provider`).trim().slice(0, 60) || "AI provider",
      kind,
      baseUrl,
      model: model.slice(0, 120),
      apiKey,
      headers,
      temperature: typeof input.temperature === "number" ? Math.max(0, Math.min(2, input.temperature)) : existing?.temperature,
      maxTokens: typeof input.maxTokens === "number" ? Math.max(64, Math.min(128_000, Math.round(input.maxTokens))) : existing?.maxTokens,
      contextLimit:
        typeof input.contextLimit === "number"
          ? Math.max(512, Math.min(2_000_000, Math.round(input.contextLimit)))
          : existing?.contextLimit,
      timeoutMs:
        typeof input.timeoutMs === "number"
          ? Math.max(1000, Math.min(600_000, Math.round(input.timeoutMs)))
          : existing?.timeoutMs,
      maxRetries:
        typeof input.maxRetries === "number"
          ? Math.max(0, Math.min(5, Math.round(input.maxRetries)))
          : existing?.maxRetries,
      workspaceAccess,
      enabled: input.enabled ?? existing?.enabled ?? true,
      createdAt: existing?.createdAt || now,
      updatedAt: now,
    };
    if (existing) providers[providers.indexOf(existing)] = provider;
    else providers.push(provider);
    this.store.setAIProviders(profileId, providers);
    const settings = this.store.getAISettings(profileId);
    if (!settings.defaultProviderId) this.store.updateAISettings(profileId, { defaultProviderId: provider.id });
    return sanitizeProvider(provider);
  }

  deleteProvider(profileId: string, id: string): void {
    const providers = this.store.getAIProviders(profileId);
    const next = providers.filter((provider) => provider.id !== id);
    if (next.length === providers.length) fail(404, "PROVIDER_NOT_FOUND", "AI provider not found");
    this.store.setAIProviders(profileId, next);
    const settings = this.store.getAISettings(profileId);
    const patch: Partial<AISettings> = {};
    if (settings.defaultProviderId === id) patch.defaultProviderId = next[0]?.id ?? null;
    if (settings.fallbackProviderId === id) patch.fallbackProviderId = null;
    if (Object.keys(patch).length > 0) this.store.updateAISettings(profileId, patch);
  }

  getSettings(profileId: string): AISettings {
    return this.store.getAISettings(profileId);
  }

  updateSettings(profileId: string, patch: Partial<AISettings>): AISettings {
    const next: Partial<AISettings> = {};
    if (patch.defaultProviderId !== undefined) {
      if (patch.defaultProviderId && !this.rawProvider(profileId, patch.defaultProviderId)) fail(404, "PROVIDER_NOT_FOUND", "AI provider not found");
      next.defaultProviderId = patch.defaultProviderId;
    }
    if (typeof patch.allowCommands === "boolean") next.allowCommands = patch.allowCommands;
    if (typeof patch.maxIterations === "number") next.maxIterations = Math.max(1, Math.min(30, Math.round(patch.maxIterations)));
    if (patch.defaultAgentId !== undefined) next.defaultAgentId = patch.defaultAgentId || "builtin";
    if (patch.fallbackProviderId !== undefined) {
      if (patch.fallbackProviderId && !this.rawProvider(profileId, patch.fallbackProviderId)) fail(404, "PROVIDER_NOT_FOUND", "Fallback AI provider not found");
      next.fallbackProviderId = patch.fallbackProviderId;
    }
    if (typeof patch.allowFallback === "boolean") next.allowFallback = patch.allowFallback;
    if (patch.defaultRole !== undefined) {
      if (!isAgentRole(patch.defaultRole)) fail(400, "INVALID_INPUT", "defaultRole must be researcher, designer, developer, tester, or reviewer");
      next.defaultRole = patch.defaultRole;
    }
    return this.store.updateAISettings(profileId, next);
  }

  private fallbackProvider(profileId: string, current: AIProviderConfig): AIProviderConfig | null {
    const settings = this.store.getAISettings(profileId);
    if (!settings.allowFallback || !settings.fallbackProviderId) return null;
    if (settings.fallbackProviderId === current.id) return null;
    const fallback = this.rawProvider(profileId, settings.fallbackProviderId);
    if (!fallback || !fallback.enabled) return null;
    return fallback;
  }

  async discoverModels(
    profileId: string,
    input: { kind?: AIProviderKind; baseUrl?: string; apiKey?: string; providerId?: string } = {},
  ): Promise<AIModelDiscoveryResult> {
    const provider = input.providerId ? this.rawProvider(profileId, input.providerId) : undefined;
    if (input.providerId && !provider) fail(404, "PROVIDER_NOT_FOUND", "AI provider not found");
    const kind = (input.kind ?? provider?.kind ?? "ollama") as AIProviderKind;
    if (!PROVIDER_KINDS.includes(kind)) fail(400, "INVALID_INPUT", `kind must be one of ${PROVIDER_KINDS.join(", ")}`);
    const baseUrl = normalizeBaseUrl(kind, input.baseUrl ?? provider?.baseUrl ?? "");
    if (!baseUrl) fail(400, "INVALID_INPUT", "baseUrl is required to discover models");
    try {
      const parsed = new URL(baseUrl);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("bad protocol");
    } catch {
      fail(400, "INVALID_INPUT", "baseUrl must be a valid http(s) URL");
    }
    const apiKey = input.apiKey ?? provider?.apiKey ?? "";
    const headers: Record<string, string> = { ...(provider?.headers || {}) };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    const timeoutMs = Math.min(provider?.timeoutMs || 15_000, 20_000);
    const tryFetch = async (url: string): Promise<{ ok: boolean; data?: any; status?: number; text?: string; error?: unknown }> => {
      try {
        const res = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
        const text = await res.text();
        if (!res.ok) return { ok: false, status: res.status, text };
        try {
          return { ok: true, data: JSON.parse(text) };
        } catch {
          return { ok: false, status: res.status, text: "Provider returned invalid JSON" };
        }
      } catch (err) {
        return { ok: false, error: err };
      }
    };
    const parseOpenAI = (data: any): AIModelInfo[] => {
      const list = Array.isArray(data?.data) ? data.data : Array.isArray(data?.models) ? data.models : [];
      return list
        .filter((item: any) => item && typeof item === "object")
        .map((item: any) => ({
          id: String(item.id ?? item.name ?? item.model ?? ""),
          name: typeof item.name === "string" ? item.name : undefined,
          sizeBytes: typeof item.size === "number" ? item.size : null,
          contextLength: typeof item.context_length === "number" ? item.context_length : typeof item.max_context_length === "number" ? item.max_context_length : typeof item.loaded_context_length === "number" ? item.loaded_context_length : null,
          modifiedAt: typeof item.modified_at === "string" ? item.modified_at : typeof item.created === "number" ? new Date(item.created * 1000).toISOString() : null,
        }))
        .filter((item: AIModelInfo) => item.id);
    };
    const parseOllama = (data: any): AIModelInfo[] => {
      const list = Array.isArray(data?.models) ? data.models : [];
      return list
        .filter((item: any) => item && typeof item === "object")
        .map((item: any) => ({
          id: String(item.name ?? item.model ?? ""),
          name: typeof item.name === "string" ? item.name : undefined,
          sizeBytes: typeof item.size === "number" ? item.size : null,
          contextLength: typeof item.details?.context_length === "number" ? item.details.context_length : null,
          modifiedAt: typeof item.modified_at === "string" ? item.modified_at : null,
        }))
        .filter((item: AIModelInfo) => item.id);
    };
    const endpoints: { url: string; parse: (data: any) => AIModelInfo[] }[] = [];
    if (kind === "ollama") {
      endpoints.push({ url: ollamaTagsUrl(baseUrl), parse: parseOllama });
      endpoints.push({ url: openaiModelsUrl(baseUrl), parse: parseOpenAI });
    } else if (kind === "lmstudio") {
      endpoints.push({ url: openaiModelsUrl(baseUrl), parse: parseOpenAI });
      endpoints.push({ url: lmstudioModelsUrl(baseUrl), parse: parseOpenAI });
    } else {
      endpoints.push({ url: openaiModelsUrl(baseUrl), parse: parseOpenAI });
    }
    let lastError: unknown = null;
    let lastStatus: number | null = null;
    let lastText = "";
    for (const endpoint of endpoints) {
      const result = await tryFetch(endpoint.url);
      if (result.ok) {
        const models = endpoint.parse(result.data);
        return { ok: true, models, endpoint: endpoint.url, error: null, errorKind: null, suggestion: null };
      }
      if (result.error) lastError = result.error;
      else {
        lastStatus = result.status ?? null;
        lastText = result.text || "";
        lastError = new Error(`Provider HTTP ${result.status}: ${(result.text || "").slice(0, 500)}`);
      }
    }
    const classified = classifyProviderError(lastError, provider || { ...({} as AIProviderConfig), kind, baseUrl, model: "" });
    return {
      ok: false,
      models: [],
      endpoint: endpoints[0]?.url || null,
      error: classified.message,
      errorKind: classified.kind,
      suggestion: classified.suggestion || (kind === "ollama" ? "Start Ollama and check http://127.0.0.1:11434." : kind === "lmstudio" ? "Start LM Studio's local server and check http://127.0.0.1:1234/v1." : "Check the base URL and API key."),
    };
  }

  async testProvider(profileId: string, id: string): Promise<AIProviderTestResult> {
    const provider = this.rawProvider(profileId, id);
    if (!provider) fail(404, "PROVIDER_NOT_FOUND", "AI provider not found");
    const started = Date.now();
    const fallback = this.fallbackProvider(profileId, provider);
    try {
      const result = await chatCompletion(
        provider,
        [
          { role: "system", content: "You are a connectivity test. Reply with the single word OK." },
          { role: "user", content: "Reply with OK." },
        ],
        [],
      );
      return {
        ok: true,
        text: result.text || "(empty response)",
        latencyMs: Date.now() - started,
        errorKind: null,
        errorCode: null,
        suggestion: null,
        fallbackProviderId: fallback?.id ?? null,
        fallbackProviderName: fallback?.name ?? null,
        copyToAgentAvailable: true,
      };
    } catch (err) {
      const classified = classifyProviderError(err, provider);
      const text = `${classified.message}${classified.suggestion ? ` — ${classified.suggestion}` : ""}`;
      return {
        ok: false,
        text,
        latencyMs: Date.now() - started,
        errorKind: classified.kind,
        errorCode: classified.code,
        suggestion: classified.suggestion,
        fallbackProviderId: fallback?.id ?? null,
        fallbackProviderName: fallback?.name ?? null,
        copyToAgentAvailable: true,
      };
    }
  }

  listRuns(profileId: string, projectId?: string): AgentRun[] {
    return this.store.getAgentRuns(profileId, projectId);
  }

  getRun(profileId: string, runId: string): AgentRun {
    const run = this.store.findAgentRun(profileId, runId);
    if (!run) fail(404, "RUN_NOT_FOUND", "Agent run not found");
    return run;
  }

  startRun(profile: Profile, projectId: string, input: { prompt: string; providerId?: string; role?: AgentRole }): AgentRun {
    const project = this.mods.getProject(profile, projectId);
    const settings = this.store.getAISettings(profile.id);
    const providerId = input.providerId || settings.defaultProviderId || this.store.getAIProviders(profile.id).find((p) => p.enabled)?.id;
    if (!providerId) {
      fail(400, "NO_AI_PROVIDER", "No AI provider configured. Use Copy to Agent (no provider needed) or add a provider in Settings → AI & modding.");
    }
    const provider = this.rawProvider(profile.id, providerId);
    if (!provider) fail(404, "PROVIDER_NOT_FOUND", "AI provider not found");
    if (!provider.enabled) fail(400, "PROVIDER_DISABLED", "This AI provider is disabled");
    const role = isAgentRole(input.role) ? input.role : isAgentRole(settings.defaultRole) ? settings.defaultRole : undefined;
    const now = nowIso();
    const run: AgentRun = {
      id: crypto.randomUUID(),
      projectId: project.id,
      profileId: profile.id,
      providerId: provider.id,
      providerName: provider.name,
      model: provider.model,
      prompt: input.prompt.trim().slice(0, 8000),
      status: "queued",
      createdAt: now,
      updatedAt: now,
      finishedAt: null,
      steps: [],
      filesChanged: [],
      summary: null,
      error: null,
      revisionId: null,
      agentId: "builtin",
      agentKind: "builtin",
      external: false,
      contractVersion: 1,
      role,
      errorKind: null,
      errorCode: null,
      suggestion: null,
      fallbackUsed: false,
      fallbackProviderId: null,
      fallbackProviderName: null,
    };
    this.store.addAgentRun(run);
    this.emit(run);
    void this.executeRun(profile, project, run, provider).catch((err) => {
      const classified = classifyProviderError(err, provider);
      run.status = "failed";
      run.error = `${classified.message}${classified.suggestion ? ` Suggestion: ${classified.suggestion}` : ""}`;
      run.errorKind = classified.kind;
      run.errorCode = classified.code;
      run.suggestion = classified.suggestion || null;
      run.updatedAt = nowIso();
      run.finishedAt = nowIso();
      this.addStep(run, { type: "error", title: `Agent run failed (${classified.kind})`, detail: run.error });
      this.emit(run);
    });
    return run;
  }

  cancelRun(profileId: string, runId: string): AgentRun {
    const run = this.getRun(profileId, runId);
    if (run.status === "queued" || run.status === "running") {
      this.cancelled.add(run.id);
      run.status = "cancelled";
      run.updatedAt = nowIso();
      run.finishedAt = nowIso();
      this.addStep(run, { type: "message", title: "Cancelled by user" });
      this.emit(run);
    }
    return run;
  }

  private emit(run: AgentRun): void {
    this.hub.sendToProfile(run.profileId, { type: "agent:update", run: { ...run, steps: [...run.steps] } });
  }

  private addStep(run: AgentRun, step: Omit<AgentStep, "id" | "index" | "createdAt">): AgentStep {
    const full: AgentStep = {
      id: crypto.randomUUID(),
      index: run.steps.length,
      createdAt: nowIso(),
      ...step,
    };
    run.steps.push(full);
    run.updatedAt = nowIso();
    this.emit(run);
    return full;
  }

  private async executeRun(profile: Profile, project: ModProject, run: AgentRun, provider: AIProviderConfig): Promise<void> {
    if (run.status === "cancelled") return;
    run.status = "running";
    run.updatedAt = nowIso();
    this.emit(run);
    const revision = await this.mods.snapshotProject(project, `Before AI run: ${run.prompt.slice(0, 60)}`, run.id);
    run.revisionId = revision.id;
    this.addStep(run, { type: "inspect", title: "Snapshot saved", detail: `Revision ${revision.id.slice(0, 8)} can be restored from History.` });
    const settings = this.store.getAISettings(profile.id);
    const maxIterations = settings.maxIterations || 12;
    const freshProject = await this.mods.getProjectDetail(profile, project.id);
    const game = await resolveGame(this.store, profile, freshProject.gameSlug, this.scanRoots);
    const adapter = getAdapterForProject(freshProject);
    const compatibility = adapter.compatibility(game, freshProject);
    const contract = buildMashForgeContract({
      project: freshProject,
      game,
      prompt: run.prompt || "Improve this mod project and make sure it validates and builds.",
      compatibility,
      adapterName: adapter.name,
      installRoot: freshProject.manifest.installRoot || defaultInstallRoot(game.slug),
    });
    const roleDef = run.role ? getAgentRole(run.role) : null;
    const system = [
      "You are the MashForge built-in coding agent. You edit real mod projects on the user's PC through tools.",
      "Follow the MashForge Task Contract below. It is the same contract every connected agent receives.",
      "Always inspect the project first, make concrete file changes with write_file, validate/build, and finish with a summary.",
      "Never claim a file changed unless you called write_file. Keep changes reversible and inside the project folder.",
      settings.allowCommands ? "Shell commands are allowed inside the project folder." : "Shell commands are disabled by the user; use validate_project and build_project instead.",
      `Workspace access for this provider: ${provider.workspaceAccess || "project"}.`,
      roleDef ? `\n${rolePrompt(roleDef, run.prompt || "Complete the requested task.")}` : "",
      "",
      renderContractMarkdown(contract, "system-prompt"),
    ].join("\n");
    const messages: ChatMessage[] = [
      { role: "system", content: system },
      { role: "user", content: run.prompt || "Improve this mod project and make sure it validates and builds." },
    ];
    let summary = "";
    let completed = false;
    let activeProvider = provider;
    let fallbackUsed = false;
    const isCancelled = () => this.cancelled.has(run.id) || (run.status as string) === "cancelled";
    for (let iteration = 0; iteration < maxIterations; iteration += 1) {
      if (isCancelled()) {
        run.status = "cancelled";
        run.finishedAt = nowIso();
        run.updatedAt = nowIso();
        this.emit(run);
        return;
      }
      this.addStep(run, { type: "plan", title: `Model turn ${iteration + 1}`, detail: `${activeProvider.name} · ${activeProvider.model}` });
      let result: ChatResult;
      for (;;) {
        try {
          result = await chatCompletion(activeProvider, messages, AGENT_TOOLS);
          break;
        } catch (err) {
          const classified = classifyProviderError(err, activeProvider);
          if (!fallbackUsed) {
            const fallback = this.fallbackProvider(profile.id, activeProvider);
            if (fallback) {
              fallbackUsed = true;
              run.fallbackUsed = true;
              run.fallbackProviderId = fallback.id;
              run.fallbackProviderName = fallback.name;
              this.addStep(run, {
                type: "message",
                title: "Switched to configured fallback provider",
                detail: `${activeProvider.name} failed (${classified.kind}: ${classified.message}). Using explicitly configured fallback ${fallback.name} · ${fallback.model}.`,
              });
              activeProvider = fallback;
              continue;
            }
          }
          throw classified;
        }
      }
      if (result.text) {
        this.addStep(run, { type: "message", title: "Assistant", detail: result.text.slice(0, 4000) });
      }
      if (result.toolCalls.length === 0) {
        summary = result.text || "Agent finished without tool calls.";
        completed = true;
        break;
      }
      messages.push({ role: "assistant", content: result.text, toolCalls: result.toolCalls });
      for (const call of result.toolCalls) {
        if (isCancelled()) {
          run.status = "cancelled";
          run.finishedAt = nowIso();
          run.updatedAt = nowIso();
          this.emit(run);
          return;
        }
        const args = parseArgs(call.arguments);
        const output = await this.executeTool(run, profile, project, call.name, args, settings.allowCommands, activeProvider.workspaceAccess || "project");
        messages.push({ role: "tool", toolCallId: call.id, content: output });
        if (call.name === "finish") {
          summary = typeof args.summary === "string" ? args.summary : output;
          completed = true;
          break;
        }
      }
      if (completed) break;
    }
    if (!completed && !isCancelled()) {
      run.status = "failed";
      run.error = `Agent reached the ${maxIterations}-turn limit without finishing.`;
      run.finishedAt = nowIso();
      run.updatedAt = nowIso();
      this.addStep(run, { type: "error", title: "Turn limit reached", detail: run.error });
      this.emit(run);
      return;
    }
    if (isCancelled()) return;
    await this.mods.getProjectDetail(profile, project.id);
    run.status = "completed";
    run.summary = summary;
    run.finishedAt = nowIso();
    run.updatedAt = nowIso();
    this.addStep(run, { type: "done", title: "Run complete", detail: summary.slice(0, 4000) });
    this.emit(run);
  }

  private async executeTool(
    run: AgentRun,
    profile: Profile,
    project: ModProject,
    name: string,
    args: Record<string, unknown>,
    allowCommands: boolean,
    workspaceAccess: ProviderWorkspaceAccess = "project",
  ): Promise<string> {
    try {
      if (name === "list_files") {
        if (workspaceAccess === "none") return "ERROR: workspace access is disabled for this provider.";
        const files = project.files.map((file) => file.path);
        this.addStep(run, { type: "inspect", title: "Listed project files", detail: `${files.length} files` });
        return JSON.stringify(files);
      }
      if (name === "read_file") {
        if (workspaceAccess === "none") return "ERROR: workspace access is disabled for this provider.";
        const rel = typeof args.path === "string" ? args.path : "";
        const file = await this.mods.readFile(profile, project.id, rel);
        this.addStep(run, { type: "read", title: `Read ${file.path}`, path: file.path, detail: `${file.sizeBytes} bytes` });
        return file.content.slice(0, 20_000);
      }
      if (name === "write_file") {
        if (workspaceAccess !== "project") {
          this.addStep(run, { type: "error", title: "Write blocked", detail: `Workspace access is ${workspaceAccess}; file edits are not allowed.` });
          return `ERROR: workspace access is ${workspaceAccess}; file edits are not allowed.`;
        }
        const rel = typeof args.path === "string" ? args.path : "";
        const content = typeof args.content === "string" ? args.content : "";
        await this.mods.writeFile(profile, project.id, rel, content);
        if (!run.filesChanged.includes(rel)) run.filesChanged.push(rel);
        this.addStep(run, { type: "write", title: `Wrote ${rel}`, path: rel, detail: `${Buffer.byteLength(content)} bytes` });
        return `Wrote ${rel} (${Buffer.byteLength(content)} bytes)`;
      }
      if (name === "delete_file") {
        if (workspaceAccess !== "project") {
          this.addStep(run, { type: "error", title: "Delete blocked", detail: `Workspace access is ${workspaceAccess}; file edits are not allowed.` });
          return `ERROR: workspace access is ${workspaceAccess}; file edits are not allowed.`;
        }
        const rel = typeof args.path === "string" ? args.path : "";
        await this.mods.deleteFile(profile, project.id, rel);
        if (!run.filesChanged.includes(rel)) run.filesChanged.push(rel);
        this.addStep(run, { type: "delete", title: `Deleted ${rel}`, path: rel });
        return `Deleted ${rel}`;
      }
      if (name === "run_command") {
        if (workspaceAccess !== "project") {
          this.addStep(run, { type: "error", title: "Command blocked", detail: `Workspace access is ${workspaceAccess}; shell commands are not allowed.` });
          return `ERROR: workspace access is ${workspaceAccess}; shell commands are not allowed.`;
        }
        if (!allowCommands) {
          this.addStep(run, { type: "error", title: "Command blocked", detail: "Shell commands are disabled in Settings → AI & modding." });
          return "ERROR: shell commands are disabled by the user.";
        }
        const command = typeof args.command === "string" ? args.command : "";
        if (!command.trim()) return "ERROR: command is required";
        const result = await runShell(command, project.dir);
        this.addStep(run, {
          type: "shell",
          title: `Ran: ${command.slice(0, 120)}`,
          command,
          exitCode: result.exitCode,
          output: result.output.slice(0, 4000),
        });
        return `exitCode=${result.exitCode}\n${result.output}`;
      }
      if (name === "validate_project") {
        if (workspaceAccess === "none") return "ERROR: workspace access is disabled for this provider.";
        const validation = await this.mods.validateProject(profile, project.id);
        this.addStep(run, {
          type: "validate",
          title: validation.ok ? "Validation passed" : "Validation failed",
          detail: [...validation.errors, ...validation.warnings].join("; ").slice(0, 2000),
        });
        return JSON.stringify(validation);
      }
      if (name === "build_project") {
        if (workspaceAccess === "none") return "ERROR: workspace access is disabled for this provider.";
        const build = await this.mods.buildProject(profile, project.id);
        this.addStep(run, {
          type: "build",
          title: build.ok ? "Build succeeded" : "Build failed",
          detail: build.log.slice(0, 2000),
        });
        return JSON.stringify(build);
      }
      if (name === "finish") {
        const summary = typeof args.summary === "string" ? args.summary : "Finished";
        this.addStep(run, { type: "message", title: "Finish requested", detail: summary.slice(0, 2000) });
        return `Finished: ${summary}`;
      }
      return `ERROR: unknown tool ${name}`;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.addStep(run, { type: "error", title: `Tool failed: ${name}`, detail: message });
      return `ERROR: ${message}`;
    }
  }
}
