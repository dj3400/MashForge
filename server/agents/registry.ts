import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { AgentCapabilities, AgentInstructionStyle, AgentIntegration, AgentKind, DetectedAgent } from "../../shared/types";

export type KnownAgentKind = Exclude<AgentKind, "builtin" | "custom">;

export interface AgentDefinition {
  kind: KnownAgentKind;
  name: string;
  executableCandidates: string[];
  defaultArgs: string[];
  instructionStyle: AgentInstructionStyle;
  instructionFile: string;
  capabilities: AgentCapabilities;
  notes: string[];
  integration?: AgentIntegration;
  headless?: boolean;
  priority?: number;
}

export const AGENT_DEFINITIONS: AgentDefinition[] = [
  {
    kind: "capy",
    name: "Capy",
    executableCandidates: [],
    defaultArgs: [],
    instructionStyle: "agents-md",
    instructionFile: "AGENTS.md",
    integration: "api",
    headless: true,
    priority: 1,
    capabilities: {
      fileRead: true,
      fileEdit: true,
      shell: true,
      build: true,
      toolCalling: true,
      streaming: true,
      cancellation: true,
      permissions: true,
      snapshotRollback: true,
    },
    notes: [
      "Primary coding agent. Uses the official Capy API (https://api.capy.ai/api/v1) with an organization-scoped API key.",
      "Cloud mode uploads a Copy to Agent package and imports the returned archive; device mode runs on a paired Capy device workspace when CAPY_DEVICE_ID is configured.",
      "Requires CAPY_API_KEY in the agent environment; the key is masked in the API and never written to task packages or logs.",
    ],
  },
  {
    kind: "deepai-code",
    name: "DeepAI Code",
    executableCandidates: ["deepai-code", "deepai"],
    defaultArgs: ["chat", "-p", "{prompt}", "--output-format", "stream-json", "--mode", "accept-edits"],
    instructionStyle: "agents-md",
    instructionFile: "AGENTS.md",
    integration: "cli",
    headless: true,
    priority: 2,
    capabilities: {
      fileRead: true,
      fileEdit: true,
      shell: true,
      build: true,
      toolCalling: true,
      streaming: true,
      cancellation: true,
      permissions: true,
      snapshotRollback: true,
    },
    notes: [
      "Secondary coding agent. Uses the installed DeepAI Code CLI (`deepai chat -p ... --output-format stream-json`).",
      "Authentication comes from the signed-in DeepAI Code desktop app/CLI account; MashForge does not store a DeepAI API key.",
      "Default mode is accept-edits; when shell permission is granted MashForge runs with --mode auto. Model selection uses --model when a model is configured.",
    ],
  },
  {
    kind: "freecode",
    name: "FreeCode",
    executableCandidates: ["freecode"],
    defaultArgs: [],
    instructionStyle: "agents-md",
    instructionFile: "AGENTS.md",
    integration: "desktop",
    headless: false,
    priority: 3,
    capabilities: {
      fileRead: true,
      fileEdit: true,
      shell: true,
      build: true,
      toolCalling: true,
      streaming: false,
      cancellation: true,
      permissions: true,
      snapshotRollback: true,
    },
    notes: [
      "FreeCode Desktop is automated through its bundled desktop preload API (window.localFreecode) in an isolated FreeCode home; the signed-in FreeCode Desktop account is required.",
      "MashForge opens the project in FreeCode, sends the task, waits for the turn outcome, and reviews the resulting file changes. Copy to Agent remains available as a fallback.",
    ],
  },
  {
    kind: "freebuff",
    name: "Freebuff",
    executableCandidates: ["freebuff"],
    defaultArgs: [],
    instructionStyle: "agents-md",
    instructionFile: "AGENTS.md",
    integration: "cli-interactive",
    headless: false,
    priority: 4,
    capabilities: {
      fileRead: true,
      fileEdit: true,
      shell: true,
      build: true,
      toolCalling: true,
      streaming: false,
      cancellation: true,
      permissions: true,
      snapshotRollback: true,
    },
    notes: [
      "Freebuff CLI 0.2.x is interactive-only (no --print/headless mode); MashForge drives the installed CLI through its interactive prompt in the project directory.",
      "Authentication comes from the signed-in Freebuff CLI account; Copy to Agent remains available as a fallback.",
    ],
  },
  {
    kind: "opencode",
    name: "OpenCode",
    executableCandidates: ["opencode"],
    defaultArgs: ["run", "{prompt}"],
    instructionStyle: "agents-md",
    instructionFile: "AGENTS.md",
    capabilities: {
      fileRead: true,
      fileEdit: true,
      shell: true,
      build: true,
      toolCalling: true,
      streaming: true,
      cancellation: true,
      permissions: true,
      snapshotRollback: true,
    },
    notes: ["Reads AGENTS.md from the project root.", "Default command: opencode run <prompt>."],
  },
  {
    kind: "claude-code",
    name: "Claude Code",
    executableCandidates: ["claude"],
    defaultArgs: ["-p", "{prompt}"],
    instructionStyle: "claude-md",
    instructionFile: "CLAUDE.md",
    capabilities: {
      fileRead: true,
      fileEdit: true,
      shell: true,
      build: true,
      toolCalling: true,
      streaming: true,
      cancellation: true,
      permissions: true,
      snapshotRollback: true,
    },
    notes: ["Reads CLAUDE.md from the project root.", "Default command: claude -p <prompt>."],
  },
  {
    kind: "codex",
    name: "Codex CLI",
    executableCandidates: ["codex"],
    defaultArgs: ["exec", "--sandbox", "workspace-write", "--skip-git-repo-check", "{prompt}"],
    instructionStyle: "agents-md",
    instructionFile: "AGENTS.md",
    capabilities: {
      fileRead: true,
      fileEdit: true,
      shell: true,
      build: true,
      toolCalling: true,
      streaming: true,
      cancellation: true,
      permissions: true,
      snapshotRollback: true,
    },
    notes: [
      "Reads AGENTS.md from the project root.",
      "Default command: codex exec --sandbox workspace-write --skip-git-repo-check <prompt>.",
      "On Windows, Codex may fall back to a read-only sandbox. If edits are rejected, edit the args template for an isolated project (for example add --dangerously-bypass-approvals-and-sandbox only when you accept that risk).",
    ],
  },
  {
    kind: "aider",
    name: "Aider",
    executableCandidates: ["aider"],
    defaultArgs: ["--message", "{prompt}", "--read", "CONVENTIONS.md", "--yes-always"],
    instructionStyle: "conventions-md",
    instructionFile: "CONVENTIONS.md",
    capabilities: {
      fileRead: true,
      fileEdit: true,
      shell: true,
      build: true,
      toolCalling: false,
      streaming: true,
      cancellation: true,
      permissions: true,
      snapshotRollback: true,
    },
    notes: ["Reads CONVENTIONS.md through --read.", "Default command uses --yes-always; adjust the args template if you want interactive approval."],
  },
  {
    kind: "continue",
    name: "Continue",
    executableCandidates: ["cn", "continue"],
    defaultArgs: ["-p", "{prompt}"],
    instructionStyle: "continue-rules",
    instructionFile: ".continue/rules/mashforge.md",
    capabilities: {
      fileRead: true,
      fileEdit: true,
      shell: true,
      build: true,
      toolCalling: true,
      streaming: true,
      cancellation: true,
      permissions: true,
      snapshotRollback: true,
    },
    notes: ["Writes the contract to .continue/rules/mashforge.md.", "Default command assumes a Continue CLI that accepts -p <prompt>; edit the args template to match your installed CLI."],
  },
  {
    kind: "cline",
    name: "Cline",
    executableCandidates: ["cline"],
    defaultArgs: ["{prompt}"],
    instructionStyle: "clinerules",
    instructionFile: ".clinerules/mashforge.md",
    capabilities: {
      fileRead: true,
      fileEdit: true,
      shell: true,
      build: true,
      toolCalling: true,
      streaming: true,
      cancellation: true,
      permissions: true,
      snapshotRollback: true,
    },
    notes: ["Writes the contract to .clinerules/mashforge.md.", "Default command assumes a Cline CLI that accepts a prompt argument; edit the args template to match your installed CLI."],
  },
  {
    kind: "roo-code",
    name: "Roo Code",
    executableCandidates: ["roo", "roo-code"],
    defaultArgs: ["{prompt}"],
    instructionStyle: "roo-rules",
    instructionFile: ".roo/rules/mashforge.md",
    capabilities: {
      fileRead: true,
      fileEdit: true,
      shell: true,
      build: true,
      toolCalling: true,
      streaming: true,
      cancellation: true,
      permissions: true,
      snapshotRollback: true,
    },
    notes: ["Writes the contract to .roo/rules/mashforge.md.", "Default command assumes a Roo Code CLI that accepts a prompt argument; edit the args template to match your installed CLI."],
  },
];

