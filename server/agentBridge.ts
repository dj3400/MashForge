import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import AdmZip from "adm-zip";
import type {
  AgentBridgeAcceptInput,
  AgentBridgeCreateInput,
  AgentBridgeImport,
  AgentBridgeImportFile,
  AgentBridgeImportInput,
  AgentBridgeMode,
  AgentBridgePackageFile,
  AgentBridgeState,
  AgentBridgeTask,
  AgentBridgeTaskDetail,
  AgentRole,
  Game,
  ModProject,
  ModTemplate,
  Profile,
} from "../shared/types";
import { getAdapterForProject } from "./adapters";
import { defaultInstallRoot } from "./adapters/generic";
import { normalizeRelativePath, safeJoin } from "./adapters/util";
import { buildMashForgeContract, renderContractMarkdown } from "./agents/contract";
import { AGENT_ROLES, getAgentRole, isAgentRole, rolePrompt } from "./agents/roles";
import { fail, nowIso } from "./http";
import { resolveGame } from "./library";
import type { ModManager } from "./mods";
import type { Store } from "./store";
import type { WsHub } from "./ws";
import { readZipEntrySafe } from "./zip";

export interface AgentBridgeOptions {
  store: Store;
  mods: ModManager;
  dataDir: string;
  hub?: WsHub;
}

export interface AgentBridgeCreateOptions {
  targetDir?: string;
  sourceDir?: string;
  orchestrationId?: string;
  orchestrationTaskId?: string;
}

interface ParsedResult {
  summary?: string;
  deleted: string[];
  renamed: { from: string; to: string }[];
  changedFiles: string[];
  verification?: string;
  notes?: string;
}

const INSTRUCTIONS_VERSION = 1;
const MAX_IMPORT_ENTRIES = 2000;
const MAX_IMPORT_BYTES = 100 * 1024 * 1024;
const MAX_SINGLE_FILE_BYTES = 50 * 1024 * 1024;
const MAX_PREVIEW_BYTES = 200 * 1024;
const ZIP_LIMITS = { maxTotalBytes: MAX_IMPORT_BYTES, maxSingleBytes: MAX_SINGLE_FILE_BYTES, maxRatio: 500 };

const EXECUTABLE_EXTENSIONS = [
  ".exe", ".bat", ".cmd", ".ps1", ".psm1", ".psd1", ".msi", ".dll", ".so", ".dylib", ".scr", ".vbs", ".vbe",
  ".js", ".mjs", ".cjs", ".jar", ".sh", ".bash", ".zsh", ".com", ".lnk", ".reg", ".pif", ".cpl", ".hta",
  ".wsf", ".wsh", ".py", ".rb", ".pl", ".app", ".apk", ".deb", ".rpm", ".dmg", ".pkg", ".sys", ".drv",
  ".ocx", ".gadget", ".application", ".command", ".workflow", ".scpt", ".applescript", ".vb", ".vba", ".msc",
  ".inf", ".url", ".chm", ".xll", ".crt", ".der",
];

const RESERVED_ROOTS = new Set([
  "package", "assets", "data", "r6", "bin", "archive", "bepinex", "mods", "content", "lua", "scripts",
  "interface", "skse", "source", "src", "dist", "context", "project",
]);

