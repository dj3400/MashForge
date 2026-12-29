import crypto from "node:crypto";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawnSync, type ChildProcess } from "node:child_process";
import type {
  AgentBridgeTaskDetail,
  AgentCapabilities,
  AgentInstructionStyle,
  AgentIntegration,
  AgentKind,
  AgentManagerState,
  AgentPermissions,
  AgentProviderStatus,
  AgentRun,
  AgentStep,
  DetectedAgent,
  ExternalAgentConfig,
  ModProject,
  Profile,
} from "../../shared/types";
import { getAdapterForProject } from "../adapters";
import { defaultInstallRoot } from "../adapters/generic";
import { listFilesRecursive, safeJoin } from "../adapters/util";
import { fail, nowIso } from "../http";
import { resolveGame } from "../library";
import type { AgentBridgeManager } from "../agentBridge";
import type { ModManager } from "../mods";
import type { Store } from "../store";
import type { WsHub } from "../ws";
import { buildMashForgeContract, renderContractForAgent } from "./contract";
import { runFreebuffInteractive, stripTerminalFormatting, testFreebuffDoctor } from "./freebuff";
import { runFreecodeDesktop, testFreecodeDesktop } from "./freecode";
import {
  AGENT_DEFINITIONS,
  defaultCapabilitiesFor,
  definitionFor,
  detectKnownAgents,
  hashFile,
  resolveExecutable,
  runVersion,
  spawnAgentProcess,
  type KnownAgentKind,
} from "./registry";

export interface ExternalAgentManagerOptions {
  store: Store;
  hub: WsHub;
  mods: ModManager;
  dataDir: string;
  bridge?: AgentBridgeManager;
}

export interface ExternalRunOptions {
  workDir?: string;
  diffBaseDir?: string;
  orchestrationId?: string;
  taskId?: string;
  skipSnapshot?: boolean;
  onFinished?: (run: AgentRun) => void | Promise<void>;
}

export interface ExternalAgentInput {
  kind?: AgentKind;
  name?: string;
  executable?: string;
  argsTemplate?: string[];
  instructionStyle?: AgentInstructionStyle;
  instructionFile?: string | null;
  workingDir?: string | null;
  model?: string | null;
  provider?: string | null;
  env?: Record<string, string>;
  enabled?: boolean;
  permissions?: Partial<AgentPermissions>;
  capabilities?: Partial<AgentCapabilities>;
}

interface PreparedExternalRun {
  workDir: string;
  isolated: boolean;
  instructionRel: string;
  backup: Buffer | null;
  renderedContent: string;
}

interface FinalizeExternalRunContext {
  workDir: string;
  isolated: boolean;
  instructionRel: string;
  backup: Buffer | null;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  spawnError?: Error;
  cancelled?: boolean;
  summaryOverride?: string | null;
  failureMessage?: string | null;
}

const KNOWN_KINDS = new Set<KnownAgentKind>(AGENT_DEFINITIONS.map((item) => item.kind));
const INSTRUCTION_STYLES = new Set<AgentInstructionStyle>([
  "agents-md",
  "claude-md",
  "conventions-md",
  "clinerules",
  "roo-rules",
  "continue-rules",
  "system-prompt",
  "stdin",
]);

function sanitizeAgent(agent: ExternalAgentConfig): ExternalAgentConfig {
  const env = agent.env
    ? Object.fromEntries(Object.keys(agent.env).map((key) => [key, "***"]))
    : undefined;
  return { ...agent, env };
}

function mergeCapabilities(kind: AgentKind, overrides?: Partial<AgentCapabilities>): AgentCapabilities {
  return { ...defaultCapabilitiesFor(kind), ...(overrides || {}) };
}

function replacePlaceholders(template: string, values: Record<string, string>): string {
  let out = template;
  for (const [key, value] of Object.entries(values)) {
    out = out.split(key).join(value);
  }
  return out;
}

function killProcessTree(child: ChildProcess): void {
  if (!child.pid) {
    try {
      child.kill();
    } catch {
      // ignore
    }
    return;
  }
  if (process.platform === "win32") {
    try {
      spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    } catch {
      try {
        child.kill();
      } catch {
        // ignore
      }
    }
  } else {
    try {
      child.kill("SIGTERM");
    } catch {
      // ignore
    }
  }
}

async function diffDirectories(baseDir: string, currentDir: string): Promise<{ changed: string[]; added: string[]; deleted: string[] }> {
  const relevant = (rel: string) => rel !== ".mashforge" && !rel.startsWith(".mashforge/");
  const baseFiles = (await listFilesRecursive(baseDir, 3000)).filter(relevant);
  const currentFiles = (await listFilesRecursive(currentDir, 3000)).filter(relevant);
  const baseSet = new Set(baseFiles);
  const currentSet = new Set(currentFiles);
  const hash = async (file: string) => {
    try {
      return crypto.createHash("sha256").update(await fsp.readFile(file)).digest("hex");
    } catch {
      return "";
    }
  };
  const changed: string[] = [];
  const added: string[] = [];
  const deleted: string[] = [];
  for (const rel of currentFiles) {
    if (!baseSet.has(rel)) {
      added.push(rel);
      continue;
    }
    if ((await hash(safeJoin(baseDir, rel))) !== (await hash(safeJoin(currentDir, rel)))) changed.push(rel);
  }
  for (const rel of baseFiles) {
    if (!currentSet.has(rel)) deleted.push(rel);
  }
  return { changed, added, deleted };
}

function integrationFor(kind: AgentKind, explicit?: AgentIntegration): AgentIntegration {
  if (explicit) return explicit;
  if (kind === "builtin" || kind === "custom") return "cli";
  return definitionFor(kind as KnownAgentKind).integration || "cli";
}

function deepAiEnv(agent: ExternalAgentConfig): Record<string, string> {
  return {
    ...(agent.env || {}),
    ELECTRON_RUN_AS_NODE: "1",
    T3CODE_HOME: agent.env?.T3CODE_HOME || process.env.T3CODE_HOME || path.join(os.homedir(), ".deepai-code"),
  };
}

function runCommandCapture(
  executable: string,
  args: string[],
  options: { cwd: string; env?: Record<string, string>; timeoutMs?: number },
): Promise<{ exitCode: number | null; stdout: string; stderr: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let child: ChildProcess;
    try {
      child = spawnAgentProcess(executable, args, { cwd: options.cwd, env: options.env });
    } catch (err) {
      resolve({ exitCode: null, stdout: "", stderr: err instanceof Error ? err.message : String(err), timedOut: false });
      return;
    }
    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child);
    }, options.timeoutMs ?? 60_000);
    child.stdout?.on("data", (chunk) => {
      stdout += chunk.toString();
      if (stdout.length > 200_000) stdout = stdout.slice(-200_000);
    });
    child.stderr?.on("data", (chunk) => {
      stderr += chunk.toString();
      if (stderr.length > 200_000) stderr = stderr.slice(-200_000);
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ exitCode: null, stdout, stderr: `${stderr}\n${err.message}`.trim(), timedOut });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ exitCode: code, stdout, stderr, timedOut });
    });
  });
}

function capyBaseUrl(agent: ExternalAgentConfig): string {
  const configured = (agent.env?.CAPY_BASE_URL || "").trim();
  return (configured || "https://api.capy.ai/api/v1").replace(/\/+$/, "");
}

function capyApiKey(agent: ExternalAgentConfig): string {
  return (agent.env?.CAPY_API_KEY || "").trim();
}

function redactCapySecret(agent: ExternalAgentConfig, text: string): string {
  const key = capyApiKey(agent);
  if (!key) return text;
  return text.split(key).join("***");
}

function capyErrorText(
  route: string,
  status: number,
  statusText: string,
  data: any,
  retryAfterHeader?: string | null,
): string {
  const tag = typeof data?._tag === "string" ? data._tag : null;
  const code = tag || data?.error?.code || data?.code || `HTTP_${status}`;
  const rawMessage = data?.error?.message || data?.message || (typeof data === "string" ? data : statusText);
  const retryValue = data?.retryAfterSeconds ?? (retryAfterHeader ? Number(retryAfterHeader) : NaN);
  const retrySuffix = Number.isFinite(retryValue) && retryValue > 0 ? `; retry after ${retryValue}s` : "";
  return `Capy API ${route} failed (${status} ${code}${retrySuffix}): ${String(rawMessage || statusText || "Request failed").slice(0, 500)}`;
}

async function capyJson<T = any>(agent: ExternalAgentConfig, route: string, init: RequestInit = {}): Promise<T> {
  const key = capyApiKey(agent);
  if (!key) throw new Error("CAPY_API_KEY is not configured for this Capy agent.");
  const headers = new Headers(init.headers || {});
  headers.set("Authorization", `Bearer ${key}`);
  if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  let res: Response;
  try {
    res = await fetch(`${capyBaseUrl(agent)}${route}`, { ...init, headers });
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") throw err;
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(redactCapySecret(agent, `Capy API ${route} request failed: ${message}`));
  }
  const text = await res.text();
  let data: any = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  if (!res.ok) {
    throw new Error(redactCapySecret(agent, capyErrorText(route, res.status, res.statusText, data, res.headers.get("retry-after"))));
  }
  return data as T;
}