export function definitionFor(kind: KnownAgentKind): AgentDefinition {
  const found = AGENT_DEFINITIONS.find((item) => item.kind === kind);
  if (!found) throw new Error(`Unknown agent kind: ${kind}`);
  return found;
}

export function defaultCapabilitiesFor(kind: AgentKind): AgentCapabilities {
  if (kind === "builtin") {
    return {
      fileRead: true,
      fileEdit: true,
      shell: true,
      build: true,
      toolCalling: true,
      streaming: true,
      cancellation: true,
      permissions: true,
      snapshotRollback: true,
    };
  }
  if (kind === "custom") {
    return {
      fileRead: true,
      fileEdit: true,
      shell: true,
      build: true,
      toolCalling: false,
      streaming: true,
      cancellation: true,
      permissions: true,
      snapshotRollback: true,
    };
  }
  return { ...definitionFor(kind).capabilities };
}

export function resolveExecutable(nameOrPath: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = nameOrPath.trim().replace(/^"|"$/g, "");
  if (!raw) return null;
  const isPath = path.isAbsolute(raw) || raw.includes("/") || raw.includes("\\");
  if (isPath) {
    const normalized = path.normalize(raw);
    try {
      if (fs.statSync(normalized).isFile()) return normalized;
    } catch {
      return null;
    }
    return null;
  }
  const pathValue = env.PATH || env.Path || "";
  const dirs = pathValue.split(path.delimiter).filter(Boolean);
  const extensions = process.platform === "win32" ? [".exe", ".cmd", ".bat", ".ps1", ""] : [""];
  for (const dir of dirs) {
    for (const ext of extensions) {
      const candidate = path.join(dir, ext && !raw.toLowerCase().endsWith(ext) ? `${raw}${ext}` : raw);
      try {
        if (fs.statSync(candidate).isFile()) return candidate;
      } catch {
        // continue
      }
    }
  }
  return null;
}

