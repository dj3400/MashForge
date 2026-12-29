import { spawnSync, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fsp from "node:fs/promises";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { spawnAgentProcess } from "./registry";

export interface FreecodeRunOptions {
  executable: string;
  workDir: string;
  prompt: string;
  env?: Record<string, string>;
  timeoutMs?: number;
  registerProcess?: (child: ChildProcess) => void;
  isCancelled?: () => boolean;
  onOutput?: (chunk: string, stream: "stdout" | "stderr") => void;
  onStep?: (title: string, detail: string) => void;
}

export interface FreecodeRunResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  cancelled: boolean;
  summary: string;
  model?: string | null;
  error?: string;
}

interface FreecodeStatus {
  connected?: boolean;
  user?: { id?: string; name?: string; tier?: string };
}

interface FreecodeIpcResult<T = any> {
  _tag?: "Success" | "Failure";
  value?: T;
  error?: { code?: string; message?: string; diagnosticMessage?: string };
}

interface FreecodeSnapshot {
  busy?: boolean;
  taskTurn?: { id?: string; outcome?: string };
  messages?: Array<{
    id?: string;
    type?: string;
    text?: string;
    content?: Array<{
      id?: string;
      type?: string;
      name?: string;
      text?: string;
      state?: { status?: string; content?: Array<{ type?: string; text?: string }> };
    }>;
  }>;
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
      const res = spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
      if (res.error || res.status !== 0) {
        try {
          child.kill();
        } catch {
          // ignore
        }
      }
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

function listOpencodePids(): Set<number> {
  const pids = new Set<number>();
  if (process.platform !== "win32") return pids;
  try {
    const result = spawnSync("tasklist", ["/FI", "IMAGENAME eq opencode.exe", "/FO", "CSV", "/NH"], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 10_000,
    });
    for (const line of (result.stdout || "").split(/\r?\n/)) {
      const match = line.match(/^"opencode\.exe","(\d+)"/i);
      if (match) pids.add(Number(match[1]));
    }
  } catch {
    // best effort
  }
  return pids;
}

function killPid(pid: number): void {
  try {
    if (process.platform === "win32") {
      spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    } else {
      process.kill(pid, "SIGTERM");
    }
  } catch {
    // ignore
  }
}

function freecodeDataRoot(): string {
  return process.env.MASHFORGE_FREECODE_DATA_DIR || path.join(os.homedir(), ".freecode", "native", "desktop");
}