const SUSPICIOUS_PATTERNS: { re: RegExp; reason: string }[] = [
  { re: /powershell(?:\.exe)?[^\n]*(?:-enc|-encodedcommand|-e\s+[A-Za-z0-9+/=]{20,})/i, reason: "Encoded PowerShell command" },
  { re: /invoke-expression|\biex\s*\(/i, reason: "PowerShell Invoke-Expression / IEX" },
  { re: /downloadstring|downloadfile|new-object\s+system\.net\.webclient/i, reason: "Remote payload download" },
  { re: /(?:curl|wget)\b[^\n|]*\|\s*(?:ba|z|da)?sh\b/i, reason: "Pipes a remote download into a shell" },
  { re: /base64\s+(?:-d|--decode)[^\n|]*\|\s*(?:ba|z|da)?sh\b/i, reason: "Decodes base64 into a shell" },
  { re: /certutil[^\n]*-urlcache/i, reason: "certutil download abuse" },
  { re: /\bbitsadmin\b/i, reason: "bitsadmin download" },
  { re: /\bmshta\b|\bwscript\b|\bcscript\b/i, reason: "Windows script host execution" },
  { re: /\breg\s+add\b|\bschtasks\b/i, reason: "Persistence or registry modification command" },
  { re: /\bcmd(?:\.exe)?\s+\/c\b/i, reason: "Shell command execution" },
  { re: /\bosascript\b|\bchmod\s+\+x\b/i, reason: "macOS/Linux execution helper" },
  { re: /rm\s+-rf\s+\/(?:\s|$|\*)/i, reason: "Destructive filesystem command" },
  { re: /:\(\)\s*\{\s*:\|:&\s*\};:/, reason: "Fork bomb pattern" },
  { re: /eval\s*\(\s*atob\s*\(/i, reason: "Obfuscated eval(atob(...)) payload" },
  { re: /-----BEGIN (?:RSA |OPENSSH |EC |DSA )?PRIVATE KEY-----/, reason: "Private key material" },
  { re: /AKIA[0-9A-Z]{16}/, reason: "Possible AWS access key" },
  { re: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/, reason: "Possible GitHub token" },
  { re: /\bsk-[A-Za-z0-9]{20,}\b/, reason: "Possible API secret key" },
];

const MODES: AgentBridgeState["modes"] = [
  {
    id: "complete",
    name: "Complete project",
    description: "Copy the full project plus instructions, manifest, and context. Best when the agent should be able to edit any file.",
  },
  {
    id: "instructions-only",
    name: "Instructions only",
    description: "Copy the task instructions, contract, manifest, and file list without project source files. Best for planning, research, or when the agent already has the files.",
  },
  {
    id: "selected",
    name: "Selected files",
    description: "Copy only the files you choose plus instructions and context. Best for focused edits and smaller packages.",
  },
];

function sha256(buffer: Buffer): string {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

export function isExecutableName(name: string): boolean {
  const lower = name.toLowerCase();
  if (EXECUTABLE_EXTENSIONS.some((ext) => lower.endsWith(ext))) return true;
  if (/\.(?:pdf|docx?|xlsx?|pptx?|txt|png|jpe?g|gif|zip|rar|7z|json|md|cfg|ini|toml|ya?ml)\.(?:exe|scr|bat|cmd|com|pif|vbs|js|ps1|jar)$/i.test(lower)) return true;
  return false;
}

function hasUtf16Bom(buffer: Buffer): boolean {
  return buffer.length >= 2 && ((buffer[0] === 0xff && buffer[1] === 0xfe) || (buffer[0] === 0xfe && buffer[1] === 0xff));
}

function decodeText(buffer: Buffer): string {
  if (buffer.length >= 2) {
    if (buffer[0] === 0xff && buffer[1] === 0xfe) return buffer.subarray(2).toString("utf16le");
    if (buffer[0] === 0xfe && buffer[1] === 0xff) {
      const swapped = Buffer.from(buffer.subarray(2));
      if (swapped.length % 2 === 0) swapped.swap16();
      return swapped.toString("utf16le");
    }
  }
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return buffer.subarray(3).toString("utf8");
  }
  if (buffer.length >= 4 && buffer.length % 2 === 0) {
    const sampleLength = Math.min(buffer.length, 512);
    let zeroOdd = 0;
    let zeroEven = 0;
    for (let index = 0; index < sampleLength; index += 1) {
      if (buffer[index] !== 0) continue;
      if (index % 2 === 0) zeroEven += 1;
      else zeroOdd += 1;
    }
    if (zeroOdd > sampleLength / 4 && zeroEven < sampleLength / 10) return buffer.toString("utf16le");
  }
  return buffer.toString("utf8");
}

function isBinaryBuffer(buffer: Buffer): boolean {
  if (buffer.length === 0) return false;
  if (hasUtf16Bom(buffer)) {
    const text = decodeText(buffer).slice(0, 8192);
    let nonText = 0;
    for (let index = 0; index < text.length; index += 1) {
      const code = text.charCodeAt(index);
      if (code === 9 || code === 10 || code === 13) continue;
      if (code < 32 || code === 127) nonText += 1;
    }
    return nonText / Math.max(1, text.length) > 0.1;
  }
  const sample = buffer.subarray(0, Math.min(buffer.length, 8192));
  if (sample.includes(0)) return true;
  let nonText = 0;
  for (const byte of sample) {
    if (byte === 9 || byte === 10 || byte === 13) continue;
    if (byte < 32 || byte === 127) nonText += 1;
  }
  return nonText / sample.length > 0.1;
}

export function suspiciousReasons(rel: string, buffer: Buffer): string[] {
  const reasons: string[] = [];
  const base = path.posix.basename(rel);
  if (isExecutableName(base)) reasons.push(`Executable or script file (${path.posix.extname(base) || "no extension"})`);
  if (/\.(?:pdf|docx?|xlsx?|pptx?|txt|png|jpe?g|gif|zip|rar|7z|json|md|cfg|ini|toml|ya?ml)\.(?:exe|scr|bat|cmd|com|pif|vbs|js|ps1|jar)$/i.test(base)) {
    reasons.push("Double file extension");
  }
  if (buffer.length >= 2) {
    const magic = buffer.subarray(0, 4);
    if (magic[0] === 0x4d && magic[1] === 0x5a) reasons.push("Windows executable (MZ) signature");
    if (magic[0] === 0x7f && magic[1] === 0x45 && magic[2] === 0x4c && magic[3] === 0x46) reasons.push("ELF executable signature");
    if (buffer.length >= 4 && ((magic[0] === 0xfe && magic[1] === 0xed && magic[2] === 0xfa && (magic[3] === 0xce || magic[3] === 0xcf)) || (magic[0] === 0xcf && magic[1] === 0xfa && magic[2] === 0xed && magic[3] === 0xfe))) {
      reasons.push("Mach-O executable signature");
    }
  }
  if (!isBinaryBuffer(buffer) && buffer.length <= 1024 * 1024) {
    const text = decodeText(buffer);
    for (const pattern of SUSPICIOUS_PATTERNS) {
      if (pattern.re.test(text) && !reasons.includes(pattern.reason)) reasons.push(pattern.reason);
    }
  }
  return reasons;
}

function previewText(buffer: Buffer): string | null {
  if (buffer.length > MAX_PREVIEW_BYTES || isBinaryBuffer(buffer)) return null;
  return decodeText(buffer).slice(0, 4000);
}

async function listProjectFiles(root: string, max = 3000): Promise<string[]> {
  const out: string[] = [];
  async function walk(dir: string, prefix: string): Promise<void> {
    if (out.length >= max) return;
    let entries: import("node:fs").Dirent[];
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (out.length >= max) return;
      if ([".mashforge", "node_modules", ".git", "dist", "__MACOSX"].includes(entry.name)) continue;
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full, rel);
      else if (entry.isFile()) out.push(rel);
    }
  }
  await walk(root, "");
  return out;
}

async function hashFiles(root: string, files: string[]): Promise<Record<string, string>> {
  const hashes: Record<string, string> = {};
  for (const rel of files) {
    try {
      hashes[rel] = sha256(await fsp.readFile(path.join(root, rel)));
    } catch {
      // ignore unreadable file
    }
  }
  return hashes;
}

async function writeBufferEnsured(target: string, buffer: Buffer): Promise<void> {
  await fsp.mkdir(path.dirname(target), { recursive: true });
  await fsp.writeFile(target, buffer);
}

async function pruneEmptyParents(target: string, root: string): Promise<void> {
  const resolvedRoot = path.resolve(root);
  let dir = path.dirname(path.resolve(target));
  while (dir !== resolvedRoot && dir.startsWith(resolvedRoot + path.sep)) {
    try {
      const entries = await fsp.readdir(dir);
      if (entries.length > 0) break;
      await fsp.rmdir(dir);
    } catch {
      break;
    }
    dir = path.dirname(dir);
  }
}

function commonRoot(paths: string[]): string {
  if (paths.length === 0) return "";
  const first = paths[0].split("/")[0];
  if (!first) return "";
  return paths.every((item) => item.split("/")[0] === first) ? first : "";
}

function isPackageMetadata(rel: string): boolean {
  const lower = rel.toLowerCase();
  if (lower.startsWith("context/")) return true;
  return [
    "start-here.md",
    "task.md",
    "agents.md",
    "project-context.md",
    "return-checklist.md",
    "mashforge-task.json",
  ].includes(lower);
}

function zipDirectory(dir: string): Buffer {
  const zip = new AdmZip();
  const walk = (current: string, prefix: string) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if ([".mashforge", "node_modules", ".git"].includes(entry.name)) continue;
      const full = path.join(current, entry.name);
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(full, rel);
      else if (entry.isFile()) zip.addFile(rel, fs.readFileSync(full));
    }
  };
  walk(dir, "");
  return zip.toBuffer();
}

function extractZip(buffer: Buffer): Map<string, Buffer> {
  let zip: AdmZip;
  try {
    zip = new AdmZip(buffer);
  } catch {
    fail(400, "INVALID_ARCHIVE", "The imported file is not a valid zip archive");
  }
  const entries = zip.getEntries().filter((entry) => !entry.isDirectory);
  if (entries.length === 0) fail(400, "EMPTY_ARCHIVE", "The archive has no files");
  if (entries.length > MAX_IMPORT_ENTRIES) fail(400, "ARCHIVE_TOO_LARGE", `Archive has more than ${MAX_IMPORT_ENTRIES} files`);
  const files = new Map<string, Buffer>();
  let total = 0;
  for (const entry of entries) {
    const rel = normalizeRelativePath(entry.entryName);
    if (!rel) fail(400, "UNSAFE_PATH", `Archive contains an unsafe path: ${entry.entryName}`);
    if (rel.startsWith("__MACOSX/") || rel === ".DS_Store" || rel.endsWith("/.DS_Store") || rel.endsWith("/Thumbs.db")) continue;
    const data = readZipEntrySafe(entry, ZIP_LIMITS);
    total += data.length;
    if (total > MAX_IMPORT_BYTES) fail(400, "ARCHIVE_TOO_LARGE", "Archive expands to more than 100 MB");
    if (data.length > MAX_SINGLE_FILE_BYTES) fail(400, "FILE_TOO_LARGE", `File is larger than 50 MB: ${rel}`);
    files.set(rel, data);
  }
  return files;
}

function parseResultManifest(text: string): ParsedResult | null {
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const deleted: string[] = [];
    if (Array.isArray(parsed.deletedFiles)) {
      for (const item of parsed.deletedFiles) {
        const raw = typeof item === "string" ? item : item && typeof item === "object" ? String((item as Record<string, unknown>).path ?? "") : "";
        const rel = normalizeRelativePath(raw);
        if (rel) deleted.push(rel);
      }
    }
    if (Array.isArray(parsed.deleted)) {
      for (const item of parsed.deleted) {
        const raw = typeof item === "string" ? item : item && typeof item === "object" ? String((item as Record<string, unknown>).path ?? "") : "";
        const rel = normalizeRelativePath(raw);
        if (rel && !deleted.includes(rel)) deleted.push(rel);
      }
    }
    const renamed: { from: string; to: string }[] = [];
    const rawRenamed = Array.isArray(parsed.renamedFiles) ? parsed.renamedFiles : Array.isArray(parsed.renamed) ? parsed.renamed : [];
    for (const item of rawRenamed) {
      if (!item || typeof item !== "object") continue;
      const obj = item as Record<string, unknown>;
      const from = normalizeRelativePath(String(obj.from ?? obj.original ?? obj.originalPath ?? ""));
      const to = normalizeRelativePath(String(obj.to ?? obj.path ?? obj.newPath ?? ""));
      if (from && to) renamed.push({ from, to });
    }
    const changedFiles = Array.isArray(parsed.changedFiles)
      ? parsed.changedFiles.map((item) => normalizeRelativePath(String(item))).filter((item): item is string => Boolean(item))
      : [];
    const verification = parsed.verification !== undefined ? (typeof parsed.verification === "string" ? parsed.verification : JSON.stringify(parsed.verification)) : undefined;
    return {
      summary: typeof parsed.summary === "string" ? parsed.summary.slice(0, 4000) : undefined,
      deleted,
      renamed,
      changedFiles,
      verification,
      notes: typeof parsed.notes === "string" ? parsed.notes.slice(0, 4000) : undefined,
    };
  } catch {
    return null;
  }
}