export async function hashFile(file: string): Promise<string | null> {
  try {
    const buffer = await fsp.readFile(file);
    return crypto.createHash("sha256").update(buffer).digest("hex");
  } catch {
    return null;
  }
}

export interface BatchShimResolution {
  executable: string;
  argsPrefix: string[];
}

export function resolveBatchShim(executable: string): BatchShimResolution | null {
  if (!/\.(cmd|bat)$/i.test(executable)) return null;
  let content: string;
  try {
    content = fs.readFileSync(executable, "utf8");
  } catch {
    return null;
  }
  const dir = path.resolve(path.dirname(executable));
  const matches = [...content.matchAll(/"%dp0%\\([^"]+\.(?:exe|js|mjs|cjs))"/gi)];
  for (const match of matches) {
    const target = path.resolve(dir, match[1].replace(/\\/g, path.sep));
    const relative = path.relative(dir, target);
    if (relative.startsWith("..") || path.isAbsolute(relative)) continue;
    try {
      if (!fs.statSync(target).isFile()) continue;
    } catch {
      continue;
    }
    if (/\.exe$/i.test(target)) return { executable: target, argsPrefix: [] };
    const localNode = path.join(dir, "node.exe");
    const node = fs.existsSync(localNode) ? localNode : resolveExecutable("node");
    if (node) return { executable: node, argsPrefix: [target] };
  }
  const direct = content.match(/"([A-Za-z]:\\[^"]+\.exe)"\s+"([A-Za-z]:\\[^"]+\.(?:mjs|js|cjs))"/i);
  if (direct) {
    const exe = path.resolve(direct[1]);
    const script = path.resolve(direct[2]);
    try {
      if (fs.statSync(exe).isFile() && (fs.existsSync(script) || /\.asar[\\/]/i.test(script))) {
        return { executable: exe, argsPrefix: [script] };
      }
    } catch {
      // fall through to generic batch execution
    }
  }
  return null;
}

export interface SpawnAgentOptions {
  cwd: string;
  env?: Record<string, string>;
  stdin?: string;
  keepStdinOpen?: boolean;
}