async function capyUploadFile(agent: ExternalAgentConfig, name: string, mediaType: string, buffer: Buffer): Promise<{ fileId: string; name: string }> {
  const targets = await capyJson<{ targets?: { fileId?: string; url?: string }[] }>(agent, "/files", {
    method: "POST",
    body: JSON.stringify({ files: [{ name, mediaType, sizeBytes: buffer.length }] }),
  });
  if (!Array.isArray(targets?.targets)) throw new Error("Capy API /files returned an invalid response.");
  const target = targets.targets[0];
  if (!target?.fileId || !target.url) throw new Error("Capy API did not return an upload target.");
  let put: Response;
  try {
    put = await fetch(target.url, {
      method: "PUT",
      headers: { "Content-Type": mediaType, "Content-Length": String(buffer.length) },
      body: new Uint8Array(buffer) as unknown as BodyInit,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(redactCapySecret(agent, `Capy file upload failed: ${message}`));
  }
  if (!put.ok) throw new Error(`Capy file upload failed (${put.status}).`);
  return { fileId: target.fileId, name };
}

async function capyDownloadAttachment(agent: ExternalAgentConfig, threadId: string, fileId: string): Promise<Buffer> {
  const download = await capyJson<{ url?: string }>(agent, `/threads/${encodeURIComponent(threadId)}/attachments/${encodeURIComponent(fileId)}/download`);
  if (typeof download?.url !== "string" || !download.url) throw new Error("Capy API did not return an attachment download URL.");
  let res: Response;
  try {
    res = await fetch(download.url);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(redactCapySecret(agent, `Capy attachment download failed: ${message}`));
  }
  if (!res.ok) throw new Error(`Capy attachment download failed (${res.status}).`);
  const contentLength = Number(res.headers.get("content-length") || 0);
  if (Number.isFinite(contentLength) && contentLength > 100 * 1024 * 1024) {
    throw new Error("Capy attachment is larger than 100 MB.");
  }
  const buffer = Buffer.from(await res.arrayBuffer());
  if (buffer.length > 100 * 1024 * 1024) throw new Error("Capy attachment is larger than 100 MB.");
  return buffer;
}

interface CapyStreamOutcome {
  lastEventId: string | null;
  retryMs: number | null;
  done: boolean;
}

async function readCapyStream(
  response: Response,
  onEvent: (event: string, data: any, meta: { id: string | null }) => void,
): Promise<CapyStreamOutcome> {
  if (!response.body) throw new Error("Capy stream returned no body.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let eventName = "message";
  let dataLines: string[] = [];
  let lastEventId: string | null = null;
  let retryMs: number | null = null;
  let done = false;
  const dispatch = () => {
    if (dataLines.length === 0) {
      eventName = "message";
      return;
    }
    const raw = dataLines.join("\n");
    let data: any = raw;
    try {
      data = JSON.parse(raw);
    } catch {
      // keep raw text
    }
    const name = eventName || "message";
    eventName = "message";
    dataLines = [];
    if (name === "done") done = true;
    onEvent(name, data, { id: lastEventId });
  };
  const processLine = (line: string) => {
    if (line === "") {
      dispatch();
      return;
    }
    if (line.startsWith(":")) return;
    const colon = line.indexOf(":");
    const field = colon >= 0 ? line.slice(0, colon) : line;
    let value = colon >= 0 ? line.slice(colon + 1) : "";
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") eventName = value;
    else if (field === "data") dataLines.push(value);
    else if (field === "id") {
      if (!value.includes("\0")) lastEventId = value;
    } else if (field === "retry") {
      if (/^\d+$/.test(value)) retryMs = Number(value);
    }
  };
  try {
    while (true) {
      const { value, done: streamDone } = await reader.read();
      if (streamDone) break;
      buffer += decoder.decode(value, { stream: true });
      let start = 0;
      for (let i = 0; i < buffer.length; i += 1) {
        const ch = buffer[i];
        if (ch === "\n" || ch === "\r") {
          if (ch === "\r" && i === buffer.length - 1) break;
          processLine(buffer.slice(start, i));
          if (ch === "\r" && buffer[i + 1] === "\n") i += 1;
          start = i + 1;
        }
      }
      buffer = buffer.slice(start);
    }
    buffer += decoder.decode();
    if (buffer.length > 0) {
      const lines = buffer.split(/\r\n|\r|\n/);
      for (const line of lines) processLine(line);
    }
    if (dataLines.length > 0) dispatch();
  } catch (err) {
    try {
      await reader.cancel();
    } catch {
      // ignore cancel errors
    }
    throw err;
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // ignore release errors
    }
  }
  return { lastEventId, retryMs, done };
}

async function capyListAll<T>(agent: ExternalAgentConfig, route: string): Promise<T[]> {
  const items: T[] = [];
  let after: string | null = null;
  const seen = new Set<string>();
  for (let page = 0; page < 100; page += 1) {
    const separator: string = route.includes("?") ? "&" : "?";
    const query: string = `limit=200${after ? `&after=${encodeURIComponent(after)}` : ""}`;
    const data: { items?: T[]; cursor?: string | null } = await capyJson<{ items?: T[]; cursor?: string | null }>(
      agent,
      `${route}${separator}${query}`,
    );
    if (!Array.isArray(data?.items)) throw new Error(`Capy API ${route} returned an invalid response.`);
    items.push(...data.items);
    const next: string | null = typeof data.cursor === "string" && data.cursor ? data.cursor : null;
    if (!next || next === after || seen.has(next)) return items;
    seen.add(next);
    after = next;
  }
  throw new Error(`Capy API ${route} returned too many pages.`);
}

export class ExternalAgentManager {
  private readonly store: Store;
  private readonly hub: WsHub;
  private readonly mods: ModManager;
  private readonly dataDir: string;
  private readonly bridge?: AgentBridgeManager;
  private readonly processes = new Map<string, ChildProcess>();
  private readonly capyRuns = new Map<string, { abort: AbortController; threadId: string | null; cancel: () => Promise<void> }>();
  private readonly cancelled = new Set<string>();
  private detectionCache: { at: number; agents: DetectedAgent[] } | null = null;

  constructor(options: ExternalAgentManagerOptions) {
    this.store = options.store;
    this.hub = options.hub;
    this.mods = options.mods;
    this.dataDir = options.dataDir;
    this.bridge = options.bridge;
  }

  private emit(run: AgentRun): void {
    this.store.scheduleSave();
    this.hub.sendToProfile(run.profileId, { type: "agent:update", run: { ...run, steps: [...run.steps] } });
  }

  private addStep(run: AgentRun, step: Omit<AgentStep, "id" | "index" | "createdAt">): void {
    const next: AgentStep = {
      id: crypto.randomUUID(),
      index: run.steps.length,
      createdAt: nowIso(),
      ...step,
    };
    run.steps.push(next);
    if (run.steps.length > 200) run.steps = run.steps.slice(-200);
    run.updatedAt = nowIso();
  }

  async detectAgents(force = false): Promise<DetectedAgent[]> {
    if (!force && this.detectionCache && Date.now() - this.detectionCache.at < 30_000) {
      return this.detectionCache.agents;
    }
    const agents = await detectKnownAgents();
    this.detectionCache = { at: Date.now(), agents };
    return agents;
  }

  async listState(profile: Profile): Promise<AgentManagerState> {
    const settings = this.store.getAISettings(profile.id);
    return {
      builtin: {
        id: "builtin",
        name: "MashForge built-in agent",
        available: true,
        capabilities: defaultCapabilitiesFor("builtin"),
        instructionStyle: "system-prompt",
      },
      agents: this.store.getExternalAgents(profile.id).map(sanitizeAgent),
      detected: await this.detectAgents(),
      defaultAgentId: settings.defaultAgentId || "builtin",
      assignments: { ...this.store.getAgentAssignments(profile.id) },
    };
  }

  private findAgent(profile: Profile, id: string): ExternalAgentConfig {
    const agent = this.store.getExternalAgents(profile.id).find((item) => item.id === id);
    if (!agent) fail(404, "AGENT_NOT_FOUND", "Agent not found");
    return agent;
  }

  async createAgent(profile: Profile, input: ExternalAgentInput): Promise<ExternalAgentConfig> {
    const kind = (input.kind || "custom") as AgentKind;
    if (kind === "builtin") fail(400, "INVALID_INPUT", "The built-in agent is always available and cannot be added");
    if (kind !== "custom" && !KNOWN_KINDS.has(kind as KnownAgentKind)) fail(400, "INVALID_INPUT", `Unknown agent kind: ${kind}`);
    const definition = kind !== "custom" ? definitionFor(kind as KnownAgentKind) : null;
    const integration = integrationFor(kind, definition?.integration);
    let executable = input.executable?.trim() || "";
    if (!executable && definition && integration === "cli") {
      const detected = await this.detectAgents();
      executable = detected.find((item) => item.kind === definition.kind)?.executable || "";
    }
    if (!executable && integration === "cli") fail(400, "INVALID_INPUT", "executable is required");
    let resolved = "";
    if (executable) {
      const found = resolveExecutable(executable);
      if (!found) fail(400, "AGENT_EXECUTABLE_NOT_FOUND", `Executable not found: ${executable}`);
      resolved = found;
    }
    const argsTemplate = Array.isArray(input.argsTemplate)
      ? input.argsTemplate.map((arg) => String(arg))
      : definition?.defaultArgs ?? ["{prompt}"];
    const instructionStyle = input.instructionStyle && INSTRUCTION_STYLES.has(input.instructionStyle)
      ? input.instructionStyle
      : definition?.instructionStyle ?? "agents-md";
    const now = nowIso();
    const rawEnv = input.env && typeof input.env === "object" ? { ...input.env } : undefined;
    const env = rawEnv
      ? Object.fromEntries(Object.entries(rawEnv).filter(([, value]) => value !== "***"))
      : undefined;
    const agent: ExternalAgentConfig = {
      id: crypto.randomUUID(),
      profileId: profile.id,
      kind: kind as Exclude<AgentKind, "builtin">,
      name: (input.name?.trim() || definition?.name || "Custom agent").slice(0, 80),
      executable: resolved,
      argsTemplate,
      instructionStyle,
      instructionFile: input.instructionFile?.trim() || definition?.instructionFile || null,
      workingDir: input.workingDir?.trim() || null,
      model: input.model?.trim() || null,
      provider: input.provider?.trim() || null,
      env: env && Object.keys(env).length > 0 ? env : undefined,
      enabled: input.enabled !== false,
      approved: false,
      approvedAt: null,
      approvedExecutableHash: null,
      permissions: {
        fileAccess: input.permissions?.fileAccess === true,
        shell: input.permissions?.shell === true,
      },
      capabilities: mergeCapabilities(kind, input.capabilities),
      integration,
      providerStatus: integration === "copy-to-agent" ? "PARTIALLY SUPPORTED" : "BLOCKED",
      acceptance: null,
      lastTest: null,
      createdAt: now,
      updatedAt: now,
    };
    const agents = this.store.getExternalAgents(profile.id);
    agents.push(agent);
    this.store.setExternalAgents(profile.id, agents);
    return sanitizeAgent(agent);
  }

  async updateAgent(profile: Profile, id: string, input: ExternalAgentInput): Promise<ExternalAgentConfig> {
    const agent = this.findAgent(profile, id);
    const previousExecutable = agent.executable;
    const previousArgs = JSON.stringify(agent.argsTemplate);
    const previousStyle = agent.instructionStyle;
    if (input.kind && input.kind !== "builtin" && input.kind !== "custom" && !KNOWN_KINDS.has(input.kind as KnownAgentKind)) {
      fail(400, "INVALID_INPUT", `Unknown agent kind: ${input.kind}`);
    }
    if (input.kind && input.kind !== "builtin") {
      agent.kind = input.kind as Exclude<AgentKind, "builtin">;
      agent.integration = integrationFor(agent.kind);
    }
    if (input.name !== undefined) agent.name = input.name.trim().slice(0, 80) || agent.name;
    if (input.executable !== undefined) {
      const raw = input.executable.trim();
      if (!raw) {
        if (integrationFor(agent.kind, agent.integration) === "cli") fail(400, "INVALID_INPUT", "executable is required");
        agent.executable = "";
      } else {
        const resolved = resolveExecutable(raw);
        if (!resolved) fail(400, "AGENT_EXECUTABLE_NOT_FOUND", `Executable not found: ${input.executable}`);
        agent.executable = resolved;
      }
    }
    if (Array.isArray(input.argsTemplate)) agent.argsTemplate = input.argsTemplate.map((arg) => String(arg));
    if (input.instructionStyle && INSTRUCTION_STYLES.has(input.instructionStyle)) agent.instructionStyle = input.instructionStyle;
    if (input.instructionFile !== undefined) agent.instructionFile = input.instructionFile?.trim() || null;
    if (input.workingDir !== undefined) agent.workingDir = input.workingDir?.trim() || null;
    if (input.model !== undefined) agent.model = input.model?.trim() || null;
    if (input.provider !== undefined) agent.provider = input.provider?.trim() || null;
    if (input.enabled !== undefined) agent.enabled = input.enabled;
    if (input.permissions) {
      agent.permissions = {
        fileAccess: input.permissions.fileAccess ?? agent.permissions.fileAccess,
        shell: input.permissions.shell ?? agent.permissions.shell,
      };
    }
    if (input.capabilities) agent.capabilities = { ...mergeCapabilities(agent.kind, agent.capabilities), ...input.capabilities };
    if (input.env) {
      const nextEnv: Record<string, string> = {};
      for (const [key, value] of Object.entries(input.env)) {
        if (value === "***") {
          if (agent.env?.[key] !== undefined) nextEnv[key] = agent.env[key];
        } else if (value !== "") {
          nextEnv[key] = value;
        }
      }
      const previousEnv = JSON.stringify(agent.env || {});
      agent.env = Object.keys(nextEnv).length > 0 ? nextEnv : undefined;
      if (JSON.stringify(agent.env || {}) !== previousEnv) {
        agent.lastTest = null;
        if (integrationFor(agent.kind, agent.integration) === "api") {
          agent.providerStatus = "BLOCKED";
          agent.acceptance = null;
        }
      }
    }
    if (agent.executable !== previousExecutable || JSON.stringify(agent.argsTemplate) !== previousArgs || agent.instructionStyle !== previousStyle) {
      agent.approved = false;
      agent.approvedAt = null;
      agent.approvedExecutableHash = null;
      agent.lastTest = null;
    }
    if (!agent.integration) agent.integration = integrationFor(agent.kind);
    agent.updatedAt = nowIso();
    this.store.scheduleSave();
    return sanitizeAgent(agent);
  }

  deleteAgent(profile: Profile, id: string): void {
    const agents = this.store.getExternalAgents(profile.id);
    const index = agents.findIndex((item) => item.id === id);
    if (index < 0) fail(404, "AGENT_NOT_FOUND", "Agent not found");
    agents.splice(index, 1);
    this.store.setExternalAgents(profile.id, agents);
    const assignments = this.store.getAgentAssignments(profile.id);
    for (const [projectId, agentId] of Object.entries(assignments)) {
      if (agentId === id) assignments[projectId] = "builtin";
    }
    const settings = this.store.getAISettings(profile.id);
    if (settings.defaultAgentId === id) this.store.updateAISettings(profile.id, { defaultAgentId: "builtin" });
    this.store.scheduleSave();
  }

  async approveAgent(
    profile: Profile,
    id: string,
    input: { fileAccess?: boolean; shell?: boolean },
  ): Promise<ExternalAgentConfig> {
    const agent = this.findAgent(profile, id);
    if (input.fileAccess !== true) fail(400, "APPROVAL_REQUIRED", "File access must be granted to approve an agent for project work");
    const integration = integrationFor(agent.kind, agent.integration);
    let hash: string | null = null;
    let executableCandidate = agent.executable;
    if (!executableCandidate && (integration === "cli-interactive" || integration === "desktop")) {
      const detected = (await this.detectAgents()).find((item) => item.kind === agent.kind);
      executableCandidate = detected?.executable || "";
    }
    if (integration === "cli" || executableCandidate) {
      const resolved = resolveExecutable(executableCandidate);
      if (!resolved) fail(400, "AGENT_EXECUTABLE_NOT_FOUND", `Executable not found: ${executableCandidate}`);
      hash = await hashFile(resolved);
      if (!hash) fail(400, "AGENT_EXECUTABLE_UNREADABLE", "Could not read the agent executable");
      agent.executable = resolved;
    }
    agent.approved = true;
    agent.approvedAt = nowIso();
    agent.approvedExecutableHash = hash;
    agent.permissions = { fileAccess: true, shell: input.shell === true };
    agent.updatedAt = nowIso();
    this.store.scheduleSave();
    return sanitizeAgent(agent);
  }

  async testAgent(profile: Profile, id: string): Promise<{
    ok: boolean;
    needsApproval?: boolean;
    message: string;
    version?: string | null;
    executablePath?: string | null;
    executableHash?: string | null;
    capabilities?: AgentCapabilities;
    models?: string[];
    defaultModel?: string | null;
    providerStatus?: AgentProviderStatus;
  }> {
    const agent = this.findAgent(profile, id);
    if (!agent.approved) {
      return { ok: false, needsApproval: true, message: "Approve this agent before testing its connection." };
    }
    const integration = integrationFor(agent.kind, agent.integration);
    const capabilities = mergeCapabilities(agent.kind, agent.capabilities);
    const finish = (result: {
      ok: boolean;
      message: string;
      version?: string | null;
      executablePath?: string | null;
      executableHash?: string | null;
      models?: string[];
      defaultModel?: string | null;
    }) => {
      agent.lastTest = {
        ok: result.ok,
        at: nowIso(),
        message: result.message,
        version: result.version ?? null,
        executablePath: result.executablePath ?? null,
        executableHash: result.executableHash ?? null,
        capabilities,
        models: result.models,
        defaultModel: result.defaultModel ?? null,
      };
      if (result.ok) {
        if (agent.providerStatus !== "ACCEPTED") agent.providerStatus = integration === "copy-to-agent" ? "PARTIALLY SUPPORTED" : "CONNECTED";
      } else if (agent.providerStatus !== "ACCEPTED") {
        agent.providerStatus = integration === "copy-to-agent" ? "PARTIALLY SUPPORTED" : "BLOCKED";
      }
      agent.updatedAt = nowIso();
      this.store.scheduleSave();
      return { ...result, capabilities, providerStatus: agent.providerStatus };
    };

    if (agent.kind === "capy") {
      try {
        const data = await capyJson<{ items?: { id?: string; name?: string }[]; default?: { modelId?: string } }>(agent, "/models");
        if (!Array.isArray(data?.items)) throw new Error("Capy API /models returned an invalid response.");
        const models = data.items
          .map((item) => item?.id)
          .filter((item): item is string => typeof item === "string" && item.length > 0);
        const defaultModel = typeof data.default?.modelId === "string" ? data.default.modelId : null;
        return finish({
          ok: true,
          message: `Capy API connected: ${models.length} model(s) available${defaultModel ? `; default ${defaultModel}` : ""}.`,
          version: "Capy API v1",
          models,
          defaultModel,
        });
      } catch (err) {
        return finish({ ok: false, message: redactCapySecret(agent, err instanceof Error ? err.message : String(err)) });
      }
    }

    if (agent.kind === "deepai-code") {
      const resolved = resolveExecutable(agent.executable);
      if (!resolved) return finish({ ok: false, message: `Executable not found: ${agent.executable}` });
      const hash = await hashFile(resolved);
      if (agent.approvedExecutableHash && hash !== agent.approvedExecutableHash) {
        return finish({ ok: false, message: "Executable changed since approval. Re-approve before running.", executablePath: resolved, executableHash: hash });
      }
      const version = await runVersion(resolved);
      if (!version.ok) return finish({ ok: false, message: `DeepAI Code --version failed: ${version.output.slice(0, 200)}`, executablePath: resolved, executableHash: hash });
      const probe = await runCommandCapture(resolved, ["chat", "-p", "Reply with OK", "--output-format", "json", "--mode", "plan"], {
        cwd: process.cwd(),
        env: deepAiEnv(agent),
        timeoutMs: 90_000,
      });
      const lines = probe.stdout.trim().split(/\r?\n/).filter(Boolean);
      let parsed: any = null;
      for (let i = lines.length - 1; i >= 0; i -= 1) {
        try {
          parsed = JSON.parse(lines[i]);
          break;
        } catch {
          // keep looking
        }
      }
      const ok = probe.exitCode === 0 && !probe.timedOut && parsed?.status === "completed";
      const versionLine = version.output.split(/\r?\n/)[0].slice(0, 120);
      return finish({
        ok,
        message: ok
          ? `DeepAI Code connected: ${versionLine}; model ${parsed?.model ?? "default"} responded.`
          : `DeepAI Code connection failed${probe.timedOut ? " (timed out)" : ""}: ${(probe.stderr || probe.stdout || "no output").slice(-300)}`,
        version: versionLine,
        executablePath: resolved,
        executableHash: hash,
      });
    }

    if (agent.kind === "freecode") {
      let resolved = resolveExecutable(agent.executable);
      if (!resolved) {
        const detected = (await this.detectAgents(true)).find((item) => item.kind === "freecode");
        resolved = detected?.executable ? resolveExecutable(detected.executable) : null;
      }
      if (!resolved) return finish({ ok: false, message: "FreeCode Desktop was not found. Install FreeCode Desktop or use Copy to Agent." });
      const hash = await hashFile(resolved);
      if (agent.approvedExecutableHash && hash !== agent.approvedExecutableHash) {
        return finish({ ok: false, message: "Executable changed since approval. Re-approve before running.", executablePath: resolved, executableHash: hash });
      }
      const probe = await testFreecodeDesktop(resolved);
      return finish({
        ok: probe.ok,
        message: probe.message,
        version: probe.version,
        executablePath: resolved,
        executableHash: hash,
      });
    }

    if (agent.kind === "freebuff") {
      let resolved = resolveExecutable(agent.executable);
      if (!resolved) {
        const detected = (await this.detectAgents(true)).find((item) => item.kind === "freebuff");
        resolved = detected?.executable ? resolveExecutable(detected.executable) : null;
      }
      if (!resolved) return finish({ ok: false, message: "Freebuff CLI was not found. Copy to Agent remains available." });
      const hash = await hashFile(resolved);
      if (agent.approvedExecutableHash && hash !== agent.approvedExecutableHash) {
        return finish({ ok: false, message: "Executable changed since approval. Re-approve before running.", executablePath: resolved, executableHash: hash });
      }
      const probe = await testFreebuffDoctor(resolved);
      return finish({
        ok: probe.ok,
        message: probe.message,
        version: probe.version,
        executablePath: resolved,
        executableHash: hash,
      });
    }

    const resolved = resolveExecutable(agent.executable);
    if (!resolved) return finish({ ok: false, message: `Executable not found: ${agent.executable}` });
    const hash = await hashFile(resolved);
    if (agent.approvedExecutableHash && hash !== agent.approvedExecutableHash) {
      return finish({ ok: false, message: "Executable changed since approval. Re-approve before running.", executablePath: resolved, executableHash: hash });
    }
    const version = await runVersion(resolved);
    const message = version.ok
      ? `Executable responded${version.output ? `: ${version.output.split(/\r?\n/)[0].slice(0, 160)}` : ""}`
      : `Executable found, but --version failed${version.output ? `: ${version.output.slice(0, 200)}` : ""}. Check the executable and args template.`;
    return finish({
      ok: version.ok,
      message,
      version: version.output ? version.output.split(/\r?\n/)[0].slice(0, 120) : null,
      executablePath: resolved,
      executableHash: hash,
    });
  }

  recordAcceptance(
    profile: Profile,
    id: string,
    input: { status: AgentProviderStatus; evidence: string[]; notes?: string | null },
  ): ExternalAgentConfig {
    const agent = this.findAgent(profile, id);
    const allowed: AgentProviderStatus[] = ["NOT IMPLEMENTED", "BLOCKED", "CONNECTED", "PARTIALLY SUPPORTED", "FUNCTIONAL", "ACCEPTED", "REGRESSION"];
    if (!allowed.includes(input.status)) fail(400, "INVALID_INPUT", `Unknown provider status: ${input.status}`);
    const evidence = (Array.isArray(input.evidence) ? input.evidence : []).map((item) => String(item).trim()).filter(Boolean);
    if (input.status === "ACCEPTED") {
      if (!agent.approved) fail(400, "ACCEPTANCE_REQUIRES_APPROVAL", "Approve this agent before recording ACCEPTED status");
      if (!agent.lastTest?.ok) fail(400, "ACCEPTANCE_REQUIRES_TEST", "Run a successful connection test before recording ACCEPTED status");
      if (evidence.length === 0) fail(400, "ACCEPTANCE_REQUIRES_EVIDENCE", "ACCEPTED status requires real execution evidence");
      if (evidence.some((item) => /\b(mock|fake|simulated)\b/i.test(item))) {
        fail(400, "ACCEPTANCE_REQUIRES_REAL_EVIDENCE", "Mock results cannot be recorded as ACCEPTED evidence");
      }
    }
    agent.acceptance = {
      status: input.status,
      evidence,
      notes: input.notes?.trim() || null,
      recordedAt: nowIso(),
    };
    agent.providerStatus = input.status;
    agent.updatedAt = nowIso();
    this.store.scheduleSave();
    return sanitizeAgent(agent);
  }

  async createCopyToAgentTask(
    profile: Profile,
    projectId: string,
    agentId: string,
    prompt: string,
    options: { title?: string; notes?: string } = {},
  ): Promise<AgentBridgeTaskDetail> {
    const agent = this.findAgent(profile, agentId);
    const integration = integrationFor(agent.kind, agent.integration);
    if (integration !== "copy-to-agent" && integration !== "cli-interactive" && integration !== "desktop") {
      fail(400, "NOT_COPY_TO_AGENT_PROVIDER", `${agent.name} is not a Copy to Agent provider`);
    }
    if (!agent.enabled) fail(400, "AGENT_DISABLED", "This agent is disabled in Agent Manager");
    if (!agent.approved) fail(400, "AGENT_NOT_APPROVED", "Approve this agent in Agent Manager before creating a Copy to Agent package");
    if (!this.bridge) fail(500, "AGENT_BRIDGE_UNAVAILABLE", "Agent Bridge is not available");
    const task = await this.bridge.createTask(
      profile,
      projectId,
      {
        title: options.title?.trim() || `${agent.name}: ${prompt.slice(0, 60)}`,
        prompt,
        role: "developer",
        mode: "complete",
        agentLabel: agent.name,
        notes: options.notes?.trim() || `Copy to Agent package for ${agent.name} (${integration}).`,
      },
      { targetDir: undefined },
    );
    return task;
  }

  async setDefaultAgent(profile: Profile, agentId: string): Promise<void> {
    if (agentId !== "builtin") this.findAgent(profile, agentId);
    this.store.updateAISettings(profile.id, { defaultAgentId: agentId });
  }

  assignAgent(profile: Profile, projectId: string, agentId: string): Record<string, string> {
    if (agentId !== "builtin") this.findAgent(profile, agentId);
    this.store.setAgentAssignment(profile.id, projectId, agentId);
    return { ...this.store.getAgentAssignments(profile.id) };
  }

  resolveAgentForProject(profile: Profile, projectId: string, requestedAgentId?: string): { builtin: true } | { builtin: false; agent: ExternalAgentConfig } {
    const settings = this.store.getAISettings(profile.id);
    const assignments = this.store.getAgentAssignments(profile.id);
    const agentId = requestedAgentId?.trim() || assignments[projectId] || settings.defaultAgentId || "builtin";
    if (agentId === "builtin") return { builtin: true };
    return { builtin: false, agent: this.findAgent(profile, agentId) };
  }

  private async restoreInstructionFile(projectDir: string, relative: string, backup: Buffer | null): Promise<void> {
    const target = safeJoin(projectDir, relative);
    try {
      if (backup) {
        await fsp.mkdir(path.dirname(target), { recursive: true });
        await fsp.writeFile(target, backup);
      } else {
        await fsp.rm(target, { force: true });
      }
    } catch {
      // best effort
    }
  }

  async startExternalRun(
    profile: Profile,
    project: ModProject,
    agent: ExternalAgentConfig,
    prompt: string,
    options: ExternalRunOptions = {},
  ): Promise<AgentRun> {
    if (!agent.enabled) fail(400, "AGENT_DISABLED", "This agent is disabled in Agent Manager");
    if (!agent.approved) fail(400, "AGENT_NOT_APPROVED", "Approve this agent in Agent Manager before running it");
    if (!agent.permissions.fileAccess) fail(400, "AGENT_NO_FILE_ACCESS", "Grant project file access in Agent Manager before running this agent");
    const integration = integrationFor(agent.kind, agent.integration);
    if (integration === "copy-to-agent") {
      fail(400, "COPY_TO_AGENT_REQUIRED", `${agent.name} is a Copy to Agent provider. Create a Copy to Agent package and import the returned files instead of starting an automated run.`);
    }
    const capabilities = mergeCapabilities(agent.kind, agent.capabilities);
    if (capabilities.shell && !agent.permissions.shell) {
      fail(400, "AGENT_NO_SHELL_ACCESS", "This agent can run shell commands. Enable shell access in Agent Manager before running it.");
    }
    let resolved = "";
    if (integration === "cli" || integration === "cli-interactive" || integration === "desktop") {
      let candidate = agent.executable;
      if (!candidate) {
        const detected = (await this.detectAgents()).find((item) => item.kind === agent.kind);
        candidate = detected?.executable || "";
      }
      const found = resolveExecutable(candidate);
      if (!found) fail(400, "AGENT_EXECUTABLE_NOT_FOUND", `Executable not found: ${candidate || agent.name}`);
      resolved = found;
      const hash = await hashFile(resolved);
      if (!hash || (agent.approvedExecutableHash && hash !== agent.approvedExecutableHash)) {
        fail(400, "AGENT_EXECUTABLE_CHANGED", "The agent executable changed since approval. Re-approve it in Agent Manager.");
      }
    } else if (integration === "api") {
      if (!capyApiKey(agent)) fail(400, "CAPY_API_KEY_MISSING", "Add CAPY_API_KEY to this Capy agent's environment before running it.");
    }
    const now = nowIso();
    const run: AgentRun = {
      id: crypto.randomUUID(),
      projectId: project.id,
      profileId: profile.id,
      providerId: agent.id,
      providerName: agent.name,
      model: agent.model || (integration === "api" ? "capy-default" : "external"),
      prompt,
      status: "queued",
      createdAt: now,
      updatedAt: now,
      finishedAt: null,
      steps: [],
      filesChanged: [],
      summary: null,
      error: null,
      revisionId: null,
      agentId: agent.id,
      agentKind: agent.kind,
      external: true,
      instructionFile: null,
      exitCode: null,
      stdout: "",
      stderr: "",
      reviewStatus: "pending",
      contractVersion: 1,
      orchestrationId: options.orchestrationId ?? null,
      taskId: options.taskId ?? null,
      isolated: Boolean(options.workDir && options.workDir !== project.dir),
    };
    this.store.addAgentRun(run);
    this.emit(run);
    const execute = integration === "api"
      ? this.executeCapyRun(profile, project, agent, run, options)
      : agent.kind === "freebuff"
        ? this.executeFreebuffRun(profile, project, agent, run, resolved, options)
        : agent.kind === "freecode"
          ? this.executeFreecodeRun(profile, project, agent, run, resolved, options)
          : this.executeExternalRun(profile, project, agent, run, resolved, options);
    void execute.catch(async (err) => {
      run.status = "failed";
      run.error = err instanceof Error ? err.message : String(err);
      run.finishedAt = nowIso();
      run.updatedAt = nowIso();
      this.addStep(run, { type: "error", title: "Agent run failed", detail: run.error });
      this.emit(run);
      if (options.onFinished) {
        try {
          await options.onFinished(run);
        } catch {
          // ignore onFinished failure
        }
      }
    });
    return run;
  }

  private async prepareExternalRun(
    profile: Profile,
    project: ModProject,
    agent: ExternalAgentConfig,
    run: AgentRun,
    options: ExternalRunOptions,
  ): Promise<PreparedExternalRun> {
    const workDir = options.workDir ?? project.dir;
    const isolated = workDir !== project.dir;
    const game = await resolveGame(this.store, profile, project.gameSlug);
    const adapter = getAdapterForProject(project);
    const compatibility = adapter.compatibility(game, project);
    const installRoot = project.manifest.installRoot || defaultInstallRoot(game.slug);
    const contract = buildMashForgeContract({
      project,
      game,
      prompt: run.prompt,
      compatibility,
      adapterName: adapter.name,
      installRoot,
    });
    if (!options.skipSnapshot && !isolated) {
      const revision = await this.mods.snapshotProject(project, `Before ${agent.name}: ${run.prompt.slice(0, 60)}`, run.id);
      run.revisionId = revision.id;
    }
    const rendered = renderContractForAgent(agent.instructionStyle, contract, agent.instructionFile);
    const instructionRel = rendered.fileName;
    const instructionPath = safeJoin(workDir, instructionRel);
    let backup: Buffer | null = null;
    try {
      backup = await fsp.readFile(instructionPath);
    } catch {
      backup = null;
    }
    await fsp.mkdir(path.dirname(instructionPath), { recursive: true });
    await fsp.writeFile(instructionPath, rendered.content, "utf8");
    run.instructionFile = instructionRel;
    const auditDir = safeJoin(workDir, path.posix.join(".mashforge", "agents", run.id));
    await fsp.mkdir(auditDir, { recursive: true });
    await fsp.writeFile(safeJoin(auditDir, "contract.md"), rendered.content, "utf8");
    await fsp.writeFile(safeJoin(auditDir, "contract.json"), JSON.stringify(contract, null, 2), "utf8");
    const promptFileRel = `.mashforge/agents/${run.id}/prompt.txt`;
    await fsp.writeFile(safeJoin(workDir, promptFileRel), run.prompt, "utf8");
    this.addStep(run, {
      type: "inspect",
      title: `Prepared ${agent.name} task contract`,
      detail: `${instructionRel} · ${contract.projectStructure.files.length} project files`,
      path: instructionRel,
    });
    this.emit(run);
    return { workDir, isolated, instructionRel, backup, renderedContent: rendered.content };
  }

  private runEnvironment(
    agent: ExternalAgentConfig,
    project: ModProject,
    workDir: string,
    run: AgentRun,
    instructionRel: string,
  ): Record<string, string> {
    return {
      ...(agent.kind === "deepai-code" ? deepAiEnv(agent) : agent.env || {}),
      MASHFORGE_PROJECT_ID: project.id,
      MASHFORGE_PROJECT_DIR: workDir,
      MASHFORGE_GAME_SLUG: project.gameSlug,
      MASHFORGE_ADAPTER_ID: project.adapterId,
      MASHFORGE_CONTRACT_FILE: instructionRel,
      MASHFORGE_AGENT_RUN_ID: run.id,
      MASHFORGE_ALLOW_SHELL: agent.permissions.shell ? "1" : "0",
    };
  }

  private async finalizeExternalRun(
    profile: Profile,
    project: ModProject,
    agent: ExternalAgentConfig,
    run: AgentRun,
    options: ExternalRunOptions,
    ctx: FinalizeExternalRunContext,
  ): Promise<void> {
    this.processes.delete(run.id);
    await this.restoreInstructionFile(ctx.workDir, ctx.instructionRel, ctx.backup);
    try {
      if (options.diffBaseDir) {
        const diff = await diffDirectories(options.diffBaseDir, ctx.workDir);
        run.filesChanged = [...diff.changed, ...diff.added, ...diff.deleted];
      } else if (!ctx.isolated) {
        const refreshed = await this.mods.getProjectDetail(profile, project.id);
        const diff = run.revisionId ? await this.mods.diffProjectAgainstRevision(refreshed, run.revisionId) : { changed: [], added: [], deleted: [] };
        run.filesChanged = [...diff.changed, ...diff.added, ...diff.deleted];
      }
    } catch {
      // keep filesChanged empty if diff fails
    }
    run.stdout = ctx.stdout;
    run.stderr = ctx.stderr;
    run.exitCode = ctx.exitCode;
    const cancelled = ctx.cancelled || this.cancelled.has(run.id);
    if (cancelled) {
      run.status = "cancelled";
      run.error = "Cancelled by user.";
      this.addStep(run, { type: "error", title: "Run cancelled", detail: run.error });
    } else if (ctx.spawnError) {
      run.status = "failed";
      run.error = ctx.spawnError.message;
      this.addStep(run, { type: "error", title: "Could not start agent", detail: ctx.spawnError.message });
    } else if (ctx.timedOut) {
      run.status = "failed";
      run.error = "Agent timed out after 30 minutes.";
      this.addStep(run, { type: "error", title: "Agent timed out", detail: run.error });
    } else if (ctx.failureMessage) {
      run.status = "failed";
      run.error = ctx.failureMessage;
      this.addStep(run, { type: "error", title: "Agent failed", detail: `${run.error}${ctx.stderr ? ` ${ctx.stderr.slice(-1000)}` : ""}` });
    } else if (ctx.exitCode === 0) {
      run.status = "completed";
      const lastLine = ctx.summaryOverride || ctx.stdout.trim().split(/\r?\n/).filter(Boolean).slice(-1)[0] || "Agent completed.";
      run.summary = lastLine.slice(0, 2000);
      this.addStep(run, { type: "done", title: "Agent run complete", detail: run.summary });
      if (agent.providerStatus !== "ACCEPTED") agent.providerStatus = "FUNCTIONAL";
    } else {
      run.status = "failed";
      run.error = `Agent exited with code ${ctx.exitCode ?? "unknown"}.`;
      this.addStep(run, { type: "error", title: "Agent failed", detail: `${run.error}${ctx.stderr ? ` ${ctx.stderr.slice(-1000)}` : ""}` });
    }
    run.finishedAt = nowIso();
    run.updatedAt = nowIso();
    this.emit(run);
    if (options.onFinished) {
      try {
        await options.onFinished(run);
      } catch {
        // orchestration callback errors must not break the run record
      }
    }
  }

  private async executeExternalRun(
    profile: Profile,
    project: ModProject,
    agent: ExternalAgentConfig,
    run: AgentRun,
    executable: string,
    options: ExternalRunOptions = {},
  ): Promise<void> {
    run.status = "running";
    run.updatedAt = nowIso();
    this.emit(run);
    const prepared = await this.prepareExternalRun(profile, project, agent, run, options);
    const { workDir, isolated, instructionRel, backup } = prepared;
    const values: Record<string, string> = {
      "{prompt}": run.prompt,
      "{promptFile}": `.mashforge/agents/${run.id}/prompt.txt`,
      "{contractFile}": instructionRel,
      "{projectDir}": workDir,
      "{model}": agent.model || "",
      "{provider}": agent.provider || "",
      "{agentName}": agent.name,
    };
    const template = agent.instructionStyle === "stdin"
      ? agent.argsTemplate
      : agent.argsTemplate.length > 0
        ? agent.argsTemplate
        : ["{prompt}"];
    const args = template.map((arg) => replacePlaceholders(arg, values));
    if (agent.kind === "deepai-code") {
      if (agent.model && !args.includes("--model") && !args.some((arg) => arg.startsWith("--model="))) {
        args.push("--model", agent.model);
      }
      if (agent.permissions.shell) {
        for (let i = 0; i < args.length; i += 1) {
          if (args[i] === "accept-edits") args[i] = "auto";
        }
      }
    }
    const usesPrompt = template.some((arg) => arg.includes("{prompt}") || arg.includes("{promptFile}"));
    const usesContract = template.some((arg) => arg.includes("{contractFile}"));
    if (agent.instructionStyle === "stdin") {
      // Contract and request go through stdin.
    } else if (!usesPrompt) {
      args.push(run.prompt);
    }
    if (agent.instructionStyle === "system-prompt" && !usesContract) {
      const idx = args.findIndex((arg) => arg === run.prompt);
      if (idx >= 0) args[idx] = `${prepared.renderedContent}\n\n## User request\n\n${run.prompt}`;
    }
    const stdin = agent.instructionStyle === "stdin" ? `${prepared.renderedContent}\n\n## User request\n\n${run.prompt}\n` : undefined;
    const env = this.runEnvironment(agent, project, workDir, run, instructionRel);
    let child: ChildProcess;
    try {
      child = spawnAgentProcess(executable, args, {
        cwd: workDir,
        env,
        stdin,
      });
    } catch (err) {
      await this.restoreInstructionFile(workDir, instructionRel, backup);
      throw err;
    }
    this.processes.set(run.id, child);
    let stdout = "";
    let stderr = "";
    let lastStepAt = 0;
    let timedOut = false;
    let deepaiBuffer = "";
    let deepaiResultText: string | null = null;
    let deepaiResultStatus: string | null = null;
    const appendOutput = (chunk: string, stream: "stdout" | "stderr") => {
      if (stream === "stdout") {
        stdout += chunk;
        if (stdout.length > 120_000) stdout = stdout.slice(-120_000);
        run.stdout = stdout;
      } else {
        stderr += chunk;
        if (stderr.length > 120_000) stderr = stderr.slice(-120_000);
        run.stderr = stderr;
      }
      if (agent.kind === "deepai-code" && stream === "stdout") {
        deepaiBuffer += chunk;
        let newline = deepaiBuffer.indexOf("\n");
        while (newline >= 0) {
          const line = deepaiBuffer.slice(0, newline).trim();
          deepaiBuffer = deepaiBuffer.slice(newline + 1);
          newline = deepaiBuffer.indexOf("\n");
          if (!line.startsWith("{")) continue;
          try {
            const event = JSON.parse(line) as { type?: string; tool?: string; subject?: string; status?: string; text?: string; result?: string };
            if (event.type === "tool_start") {
              this.addStep(run, { type: event.tool === "command_execution" ? "shell" : "read", title: `${agent.name}: ${event.tool || "tool"}`, detail: event.subject || "" });
              this.emit(run);
            } else if (event.type === "tool_end") {
              this.addStep(run, { type: "message", title: `${agent.name}: ${event.tool || "tool"} ${event.status || "finished"}`, detail: event.subject || "" });
              this.emit(run);
            } else if (event.type === "message_delta" && event.text) {
              this.addStep(run, { type: "message", title: `${agent.name} reply`, detail: event.text.slice(0, 2000) });
              this.emit(run);
            } else if (event.type === "result") {
              deepaiResultText = typeof event.result === "string" ? event.result : null;
              deepaiResultStatus = typeof event.status === "string" ? event.status : null;
            }
          } catch {
            // ignore non-JSON lines
          }
        }
      }
      const now = Date.now();
      if (now - lastStepAt >= 500) {
        lastStepAt = now;
        this.addStep(run, {
          type: "message",
          title: stream === "stdout" ? `${agent.name} output` : `${agent.name} stderr`,
          detail: chunk.slice(-2000),
        });
        this.emit(run);
      }
    };
    child.stdout?.on("data", (chunk) => appendOutput(chunk.toString(), "stdout"));
    child.stderr?.on("data", (chunk) => appendOutput(chunk.toString(), "stderr"));
    const timeout = setTimeout(() => {
      timedOut = true;
      killProcessTree(child);
    }, 30 * 60 * 1000);
    let finished = false;
    const finish = async (exitCode: number | null, spawnError?: Error) => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      const failureMessage = agent.kind === "deepai-code" && deepaiResultStatus && deepaiResultStatus !== "completed"
        ? `DeepAI Code reported status ${deepaiResultStatus}.`
        : null;
      await this.finalizeExternalRun(profile, project, agent, run, options, {
        workDir,
        isolated,
        instructionRel,
        backup,
        exitCode,
        stdout,
        stderr,
        timedOut,
        spawnError,
        summaryOverride: agent.kind === "deepai-code" ? deepaiResultText : undefined,
        failureMessage,
      });
    };
    child.on("error", (err) => {
      void finish(null, err);
    });
    child.on("close", (code) => {
      void finish(code);
    });
  }

  private async executeFreebuffRun(
    profile: Profile,
    project: ModProject,
    agent: ExternalAgentConfig,
    run: AgentRun,
    executable: string,
    options: ExternalRunOptions = {},
  ): Promise<void> {
    run.status = "running";
    run.updatedAt = nowIso();
    this.emit(run);
    const prepared = await this.prepareExternalRun(profile, project, agent, run, options);
    const { workDir, isolated, instructionRel, backup } = prepared;
    const env = this.runEnvironment(agent, project, workDir, run, instructionRel);
    const taskPrompt = `Read ${instructionRel} in the project root and follow it. Complete this task now without asking questions: ${run.prompt}`;
    let stdout = "";
    let stderr = "";
    let lastStepAt = 0;
    const result = await runFreebuffInteractive({
      executable,
      workDir,
      prompt: taskPrompt,
      env,
      timeoutMs: 30 * 60 * 1000,
      registerProcess: (child) => this.processes.set(run.id, child),
      isCancelled: () => this.cancelled.has(run.id),
      onOutput: (chunk, stream) => {
        if (stream === "stdout") {
          stdout += chunk;
          if (stdout.length > 240_000) stdout = stdout.slice(-240_000);
          run.stdout = stdout;
        } else {
          stderr += chunk;
          if (stderr.length > 120_000) stderr = stderr.slice(-120_000);
          run.stderr = stderr;
        }
        const now = Date.now();
        if (now - lastStepAt >= 2000) {
          lastStepAt = now;
          const cleaned = stripTerminalFormatting(chunk).slice(-1000);
          if (cleaned) {
            this.addStep(run, { type: "message", title: `${agent.name} output`, detail: cleaned });
            this.emit(run);
          }
        }
      },
      onStep: (title, detail) => {
        this.addStep(run, { type: "message", title, detail });
        this.emit(run);
      },
    });
    const spawnError = result.error && result.exitCode === null && !result.timedOut && !result.cancelled ? new Error(result.error) : undefined;
    const failureMessage = result.error && !result.cancelled && !result.timedOut && result.exitCode === 0 ? result.error : null;
    await this.finalizeExternalRun(profile, project, agent, run, options, {
      workDir,
      isolated,
      instructionRel,
      backup,
      exitCode: result.exitCode,
      stdout: result.stdout || stdout,
      stderr: result.stderr || stderr,
      timedOut: result.timedOut,
      cancelled: result.cancelled,
      spawnError,
      summaryOverride: result.summary,
      failureMessage,
    });
  }

  private async executeFreecodeRun(
    profile: Profile,
    project: ModProject,
    agent: ExternalAgentConfig,
    run: AgentRun,
    executable: string,
    options: ExternalRunOptions = {},
  ): Promise<void> {
    run.status = "running";
    run.updatedAt = nowIso();
    this.emit(run);
    const prepared = await this.prepareExternalRun(profile, project, agent, run, options);
    const { workDir, isolated, instructionRel, backup } = prepared;
    const env = this.runEnvironment(agent, project, workDir, run, instructionRel);
    const taskPrompt = `Read ${instructionRel} in the project root and follow it. Complete this task now without asking questions: ${run.prompt}`;
    const result = await runFreecodeDesktop({
      executable,
      workDir,
      prompt: taskPrompt,
      env,
      timeoutMs: 30 * 60 * 1000,
      registerProcess: (child) => this.processes.set(run.id, child),
      isCancelled: () => this.cancelled.has(run.id),
      onStep: (title, detail) => {
        this.addStep(run, { type: "message", title, detail });
        this.emit(run);
      },
    });
    if (result.model) run.model = result.model;
    const spawnError = result.error && result.exitCode === null && !result.timedOut && !result.cancelled ? new Error(result.error) : undefined;
    const failureMessage = result.error && !result.cancelled && !result.timedOut && result.exitCode === 0 ? result.error : null;
    await this.finalizeExternalRun(profile, project, agent, run, options, {
      workDir,
      isolated,
      instructionRel,
      backup,
      exitCode: result.exitCode,
      stdout: result.stdout,
      stderr: result.stderr,
      timedOut: result.timedOut,
      cancelled: result.cancelled,
      spawnError,
      summaryOverride: result.summary,
      failureMessage,
    });
  }

  private async executeCapyRun(
    profile: Profile,
    project: ModProject,
    agent: ExternalAgentConfig,
    run: AgentRun,
    options: ExternalRunOptions = {},
  ): Promise<void> {
    run.status = "running";
    run.updatedAt = nowIso();
    this.emit(run);
    const workDir = options.workDir ?? project.dir;
    const isolated = workDir !== project.dir;
    const game = await resolveGame(this.store, profile, project.gameSlug);
    const adapter = getAdapterForProject(project);
    const compatibility = adapter.compatibility(game, project);
    const installRoot = project.manifest.installRoot || defaultInstallRoot(game.slug);
    const contract = buildMashForgeContract({
      project,
      game,
      prompt: run.prompt,
      compatibility,
      adapterName: adapter.name,
      installRoot,
    });
    if (!options.skipSnapshot && !isolated) {
      const revision = await this.mods.snapshotProject(project, `Before ${agent.name}: ${run.prompt.slice(0, 60)}`, run.id);
      run.revisionId = revision.id;
    }
    const rendered = renderContractForAgent(agent.instructionStyle, contract, agent.instructionFile);
    const instructionRel = rendered.fileName;
    const instructionPath = safeJoin(workDir, instructionRel);
    let backup: Buffer | null = null;
    try {
      backup = await fsp.readFile(instructionPath);
    } catch {
      backup = null;
    }
    await fsp.mkdir(path.dirname(instructionPath), { recursive: true });
    await fsp.writeFile(instructionPath, rendered.content, "utf8");
    run.instructionFile = instructionRel;
    const auditDir = safeJoin(workDir, path.posix.join(".mashforge", "agents", run.id));
    await fsp.mkdir(auditDir, { recursive: true });
    await fsp.writeFile(safeJoin(auditDir, "contract.md"), rendered.content, "utf8");
    await fsp.writeFile(safeJoin(auditDir, "contract.json"), JSON.stringify(contract, null, 2), "utf8");
    const promptFileRel = `.mashforge/agents/${run.id}/prompt.txt`;
    await fsp.writeFile(safeJoin(workDir, promptFileRel), run.prompt, "utf8");
    this.addStep(run, {
      type: "inspect",
      title: `Prepared ${agent.name} task contract`,
      detail: `${instructionRel} · ${contract.projectStructure.files.length} project files`,
      path: instructionRel,
    });
    this.emit(run);

    const abort = new AbortController();
    let threadId: string | null = null;
    const cancel = async () => {
      try {
        if (threadId) await capyJson(agent, `/threads/${encodeURIComponent(threadId)}/interrupt`, { method: "POST" });
      } catch {
        // best effort interrupt
      }
      abort.abort();
    };
    this.capyRuns.set(run.id, { abort, threadId: null, cancel });
    let taskId: string | null = null;
    try {
      const deviceId = (agent.env?.CAPY_DEVICE_ID || "").trim();
      let uploadedFile: { fileId: string; name: string } | null = null;
      let message = run.prompt;
      if (!deviceId) {
        if (!this.bridge) throw new Error("Agent Bridge is not available for Capy cloud runs.");
        const task = await this.bridge.createTask(
          profile,
          project.id,
          {
            title: `Capy: ${run.prompt.slice(0, 60)}`,
            prompt: run.prompt,
            role: "developer",
            mode: "complete",
            agentLabel: "Capy",
            notes: "Capy API run",
          },
          { sourceDir: workDir, targetDir: workDir },
        );
        taskId = task.id;
        const exported = await this.bridge.exportTask(profile, task.id);
        uploadedFile = await capyUploadFile(agent, "mashforge-task.zip", "application/zip", exported.buffer);
        message = "Read START-HERE.md and TASK.md in the attached mashforge-task.zip and complete the task. When finished, create a zip named mashforge-return.zip containing the project files under a project/ folder plus AGENT-REPORT.md and mashforge-result.json, and attach mashforge-return.zip to your final reply.";
      } else {
        message = `Work in the linked workspace root ${workDir}. Read ${instructionRel} and complete the task autonomously without asking questions.`;
      }
      const createBody: Record<string, unknown> = {
        requestId: crypto.randomUUID(),
        message: uploadedFile ? "MashForge task package is attached in the next message. Please wait for it before starting work." : message,
      };
      if (agent.model) createBody.model = { modelId: agent.model };
      if (deviceId) createBody.device = { deviceId, workspace: { kind: "linked", root: workDir } };
      const capyProjectId = (agent.env?.CAPY_PROJECT_ID || "").trim();
      if (capyProjectId) createBody.projectId = capyProjectId;
      const thread = await capyJson<{ id?: string }>(agent, "/threads", {
        method: "POST",
        body: JSON.stringify(createBody),
        signal: abort.signal,
      });
      if (typeof thread?.id !== "string" || !thread.id) throw new Error("Capy API /threads did not return a thread id.");
      threadId = thread.id;
      const entry = this.capyRuns.get(run.id);
      if (entry) entry.threadId = threadId;
      this.addStep(run, { type: "plan", title: "Capy thread created", detail: threadId });
      this.emit(run);
      if (uploadedFile) {
        const sendBody: Record<string, unknown> = {
          text: message,
          files: [{ fileId: uploadedFile.fileId, name: uploadedFile.name }],
          delivery: "interrupt",
          clientKey: crypto.randomUUID(),
        };
        if (agent.model) sendBody.model = { modelId: agent.model };
        await capyJson(agent, `/threads/${encodeURIComponent(threadId)}/message`, {
          method: "POST",
          body: JSON.stringify(sendBody),
          signal: abort.signal,
        });
        this.addStep(run, { type: "message", title: "Attached MashForge task package", detail: uploadedFile.name });
        this.emit(run);
      }

      let assistantText = "";
      let threadState: { status: string } = { status: "working" };
      let lastEventId: string | null = null;
      let retryMs = 2000;
      const maxStreamAttempts = 5;
      for (let attempt = 0; attempt < maxStreamAttempts; attempt += 1) {
        if (this.cancelled.has(run.id)) return;
        const headers: Record<string, string> = {
          Authorization: `Bearer ${capyApiKey(agent)}`,
          Accept: "text/event-stream",
        };
        if (lastEventId) headers["Last-Event-ID"] = lastEventId;
        let streamRes: Response;
        try {
          streamRes = await fetch(`${capyBaseUrl(agent)}/threads/${encodeURIComponent(threadId)}/stream?until=run`, {
            headers,
            signal: abort.signal,
          });
        } catch (err) {
          if (this.cancelled.has(run.id)) return;
          if (err instanceof Error && err.name === "AbortError") throw err;
          const message = err instanceof Error ? err.message : String(err);
          throw new Error(redactCapySecret(agent, `Capy stream request failed: ${message}`));
        }
        if (!streamRes.ok) {
          const text = await streamRes.text().catch(() => "");
          let data: any = text;
          try {
            data = text ? JSON.parse(text) : null;
          } catch {
            // keep raw text
          }
          throw new Error(
            redactCapySecret(
              agent,
              capyErrorText(
                `/threads/${threadId}/stream`,
                streamRes.status,
                streamRes.statusText,
                data,
                streamRes.headers.get("retry-after"),
              ),
            ),
          );
        }
        const outcome = await readCapyStream(streamRes, (event, data, meta) => {
          if (meta.id) lastEventId = meta.id;
          if (event === "tool_call") {
            const name = redactCapySecret(agent, String(data?.name || "tool"));
            const detail = redactCapySecret(agent, String(data?.text || "").slice(0, 2000));
            this.addStep(run, { type: "shell", title: `Capy tool: ${name}`, detail });
            this.emit(run);
          } else if (event === "assistant" && data?.text) {
            const text = redactCapySecret(agent, String(data.text));
            assistantText += text;
            this.addStep(run, { type: "message", title: "Capy reply", detail: text.slice(0, 2000) });
            this.emit(run);
          } else if (event === "transcript" && data?.source === "assistant" && data?.text) {
            assistantText = redactCapySecret(agent, String(data.text));
          } else if (event === "status" && data?.status) {
            this.addStep(run, { type: "message", title: `Capy status: ${data.status}` });
            this.emit(run);
          } else if (event === "error") {
            const code = typeof data?.code === "string" ? data.code : "unknown";
            const rawMessage = typeof data?.message === "string" ? data.message : typeof data === "string" ? data : code;
            throw new Error(`Capy stream error (${code}): ${redactCapySecret(agent, rawMessage)}`);
          }
        });
        if (outcome.retryMs !== null) retryMs = outcome.retryMs;
        if (this.cancelled.has(run.id)) return;
        const state = await capyJson<{ status?: string }>(agent, `/threads/${encodeURIComponent(threadId)}`);
        if (typeof state?.status !== "string" || !state.status) throw new Error("Capy API /threads/{id} returned an invalid status.");
        threadState = { status: state.status };
        if (!["working", "waiting", "idle", "failed", "archived"].includes(threadState.status)) {
          throw new Error(`Capy thread returned an unknown status: ${threadState.status}`);
        }
        if (threadState.status !== "working") break;
        if (attempt < maxStreamAttempts - 1) {
          const delay = Math.max(0, Math.min(retryMs, 10_000));
          if (delay > 0 && !abort.signal.aborted) {
            await new Promise<void>((resolve) => {
              const timer = setTimeout(resolve, delay);
              abort.signal.addEventListener(
                "abort",
                () => {
                  clearTimeout(timer);
                  resolve();
                },
                { once: true },
              );
            });
          }
        }
      }
      if (threadState.status === "working") {
        throw new Error("Capy stream did not finish after reconnecting. Check the Capy thread and retry.");
      }
      if (threadState.status === "failed") throw new Error("Capy thread failed. Check the Capy transcript for details.");
      if (threadState.status === "waiting") throw new Error("Capy is waiting for input. Open the Capy thread to answer its question, then retry.");
      if (threadState.status === "archived") throw new Error("Capy thread was archived before completion.");
      let summary = assistantText;
      try {
        const messages = await capyListAll<{ source?: string; text?: string }>(agent, `/threads/${encodeURIComponent(threadId)}/messages`);
        const assistant = messages.filter((item) => item.source === "assistant" && item.text);
        if (assistant.length > 0) summary = redactCapySecret(agent, String(assistant[assistant.length - 1].text));
      } catch {
        // keep streamed assistant text
      }
      if (!deviceId) {
        const attachments = await capyListAll<{ id?: string; name?: string; source?: string }>(agent, `/threads/${encodeURIComponent(threadId)}/attachments`);
        const assistantFiles = attachments.filter((item) => item.source === "assistant" && typeof item.id === "string" && item.id);
        const zip =
          assistantFiles.find((item) => /^mashforge-return\.zip$/i.test(item.name || "")) ||
          assistantFiles.find((item) => /\.zip$/i.test(item.name || "")) ||
          assistantFiles[0];
        if (!zip || typeof zip.id !== "string") {
          throw new Error("Capy completed without returning an attachment. Ask Capy to attach mashforge-return.zip.");
        }
        const buffer = await capyDownloadAttachment(agent, threadId, zip.id);
        if (!this.bridge || !taskId) throw new Error("Agent Bridge is not available to import Capy results.");
        const preview = await this.bridge.previewImport(profile, taskId, {
          archiveBase64: buffer.toString("base64"),
          fileName: zip.name || "mashforge-return.zip",
        });
        if (preview.errors.length > 0) throw new Error(`Capy result import has errors: ${preview.errors.join("; ")}`);
        if (preview.warnings.length > 0) {
          this.addStep(run, {
            type: "message",
            title: "Capy import warnings",
            detail: preview.warnings.slice(0, 5).join("; ").slice(0, 2000),
          });
          this.emit(run);
        }
        const conflicts = preview.files.filter((file) => file.conflict);
        if (conflicts.length > 0) {
          const paths = conflicts.map((file) => file.path).join(", ");
          this.addStep(run, { type: "error", title: "Capy result conflicts detected", detail: paths });
          this.emit(run);
          throw new Error(`Capy result import has conflicts with project changes: ${paths}. Review the Agent Bridge import before accepting.`);
        }
        const actionable = preview.files.filter((file) => ["added", "modified", "deleted", "renamed", "conflict"].includes(file.action));
        if (actionable.length === 0) {
          this.addStep(run, {
            type: "message",
            title: "Capy returned no project changes",
            detail: "The returned archive matched the current project files.",
          });
          this.emit(run);
        } else {
          const safe = actionable.filter((file) => !file.executable && !file.suspicious && !file.conflict);
          if (safe.length === 0) {
            throw new Error("Capy result import has no safe files to accept. Review the Agent Bridge import.");
          }
          const accepted = await this.bridge.acceptImport(profile, preview.id, { acceptAll: true });
          this.addStep(run, {
            type: "write",
            title: "Imported Capy results",
            detail: `${accepted.import.acceptedFiles.length} accepted, ${accepted.import.rejectedFiles.length} rejected`,
          });
          if (accepted.import.rejectedFiles.length > 0) {
            this.addStep(run, {
              type: "message",
              title: "Capy result files not auto-accepted",
              detail: accepted.import.rejectedFiles.join(", ").slice(0, 2000),
            });
          }
          this.emit(run);
        }
      }
      await this.restoreInstructionFile(workDir, instructionRel, backup);
      try {
        if (options.diffBaseDir) {
          const diff = await diffDirectories(options.diffBaseDir, workDir);
          run.filesChanged = [...diff.changed, ...diff.added, ...diff.deleted];
        } else if (!isolated) {
          const refreshed = await this.mods.getProjectDetail(profile, project.id);
          const diff = run.revisionId ? await this.mods.diffProjectAgainstRevision(refreshed, run.revisionId) : { changed: [], added: [], deleted: [] };
          run.filesChanged = [...diff.changed, ...diff.added, ...diff.deleted];
        }
      } catch {
        // keep filesChanged empty if diff fails
      }
      run.status = "completed";
      run.exitCode = 0;
      run.summary = redactCapySecret(agent, summary || "Capy completed.").slice(0, 2000);
      run.finishedAt = nowIso();
      run.updatedAt = nowIso();
      if (agent.providerStatus !== "ACCEPTED") agent.providerStatus = "FUNCTIONAL";
      this.addStep(run, { type: "done", title: "Capy run complete", detail: run.summary });
      this.emit(run);
    } catch (err) {
      if (this.cancelled.has(run.id)) {
        run.status = "cancelled";
        run.error = "Cancelled by user.";
      } else {
        run.status = "failed";
        run.error = redactCapySecret(agent, err instanceof Error ? err.message : String(err));
        this.addStep(run, { type: "error", title: "Capy run failed", detail: run.error });
      }
      run.finishedAt = nowIso();
      run.updatedAt = nowIso();
      this.emit(run);
    } finally {
      this.capyRuns.delete(run.id);
      await this.restoreInstructionFile(workDir, instructionRel, backup);
      if (options.onFinished) {
        try {
          await options.onFinished(run);
        } catch {
          // orchestration callback errors must not break the run record
        }
      }
    }
  }

  close(): void {
    for (const [runId, child] of this.processes.entries()) {
      this.cancelled.add(runId);
      killProcessTree(child);
    }
    this.processes.clear();
    for (const [runId, capyRun] of this.capyRuns.entries()) {
      this.cancelled.add(runId);
      void capyRun.cancel().catch(() => undefined);
    }
    this.capyRuns.clear();
  }

  cancelRun(profile: Profile, runId: string): AgentRun {
    const run = this.store.findAgentRun(profile.id, runId);
    if (!run) fail(404, "RUN_NOT_FOUND", "Agent run not found");
    if (!run.external) fail(400, "NOT_EXTERNAL_RUN", "This is not an external agent run");
    if (run.status !== "queued" && run.status !== "running") return run;
    this.cancelled.add(run.id);
    const child = this.processes.get(run.id);
    if (child) killProcessTree(child);
    const capyRun = this.capyRuns.get(run.id);
    if (capyRun) void capyRun.cancel();
    run.status = "cancelled";
    run.error = "Cancelled by user.";
    run.finishedAt = nowIso();
    run.updatedAt = nowIso();
    this.addStep(run, { type: "error", title: "Run cancelled", detail: run.error });
    this.emit(run);
    return run;
  }

  async reviewRun(profile: Profile, runId: string, action: "accept" | "reject"): Promise<AgentRun> {
    const run = this.store.findAgentRun(profile.id, runId);
    if (!run) fail(404, "RUN_NOT_FOUND", "Agent run not found");
    if (!run.external) fail(400, "NOT_EXTERNAL_RUN", "This is not an external agent run");
    if (run.orchestrationId) fail(400, "ORCHESTRATED_RUN", "Review orchestrated runs through the Multi-Agent workspace.");
    if (action === "reject") {
      if (run.revisionId) {
        await this.mods.rollbackRevision(profile, run.projectId, run.revisionId);
      }
      run.reviewStatus = "rejected";
      run.rejectedAt = nowIso();
      this.addStep(run, { type: "message", title: "Changes rejected", detail: "Project rolled back to the pre-run snapshot." });
    } else {
      run.reviewStatus = "accepted";
      run.acceptedAt = nowIso();
      this.addStep(run, { type: "message", title: "Changes accepted", detail: "Changes kept in the project." });
    }
    run.updatedAt = nowIso();
    this.store.scheduleSave();
    this.emit(run);
    return run;
  }
}