function unwrapIncoming(raw: Map<string, Buffer>): {
  files: Map<string, Buffer>;
  reportText: string | null;
  result: ParsedResult | null;
  warnings: string[];
} {
  const warnings: string[] = [];
  let entries = [...raw.entries()].map(([rel, buffer]) => ({ rel, buffer }));
  const hasProjectPrefix = entries.some((entry) => entry.rel.startsWith("project/"));
  if (!hasProjectPrefix) {
    const root = commonRoot(entries.map((entry) => entry.rel));
    if (root && !RESERVED_ROOTS.has(root.toLowerCase())) {
      const prefix = `${root}/`;
      const looksLikeWrapper =
        entries.some((entry) => entry.rel === `${prefix}mashforge.mod.json`) ||
        entries.some((entry) => entry.rel === `${prefix}START-HERE.md`) ||
        entries.some((entry) => entry.rel === `${prefix}mashforge-task.json`) ||
        entries.some((entry) => entry.rel.startsWith(`${prefix}project/`)) ||
        entries.some((entry) => entry.rel.startsWith(`${prefix}package/`));
      if (looksLikeWrapper) {
        entries = entries.map((entry) => ({ ...entry, rel: entry.rel.slice(prefix.length) }));
        warnings.push(`Stripped wrapper folder "${root}/" from the returned files.`);
      }
    }
  }
  let reportText: string | null = null;
  let result: ParsedResult | null = null;
  const files = new Map<string, Buffer>();
  for (const entry of entries) {
    let rel = entry.rel;
    if (rel.startsWith("project/")) rel = rel.slice("project/".length);
    const lower = rel.toLowerCase();
    const base = path.posix.basename(lower);
    if (!rel.includes("/") && (base === "agent-report.md" || base === "report.md" || base === "result.md")) {
      reportText = decodeText(entry.buffer).slice(0, 20000);
      continue;
    }
    if (!rel.includes("/") && base === "mashforge-result.json") {
      const parsed = parseResultManifest(decodeText(entry.buffer));
      if (parsed) result = parsed;
      else warnings.push("mashforge-result.json could not be parsed; it was ignored.");
      continue;
    }
    if (isPackageMetadata(rel)) continue;
    if (rel.startsWith(".mashforge/") || rel === ".mashforge") {
      warnings.push(`Ignored internal MashForge path: ${rel}`);
      continue;
    }
    const normalized = normalizeRelativePath(rel);
    if (!normalized) {
      warnings.push(`Ignored unsafe path: ${rel}`);
      continue;
    }
    files.set(normalized, entry.buffer);
  }
  return { files, reportText, result, warnings };
}

function renderStartHere(task: AgentBridgeTask, project: ModProject, game: Game, adapterName: string): string {
  const role = getAgentRole(task.role);
  const modeLine =
    task.mode === "complete"
      ? "This package includes the full project under `project/`."
      : task.mode === "selected"
        ? `This package includes only the selected project files under \`project/\`: ${task.selectedFiles.join(", ") || "(none)"}.`
        : "This package does not include project source files. Use `context/mashforge.mod.json` and `context/project-files.json` to understand the project, then create files under `project/` using the same relative paths.";
  return [
    `# MashForge Agent Bridge task: ${task.title}`,
    "",
    "You do not need MashForge, an account, a plugin, MCP, or any special tool to do this task. Use any coding agent, or edit the files yourself.",
    "",
    `- Task ID: ${task.id}`,
    `- Project: ${project.name} (${project.slug})`,
    `- Game: ${game.name} (${game.slug})`,
    `- Adapter: ${adapterName} (${project.adapterId})`,
    `- Role: ${role.name}`,
    `- Mode: ${task.mode}`,
    `- Created: ${task.createdAt}`,
    "",
    "## What is in this folder",
    "",
    "- `START-HERE.md` — this file.",
    "- `TASK.md` — the role, request, deliverables, and acceptance criteria.",
    "- `AGENTS.md` — the MashForge Task Contract and role rules.",
    "- `PROJECT-CONTEXT.md` — game, adapter, template, manifest, files, compatibility, and verification context.",
    "- `RETURN-CHECKLIST.md` — what to check before returning results.",
    "- `mashforge-task.json` — machine-readable task metadata and base file hashes.",
    "- `context/` — manifest, file list, and optional validation/build/verification context.",
    "- `project/` — project files (complete or selected modes only).",
    "",
    modeLine,
    "",
    "## How to work",
    "",
    "1. Read `TASK.md`, `AGENTS.md`, and `PROJECT-CONTEXT.md` first.",
    "2. Make changes only inside `project/` using the project's relative paths (for example `project/package/...` or `project/mashforge.mod.json`).",
    "3. Do not edit the game installation directly. MashForge installs and uninstalls with backups.",
    "4. Do not run installers, game executables, or uploaded executables/scripts automatically.",
    "5. Do not write API keys, tokens, passwords, or other secrets into project files or reports.",
    "6. Keep changes small and reviewable. Do not delete or rename files unless the task requires it; if you do, list them in `mashforge-result.json`.",
    "7. If a required tool, game install, or loader is missing, report the blocker instead of faking a build or test.",
    "",
    "## What to return",
    "",
    "- Return a zip (or folder) containing `project/` with your changed, added, or renamed files. Returning the whole `project/` folder is also fine.",
    "- Add `AGENT-REPORT.md` at the root of the return archive with: what changed and why, files changed/added/deleted/renamed, commands run, exact validation/build results, and what was not tested.",
    "- Optionally add `mashforge-result.json` at the root:",
    "",
    "```json",
    "{",
    '  "summary": "Short summary of the change",',
    '  "changedFiles": ["package/..."],',
    '  "deletedFiles": [],',
    '  "renamedFiles": [{ "from": "package/old.txt", "to": "package/new.txt" }],',
    '  "verification": "What you actually ran and observed"',
    "}",
    "```",
    "",
    "- Import the returned zip/folder in MashForge → Agent Bridge → Import results. MashForge previews every change, flags executables and suspicious files, and never overwrites project files without review.",
    "- Never claim in-game behavior you did not observe. Distinguish build verified, installation verified, launch verified, in-game verified, blocked, and not tested.",
    "",
  ].join("\n");
}

function renderTask(task: AgentBridgeTask, project: ModProject): string {
  const role = getAgentRole(task.role);
  return [
    `# Task: ${task.title}`,
    "",
    `Project: ${project.name} (${project.slug})`,
    `Role: ${role.name}`,
    `Mode: ${task.mode}`,
    task.agentLabel ? `Agent label: ${task.agentLabel}` : "",
    "",
    "## Role brief",
    "",
    rolePrompt(role, task.prompt),
    "",
    "## Deliverables",
    "",
    ...role.deliverables.map((item) => `- ${item}`),
    "",
    "## Acceptance criteria",
    "",
    ...role.acceptanceCriteria.map((item) => `- ${item}`),
    "",
    "## Role rules",
    "",
    ...role.instructions.map((item) => `- ${item}`),
    "",
    task.notes ? `## Additional notes\n\n${task.notes}\n` : "",
    "## Return format",
    "",
    "Return changed files under `project/` plus `AGENT-REPORT.md` (and optionally `mashforge-result.json`) at the root of the return archive. See `START-HERE.md` and `RETURN-CHECKLIST.md`.",
    "",
  ]
    .filter((line) => line !== "")
    .join("\n");
}