export function spawnAgentProcess(executable: string, args: string[], options: SpawnAgentOptions): ChildProcess {
  const env: NodeJS.ProcessEnv = { ...process.env, ...(options.env || {}) };
  let child: ChildProcess;
  if (process.platform === "win32" && /\.(cmd|bat)$/i.test(executable)) {
    const shim = resolveBatchShim(executable);
    if (shim) {
      child = spawn(shim.executable, [...shim.argsPrefix, ...args], {
        cwd: options.cwd,
        env,
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } else {
      if (/["%\r\n]/.test(executable)) {
        throw new Error("Batch agent executable path contains unsupported characters.");
      }
      for (const arg of args) {
        if (/["\r\n]/.test(arg) || /%[^%\r\n]+%/.test(arg)) {
          throw new Error(
            "Batch agent arguments cannot contain quotes, newlines, or %VARIABLE% expansions. Configure a direct executable for this agent.",
          );
        }
      }
      const line = `""${executable}" ${args.map((arg) => `"${arg}"`).join(" ")}"`;
      child = spawn(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", line], {
        cwd: options.cwd,
        env,
        windowsVerbatimArguments: true,
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
      });
    }
  } else if (process.platform === "win32" && /\.ps1$/i.test(executable)) {
    child = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", executable, ...args], {
      cwd: options.cwd,
      env,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
  } else {
    child = spawn(executable, args, {
      cwd: options.cwd,
      env,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
  }
  if (options.stdin !== undefined) {
    child.stdin?.end(options.stdin);
  } else if (!options.keepStdinOpen) {
    child.stdin?.end();
  }
  return child;
}

export function runVersion(executable: string, timeoutMs = 5000): Promise<{ ok: boolean; output: string; exitCode: number | null }> {
  return new Promise((resolve) => {
    let output = "";
    let settled = false;
    let child: ChildProcess;
    try {
      child = spawnAgentProcess(executable, ["--version"], { cwd: path.dirname(executable) });
    } catch (err) {
      resolve({ ok: false, output: err instanceof Error ? err.message : String(err), exitCode: null });
      return;
    }
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        child.kill();
      } catch {
        // ignore
      }
      resolve({ ok: false, output: `${output}\n[version check timed out]`.trim(), exitCode: null });
    }, timeoutMs);
    child.stdout?.on("data", (chunk) => {
      output += chunk.toString();
      if (output.length > 4000) output = output.slice(-4000);
    });
    child.stderr?.on("data", (chunk) => {
      output += chunk.toString();
      if (output.length > 4000) output = output.slice(-4000);
    });
    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok: false, output: err.message, exitCode: null });
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok: code === 0, output: output.trim(), exitCode: code });
    });
  });
}

function knownExecutablePaths(kind: KnownAgentKind): string[] {
  const home = os.homedir();
  const localAppData = process.env.LOCALAPPDATA || path.join(home, "AppData", "Local");
  if (kind === "deepai-code") {
    return [
      process.env.DEEPAI_CODE_CLI || "",
      path.join(home, ".deepai-code", "bin", process.platform === "win32" ? "deepai.cmd" : "deepai"),
      path.join(localAppData, "Programs", "deepai-code-desktop", "DeepAI Code.exe"),
    ].filter(Boolean);
  }
  if (kind === "freecode") {
    return [
      process.env.FREECODE_EXECUTABLE || "",
      path.join(localAppData, "Programs", "freecode", "freecode.exe"),
      "/Applications/freecode.app/Contents/MacOS/freecode",
    ].filter(Boolean);
  }
  if (kind === "freebuff") {
    return [
      process.env.FREEBUFF_EXECUTABLE || "",
      path.join(home, ".config", "manicode", process.platform === "win32" ? "freebuff.exe" : "freebuff"),
    ].filter(Boolean);
  }
  return [];
}

function versionForDetected(kind: KnownAgentKind, executable: string): Promise<string | null> {
  if (kind === "freecode") {
    const resources = path.join(path.dirname(executable), "resources", "app", "package.json");
    try {
      const pkg = JSON.parse(fs.readFileSync(resources, "utf8")) as { version?: string };
      if (pkg.version) return Promise.resolve(`freecode ${pkg.version}`);
    } catch {
      // fall through to --version
    }
  }
  return runVersion(executable).then((result) => (result.ok && result.output ? result.output.split(/\r?\n/)[0].slice(0, 120) : null));
}

export async function detectKnownAgents(): Promise<DetectedAgent[]> {
  const results: DetectedAgent[] = [];
  for (const definition of AGENT_DEFINITIONS) {
    const integration = definition.integration || "cli";
    let executable: string | null = null;
    if (definition.kind !== "capy") {
      for (const candidate of definition.executableCandidates) {
        executable = resolveExecutable(candidate);
        if (executable) break;
      }
      if (!executable) {
        for (const candidate of knownExecutablePaths(definition.kind)) {
          executable = resolveExecutable(candidate);
          if (executable) break;
        }
      }
    }
    let version: string | null = null;
    if (executable) version = await versionForDetected(definition.kind, executable);
    const found = definition.kind === "capy" ? true : Boolean(executable);
    results.push({
      kind: definition.kind,
      name: definition.name,
      executable,
      found,
      version: definition.kind === "capy" ? "Capy API v1" : version,
      capabilities: { ...definition.capabilities },
      instructionStyle: definition.instructionStyle,
      instructionFile: definition.instructionFile,
      defaultArgs: [...definition.defaultArgs],
      notes: [...definition.notes],
      integration,
      priority: definition.priority ?? 10,
      providerStatus: definition.kind === "capy" ? "BLOCKED" : integration === "copy-to-agent" ? (found ? "PARTIALLY SUPPORTED" : "BLOCKED") : found ? "CONNECTED" : "BLOCKED",
    });
  }
  return results;
}