function freecodeLocalStatePath(): string {
  if (process.env.MASHFORGE_FREECODE_LOCAL_STATE) return process.env.MASHFORGE_FREECODE_LOCAL_STATE;
  const home = os.homedir();
  if (process.platform === "win32") {
    const appData = process.env.APPDATA || path.join(home, "AppData", "Roaming");
    return path.join(appData, "freecode-desktop", "Local State");
  }
  if (process.platform === "darwin") {
    return path.join(home, "Library", "Application Support", "freecode-desktop", "Local State");
  }
  const config = process.env.XDG_CONFIG_HOME || path.join(home, ".config");
  return path.join(config, "freecode-desktop", "Local State");
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

async function injectRecentProject(homeDir: string, projectId: string, workDir: string, userId?: string): Promise<void> {
  const recentDir = path.join(homeDir, "recent-projects");
  await fsp.mkdir(recentDir, { recursive: true });
  let target: string | null = null;
  if (userId) {
    target = path.join(recentDir, `${crypto.createHash("sha256").update(userId).digest("hex")}.json`);
  } else {
    const files = (await fsp.readdir(recentDir).catch(() => [] as string[])).filter((name) => name.endsWith(".json"));
    if (files.length > 0) target = path.join(recentDir, files[0]);
  }
  if (!target) return;
  let entries: any[] = [];
  try {
    const parsed = JSON.parse(await fsp.readFile(target, "utf8"));
    if (Array.isArray(parsed)) entries = parsed;
  } catch {
    entries = [];
  }
  const now = Date.now();
  entries = entries.filter((entry) => entry?.id !== projectId);
  entries.unshift({
    id: projectId,
    title: "MashForge project",
    location: { directory: workDir },
    archived: false,
    openedAt: now,
    createdAt: now,
    lastPromptAt: now,
  });
  await fsp.writeFile(target, JSON.stringify(entries.slice(0, 100)), "utf8");
}

class CdpConnection {
  private ws: WebSocket;
  private nextId = 0;
  private pending = new Map<number, { resolve: (message: any) => void; reject: (err: Error) => void; timer: NodeJS.Timeout }>();

  constructor(ws: WebSocket) {
    this.ws = ws;
    const rejectAll = (err: Error) => {
      for (const entry of this.pending.values()) {
        clearTimeout(entry.timer);
        entry.reject(err);
      }
      this.pending.clear();
    };
    ws.on("message", (data) => {
      try {
        const message = JSON.parse(String(data));
        if (message.id && this.pending.has(message.id)) {
          const entry = this.pending.get(message.id)!;
          this.pending.delete(message.id);
          clearTimeout(entry.timer);
          entry.resolve(message);
        }
      } catch {
        // ignore malformed CDP frames
      }
    });
    ws.on("close", () => rejectAll(new Error("FreeCode CDP connection closed")));
    ws.on("error", (err) => rejectAll(err instanceof Error ? err : new Error(String(err))));
  }

  static async connect(url: string): Promise<CdpConnection> {
    const ws = new WebSocket(url);
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", (err) => reject(err));
    });
    return new CdpConnection(ws);
  }

  send(method: string, params: Record<string, unknown> = {}, timeoutMs = 30_000): Promise<any> {
    return new Promise((resolve, reject) => {
      const id = ++this.nextId;
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`FreeCode CDP ${method} timed out`));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  async evaluate<T = any>(expression: string): Promise<T> {
    const response = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (response.result?.exceptionDetails) {
      const text = response.result.exceptionDetails.exception?.description || response.result.exceptionDetails.text || "FreeCode evaluation failed";
      throw new Error(String(text).slice(0, 500));
    }
    return response.result?.result?.value as T;
  }

  close(): void {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

interface LaunchedFreecode {
  child: ChildProcess;
  cdp: CdpConnection;
  tempDir: string;
  homeDir: string;
  projectId: string;
  beforeOpencode: Set<number>;
  stderr: () => string;
  close: () => Promise<void>;
}

async function launchFreecode(options: {
  executable: string;
  workDir: string;
  env?: Record<string, string>;
  registerProcess?: (child: ChildProcess) => void;
}): Promise<LaunchedFreecode> {
  const sourceHome = freecodeDataRoot();
  const localState = freecodeLocalStatePath();
  if (!fs.existsSync(sourceHome)) throw new Error(`FreeCode Desktop data was not found at ${sourceHome}. Sign in to FreeCode Desktop first.`);
  if (!fs.existsSync(localState)) throw new Error(`FreeCode Desktop sign-in data was not found at ${localState}. Sign in to FreeCode Desktop first.`);
  const tempDir = path.join(os.tmpdir(), `mashforge-freecode-${crypto.randomUUID()}`);
  const homeDir = path.join(tempDir, "home");
  const profileDir = path.join(tempDir, "profile");
  await fsp.mkdir(profileDir, { recursive: true });
  await fsp.cp(sourceHome, homeDir, { recursive: true });
  await fsp.mkdir(path.join(homeDir, "electron"), { recursive: true });
  await fsp.copyFile(localState, path.join(homeDir, "electron", "Local State"));
  const projectId = `local_${crypto.randomUUID()}`;
  await injectRecentProject(homeDir, projectId, options.workDir);
  const port = await getFreePort();
  const beforeOpencode = listOpencodePids();
  let stderr = "";
  const child = spawnAgentProcess(options.executable, [`--remote-debugging-port=${port}`, `--user-data-dir=${profileDir}`], {
    cwd: options.workDir,
    env: { ...(options.env || {}), FREECODE_HOME: homeDir },
  });
  options.registerProcess?.(child);
  child.stderr?.on("data", (chunk) => {
    stderr += chunk.toString();
    if (stderr.length > 120_000) stderr = stderr.slice(-120_000);
  });
  let page: { webSocketDebuggerUrl?: string } | null = null;
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`FreeCode Desktop exited before its window opened (code ${child.exitCode}).`);
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json`);
      if (res.ok) {
        const targets = (await res.json()) as Array<{ type?: string; url?: string; webSocketDebuggerUrl?: string }>;
        page = targets.find((target) => target.type === "page" && target.webSocketDebuggerUrl) || null;
        if (page) break;
      }
    } catch {
      // wait for the debugging endpoint
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  if (!page?.webSocketDebuggerUrl) {
    killProcessTree(child);
    throw new Error("FreeCode Desktop did not expose its local automation endpoint.");
  }
  const cdp = await CdpConnection.connect(page.webSocketDebuggerUrl);
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    cdp.close();
    killProcessTree(child);
    child.stdout?.destroy();
    child.stderr?.destroy();
    child.stdin?.destroy();
    child.unref?.();
    await new Promise((resolve) => setTimeout(resolve, 300));
    for (const pid of listOpencodePids()) {
      if (!beforeOpencode.has(pid)) killPid(pid);
    }
    await fsp.rm(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  };
  return { child, cdp, tempDir, homeDir, projectId, beforeOpencode, stderr: () => stderr, close };
}

async function waitForFreecodeApi(cdp: CdpConnection, timeoutMs = 30_000): Promise<FreecodeStatus> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const status = await cdp.evaluate<FreecodeStatus | null>(
      `(async () => { if (!window.localFreecode || typeof window.localFreecode.status !== 'function') return null; try { return await window.localFreecode.status(); } catch { return null; } })()`,
    );
    if (status) {
      if (!status.connected) throw new Error("FreeCode Desktop is not signed in. Sign in to FreeCode Desktop and retry.");
      return status;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error("FreeCode Desktop did not finish initializing its local API.");
}

function unwrapIpc<T>(result: FreecodeIpcResult<T>, label: string): T {
  if (result?._tag === "Failure") {
    const error = result.error;
    throw new Error(`FreeCode ${label} failed: ${error?.message || error?.code || "unknown error"}${error?.diagnosticMessage ? ` (${error.diagnosticMessage})` : ""}`);
  }
  return result?.value as T;
}

function assistantSummary(snapshot: FreecodeSnapshot): string {
  const messages = snapshot.messages || [];
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message.type !== "assistant") continue;
    const texts = (message.content || [])
      .filter((item) => item.type === "text" && item.text)
      .map((item) => String(item.text));
    if (texts.length > 0) return texts.join("\n").slice(0, 2000);
    if (message.text) return String(message.text).slice(0, 2000);
  }
  return "FreeCode completed the task.";
}

function snapshotModel(snapshot: FreecodeSnapshot): string | null {
  const messages = snapshot.messages || [];
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i] as any;
    if (message.type === "assistant" && message.usage?.model) return String(message.usage.model);
  }
  return null;
}

export async function runFreecodeDesktop(options: FreecodeRunOptions): Promise<FreecodeRunResult> {
  const timeoutMs = options.timeoutMs ?? 30 * 60 * 1000;
  let launched: LaunchedFreecode | null = null;
  let cancelled = false;
  let timedOut = false;
  try {
    launched = await launchFreecode({
      executable: options.executable,
      workDir: options.workDir,
      env: options.env,
      registerProcess: options.registerProcess,
    });
    const status = await waitForFreecodeApi(launched.cdp);
    const userId = status.user?.id;
    if (userId) await injectRecentProject(launched.homeDir, launched.projectId, options.workDir, userId);
    const recent = await launched.cdp.evaluate<FreecodeIpcResult<any[]>>(`window.localFreecode.recent()`);
    const recentProjects = unwrapIpc(recent, "recent projects");
    if (!Array.isArray(recentProjects) || !recentProjects.some((item) => item?.id === launched!.projectId)) {
      throw new Error("FreeCode Desktop did not accept the MashForge project entry.");
    }
    const created = await launched.cdp.evaluate<FreecodeIpcResult<{ id?: string }>>(
      `window.localFreecode.createChat(${JSON.stringify(launched.projectId)}, false, undefined, undefined)`,
    );
    const chat = unwrapIpc(created, "create chat");
    const chatId = chat?.id;
    if (!chatId) throw new Error("FreeCode Desktop did not return a chat id.");
    options.onStep?.("FreeCode chat created", chatId);
    const operationId = crypto.randomUUID();
    const promptResult = await launched.cdp.evaluate<FreecodeIpcResult<{ messageId?: string }>>(
      `window.localFreecode.prompt(${JSON.stringify(chatId)}, ${JSON.stringify(options.prompt)}, [], ${JSON.stringify(operationId)}, undefined, undefined, undefined, "full", undefined, undefined, undefined)`,
    );
    unwrapIpc(promptResult, "prompt");
    options.onStep?.("FreeCode prompt sent", options.prompt.slice(0, 500));
    const seenTools = new Set<string>();
    let finalSnapshot: FreecodeSnapshot | null = null;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (options.isCancelled?.()) {
        cancelled = true;
        break;
      }
      if (launched.child.exitCode !== null) throw new Error(`FreeCode Desktop exited while running the task (code ${launched.child.exitCode}).`);
      const raw = await launched.cdp.evaluate<FreecodeIpcResult<FreecodeSnapshot>>(
        `window.localFreecode.snapshot(${JSON.stringify(chatId)}, undefined, undefined, undefined, undefined)`,
      );
      const snapshot = unwrapIpc(raw, "snapshot");
      for (const message of snapshot.messages || []) {
        for (const item of message.content || []) {
          if (item.type !== "tool") continue;
          const key = item.id || `${message.id}:${item.name}:${item.state?.status}`;
          if (seenTools.has(key)) continue;
          seenTools.add(key);
          const detail = (item.state?.content || []).map((part) => part.text).filter(Boolean).join(" ").slice(0, 1000);
          options.onStep?.(`FreeCode tool: ${item.name || "tool"}`, detail);
        }
      }
      const outcome = snapshot.taskTurn?.outcome;
      if (outcome) {
        finalSnapshot = snapshot;
        if (outcome !== "succeeded") throw new Error(`FreeCode task ended with outcome ${outcome}.`);
        break;
      }
      if (snapshot.busy === false && (snapshot.messages || []).some((message) => message.type === "assistant")) {
        finalSnapshot = snapshot;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    if (cancelled) {
      return { exitCode: null, stdout: "", stderr: launched.stderr(), timedOut: false, cancelled: true, summary: "Cancelled by user." };
    }
    if (!finalSnapshot) {
      timedOut = true;
      return { exitCode: null, stdout: "", stderr: launched.stderr(), timedOut: true, cancelled: false, summary: "FreeCode timed out.", error: "FreeCode timed out." };
    }
    const summary = assistantSummary(finalSnapshot);
    const model = snapshotModel(finalSnapshot);
    const transcript = JSON.stringify({ chatId, outcome: finalSnapshot.taskTurn?.outcome, model, messages: finalSnapshot.messages }, null, 2);
    options.onOutput?.(transcript, "stdout");
    return { exitCode: 0, stdout: transcript, stderr: launched.stderr(), timedOut: false, cancelled: false, summary, model };
  } catch (err) {
    return {
      exitCode: null,
      stdout: "",
      stderr: launched?.stderr() || "",
      timedOut,
      cancelled,
      summary: "",
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    if (launched) await launched.close();
  }
}

export async function testFreecodeDesktop(executable: string): Promise<{ ok: boolean; message: string; version: string | null; user?: { id?: string; name?: string; tier?: string } }> {
  let launched: LaunchedFreecode | null = null;
  try {
    launched = await launchFreecode({ executable, workDir: process.cwd() });
    const status = await waitForFreecodeApi(launched.cdp, 30_000);
    const version = await fsp
      .readFile(path.join(path.dirname(executable), "resources", "app", "package.json"), "utf8")
      .then((raw) => {
        const parsed = JSON.parse(raw) as { version?: string };
        return parsed.version ? `freecode ${parsed.version}` : null;
      })
      .catch(() => null);
    return {
      ok: true,
      message: `FreeCode Desktop connected${version ? `: ${version}` : ""}; signed in${status.user?.tier ? ` (${status.user.tier})` : ""}.`,
      version,
      user: status.user ? { id: status.user.id, name: status.user.name, tier: status.user.tier } : undefined,
    };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err), version: null };
  } finally {
    if (launched) await launched.close();
  }
}