function renderProjectContext(
  task: AgentBridgeTask,
  project: ModProject,
  game: Game,
  adapter: ReturnType<typeof getAdapterForProject>,
  compatibility: ReturnType<ReturnType<typeof getAdapterForProject>["compatibility"]>,
  template: ModTemplate | undefined,
): string {
  const manifest = project.manifest;
  return [
    `# Project context: ${project.name}`,
    "",
    "## Identity",
    "",
    `- Project ID: ${project.id}`,
    `- Slug: ${project.slug}`,
    `- Version: ${project.version}`,
    `- Description: ${project.description || "(none)"}`,
    `- Game: ${game.name} (${game.slug})`,
    `- Adapter: ${adapter.name} (${adapter.id})`,
    `- Template: ${template ? `${template.name} (${template.id}, ${template.creationLevel})` : project.templateId || "(none)"}`,
    `- Mod type: ${project.modType || manifest.modType || "(unspecified)"}`,
    `- Creation level: ${project.creationLevel || template?.creationLevel || adapter.creationLevel || "(unspecified)"}`,
    `- Loader: ${project.loader || manifest.loader || "(none)"}`,
    `- Game version: ${project.gameVersion || manifest.gameVersion || "(unspecified)"}`,
    `- Install root: ${manifest.installRoot || defaultInstallRoot(game.slug)}`,
    "",
    "## Manifest summary",
    "",
    `- Manifest: mashforge.mod.json (schemaVersion ${manifest.schemaVersion})`,
    `- Files entries: ${manifest.files.map((file) => `${file.source} -> ${file.target}`).join("; ") || "(none)"}`,
    `- Dependencies: ${manifest.dependencies.map((dep) => `${dep.name || dep.id}${dep.version ? ` ${dep.version}` : ""}${dep.optional ? " (optional)" : ""}`).join("; ") || "(none)"}`,
    `- Capabilities: ${(manifest.capabilities || []).join(", ") || "(none)"}`,
    "",
    "## Project files at task creation",
    "",
    ...(task.baseFiles.length > 0 ? task.baseFiles.map((file) => `- ${file}`) : ["- (none)"]),
    "",
    "## Compatibility notes",
    "",
    ...(compatibility.notes.length > 0 ? compatibility.notes.map((note) => `- ${note}`) : ["- (none)"]),
    ...(compatibility.issues.length > 0 ? compatibility.issues.map((issue) => `- Issue: ${issue}`) : []),
    ...(compatibility.warnings.length > 0 ? compatibility.warnings.map((warning) => `- Warning: ${warning}`) : []),
    "",
    "## Template and adapter limits",
    "",
    ...(template ? template.limitations.map((item) => `- ${item}`) : adapter.supportNotes.map((item) => `- ${item}`)),
    ...(template && template.requiresTools.length > 0 ? [`- Required tools: ${template.requiresTools.join(", ")}`] : []),
    "",
    "## Verification status",
    "",
    project.lastVerification
      ? `- Last verification: ${project.lastVerification.status} (${project.lastVerification.createdAt}) — ${project.lastVerification.summary}`
      : "- No verification report recorded yet.",
    project.lastBuild ? `- Last build: ${project.lastBuild.ok ? "passed" : "failed"} at ${project.lastBuild.at}` : "- No build recorded yet.",
    project.lastValidation ? `- Last validation: ${project.lastValidation.ok ? "passed" : "failed"} at ${project.lastValidation.at}` : "- No validation recorded yet.",
    "",
    "## Honesty requirements",
    "",
    "- Never claim a game or loader supports something that is not implemented or documented.",
    "- Never claim in-game behavior without actually testing it in the game.",
    "- Report missing tools, game installs, or loaders as blockers.",
    "",
  ].join("\n");
}

function renderReturnChecklist(task: AgentBridgeTask): string {
  return [
    "# Return checklist",
    "",
    `Task: ${task.title}`,
    "",
    "- [ ] Changes are inside `project/` and use project-relative paths.",
    "- [ ] No game installation files were edited directly.",
    "- [ ] No installers or executables were run automatically.",
    "- [ ] No secrets, API keys, or tokens were written into project files.",
    "- [ ] `mashforge.mod.json` is valid JSON and still matches schemaVersion 1.",
    "- [ ] Validation and build were run if the required tools exist; exact results are reported.",
    "- [ ] Deleted or renamed files are listed in `mashforge-result.json`.",
    "- [ ] `AGENT-REPORT.md` explains what changed, what was tested, and what was not tested.",
    "- [ ] Executables or suspicious scripts are called out explicitly (MashForge flags them and never runs them).",
    "- [ ] In-game behavior is only marked passed if it was actually observed in the game.",
    "",
    "Return the `project/` folder (or changed files) plus the report files as a zip or folder, then import it in MashForge → Agent Bridge.",
    "",
  ].join("\n");
}

export class AgentBridgeManager {
  private readonly store: Store;
  private readonly mods: ModManager;
  private readonly dataDir: string;
  private readonly hub?: WsHub;
  private onImportAccepted?: (task: AgentBridgeTask, importRecord: AgentBridgeImport) => void | Promise<void>;

  constructor(options: AgentBridgeOptions) {
    this.store = options.store;
    this.mods = options.mods;
    this.dataDir = options.dataDir;
    this.hub = options.hub;
  }

  setOnImportAccepted(handler: (task: AgentBridgeTask, importRecord: AgentBridgeImport) => void | Promise<void>): void {
    this.onImportAccepted = handler;
  }

  private emit(profileId: string, taskId?: string, importId?: string, projectId?: string): void {
    this.store.scheduleSave();
    this.hub?.sendToProfile(profileId, { type: "agent-bridge:update", taskId, importId, projectId });
  }

  private taskDir(profileId: string, taskId: string): string {
    return path.join(this.dataDir, "agent-bridge", profileId, taskId);
  }

  private findTask(profile: Profile, taskId: string): AgentBridgeTask {
    const task = this.store.findAgentBridgeTask(taskId);
    if (!task || task.profileId !== profile.id) fail(404, "BRIDGE_TASK_NOT_FOUND", "Agent Bridge task not found");
    return task;
  }

  private findImport(profile: Profile, importId: string): AgentBridgeImport {
    const record = this.store.findAgentBridgeImport(importId);
    if (!record || record.profileId !== profile.id) fail(404, "BRIDGE_IMPORT_NOT_FOUND", "Agent Bridge import not found");
    return record;
  }

  listState(profile: Profile): AgentBridgeState {
    return {
      tasks: this.store.getAgentBridgeTasks(profile.id).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
      imports: this.store.getAgentBridgeImports(profile.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
      roles: AGENT_ROLES,
      modes: MODES,
      instructionsVersion: INSTRUCTIONS_VERSION,
    };
  }

  listTasks(profile: Profile, projectId?: string): AgentBridgeTask[] {
    return this.store.getAgentBridgeTasks(profile.id, projectId).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  listImports(profile: Profile, projectId?: string, taskId?: string): AgentBridgeImport[] {
    return this.store.getAgentBridgeImports(profile.id, projectId, taskId).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async createTask(
    profile: Profile,
    projectId: string,
    input: AgentBridgeCreateInput,
    options: AgentBridgeCreateOptions = {},
  ): Promise<AgentBridgeTaskDetail> {
    const project = await this.mods.getProjectDetail(profile, projectId);
    const prompt = (input.prompt || "").trim().slice(0, 12000);
    if (!prompt) fail(400, "INVALID_INPUT", "prompt is required");
    if (input.role !== undefined && !isAgentRole(input.role)) fail(400, "INVALID_INPUT", "role must be researcher, designer, developer, tester, or reviewer");
    const role: AgentRole = isAgentRole(input.role) ? input.role : "developer";
    const mode: AgentBridgeMode =
      input.mode === "instructions-only" || input.mode === "selected" || input.mode === "complete" ? input.mode : "complete";
    if (input.mode !== undefined && !["complete", "instructions-only", "selected"].includes(input.mode)) {
      fail(400, "INVALID_INPUT", "mode must be complete, instructions-only, or selected");
    }
    const sourceDir = options.sourceDir || options.targetDir || project.dir;
    const targetDir = options.targetDir || project.dir;
    const baseFiles = await listProjectFiles(sourceDir);
    const baseHashes = await hashFiles(sourceDir, baseFiles);
    let selectedFiles: string[] = [];
    if (mode === "selected") {
      const requested = Array.isArray(input.files) ? input.files : [];
      const normalized = [...new Set(requested.map((item) => normalizeRelativePath(item)).filter((item): item is string => Boolean(item)))];
      if (normalized.length === 0) fail(400, "NO_FILES_SELECTED", "Select at least one project file for selected mode");
      const missing = normalized.filter((item) => !baseFiles.includes(item));
      if (missing.length > 0) fail(400, "FILE_NOT_FOUND", `Selected files are not in the project: ${missing.join(", ")}`);
      selectedFiles = normalized;
    }
    const roleDef = getAgentRole(role);
    const id = crypto.randomUUID();
    const dir = this.taskDir(profile.id, id);
    const now = nowIso();
    const task: AgentBridgeTask = {
      id,
      projectId: project.id,
      profileId: profile.id,
      projectName: project.name,
      projectSlug: project.slug,
      gameSlug: project.gameSlug,
      adapterId: project.adapterId,
      title: (input.title?.trim() || `${roleDef.defaultTaskTitle}: ${project.name}`).slice(0, 120),
      role,
      prompt,
      mode,
      selectedFiles,
      includeContext: input.includeContext !== false,
      agentLabel: input.agentLabel?.trim().slice(0, 80) || null,
      notes: input.notes?.trim().slice(0, 4000) || null,
      status: "open",
      packageDir: path.join(dir, "package"),
      exportFile: path.join(dir, `${project.slug}-agent-task.zip`),
      targetDir: path.resolve(targetDir) === path.resolve(project.dir) ? null : targetDir,
      baseHashes,
      baseFiles,
      lastImportId: null,
      orchestrationId: options.orchestrationId || null,
      orchestrationTaskId: options.orchestrationTaskId || null,
      createdAt: now,
      updatedAt: now,
      regeneratedAt: null,
    };
    await this.buildPackage(task, project, sourceDir);
    this.store.addAgentBridgeTask(task);
    this.emit(profile.id, task.id, undefined, project.id);
    return this.getTaskDetail(profile, task.id);
  }

  private async buildPackage(task: AgentBridgeTask, project: ModProject, sourceDir: string): Promise<void> {
    const owner = this.store.findProfile(project.profileId);
    if (!owner) fail(404, "PROFILE_NOT_FOUND", "Project owner profile not found");
    const game = await resolveGame(this.store, owner, project.gameSlug);
    const adapter = getAdapterForProject(project);
    const compatibility = adapter.compatibility(game, project);
    const template = adapter.templates?.find((item) => item.id === project.templateId) ?? adapter.templates?.find((item) => item.default) ?? adapter.templates?.[0];
    const packageDir = task.packageDir;
    await fsp.rm(packageDir, { recursive: true, force: true });
    await fsp.mkdir(packageDir, { recursive: true });
    const filesToCopy = task.mode === "complete" ? task.baseFiles : task.mode === "selected" ? task.selectedFiles : [];
    for (const rel of filesToCopy) {
      const src = safeJoin(sourceDir, rel);
      try {
        const buffer = await fsp.readFile(src);
        await writeBufferEnsured(safeJoin(packageDir, path.posix.join("project", rel)), buffer);
      } catch {
        // file vanished between listing and copy; skip
      }
    }
    const manifestPath = safeJoin(sourceDir, "mashforge.mod.json");
    try {
      const manifestBuffer = await fsp.readFile(manifestPath);
      await writeBufferEnsured(safeJoin(packageDir, path.posix.join("context", "mashforge.mod.json")), manifestBuffer);
    } catch {
      // no manifest
    }
    const fileList = [];
    for (const rel of task.baseFiles) {
      let sizeBytes = 0;
      try {
        sizeBytes = (await fsp.stat(safeJoin(sourceDir, rel))).size;
      } catch {
        // ignore
      }
      fileList.push({ path: rel, sizeBytes, sha256: task.baseHashes[rel] || null });
    }
    await writeBufferEnsured(
      path.join(packageDir, "context", "project-files.json"),
      Buffer.from(JSON.stringify({ generatedAt: nowIso(), files: fileList, baseHashes: task.baseHashes }, null, 2), "utf8"),
    );
    if (task.includeContext) {
      await writeBufferEnsured(
        path.join(packageDir, "context", "adapter.json"),
        Buffer.from(
          JSON.stringify(
            {
              adapter: adapter.info(),
              template: template || null,
              compatibility,
              project: {
                id: project.id,
                name: project.name,
                slug: project.slug,
                version: project.version,
                gameSlug: project.gameSlug,
                adapterId: project.adapterId,
                templateId: project.templateId || null,
                modType: project.modType || null,
                creationLevel: project.creationLevel || null,
                loader: project.loader || null,
                gameVersion: project.gameVersion || null,
              },
            },
            null,
            2,
          ),
          "utf8",
        ),
      );
      await writeBufferEnsured(
        path.join(packageDir, "context", "validation.json"),
        Buffer.from(JSON.stringify(project.lastValidation || { note: "No validation recorded yet." }, null, 2), "utf8"),
      );
      await writeBufferEnsured(
        path.join(packageDir, "context", "build.json"),
        Buffer.from(JSON.stringify(project.lastBuild || { note: "No build recorded yet." }, null, 2), "utf8"),
      );
      await writeBufferEnsured(
        path.join(packageDir, "context", "verification.json"),
        Buffer.from(JSON.stringify(project.lastVerification || { note: "No verification report recorded yet." }, null, 2), "utf8"),
      );
      await writeBufferEnsured(
        path.join(packageDir, "context", "history.json"),
        Buffer.from(JSON.stringify((project.history || []).slice(-30), null, 2), "utf8"),
      );
    }
    const projectForPackage: ModProject = {
      ...project,
      dir: sourceDir,
      files: task.baseFiles.map((rel) => ({
        path: rel,
        sizeBytes: 0,
        kind: "file" as const,
        updatedAt: nowIso(),
      })),
    };
    const contract = buildMashForgeContract({
      project: projectForPackage,
      game,
      prompt: task.prompt,
      compatibility,
      adapterName: adapter.name,
      installRoot: project.manifest.installRoot || defaultInstallRoot(game.slug),
    });
    const role = getAgentRole(task.role);
    const contractMarkdown = renderContractMarkdown(contract, "agents-md");
    const agentsMd = [
      contractMarkdown,
      "",
      "## Agent Bridge role and return instructions",
      "",
      rolePrompt(role, task.prompt),
      "",
      "### Return format",
      "",
      "- Return changed files under `project/` plus `AGENT-REPORT.md` (and optionally `mashforge-result.json`) at the root of the return archive.",
      "- MashForge previews every change and never overwrites project files without review.",
      "- Never claim in-game behavior you did not observe. Distinguish build verified, installation verified, launch verified, in-game verified, blocked, and not tested.",
      "",
    ].join("\n");
    const taskJson = {
      schemaVersion: 1,
      instructionsVersion: INSTRUCTIONS_VERSION,
      taskId: task.id,
      projectId: project.id,
      projectName: project.name,
      projectSlug: project.slug,
      gameSlug: project.gameSlug,
      adapterId: project.adapterId,
      templateId: project.templateId || null,
      modType: project.modType || null,
      role: task.role,
      mode: task.mode,
      title: task.title,
      prompt: task.prompt,
      selectedFiles: task.selectedFiles,
      includeContext: task.includeContext,
      baseFiles: task.baseFiles,
      baseHashes: task.baseHashes,
      createdAt: task.createdAt,
      regeneratedAt: task.regeneratedAt || null,
      returnFormat: {
        projectFolder: "project/",
        reportFiles: ["AGENT-REPORT.md", "mashforge-result.json"],
        notes: "MashForge previews all returned files, flags executables and suspicious content, and never executes imported files.",
      },
    };
    await writeBufferEnsured(path.join(packageDir, "mashforge-task.json"), Buffer.from(JSON.stringify(taskJson, null, 2), "utf8"));
    await writeBufferEnsured(path.join(packageDir, "START-HERE.md"), Buffer.from(renderStartHere(task, project, game, adapter.name), "utf8"));
    await writeBufferEnsured(path.join(packageDir, "TASK.md"), Buffer.from(renderTask(task, project), "utf8"));
    await writeBufferEnsured(path.join(packageDir, "AGENTS.md"), Buffer.from(agentsMd, "utf8"));
    await writeBufferEnsured(
      path.join(packageDir, "PROJECT-CONTEXT.md"),
      Buffer.from(renderProjectContext(task, project, game, adapter, compatibility, template), "utf8"),
    );
    await writeBufferEnsured(path.join(packageDir, "RETURN-CHECKLIST.md"), Buffer.from(renderReturnChecklist(task), "utf8"));
    await fsp.mkdir(path.dirname(task.exportFile), { recursive: true });
    await fsp.writeFile(task.exportFile, zipDirectory(packageDir));
  }

  private async listPackageFiles(packageDir: string): Promise<AgentBridgePackageFile[]> {
    const rels = await listProjectFiles(packageDir, 4000);
    const out: AgentBridgePackageFile[] = [];
    for (const rel of rels) {
      try {
        const buffer = await fsp.readFile(path.join(packageDir, rel));
        const kind: AgentBridgePackageFile["kind"] =
          rel === "mashforge-task.json" ? "manifest" : rel.startsWith("context/") ? "context" : rel.startsWith("project/") ? "project" : "instruction";
        const reasons = suspiciousReasons(rel, buffer);
        out.push({
          path: rel,
          sizeBytes: buffer.length,
          sha256: sha256(buffer),
          kind,
          executable: isExecutableName(rel),
          suspicious: reasons.length > 0,
          suspiciousReasons: reasons,
        });
      } catch {
        // ignore vanished file
      }
    }
    return out;
  }

  async getTaskDetail(profile: Profile, taskId: string): Promise<AgentBridgeTaskDetail> {
    const task = this.findTask(profile, taskId);
    let instructionsMarkdown = "";
    try {
      instructionsMarkdown = await fsp.readFile(path.join(task.packageDir, "START-HERE.md"), "utf8");
    } catch {
      instructionsMarkdown = "";
    }
    return {
      ...task,
      packageFiles: await this.listPackageFiles(task.packageDir),
      instructionsMarkdown,
      exportUrl: `/api/agent-bridge/tasks/${task.id}/export`,
      imports: this.listImports(profile, undefined, task.id),
    };
  }

  async regenerateTask(profile: Profile, taskId: string): Promise<AgentBridgeTaskDetail> {
    const task = this.findTask(profile, taskId);
    const project = await this.mods.getProjectDetail(profile, task.projectId);
    const sourceDir = task.targetDir || project.dir;
    const baseFiles = await listProjectFiles(sourceDir);
    const baseHashes = await hashFiles(sourceDir, baseFiles);
    if (task.mode === "selected") {
      const selected = task.selectedFiles.filter((rel) => baseFiles.includes(rel));
      if (selected.length === 0) fail(400, "NO_FILES_SELECTED", "None of the selected files exist in the project anymore");
      task.selectedFiles = selected;
    }
    task.baseFiles = baseFiles;
    task.baseHashes = baseHashes;
    task.regeneratedAt = nowIso();
    task.updatedAt = nowIso();
    task.status = "open";
    await this.buildPackage(task, project, sourceDir);
    this.emit(profile.id, task.id, undefined, project.id);
    return this.getTaskDetail(profile, task.id);
  }

  async exportTask(profile: Profile, taskId: string): Promise<{ buffer: Buffer; fileName: string }> {
    const task = this.findTask(profile, taskId);
    try {
      await fsp.access(task.exportFile);
    } catch {
      const project = await this.mods.getProjectDetail(profile, task.projectId);
      await this.buildPackage(task, project, task.targetDir || project.dir);
    }
    return { buffer: await fsp.readFile(task.exportFile), fileName: `${task.projectSlug}-agent-task.zip` };
  }

  async deleteTask(profile: Profile, taskId: string): Promise<{ ok: true }> {
    const task = this.findTask(profile, taskId);
    await fsp.rm(this.taskDir(profile.id, task.id), { recursive: true, force: true }).catch(() => undefined);
    this.store.removeAgentBridgeTask(task.id);
    this.emit(profile.id, task.id, undefined, task.projectId);
    return { ok: true };
  }

  async previewImport(profile: Profile, taskId: string, input: AgentBridgeImportInput): Promise<AgentBridgeImport> {
    const task = this.findTask(profile, taskId);
    const project = await this.mods.getProjectDetail(profile, task.projectId);
    const targetDir = task.targetDir || project.dir;
    let raw = new Map<string, Buffer>();
    let sourceKind: AgentBridgeImport["sourceKind"] = "report";
    let sourceName = "report";
    if (typeof input.archiveBase64 === "string" && input.archiveBase64.trim()) {
      const buffer = Buffer.from(input.archiveBase64, "base64");
      raw = extractZip(buffer);
      sourceKind = "zip";
      sourceName = input.fileName?.trim() || "agent-result.zip";
    } else if (Array.isArray(input.files) && input.files.length > 0) {
      if (input.files.length > MAX_IMPORT_ENTRIES) fail(400, "ARCHIVE_TOO_LARGE", `Import has more than ${MAX_IMPORT_ENTRIES} files`);
      let total = 0;
      for (const file of input.files) {
        const rel = normalizeRelativePath(file.path);
        if (!rel) fail(400, "UNSAFE_PATH", `Import contains an unsafe path: ${file.path}`);
        const buffer = typeof file.base64 === "string" ? Buffer.from(file.base64, "base64") : Buffer.from(file.content ?? "", "utf8");
        total += buffer.length;
        if (total > MAX_IMPORT_BYTES) fail(400, "ARCHIVE_TOO_LARGE", "Import expands to more than 100 MB");
        if (buffer.length > MAX_SINGLE_FILE_BYTES) fail(400, "FILE_TOO_LARGE", `File is larger than 50 MB: ${rel}`);
        raw.set(rel, buffer);
      }
      sourceKind = input.files.length > 1 ? "folder" : "files";
      sourceName = input.fileName?.trim() || "returned-files";
    }
    const unwrapped = unwrapIncoming(raw);
    let reportText = typeof input.reportText === "string" && input.reportText.trim() ? input.reportText.trim().slice(0, 20000) : unwrapped.reportText;
    const result = unwrapped.result;
    const warnings: string[] = [...unwrapped.warnings];
    const errors: string[] = [];
    if (unwrapped.files.size === 0 && !reportText && !result) {
      fail(400, "EMPTY_IMPORT", "No project files or report were found in the import");
    }
    if (sourceKind === "report" && unwrapped.files.size > 0) sourceKind = "files";
    const currentFiles = await listProjectFiles(targetDir);
    const currentHashes = await hashFiles(targetDir, currentFiles);
    const incoming = [...unwrapped.files.entries()].map(([rel, buffer]) => {
      const reasons = suspiciousReasons(rel, buffer);
      return {
        rel,
        buffer,
        sha: sha256(buffer),
        size: buffer.length,
        binary: isBinaryBuffer(buffer),
        executable: isExecutableName(rel),
        suspicious: reasons.length > 0,
        reasons,
      };
    });
    const incomingByPath = new Map(incoming.map((item) => [item.rel, item]));
    const explicitRenames = new Map<string, string>();
    for (const rename of result?.renamed || []) {
      if (incomingByPath.has(rename.to) && currentHashes[rename.from]) explicitRenames.set(rename.to, rename.from);
    }
    const autoRenames = new Map<string, string>();
    const usedOriginals = new Set<string>();
    for (const item of incoming) {
      if (currentHashes[item.rel] || explicitRenames.has(item.rel)) continue;
      const candidates = task.baseFiles.filter(
        (base) => !incomingByPath.has(base) && currentHashes[base] && task.baseHashes[base] === item.sha && !usedOriginals.has(base),
      );
      if (candidates.length === 0) continue;
      const preferred =
        candidates.find((candidate) => path.posix.basename(candidate) === path.posix.basename(item.rel)) ||
        candidates.find((candidate) => path.posix.dirname(candidate) === path.posix.dirname(item.rel)) ||
        candidates[0];
      autoRenames.set(item.rel, preferred);
      usedOriginals.add(preferred);
    }
    const files: AgentBridgeImportFile[] = [];
    const handledOriginals = new Set<string>();
    for (const item of incoming) {
      const originalPath = explicitRenames.get(item.rel) || autoRenames.get(item.rel) || null;
      const baseSha = task.baseHashes[item.rel] ?? null;
      const currentSha = currentHashes[item.rel] ?? null;
      let action: AgentBridgeImportFile["action"];
      let conflict = false;
      let note: string | null = null;
      if (originalPath) {
        action = "renamed";
        const originalCurrent = currentHashes[originalPath] ?? null;
        const originalBase = task.baseHashes[originalPath] ?? null;
        conflict = originalCurrent !== originalBase;
        handledOriginals.add(originalPath);
        note = `Renamed from ${originalPath}`;
      } else if (currentSha) {
        if (currentSha === item.sha) {
          action = "unchanged";
          note = "Identical to the current project file.";
        } else {
          action = "modified";
          conflict = currentSha !== baseSha;
          if (conflict) note = "The project file changed after this task package was created.";
        }
      } else {
        action = "added";
        conflict = Boolean(baseSha && currentSha !== baseSha);
        if (conflict) note = "The project file existed when the task was created but is now missing.";
      }
      files.push({
        path: item.rel,
        action,
        originalPath,
        sizeBytes: item.size,
        binary: item.binary,
        executable: item.executable,
        suspicious: item.suspicious,
        suspiciousReasons: item.reasons,
        baseSha256: baseSha,
        currentSha256: currentSha,
        incomingSha256: item.sha,
        conflict,
        decision: "pending",
        preview: previewText(item.buffer),
        note,
      });
    }
    for (const deletedPath of result?.deleted || []) {
      if (!currentHashes[deletedPath]) {
        warnings.push(`Deleted file listed in mashforge-result.json is not in the project: ${deletedPath}`);
        continue;
      }
      const baseSha = task.baseHashes[deletedPath] ?? null;
      const currentSha = currentHashes[deletedPath];
      files.push({
        path: deletedPath,
        action: "deleted",
        originalPath: null,
        sizeBytes: 0,
        binary: false,
        executable: false,
        suspicious: false,
        suspiciousReasons: [],
        baseSha256: baseSha,
        currentSha256: currentSha,
        incomingSha256: null,
        conflict: currentSha !== baseSha,
        decision: "pending",
        preview: null,
        note: "Listed as deleted in mashforge-result.json.",
      });
    }
    files.sort((a, b) => a.path.localeCompare(b.path));
    const incomingPaths = new Set(incoming.map((item) => item.rel));
    const deletedPaths = new Set((result?.deleted || []).filter((rel) => currentHashes[rel]));
    const expectedFiles = task.mode === "complete" ? task.baseFiles : task.mode === "selected" ? task.selectedFiles : [];
    const missingOutputs = expectedFiles.filter(
      (rel) => !incomingPaths.has(rel) && !deletedPaths.has(rel) && !handledOriginals.has(rel),
    );
    for (const file of files) {
      if (file.executable) warnings.push(`Executable/script file: ${file.path}. MashForge will never execute it automatically.`);
      if (file.suspicious && !file.executable) warnings.push(`Suspicious content in ${file.path}: ${file.suspiciousReasons.join("; ")}`);
      if (file.conflict) warnings.push(`Conflict: ${file.path} changed in the project since the task package was created.`);
    }
    if (missingOutputs.length > 0) {
      warnings.push(`${missingOutputs.length} file${missingOutputs.length === 1 ? "" : "s"} from the task package were not returned: ${missingOutputs.slice(0, 12).join(", ")}${missingOutputs.length > 12 ? "…" : ""}`);
    }
    if (!reportText && !result) warnings.push("No AGENT-REPORT.md or mashforge-result.json was included; review the file changes directly.");
    const manifestFile = incomingByPath.get("mashforge.mod.json");
    if (manifestFile) {
      try {
        const parsed = JSON.parse(decodeText(manifestFile.buffer)) as Record<string, unknown>;
        if (parsed.schemaVersion !== 1) errors.push("Incoming mashforge.mod.json must have schemaVersion 1.");
        if (typeof parsed.gameSlug === "string" && parsed.gameSlug !== project.gameSlug) {
          warnings.push(`Incoming manifest gameSlug "${parsed.gameSlug}" differs from the project game "${project.gameSlug}".`);
        }
        if (typeof parsed.adapterId === "string" && parsed.adapterId !== project.adapterId) {
          warnings.push(`Incoming manifest adapterId "${parsed.adapterId}" differs from the project adapter "${project.adapterId}".`);
        }
      } catch {
        errors.push("Incoming mashforge.mod.json is not valid JSON.");
      }
    }
    if (result?.verification) warnings.push(`Agent-reported verification: ${result.verification}`);
    const importId = crypto.randomUUID();
    const importDir = path.join(this.taskDir(profile.id, task.id), "imports", importId);
    for (const item of incoming) {
      await writeBufferEnsured(safeJoin(importDir, path.posix.join("incoming", item.rel)), item.buffer);
    }
    if (reportText) await writeBufferEnsured(path.join(importDir, "report.txt"), Buffer.from(reportText, "utf8"));
    if (result) await writeBufferEnsured(path.join(importDir, "result.json"), Buffer.from(JSON.stringify(result, null, 2), "utf8"));
    const now = nowIso();
    const record: AgentBridgeImport = {
      id: importId,
      taskId: task.id,
      projectId: project.id,
      profileId: profile.id,
      sourceName,
      sourceKind,
      createdAt: now,
      updatedAt: now,
      status: "preview",
      files,
      missingOutputs,
      warnings: [...new Set(warnings)],
      errors,
      reportText: reportText || null,
      summary: result?.summary || null,
      revisionId: null,
      acceptedFiles: [],
      rejectedFiles: [],
      rolledBackAt: null,
      acceptedAt: null,
    };
    this.store.addAgentBridgeImport(record);
    task.lastImportId = record.id;
    task.updatedAt = now;
    this.emit(profile.id, task.id, record.id, project.id);
    return record;
  }

  getImport(profile: Profile, importId: string): AgentBridgeImport {
    return this.findImport(profile, importId);
  }

  async acceptImport(
    profile: Profile,
    importId: string,
    input: AgentBridgeAcceptInput = {},
  ): Promise<{ import: AgentBridgeImport; project: ModProject | null }> {
    const record = this.findImport(profile, importId);
    if (record.status !== "preview") fail(400, "IMPORT_NOT_PREVIEW", "This import has already been reviewed");
    if (record.errors.length > 0) fail(400, "IMPORT_HAS_ERRORS", record.errors.join("; "));
    const task = this.findTask(profile, record.taskId);
    const project = await this.mods.getProjectDetail(profile, record.projectId);
    const targetDir = task.targetDir || project.dir;
    const actionable = record.files.filter((file) => ["added", "modified", "deleted", "renamed", "conflict"].includes(file.action));
    const requested = Array.isArray(input.files) ? new Set(input.files) : null;
    if (requested) {
      const known = new Set(record.files.map((file) => file.path));
      const unknown = [...requested].filter((item) => !known.has(item));
      if (unknown.length > 0) fail(400, "FILE_NOT_FOUND", `Unknown import file: ${unknown.join(", ")}`);
    }
    const rejectSet = new Set(Array.isArray(input.rejectFiles) ? input.rejectFiles : []);
    const riskyAllowed = input.acceptRisky === true;
    const selected = actionable.filter((file) => {
      if (rejectSet.has(file.path)) return false;
      if (requested) return requested.has(file.path);
      if (input.acceptAll) return riskyAllowed || (!file.executable && !file.suspicious && !file.conflict);
      return file.decision === "pending" && (riskyAllowed || (!file.executable && !file.suspicious && !file.conflict));
    });
    if (selected.length === 0 && rejectSet.size === 0) {
      fail(400, "NOTHING_SELECTED", "Select at least one file to accept, or reject the import.");
    }
    const isMainProject = path.resolve(targetDir) === path.resolve(project.dir);
    let revisionId: string | null = null;
    const importDir = path.join(this.taskDir(profile.id, task.id), "imports", record.id);
    if (isMainProject) {
      const revision = await this.mods.snapshotProject(project, `Before importing agent results: ${task.title}`, record.id);
      revisionId = revision.id;
    } else {
      const snapshotDir = path.join(importDir, "snapshot");
      await fsp.rm(snapshotDir, { recursive: true, force: true });
      const existing = await listProjectFiles(targetDir);
      for (const rel of existing) {
        await writeBufferEnsured(path.join(snapshotDir, rel), await fsp.readFile(path.join(targetDir, rel)));
      }
    }
    const acceptedFiles: string[] = [];
    const rejectedFiles: string[] = [];
    for (const file of record.files) {
      if (selected.includes(file)) {
        const target = safeJoin(targetDir, file.path);
        if (file.action === "deleted") {
          await fsp.rm(target, { force: true }).catch(() => undefined);
          await pruneEmptyParents(target, targetDir);
        } else {
          if (file.action === "renamed" && file.originalPath) {
            const original = safeJoin(targetDir, file.originalPath);
            await fsp.rm(original, { force: true }).catch(() => undefined);
            await pruneEmptyParents(original, targetDir);
          }
          const buffer = await fsp.readFile(safeJoin(importDir, path.posix.join("incoming", file.path)));
          await writeBufferEnsured(target, buffer);
        }
        file.decision = "accepted";
        acceptedFiles.push(file.path);
      } else if (["added", "modified", "deleted", "renamed", "conflict"].includes(file.action)) {
        file.decision = "rejected";
        rejectedFiles.push(file.path);
      }
    }
    for (const pathValue of rejectSet) {
      const file = record.files.find((item) => item.path === pathValue);
      if (file && file.decision !== "accepted") {
        file.decision = "rejected";
        if (!rejectedFiles.includes(file.path)) rejectedFiles.push(file.path);
      }
    }
    record.acceptedFiles = acceptedFiles;
    record.rejectedFiles = rejectedFiles;
    record.revisionId = revisionId;
    record.acceptedAt = nowIso();
    record.updatedAt = record.acceptedAt;
    record.status = acceptedFiles.length > 0 ? (rejectedFiles.length > 0 ? "partial" : "accepted") : "rejected";
    task.status = "imported";
    task.updatedAt = record.updatedAt;
    task.lastImportId = record.id;
    let projectResult: ModProject | null = null;
    if (isMainProject) {
      projectResult = await this.mods.getProjectDetail(profile, project.id);
      projectResult.status = "draft";
      this.mods.recordEvent(
        projectResult,
        "agent-bridge",
        `Imported ${acceptedFiles.length} file${acceptedFiles.length === 1 ? "" : "s"} from agent task: ${task.title}`,
        acceptedFiles.join(", ") || null,
        profile.name,
      );
      this.store.scheduleSave();
    }
    if (this.onImportAccepted) {
      try {
        await this.onImportAccepted(task, record);
      } catch {
        // orchestration callback is best effort
      }
    }
    this.emit(profile.id, task.id, record.id, project.id);
    return { import: record, project: projectResult };
  }

  rejectImport(profile: Profile, importId: string, files?: string[]): AgentBridgeImport {
    const record = this.findImport(profile, importId);
    if (record.status !== "preview") fail(400, "IMPORT_NOT_PREVIEW", "This import has already been reviewed");
    const requested = Array.isArray(files) && files.length > 0 ? new Set(files) : null;
    for (const file of record.files) {
      if (file.action === "unchanged") continue;
      if (requested && !requested.has(file.path)) continue;
      if (file.decision !== "accepted") {
        file.decision = "rejected";
        if (!record.rejectedFiles.includes(file.path)) record.rejectedFiles.push(file.path);
      }
    }
    record.status = "rejected";
    record.updatedAt = nowIso();
    this.emit(profile.id, record.taskId, record.id, record.projectId);
    return record;
  }

  async rollbackImport(profile: Profile, importId: string): Promise<{ import: AgentBridgeImport; project: ModProject | null }> {
    const record = this.findImport(profile, importId);
    if (record.status !== "accepted" && record.status !== "partial") {
      fail(400, "IMPORT_NOT_ACCEPTED", "Only accepted imports can be rolled back");
    }
    const task = this.findTask(profile, record.taskId);
    const project = await this.mods.getProjectDetail(profile, record.projectId);
    const targetDir = task.targetDir || project.dir;
    const isMainProject = path.resolve(targetDir) === path.resolve(project.dir);
    let projectResult: ModProject | null = null;
    if (isMainProject && record.revisionId) {
      projectResult = await this.mods.rollbackRevision(profile, project.id, record.revisionId);
      this.mods.recordEvent(projectResult, "agent-bridge", `Rolled back agent import: ${task.title}`, record.id, profile.name);
    } else {
      const snapshotDir = path.join(this.taskDir(profile.id, task.id), "imports", record.id, "snapshot");
      const existing = await listProjectFiles(targetDir);
      for (const rel of existing) {
        await fsp.rm(path.join(targetDir, rel), { force: true }).catch(() => undefined);
      }
      const snapshotFiles = await listProjectFiles(snapshotDir);
      for (const rel of snapshotFiles) {
        await writeBufferEnsured(path.join(targetDir, rel), await fsp.readFile(path.join(snapshotDir, rel)));
      }
      if (isMainProject) {
        projectResult = await this.mods.getProjectDetail(profile, project.id);
        this.mods.recordEvent(projectResult, "agent-bridge", `Rolled back agent import: ${task.title}`, record.id, profile.name);
      }
    }
    record.status = "rolled-back";
    record.rolledBackAt = nowIso();
    record.updatedAt = record.rolledBackAt;
    task.status = "open";
    task.updatedAt = record.updatedAt;
    this.emit(profile.id, task.id, record.id, project.id);
    return { import: record, project: projectResult };
  }
}
