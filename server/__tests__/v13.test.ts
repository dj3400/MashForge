process.env.MASHFORGE_DEMO_BOTS = "1";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fsp from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import AdmZip from "adm-zip";
import type {
  AgentBridgeImport,
  AgentBridgeTaskDetail,
  AgentRun,
  AIProviderTestResult,
  ModProject,
  OrchestrationDetail,
  Profile,
  VerificationReport,
} from "../../shared/types";
import { enforceContextLimit } from "../ai";
import { startServer, type StartedServer } from "../index";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

let server: StartedServer;
let tempDir: string;
let baseUrl: string;
let profile: Profile;
let viewer: Profile;
let minecraftDir: string;
let stardewDir: string;
let skyrimDir: string;
let witcherDir: string;
let cyberpunkDir: string;
let bg3Dir: string;
let valheimDir: string;
let gmodDir: string;
let mockServer: http.Server;
let mockUrl: string;
let mockRequests: { model: string; body: any }[] = [];
let mockRateCount = 0;
const sessionTokens = new Map<string, string>();

function authHeader(profileId: string): string {
  const token = sessionTokens.get(profileId);
  return `Bearer ${token ?? `invalid-${profileId}`}`;
}

async function api<T = any>(
  method: string,
  route: string,
  opts: { profileId?: string | null; body?: unknown; rawBody?: Buffer; headers?: Record<string, string>; raw?: boolean } = {},
): Promise<{ status: number; data: T; headers: Headers }> {
  const headers: Record<string, string> = { ...(opts.headers || {}) };
  if (opts.profileId) headers.Authorization = authHeader(opts.profileId);
  let body: BodyInit | undefined;
  if (opts.rawBody) body = opts.rawBody as unknown as BodyInit;
  else if (opts.body !== undefined) {
    body = JSON.stringify(opts.body);
    headers["Content-Type"] = "application/json";
  }
  const res = await fetch(baseUrl + route, { method, headers, body });
  if (opts.raw) {
    const buffer = Buffer.from(await res.arrayBuffer());
    return { status: res.status, data: buffer as unknown as T, headers: res.headers };
  }
  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  return { status: res.status, data: data as T, headers: res.headers };
}

async function createProfile(name: string, handle: string): Promise<Profile> {
  const res = await api("POST", "/api/profiles", { body: { name, handle } });
  assert.equal(res.status, 201, JSON.stringify(res.data));
  const profile = res.data.profile as Profile;
  sessionTokens.set(profile.id, res.data.sessionToken);
  return profile;
}

async function setGamePath(profileId: string, slug: string, patch: Record<string, unknown>) {
  const res = await api("PATCH", `/api/library/games/${slug}`, { profileId, body: patch });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  return res.data.game;
}

async function createProject(
  profileId: string,
  name: string,
  gameSlug: string,
  extra: Record<string, unknown> = {},
): Promise<ModProject> {
  const res = await api("POST", "/api/projects", { profileId, body: { name, gameSlug, description: `${name} description`, ...extra } });
  assert.equal(res.status, 201, JSON.stringify(res.data));
  return res.data.project as ModProject;
}

async function putFile(profileId: string, projectId: string, filePath: string, content: string) {
  const res = await api("PUT", `/api/projects/${projectId}/files`, { profileId, body: { path: filePath, content } });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  return res.data.project as ModProject;
}

async function getFile(profileId: string, projectId: string, filePath: string) {
  return api("GET", `/api/projects/${projectId}/files?path=${encodeURIComponent(filePath)}`, { profileId });
}

async function waitForRun(profileId: string, runId: string, timeoutMs = 15_000): Promise<AgentRun> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await api("GET", `/api/ai/runs/${runId}`, { profileId });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    const run = res.data.run as AgentRun;
    if (run.status !== "queued" && run.status !== "running") return run;
    await sleep(80);
  }
  throw new Error(`Run ${runId} did not finish in time`);
}

function zipOf(files: Record<string, string | Buffer>): Buffer {
  const zip = new AdmZip();
  for (const [name, content] of Object.entries(files)) {
    zip.addFile(name, Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8"));
  }
  return zip.toBuffer();
}

function mockChatResponse(model: string, body: any): { status: number; payload: any } {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const hasTools = Array.isArray(body.tools) && body.tools.length > 0;
  const last = messages[messages.length - 1];
  if (model === "auth-model") return { status: 401, payload: { error: { message: "invalid api key" } } };
  if (model === "quota-model") return { status: 402, payload: { error: { message: "insufficient_quota: billing limit reached" } } };
  if (model === "model-missing") return { status: 404, payload: { error: { message: "model not found" } } };
  if (model === "unavailable") return { status: 503, payload: { error: { message: "service unavailable" } } };
  if (model === "rate-model") {
    mockRateCount += 1;
    if (mockRateCount <= 1) return { status: 429, payload: { error: { message: "rate limit exceeded" } } };
    return { status: 200, payload: { choices: [{ message: { content: "OK" } }] } };
  }
  if (model === "readonly-model" && hasTools) {
    if (last?.role === "tool") {
      return { status: 200, payload: { choices: [{ message: { content: "", tool_calls: [{ id: "finish-1", type: "function", function: { name: "finish", arguments: JSON.stringify({ summary: "Read-only run finished without writing." }) } }] } }] } };
    }
    return {
      status: 200,
      payload: {
        choices: [
          {
            message: {
              content: "",
              tool_calls: [
                {
                  id: "write-1",
                  type: "function",
                  function: { name: "write_file", arguments: JSON.stringify({ path: "package/should-not-exist.txt", content: "blocked" }) },
                },
              ],
            },
          },
        ],
      },
    };
  }
  if (hasTools) {
    return {
      status: 200,
      payload: {
        choices: [
          {
            message: {
              content: "",
              tool_calls: [{ id: "finish-1", type: "function", function: { name: "finish", arguments: JSON.stringify({ summary: `Finished with ${model}` }) } }],
            },
          },
        ],
      },
    };
  }
  return { status: 200, payload: { choices: [{ message: { content: "OK" } }] } };
}

before(async () => {
  tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), "mashforge-v13-test-"));
  minecraftDir = path.join(tempDir, ".minecraft");
  await fsp.mkdir(path.join(minecraftDir, "resourcepacks"), { recursive: true });
  await fsp.mkdir(path.join(minecraftDir, "saves", "TestWorld", "datapacks"), { recursive: true });
  const fakeLauncher = path.join(tempDir, "FakeMinecraftLauncher.cmd");
  await fsp.writeFile(fakeLauncher, `@echo off\r\necho launched > "${path.join(tempDir, "minecraft-launched.txt")}"\r\nexit /b 0\r\n`, "utf8");

  stardewDir = path.join(tempDir, "Stardew Valley");
  await fsp.mkdir(path.join(stardewDir, "Mods", "ContentPatcher"), { recursive: true });
  skyrimDir = path.join(tempDir, "Skyrim Special Edition");
  await fsp.mkdir(path.join(skyrimDir, "Data"), { recursive: true });
  witcherDir = path.join(tempDir, "The Witcher 3");
  await fsp.mkdir(path.join(witcherDir, "Mods"), { recursive: true });
  cyberpunkDir = path.join(tempDir, "Cyberpunk 2077");
  await fsp.mkdir(path.join(cyberpunkDir, "r6", "scripts"), { recursive: true });
  await fsp.mkdir(path.join(cyberpunkDir, "bin", "x64", "plugins", "cyber_engine_tweaks"), { recursive: true });
  bg3Dir = path.join(tempDir, "Baldurs Gate 3");
  await fsp.mkdir(path.join(bg3Dir, "Mods"), { recursive: true });
  await fsp.mkdir(path.join(bg3Dir, "PlayerProfiles", "Public"), { recursive: true });
  valheimDir = path.join(tempDir, "Valheim");
  await fsp.mkdir(path.join(valheimDir, "BepInEx", "plugins"), { recursive: true });
  gmodDir = path.join(tempDir, "GarrysMod");
  await fsp.mkdir(path.join(gmodDir, "garrysmod", "addons"), { recursive: true });

  mockServer = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const url = req.url || "";
      const send = (status: number, payload: unknown) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(payload));
      };
      if (req.method === "GET" && url === "/v1/models") {
        send(200, { data: [{ id: "ok-model" }, { id: "fallback-ok" }, { id: "readonly-model" }, { id: "context-model" }] });
        return;
      }
      if (req.method === "GET" && url === "/api/tags") {
        send(200, { models: [{ name: "qwen3.5:4b", size: 123456, details: { context_length: 32768 } }] });
        return;
      }
      if (req.method === "GET" && url === "/api/v0/models") {
        send(200, { data: [{ id: "lmstudio-model", context_length: 8192 }] });
        return;
      }
      if (req.method === "POST" && url === "/v1/chat/completions") {
        let body: any = {};
        try {
          body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        } catch {
          send(400, { error: { message: "bad json" } });
          return;
        }
        mockRequests.push({ model: body.model, body });
        if (body.model === "slow") {
          setTimeout(() => send(200, { choices: [{ message: { content: "OK" } }] }), 1500);
          return;
        }
        const result = mockChatResponse(body.model, body);
        send(result.status, result.payload);
        return;
      }
      send(404, { error: { message: "not found" } });
    });
  });
  await new Promise<void>((resolve) => mockServer.listen(0, "127.0.0.1", () => resolve()));
  const address = mockServer.address();
  const port = typeof address === "object" && address ? address.port : 0;
  mockUrl = `http://127.0.0.1:${port}/v1`;

  server = await startServer({
    port: 0,
    host: "127.0.0.1",
    dataDir: path.join(tempDir, "data"),
    seedDir: path.join(repoRoot, "server", "__tests__", "fixtures", "seed"),
    scanRoots: { steam: [], epic: [], gog: [], riot: [], xbox: [] }, env: { ...process.env, EPIC_STATE_DIR: "", LOCALAPPDATA: "" },
    quiet: true,
  });
  baseUrl = server.url;
  profile = await createProfile("V13 Owner", "v13_owner");
  viewer = await createProfile("V13 Viewer", "v13_viewer");
  await setGamePath(profile.id, "minecraft-java", { installPath: minecraftDir, executablePath: fakeLauncher });
  await setGamePath(profile.id, "stardew-valley", { installPath: stardewDir });
  await setGamePath(profile.id, "skyrim-se", { installPath: skyrimDir });
  await setGamePath(profile.id, "the-witcher-3", { installPath: witcherDir, modsDir: path.join(witcherDir, "Mods") });
  await setGamePath(profile.id, "cyberpunk-2077", { installPath: cyberpunkDir });
  await setGamePath(profile.id, "baldurs-gate-3", { installPath: bg3Dir, modsDir: path.join(bg3Dir, "Mods") });
  await setGamePath(profile.id, "valheim", { installPath: valheimDir });
  await setGamePath(profile.id, "garrys-mod", { installPath: gmodDir });
});

after(async () => {
  if (server) await server.close();
  if (mockServer) await new Promise<void>((resolve) => mockServer.close(() => resolve()));
  if (tempDir) await fsp.rm(tempDir, { recursive: true, force: true });
});

test("Agent Bridge creates complete, instructions-only, and selected packages, exports zips, and regenerates", async () => {
  const project = await createProject(profile.id, "Bridge Pack", "minecraft-java");
  await putFile(profile.id, project.id, "package/notes.txt", "hello notes");
  const complete = await api("POST", `/api/projects/${project.id}/agent-bridge/tasks`, {
    profileId: profile.id,
    body: { title: "Complete task", prompt: "Rename the diamond items and validate.", role: "developer", mode: "complete" },
  });
  assert.equal(complete.status, 201, JSON.stringify(complete.data));
  const task = complete.data.task as AgentBridgeTaskDetail;
  assert.equal(task.role, "developer");
  assert.equal(task.mode, "complete");
  assert.ok(task.packageFiles.some((file) => file.path === "START-HERE.md"));
  assert.ok(task.packageFiles.some((file) => file.path === "TASK.md"));
  assert.ok(task.packageFiles.some((file) => file.path === "AGENTS.md"));
  assert.ok(task.packageFiles.some((file) => file.path === "PROJECT-CONTEXT.md"));
  assert.ok(task.packageFiles.some((file) => file.path === "RETURN-CHECKLIST.md"));
  assert.ok(task.packageFiles.some((file) => file.path === "mashforge-task.json"));
  assert.ok(task.packageFiles.some((file) => file.path === "context/mashforge.mod.json"));
  assert.ok(task.packageFiles.some((file) => file.path === "project/mashforge.mod.json"));
  assert.ok(task.packageFiles.some((file) => file.path === "project/package/pack.mcmeta"));
  assert.ok(task.packageFiles.some((file) => file.path === "project/package/notes.txt"));
  assert.ok(task.instructionsMarkdown.includes("You do not need MashForge, an account, a plugin, MCP, or any special tool"));
  assert.ok(task.instructionsMarkdown.includes("AGENT-REPORT.md"));
  assert.ok(task.instructionsMarkdown.includes("mashforge-result.json"));

  const instructionsOnly = await api("POST", `/api/projects/${project.id}/agent-bridge/tasks`, {
    profileId: profile.id,
    body: { prompt: "Research the project and report constraints.", role: "researcher", mode: "instructions-only" },
  });
  assert.equal(instructionsOnly.status, 201, JSON.stringify(instructionsOnly.data));
  const researchTask = instructionsOnly.data.task as AgentBridgeTaskDetail;
  assert.equal(researchTask.role, "researcher");
  assert.ok(!researchTask.packageFiles.some((file) => file.path.startsWith("project/")));
  assert.ok(researchTask.packageFiles.some((file) => file.path === "context/mashforge.mod.json"));
  assert.ok(researchTask.packageFiles.some((file) => file.path === "context/project-files.json"));
  assert.ok(researchTask.instructionsMarkdown.includes("does not include project source files"));

  const selected = await api("POST", `/api/projects/${project.id}/agent-bridge/tasks`, {
    profileId: profile.id,
    body: { prompt: "Only edit the language file.", role: "developer", mode: "selected", files: ["package/assets/minecraft/lang/en_us.json"] },
  });
  assert.equal(selected.status, 201, JSON.stringify(selected.data));
  const selectedTask = selected.data.task as AgentBridgeTaskDetail;
  assert.ok(selectedTask.packageFiles.some((file) => file.path === "project/package/assets/minecraft/lang/en_us.json"));
  assert.ok(!selectedTask.packageFiles.some((file) => file.path === "project/package/pack.mcmeta"));
  assert.ok(selectedTask.packageFiles.some((file) => file.path === "context/mashforge.mod.json"));

  const badRole = await api("POST", `/api/projects/${project.id}/agent-bridge/tasks`, {
    profileId: profile.id,
    body: { prompt: "x", role: "wizard" },
  });
  assert.equal(badRole.status, 400);
  const noFiles = await api("POST", `/api/projects/${project.id}/agent-bridge/tasks`, {
    profileId: profile.id,
    body: { prompt: "x", mode: "selected", files: [] },
  });
  assert.equal(noFiles.status, 400);
  assert.equal(noFiles.data.error.code, "NO_FILES_SELECTED");
  const missingFile = await api("POST", `/api/projects/${project.id}/agent-bridge/tasks`, {
    profileId: profile.id,
    body: { prompt: "x", mode: "selected", files: ["package/nope.txt"] },
  });
  assert.equal(missingFile.status, 400);
  assert.equal(missingFile.data.error.code, "FILE_NOT_FOUND");

  const exported = await api("GET", `/api/agent-bridge/tasks/${task.id}/export`, { profileId: profile.id, raw: true });
  assert.equal(exported.status, 200);
  const zip = new AdmZip(exported.data as unknown as Buffer);
  assert.ok(zip.getEntries().some((entry) => entry.entryName === "START-HERE.md"));
  assert.ok(zip.getEntries().some((entry) => entry.entryName === "project/package/pack.mcmeta"));
  assert.ok(zip.getEntries().some((entry) => entry.entryName === "mashforge-task.json"));

  await putFile(profile.id, project.id, "package/notes.txt", "updated notes before regenerate");
  const regenerated = await api("POST", `/api/agent-bridge/tasks/${task.id}/regenerate`, { profileId: profile.id });
  assert.equal(regenerated.status, 200, JSON.stringify(regenerated.data));
  const regenTask = regenerated.data.task as AgentBridgeTaskDetail;
  assert.ok(regenTask.regeneratedAt);
  const exported2 = await api("GET", `/api/agent-bridge/tasks/${task.id}/export`, { profileId: profile.id, raw: true });
  const zip2 = new AdmZip(exported2.data as unknown as Buffer);
  const notesEntry = zip2.getEntry("project/package/notes.txt");
  assert.ok(notesEntry);
  assert.equal(notesEntry!.getData().toString("utf8"), "updated notes before regenerate");

  const state = await api("GET", "/api/agent-bridge", { profileId: profile.id });
  assert.equal(state.status, 200);
  assert.ok(state.data.tasks.length >= 3);
  assert.equal(state.data.roles.length, 5);
  assert.equal(state.data.modes.length, 3);
  assert.ok(state.data.roles.some((role: any) => role.id === "reviewer"));
});

test("Agent Bridge import preview detects changes, renames, deletions, conflicts, executables, and suspicious files; selective accept and rollback work", async () => {
  const project = await createProject(profile.id, "Bridge Import Pack", "minecraft-java");
  await putFile(profile.id, project.id, "package/notes.txt", "rename me");
  const taskRes = await api("POST", `/api/projects/${project.id}/agent-bridge/tasks`, {
    profileId: profile.id,
    body: { title: "Import test", prompt: "Change the pack and return results.", role: "developer", mode: "complete" },
  });
  assert.equal(taskRes.status, 201, JSON.stringify(taskRes.data));
  const task = taskRes.data.task as AgentBridgeTaskDetail;

  await putFile(profile.id, project.id, "package/assets/minecraft/lang/en_us.json", JSON.stringify({ "item.minecraft.diamond": "Project Changed After Package" }, null, 2));

  const returnZip = zipOf({
    "project/package/assets/minecraft/lang/en_us.json": JSON.stringify({ "item.minecraft.diamond": "Agent Crystal" }, null, 2),
    "project/package/pack.mcmeta": JSON.stringify({ pack: { pack_format: 15, description: "Agent updated pack" } }, null, 2),
    "project/package/new-file.txt": "brand new file",
    "project/package/notes-renamed.txt": "rename me",
    "project/package/tools/helper.exe": Buffer.concat([Buffer.from("MZ"), Buffer.from("fake executable body")]),
    "project/package/scripts/run.ps1": "powershell -enc AAAA; Invoke-Expression 'whoami'",
    "AGENT-REPORT.md": "# Agent report\n\nChanged pack.mcmeta and added new-file.txt. Build not run.\n",
    "mashforge-result.json": JSON.stringify({ summary: "Agent summary", deletedFiles: ["README.md"], verification: "not tested" }),
  });
  const preview = await api("POST", `/api/agent-bridge/tasks/${task.id}/imports`, {
    profileId: profile.id,
    body: { archiveBase64: returnZip.toString("base64"), fileName: "agent-result.zip" },
  });
  assert.equal(preview.status, 201, JSON.stringify(preview.data));
  const record = preview.data.import as AgentBridgeImport;
  assert.equal(record.status, "preview");
  assert.equal(record.sourceKind, "zip");
  assert.equal(record.summary, "Agent summary");
  assert.ok(record.reportText?.includes("Agent report"));
  const byPath = new Map(record.files.map((file) => [file.path, file]));
  const lang = byPath.get("package/assets/minecraft/lang/en_us.json")!;
  assert.equal(lang.action, "modified");
  assert.equal(lang.conflict, true);
  assert.ok(lang.note?.includes("changed after this task package"));
  const packMeta = byPath.get("package/pack.mcmeta")!;
  assert.equal(packMeta.action, "modified");
  assert.equal(packMeta.conflict, false);
  const added = byPath.get("package/new-file.txt")!;
  assert.equal(added.action, "added");
  const renamed = byPath.get("package/notes-renamed.txt")!;
  assert.equal(renamed.action, "renamed");
  assert.equal(renamed.originalPath, "package/notes.txt");
  const deleted = byPath.get("README.md")!;
  assert.equal(deleted.action, "deleted");
  const exe = byPath.get("package/tools/helper.exe")!;
  assert.equal(exe.executable, true);
  assert.ok(exe.suspiciousReasons.some((reason) => reason.includes("MZ") || reason.includes("Executable")));
  const ps1 = byPath.get("package/scripts/run.ps1")!;
  assert.equal(ps1.executable, true);
  assert.ok(ps1.suspiciousReasons.some((reason) => reason.includes("PowerShell") || reason.includes("Invoke-Expression")));
  assert.ok(record.missingOutputs.includes("package/pack.png"));
  assert.ok(record.missingOutputs.includes("package/assets/minecraft/textures/item/diamond.png"));
  assert.ok(!record.missingOutputs.includes("package/notes.txt"));
  assert.ok(record.warnings.some((warning) => warning.includes("never execute")));
  assert.ok(record.warnings.some((warning) => warning.includes("Conflict")));
  assert.ok(record.warnings.some((warning) => warning.includes("not returned")));
  assert.equal(record.errors.length, 0);

  const before = await api("GET", `/api/projects/${project.id}`, { profileId: profile.id });
  const beforeRevisions = before.data.project.revisions.length;
  const accepted = await api("POST", `/api/agent-bridge/imports/${record.id}/accept`, {
    profileId: profile.id,
    body: { files: ["package/pack.mcmeta", "package/new-file.txt", "package/notes-renamed.txt"] },
  });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.data));
  const acceptedImport = accepted.data.import as AgentBridgeImport;
  assert.equal(acceptedImport.status, "partial");
  assert.ok(acceptedImport.revisionId);
  assert.deepEqual(acceptedImport.acceptedFiles.sort(), ["package/new-file.txt", "package/notes-renamed.txt", "package/pack.mcmeta"].sort());
  assert.ok(acceptedImport.rejectedFiles.includes("package/assets/minecraft/lang/en_us.json"));
  assert.ok(acceptedImport.rejectedFiles.includes("package/tools/helper.exe"));
  const after = await api("GET", `/api/projects/${project.id}`, { profileId: profile.id });
  assert.ok(after.data.project.revisions.length > beforeRevisions);
  assert.match((await getFile(profile.id, project.id, "package/pack.mcmeta")).data.content, /Agent updated pack/);
  assert.equal((await getFile(profile.id, project.id, "package/new-file.txt")).data.content, "brand new file");
  assert.equal((await getFile(profile.id, project.id, "package/notes-renamed.txt")).data.content, "rename me");
  assert.equal((await getFile(profile.id, project.id, "package/notes.txt")).status, 404);
  assert.match((await getFile(profile.id, project.id, "package/assets/minecraft/lang/en_us.json")).data.content, /Project Changed After Package/);
  assert.equal((await getFile(profile.id, project.id, "package/tools/helper.exe")).status, 404);
  assert.equal((await getFile(profile.id, project.id, "README.md")).status, 200);

  const rolledBack = await api("POST", `/api/agent-bridge/imports/${record.id}/rollback`, { profileId: profile.id });
  assert.equal(rolledBack.status, 200, JSON.stringify(rolledBack.data));
  assert.equal(rolledBack.data.import.status, "rolled-back");
  assert.match((await getFile(profile.id, project.id, "package/pack.mcmeta")).data.content, /MashForge: Bridge Import Pack/);
  assert.equal((await getFile(profile.id, project.id, "package/new-file.txt")).status, 404);
  assert.equal((await getFile(profile.id, project.id, "package/notes-renamed.txt")).status, 404);
  assert.equal((await getFile(profile.id, project.id, "package/notes.txt")).data.content, "rename me");

  const rejectZip = zipOf({ "project/package/rejected.txt": "should not be written" });
  const rejectPreview = await api("POST", `/api/agent-bridge/tasks/${task.id}/imports`, {
    profileId: profile.id,
    body: { archiveBase64: rejectZip.toString("base64"), fileName: "reject.zip" },
  });
  assert.equal(rejectPreview.status, 201, JSON.stringify(rejectPreview.data));
  const rejected = await api("POST", `/api/agent-bridge/imports/${rejectPreview.data.import.id}/reject`, { profileId: profile.id, body: {} });
  assert.equal(rejected.status, 200);
  assert.equal(rejected.data.import.status, "rejected");
  assert.equal((await getFile(profile.id, project.id, "package/rejected.txt")).status, 404);

  const unsafe = await api("POST", `/api/agent-bridge/tasks/${task.id}/imports`, {
    profileId: profile.id,
    body: { files: [{ path: "../evil.txt", content: "escape" }], fileName: "unsafe" },
  });
  assert.equal(unsafe.status, 400);
  assert.equal(unsafe.data.error.code, "UNSAFE_PATH");

  const utf16Report = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("# UTF-16 report\n\nChanged utf16.txt.\n", "utf16le")]);
  const utf16Result = Buffer.concat([
    Buffer.from([0xff, 0xfe]),
    Buffer.from(JSON.stringify({ summary: "UTF-16 summary", verification: "not tested" }), "utf16le"),
  ]);
  const utf16Zip = zipOf({
    "project/package/utf16.txt": "utf16 change",
    "AGENT-REPORT.md": utf16Report,
    "mashforge-result.json": utf16Result,
  });
  const utf16Preview = await api("POST", `/api/agent-bridge/tasks/${task.id}/imports`, {
    profileId: profile.id,
    body: { archiveBase64: utf16Zip.toString("base64"), fileName: "utf16-result.zip" },
  });
  assert.equal(utf16Preview.status, 201, JSON.stringify(utf16Preview.data));
  assert.ok(utf16Preview.data.import.reportText?.includes("UTF-16 report"));
  assert.equal(utf16Preview.data.import.summary, "UTF-16 summary");
  assert.ok(!utf16Preview.data.import.warnings.some((warning: string) => warning.includes("could not be parsed")));

  const invalidManifestZip = zipOf({ "project/mashforge.mod.json": "{ not valid json" });
  const invalidPreview = await api("POST", `/api/agent-bridge/tasks/${task.id}/imports`, {
    profileId: profile.id,
    body: { archiveBase64: invalidManifestZip.toString("base64"), fileName: "bad-manifest.zip" },
  });
  assert.equal(invalidPreview.status, 201, JSON.stringify(invalidPreview.data));
  assert.ok(invalidPreview.data.import.errors.some((error: string) => error.includes("not valid JSON")));
  const blockedAccept = await api("POST", `/api/agent-bridge/imports/${invalidPreview.data.import.id}/accept`, {
    profileId: profile.id,
    body: { acceptAll: true, acceptRisky: true },
  });
  assert.equal(blockedAccept.status, 400);
  assert.equal(blockedAccept.data.error.code, "IMPORT_HAS_ERRORS");
});

test("Verification workflow distinguishes build, installation, launch, in-game, blocked, and not-tested", async () => {
  const project = await createProject(profile.id, "Verify Pack", "minecraft-java");
  const verified = await api("POST", `/api/projects/${project.id}/verify`, {
    profileId: profile.id,
    body: { install: true, uninstall: true },
  });
  assert.equal(verified.status, 200, JSON.stringify(verified.data));
  const report = verified.data.report as VerificationReport;
  const stage = (name: string) => report.stages.find((item) => item.stage === name)!;
  assert.equal(stage("structure").status, "passed");
  assert.equal(stage("dependencies").status, "passed");
  assert.equal(stage("build").status, "passed");
  assert.equal(stage("integrity").status, "passed");
  assert.equal(stage("install").status, "passed");
  assert.ok(["passed", "warning"].includes(stage("preserve").status));
  assert.equal(stage("launch").status, "not-tested");
  assert.equal(stage("behavior").status, "not-tested");
  assert.equal(stage("uninstall").status, "passed");
  assert.equal(report.status, "partial");
  assert.equal(report.buildVerified, true);
  assert.equal(report.installationVerified, true);
  assert.equal(report.launchVerified, false);
  assert.equal(report.inGameVerified, false);
  assert.ok(report.summary.includes("Build verified"));
  assert.ok(report.summary.includes("in-game behavior not tested"));

  const manualBehavior = await api("POST", `/api/projects/${project.id}/verifications/manual`, {
    profileId: profile.id,
    body: { stage: "behavior", status: "passed", notes: "Enabled the pack in Minecraft and saw the renamed diamond item.", evidence: "Observed in-game on 2026-12-25" },
  });
  assert.equal(manualBehavior.status, 200, JSON.stringify(manualBehavior.data));
  const behaviorReport = manualBehavior.data.report as VerificationReport;
  assert.equal(behaviorReport.inGameVerified, true);
  assert.equal(behaviorReport.status, "verified");
  assert.equal(behaviorReport.stages.find((item) => item.stage === "behavior")!.automated, false);

  const manualLaunch = await api("POST", `/api/projects/${project.id}/verifications/manual`, {
    profileId: profile.id,
    body: { stage: "launch", status: "passed", notes: "Launched the game manually.", evidence: "Observed game window on 2026-12-26" },
  });
  assert.equal(manualLaunch.status, 200);
  assert.equal(manualLaunch.data.report.launchVerified, true);

  const launchRun = await api("POST", `/api/projects/${project.id}/verify`, {
    profileId: profile.id,
    body: { install: false, launch: true },
  });
  assert.equal(launchRun.status, 200, JSON.stringify(launchRun.data));
  const launchReport = launchRun.data.report as VerificationReport;
  assert.equal(launchReport.stages.find((item) => item.stage === "launch")!.status, "passed");
  assert.equal(launchReport.stages.find((item) => item.stage === "install")!.status, "skipped");
  assert.equal(launchReport.stages.find((item) => item.stage === "behavior")!.status, "not-tested");
  assert.equal(launchReport.status, "partial");
  const marker = path.join(tempDir, "minecraft-launched.txt");
  for (let i = 0; i < 40; i += 1) {
    try {
      await fsp.access(marker);
      break;
    } catch {
      await sleep(100);
    }
  }
  assert.ok(await fsp.readFile(marker, "utf8").then((text) => text.includes("launched")));

  const history = await api("GET", `/api/projects/${project.id}/verifications`, { profileId: profile.id });
  assert.equal(history.status, 200);
  assert.ok(history.data.reports.length >= 4);
  const latest = await api("GET", `/api/projects/${project.id}/verifications/latest`, { profileId: profile.id });
  assert.equal(latest.status, 200);
  assert.equal(latest.data.report.id, launchReport.id);
  const projectAfter = await api("GET", `/api/projects/${project.id}`, { profileId: profile.id });
  assert.ok(projectAfter.data.project.history.some((event: any) => event.type === "verification"));
  assert.equal(projectAfter.data.project.lastVerification.id, launchReport.id);

  const smapi = await createProject(profile.id, "Blocked SMAPI", "stardew-valley");
  const blocked = await api("POST", `/api/projects/${smapi.id}/verify`, { profileId: profile.id, body: { install: true } });
  assert.equal(blocked.status, 200, JSON.stringify(blocked.data));
  const blockedReport = blocked.data.report as VerificationReport;
  assert.equal(blockedReport.stages.find((item) => item.stage === "build")!.status, "blocked");
  assert.equal(blockedReport.stages.find((item) => item.stage === "install")!.status, "blocked");
  assert.equal(blockedReport.status, "blocked");
  assert.equal(blockedReport.buildVerified, false);
});

test("Provider upgrades: LM Studio, model discovery, error classification, retries, context limits, workspace access, explicit fallback, and Copy to Agent guidance", async () => {
  const project = await createProject(profile.id, "Provider Pack", "minecraft-java");
  const lm = await api("POST", "/api/ai/providers", {
    profileId: profile.id,
    body: { name: "Mock LM Studio", kind: "lmstudio", baseUrl: mockUrl, model: "ok-model", workspaceAccess: "project", contextLimit: 8192, timeoutMs: 5000, maxRetries: 1 },
  });
  assert.equal(lm.status, 201, JSON.stringify(lm.data));
  const lmProvider = lm.data.provider;
  assert.equal(lmProvider.kind, "lmstudio");
  assert.equal(lmProvider.contextLimit, 8192);
  assert.equal(lmProvider.timeoutMs, 5000);
  assert.equal(lmProvider.maxRetries, 1);
  assert.equal(lmProvider.workspaceAccess, "project");

  const models = await api("GET", `/api/ai/models?kind=lmstudio&baseUrl=${encodeURIComponent(mockUrl)}`, { profileId: profile.id });
  assert.equal(models.status, 200, JSON.stringify(models.data));
  assert.equal(models.data.ok, true);
  assert.ok(models.data.models.some((model: any) => model.id === "ok-model"));
  const ollamaModels = await api("GET", `/api/ai/models?kind=ollama&baseUrl=${encodeURIComponent(mockUrl.replace(/\/v1$/, ""))}`, { profileId: profile.id });
  assert.equal(ollamaModels.status, 200, JSON.stringify(ollamaModels.data));
  assert.equal(ollamaModels.data.ok, true);
  assert.ok(ollamaModels.data.models.some((model: any) => model.id === "qwen3.5:4b" && model.contextLength === 32768));
  const providerModels = await api("POST", `/api/ai/providers/${lmProvider.id}/models`, { profileId: profile.id });
  assert.equal(providerModels.status, 200);
  assert.equal(providerModels.data.ok, true);

  const makeProvider = async (name: string, model: string, extra: Record<string, unknown> = {}) => {
    const res = await api("POST", "/api/ai/providers", {
      profileId: profile.id,
      body: { name, kind: "openai-compatible", baseUrl: mockUrl, model, ...extra },
    });
    assert.equal(res.status, 201, JSON.stringify(res.data));
    return res.data.provider;
  };
  const authProvider = await makeProvider("Auth Fail", "auth-model");
  const quotaProvider = await makeProvider("Quota Fail", "quota-model");
  const missingProvider = await makeProvider("Missing Model", "model-missing");
  const unavailableProvider = await makeProvider("Unavailable", "unavailable");
  const slowProvider = await makeProvider("Slow", "slow", { timeoutMs: 1000, maxRetries: 0 });
  const rateProvider = await makeProvider("Rate Limited", "rate-model", { maxRetries: 2 });
  const fallbackProvider = await makeProvider("Fallback OK", "fallback-ok");
  const readonlyProvider = await makeProvider("Read Only", "readonly-model", { workspaceAccess: "read-only" });
  const contextProvider = await makeProvider("Context Limited", "context-model", { contextLimit: 512 });

  const testAuth = await api("POST", `/api/ai/providers/${authProvider.id}/test`, { profileId: profile.id });
  assert.equal(testAuth.status, 200);
  assert.equal(testAuth.data.ok, false);
  assert.equal(testAuth.data.errorKind, "auth");
  assert.equal(testAuth.data.copyToAgentAvailable, true);
  assert.ok(testAuth.data.suggestion);
  const testQuota = await api("POST", `/api/ai/providers/${quotaProvider.id}/test`, { profileId: profile.id });
  assert.equal(testQuota.data.ok, false);
  assert.equal(testQuota.data.errorKind, "quota");
  assert.ok(testQuota.data.suggestion.includes("Copy to Agent"));
  const testMissing = await api("POST", `/api/ai/providers/${missingProvider.id}/test`, { profileId: profile.id });
  assert.equal(testMissing.data.errorKind, "model");
  const testUnavailable = await api("POST", `/api/ai/providers/${unavailableProvider.id}/test`, { profileId: profile.id });
  assert.equal(testUnavailable.data.errorKind, "unavailable");
  const testSlow = await api("POST", `/api/ai/providers/${slowProvider.id}/test`, { profileId: profile.id });
  assert.equal(testSlow.data.ok, false);
  assert.equal(testSlow.data.errorKind, "timeout");
  mockRateCount = 0;
  const testRate = await api("POST", `/api/ai/providers/${rateProvider.id}/test`, { profileId: profile.id });
  assert.equal(testRate.data.ok, true, JSON.stringify(testRate.data));
  assert.ok(mockRateCount >= 2, "rate-limited request should be retried");

  const settingsFallback = await api("PATCH", "/api/ai/settings", {
    profileId: profile.id,
    body: { allowFallback: true, fallbackProviderId: fallbackProvider.id, defaultRole: "developer" },
  });
  assert.equal(settingsFallback.status, 200, JSON.stringify(settingsFallback.data));
  assert.equal(settingsFallback.data.settings.allowFallback, true);
  assert.equal(settingsFallback.data.settings.fallbackProviderId, fallbackProvider.id);
  assert.equal(settingsFallback.data.settings.defaultRole, "developer");
  const testQuotaWithFallback = await api("POST", `/api/ai/providers/${quotaProvider.id}/test`, { profileId: profile.id });
  assert.equal(testQuotaWithFallback.data.fallbackProviderId, fallbackProvider.id);
  assert.equal(testQuotaWithFallback.data.fallbackProviderName, "Fallback OK");

  const runFallback = await api("POST", `/api/projects/${project.id}/agent/runs`, {
    profileId: profile.id,
    body: { prompt: "Do the task with fallback", providerId: quotaProvider.id },
  });
  assert.equal(runFallback.status, 202, JSON.stringify(runFallback.data));
  const fallbackRun = await waitForRun(profile.id, runFallback.data.run.id);
  assert.equal(fallbackRun.status, "completed", fallbackRun.error || JSON.stringify(fallbackRun.steps));
  assert.equal(fallbackRun.fallbackUsed, true);
  assert.equal(fallbackRun.fallbackProviderId, fallbackProvider.id);
  assert.equal(fallbackRun.fallbackProviderName, "Fallback OK");
  assert.ok(fallbackRun.steps.some((step) => step.title.includes("fallback")));

  await api("PATCH", "/api/ai/settings", { profileId: profile.id, body: { allowFallback: false } });
  const runNoFallback = await api("POST", `/api/projects/${project.id}/agent/runs`, {
    profileId: profile.id,
    body: { prompt: "Do the task without fallback", providerId: quotaProvider.id },
  });
  assert.equal(runNoFallback.status, 202);
  const failedRun = await waitForRun(profile.id, runNoFallback.data.run.id);
  assert.equal(failedRun.status, "failed");
  assert.equal(failedRun.errorKind, "quota");
  assert.ok(failedRun.suggestion?.includes("Copy to Agent"));
  assert.ok(failedRun.error?.includes("Copy to Agent"));

  const runReadonly = await api("POST", `/api/projects/${project.id}/agent/runs`, {
    profileId: profile.id,
    body: { prompt: "Try to write a file", providerId: readonlyProvider.id },
  });
  assert.equal(runReadonly.status, 202);
  const readonlyRun = await waitForRun(profile.id, runReadonly.data.run.id);
  assert.equal(readonlyRun.status, "completed", readonlyRun.error || JSON.stringify(readonlyRun.steps));
  assert.ok(readonlyRun.steps.some((step) => step.title === "Write blocked"));
  assert.equal((await getFile(profile.id, project.id, "package/should-not-exist.txt")).status, 404);

  mockRequests = [];
  const runContext = await api("POST", `/api/projects/${project.id}/agent/runs`, {
    profileId: profile.id,
    body: { prompt: "Context limit test", providerId: contextProvider.id },
  });
  assert.equal(runContext.status, 202);
  const contextRun = await waitForRun(profile.id, runContext.data.run.id);
  assert.equal(contextRun.status, "completed", contextRun.error || JSON.stringify(contextRun.steps));
  const contextRequest = mockRequests.find((item) => item.model === "context-model");
  assert.ok(contextRequest);
  const totalChars = contextRequest!.body.messages.reduce((sum: number, message: any) => sum + String(message.content || "").length, 0);
  assert.ok(totalChars <= 512 * 4, `context request should be trimmed to the configured limit, got ${totalChars} chars`);
  assert.ok(contextRequest!.body.messages.some((message: any) => String(message.content || "").includes("trimmed to fit the configured limit")));

  const unitTrimmed = enforceContextLimit(
    [
      { role: "system", content: "S".repeat(5000) },
      { role: "user", content: "U".repeat(5000) },
      { role: "tool", toolCallId: "t", content: "T".repeat(5000) },
    ],
    512,
  );
  const unitChars = unitTrimmed.reduce((sum, message) => sum + message.content.length, 0);
  assert.ok(unitChars <= 512 * 4, `unit context trim should fit, got ${unitChars}`);

  const noProviderProfile = await createProfile("No Provider", "no_provider_v13");
  const noProviderProject = await createProject(noProviderProfile.id, "No Provider Pack", "minecraft-java");
  const noProviderRun = await api("POST", `/api/projects/${noProviderProject.id}/agent/runs`, {
    profileId: noProviderProfile.id,
    body: { prompt: "No provider configured" },
  });
  assert.equal(noProviderRun.status, 400);
  assert.equal(noProviderRun.data.error.code, "NO_AI_PROVIDER");
  assert.ok(noProviderRun.data.error.message.includes("Copy to Agent"));
});

test("Mod templates create, validate, build, and install real projects", async () => {
  const adapters = await api("GET", "/api/adapters");
  const byId = new Map<string, any>(adapters.data.adapters.map((adapter: any) => [adapter.id, adapter]));
  for (const id of ["minecraft-resourcepack", "stardew-smapi", "bethesda-data", "witcher3-mods", "cyberpunk2077", "bg3-pak", "bepinex-plugins", "gmod-addon"]) {
    assert.ok(Array.isArray(byId.get(id).templates) && byId.get(id).templates.length > 0, `${id} should expose templates`);
  }
  assert.ok(byId.get("minecraft-resourcepack").templates.some((template: any) => template.id === "minecraft-data-pack"));
  assert.ok(byId.get("stardew-smapi").templates.some((template: any) => template.id === "stardew-content-patcher"));
  assert.ok(byId.get("bethesda-data").templates.some((template: any) => template.id === "bethesda-plugin-data"));
  assert.ok(byId.get("witcher3-mods").templates.some((template: any) => template.id === "witcher3-script-mod"));
  assert.ok(byId.get("cyberpunk2077").templates.some((template: any) => template.id === "cyberpunk-cet-lua"));
  assert.ok(byId.get("cyberpunk2077").templates.some((template: any) => template.id === "cyberpunk-redscript"));
  assert.ok(byId.get("bg3-pak").templates.some((template: any) => template.id === "bg3-source-mod"));
  assert.ok(byId.get("bepinex-plugins").templates.some((template: any) => template.id === "bepinex-config-pack"));

  const validate = async (projectId: string) => {
    const res = await api("POST", `/api/projects/${projectId}/validate`, { profileId: profile.id });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    return res.data as { ok: boolean; errors: string[]; warnings: string[] };
  };
  const build = async (projectId: string) => {
    const res = await api("POST", `/api/projects/${projectId}/build`, { profileId: profile.id });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    return res.data as { ok: boolean; log: string; artifacts: string[] };
  };
  const install = async (projectId: string) => {
    const res = await api("POST", `/api/projects/${projectId}/install`, { profileId: profile.id });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    return res.data;
  };
  const uninstall = async (projectId: string) => {
    const res = await api("POST", `/api/projects/${projectId}/uninstall`, { profileId: profile.id });
    assert.equal(res.status, 200, JSON.stringify(res.data));
  };

  const dataPack = await createProject(profile.id, "Data Pack Test", "minecraft-java", { templateId: "minecraft-data-pack" });
  assert.equal(dataPack.templateId, "minecraft-data-pack");
  assert.equal(dataPack.modType, "data-pack");
  assert.equal(dataPack.creationLevel, "native");
  assert.ok(dataPack.files.some((file) => file.path === "package/data/minecraft/tags/function/load.json"));
  assert.equal((await validate(dataPack.id)).ok, true);
  const dataBuild1 = await build(dataPack.id);
  assert.equal(dataBuild1.ok, true, dataBuild1.log);
  const dataProject1 = await api("GET", `/api/projects/${dataPack.id}`, { profileId: profile.id });
  const dataHash1 = dataProject1.data.project.releaseArtifacts[0].sha256;
  const dataBuild2 = await build(dataPack.id);
  assert.equal(dataBuild2.ok, true);
  const dataProject2 = await api("GET", `/api/projects/${dataPack.id}`, { profileId: profile.id });
  assert.equal(dataProject2.data.project.releaseArtifacts[0].sha256, dataHash1, "data pack zip build should be reproducible");
  await install(dataPack.id);
  assert.ok(await fsp.stat(path.join(minecraftDir, "saves", "TestWorld", "datapacks", dataPack.slug, "pack.mcmeta")));
  const disabled = await api("POST", `/api/projects/${dataPack.id}/disable`, { profileId: profile.id });
  assert.equal(disabled.status, 200, JSON.stringify(disabled.data));
  assert.ok(await fsp.stat(path.join(minecraftDir, "saves", "TestWorld", "datapacks", ".mashforge-disabled", dataPack.slug, "pack.mcmeta")));
  const enabled = await api("POST", `/api/projects/${dataPack.id}/enable`, { profileId: profile.id });
  assert.equal(enabled.status, 200, JSON.stringify(enabled.data));
  await uninstall(dataPack.id);
  await assert.rejects(fsp.stat(path.join(minecraftDir, "saves", "TestWorld", "datapacks", dataPack.slug)));

  const contentPack = await createProject(profile.id, "Content Patcher Test", "stardew-valley", { templateId: "stardew-content-patcher" });
  assert.equal(contentPack.templateId, "stardew-content-patcher");
  assert.equal(contentPack.creationLevel, "native");
  assert.ok(contentPack.files.some((file) => file.path === "package/content.json"));
  const contentValidation = await validate(contentPack.id);
  assert.equal(contentValidation.ok, true, JSON.stringify(contentValidation.errors));
  const contentBuild = await build(contentPack.id);
  assert.equal(contentBuild.ok, true, contentBuild.log);
  await install(contentPack.id);
  assert.ok(await fsp.stat(path.join(stardewDir, "Mods", contentPack.slug, "content.json")));
  await uninstall(contentPack.id);
  await assert.rejects(fsp.stat(path.join(stardewDir, "Mods", contentPack.slug)));

  const pluginData = await createProject(profile.id, "Plugin Data Test", "skyrim-se", { templateId: "bethesda-plugin-data" });
  assert.equal(pluginData.templateId, "bethesda-plugin-data");
  assert.ok(pluginData.files.some((file) => file.path === "plugin/plugin.json"));
  const pluginValidation = await validate(pluginData.id);
  assert.equal(pluginValidation.ok, true, JSON.stringify(pluginValidation.errors));
  assert.ok(pluginValidation.warnings.some((warning) => warning.includes("does not generate binary")));
  const pluginBuild = await build(pluginData.id);
  assert.equal(pluginBuild.ok, true, pluginBuild.log);
  await install(pluginData.id);
  assert.ok(await fsp.stat(path.join(skyrimDir, "Data", "SKSE", "Plugins", `${pluginData.slug}.ini`)));
  await uninstall(pluginData.id);
  await assert.rejects(fsp.stat(path.join(skyrimDir, "Data", "SKSE", "Plugins", `${pluginData.slug}.ini`)));

  const witcherScript = await createProject(profile.id, "Witcher Script Test", "the-witcher-3", { templateId: "witcher3-script-mod" });
  assert.equal(witcherScript.templateId, "witcher3-script-mod");
  assert.ok(witcherScript.files.some((file) => file.path.endsWith(".ws")));
  const witcherValidation = await validate(witcherScript.id);
  assert.equal(witcherValidation.ok, true, JSON.stringify(witcherValidation.errors));
  const witcherBuild = await build(witcherScript.id);
  assert.equal(witcherBuild.ok, true, witcherBuild.log);
  await install(witcherScript.id);
  assert.ok(await fsp.stat(path.join(witcherDir, "Mods", `mod${witcherScript.slug}`, "content", "scripts", "local", `mashforge_${witcherScript.slug.replace(/[^a-z0-9_]/gi, "_").toLowerCase()}.ws`)));
  await uninstall(witcherScript.id);

  const cet = await createProject(profile.id, "CET Lua Test", "cyberpunk-2077", { templateId: "cyberpunk-cet-lua" });
  assert.equal(cet.templateId, "cyberpunk-cet-lua");
  assert.ok(cet.files.some((file) => file.path.endsWith("init.lua")));
  const cetValidation = await validate(cet.id);
  assert.equal(cetValidation.ok, true, JSON.stringify(cetValidation.errors));
  const cetBuild = await build(cet.id);
  assert.equal(cetBuild.ok, true, cetBuild.log);
  await install(cet.id);
  assert.ok(await fsp.stat(path.join(cyberpunkDir, "bin", "x64", "plugins", "cyber_engine_tweaks", "mods", cet.slug.replace(/[^a-z0-9_]/gi, "_").toLowerCase(), "init.lua")));
  await uninstall(cet.id);
  await assert.rejects(fsp.stat(path.join(cyberpunkDir, "bin", "x64", "plugins", "cyber_engine_tweaks", "mods", cet.slug.replace(/[^a-z0-9_]/gi, "_").toLowerCase(), "init.lua")));

  const reds = await createProject(profile.id, "Redscript Test", "cyberpunk-2077", { templateId: "cyberpunk-redscript" });
  assert.ok(reds.files.some((file) => file.path.endsWith(".reds")));
  const redsValidation = await validate(reds.id);
  assert.equal(redsValidation.ok, true, JSON.stringify(redsValidation.errors));
  const redsBuild = await build(reds.id);
  assert.equal(redsBuild.ok, true, redsBuild.log);
  await install(reds.id);
  assert.ok(await fsp.stat(path.join(cyberpunkDir, "r6", "scripts", reds.slug.replace(/[^a-z0-9_]/gi, "_").toLowerCase(), `${reds.slug.replace(/[^a-z0-9_]/gi, "_").toLowerCase()}.reds`)));
  await uninstall(reds.id);

  const bg3Source = await createProject(profile.id, "BG3 Source Test", "baldurs-gate-3", { templateId: "bg3-source-mod" });
  assert.equal(bg3Source.templateId, "bg3-source-mod");
  assert.equal(bg3Source.creationLevel, "source-project");
  assert.ok(bg3Source.files.some((file) => file.path === "package/info.json"));
  assert.ok(bg3Source.files.some((file) => file.path === "package/meta.lsx"));
  const bg3Validation = await validate(bg3Source.id);
  assert.equal(bg3Validation.ok, true, JSON.stringify(bg3Validation.errors));
  assert.ok(bg3Validation.warnings.some((warning) => warning.includes("source project")));
  const bg3Build = await build(bg3Source.id);
  assert.equal(bg3Build.ok, true, bg3Build.log);
  assert.ok(bg3Build.log.includes("not a .pak"));
  const bg3InstallBlocked = await api("POST", `/api/projects/${bg3Source.id}/install`, { profileId: profile.id });
  assert.equal(bg3InstallBlocked.status, 400);
  assert.ok(bg3InstallBlocked.data.error.message.includes(".pak"));
  await putFile(profile.id, bg3Source.id, "package/BG3SourceTest.pak", "fake pak bytes");
  await install(bg3Source.id);
  assert.ok(await fsp.stat(path.join(bg3Dir, "Mods", "BG3SourceTest.pak")));
  await uninstall(bg3Source.id);
  await assert.rejects(fsp.stat(path.join(bg3Dir, "Mods", "BG3SourceTest.pak")));

  const configPack = await createProject(profile.id, "BepInEx Config Test", "valheim", { templateId: "bepinex-config-pack" });
  assert.equal(configPack.templateId, "bepinex-config-pack");
  assert.ok(configPack.files.some((file) => file.path.endsWith(".cfg")));
  const configValidation = await validate(configPack.id);
  assert.equal(configValidation.ok, true, JSON.stringify(configValidation.errors));
  const configBuild = await build(configPack.id);
  assert.equal(configBuild.ok, true, configBuild.log);
  await install(configPack.id);
  assert.ok(await fsp.stat(path.join(valheimDir, "BepInEx", "plugins", configPack.slug, "BepInEx", "config", `${configPack.slug}.cfg`)));
  await uninstall(configPack.id);

  const gmod = await createProject(profile.id, "GMod Template Test", "garrys-mod");
  assert.equal(gmod.templateId, "gmod-lua-addon");
  assert.equal(gmod.creationLevel, "native");
  const gmodValidation = await validate(gmod.id);
  assert.equal(gmodValidation.ok, true, JSON.stringify(gmodValidation.errors));
  const gmodBuild = await build(gmod.id);
  assert.equal(gmodBuild.ok, true, gmodBuild.log);
  await install(gmod.id);
  assert.ok(await fsp.stat(path.join(gmodDir, "garrysmod", "addons", gmod.slug, "addon.json")));
  await uninstall(gmod.id);
});

test("Project metadata, lifecycle history, release artifacts, and reproducible builds work", async () => {
  const project = await createProject(profile.id, "Lifecycle Pack", "minecraft-java");
  const patched = await api("PATCH", `/api/projects/${project.id}`, {
    profileId: profile.id,
    body: {
      name: "Lifecycle Pack Renamed",
      description: "Updated description",
      version: "1.2.3",
      changelog: "Initial 1.2.3 release",
      tags: ["theme", "items"],
      gameVersion: "1.21",
      loader: "resource-pack",
      license: "MIT",
      sourceUrl: "https://example.com/lifecycle-pack",
      compatibility: ["Minecraft Java 1.21"],
      buildConfig: { reproducible: true },
      dependencies: [{ id: "base-pack", name: "Base Pack", version: "1.0.0", optional: true }],
    },
  });
  assert.equal(patched.status, 200, JSON.stringify(patched.data));
  const updated = patched.data.project as ModProject;
  assert.equal(updated.name, "Lifecycle Pack Renamed");
  assert.equal(updated.version, "1.2.3");
  assert.equal(updated.changelog, "Initial 1.2.3 release");
  assert.deepEqual(updated.tags, ["theme", "items"]);
  assert.equal(updated.license, "MIT");
  assert.equal(updated.sourceUrl, "https://example.com/lifecycle-pack");
  assert.equal(updated.manifest.version, "1.2.3");
  assert.equal(updated.manifest.license, "MIT");
  assert.equal(updated.manifest.dependencies[0].id, "base-pack");
  assert.ok(updated.history!.some((event) => event.type === "updated"));
  assert.ok(updated.history!.some((event) => event.type === "created"));
  assert.ok(updated.history!.some((event) => event.type === "template"));

  const build1 = await api("POST", `/api/projects/${project.id}/build`, { profileId: profile.id });
  assert.equal(build1.status, 200);
  const afterBuild1 = (await api("GET", `/api/projects/${project.id}`, { profileId: profile.id })).data.project as ModProject;
  const artifact1 = afterBuild1.releaseArtifacts![0];
  assert.equal(artifact1.name, `${project.slug}.zip`);
  assert.equal(artifact1.sha256.length, 64);
  assert.equal(artifact1.reproducible, true);
  const build2 = await api("POST", `/api/projects/${project.id}/build`, { profileId: profile.id });
  assert.equal(build2.status, 200);
  const afterBuild2 = (await api("GET", `/api/projects/${project.id}`, { profileId: profile.id })).data.project as ModProject;
  assert.equal(afterBuild2.releaseArtifacts![0].sha256, artifact1.sha256, "zip builds should be reproducible");
  assert.ok(afterBuild2.history!.some((event) => event.type === "build"));

  const artifactDownload = await api("GET", `/api/projects/${project.id}/artifacts?path=${encodeURIComponent(artifact1.path)}`, {
    profileId: profile.id,
    raw: true,
  });
  assert.equal(artifactDownload.status, 200);
  assert.equal(artifactDownload.headers.get("x-mashforge-sha256"), artifact1.sha256);
  assert.equal(crypto.createHash("sha256").update(artifactDownload.data as unknown as Buffer).digest("hex"), artifact1.sha256);

  const installed = await api("POST", `/api/projects/${project.id}/install`, { profileId: profile.id });
  assert.equal(installed.status, 200, JSON.stringify(installed.data));
  const uninstalled = await api("POST", `/api/projects/${project.id}/uninstall`, { profileId: profile.id });
  assert.equal(uninstalled.status, 200);
  const finalProject = (await api("GET", `/api/projects/${project.id}`, { profileId: profile.id })).data.project as ModProject;
  const types = finalProject.history!.map((event) => event.type);
  assert.ok(types.includes("install"));
  assert.ok(types.includes("uninstall"));
  assert.ok(types.includes("validation"));
});

test("Orchestration roles and Copy to Agent tasks integrate with Agent Bridge review and merge", async () => {
  const project = await createProject(profile.id, "Orchestration Bridge Pack", "minecraft-java");
  const created = await api("POST", `/api/projects/${project.id}/orchestrations`, {
    profileId: profile.id,
    body: {
      title: "Role-based Copy to Agent",
      prompt: "Add a bridge output file and review it.",
      tasks: [
        { title: "Research", prompt: "Research the project.", role: "researcher", mode: "copy-to-agent" },
        { title: "Implement", prompt: "Add package/orchestration-bridge.txt.", role: "developer", mode: "copy-to-agent" },
      ],
    },
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const orch = created.data.orchestration as OrchestrationDetail;
  assert.equal(orch.status, "review");
  assert.equal(orch.tasks.length, 2);
  assert.equal(orch.tasks[0].role, "researcher");
  assert.equal(orch.tasks[0].mode, "copy-to-agent");
  assert.equal(orch.tasks[0].agentName, "Copy to Agent");
  assert.ok(orch.tasks[0].bridgeTaskId);
  assert.equal(orch.tasks[1].role, "developer");
  assert.ok(orch.tasks[1].bridgeTaskId);
  assert.deepEqual(orch.roles, ["researcher", "developer"]);

  const bridgeTask = await api("GET", `/api/agent-bridge/tasks/${orch.tasks[1].bridgeTaskId}`, { profileId: profile.id });
  assert.equal(bridgeTask.status, 200, JSON.stringify(bridgeTask.data));
  assert.equal(bridgeTask.data.task.orchestrationId, orch.id);
  assert.equal(bridgeTask.data.task.orchestrationTaskId, orch.tasks[1].id);
  assert.ok(bridgeTask.data.task.packageFiles.some((file: any) => file.path === "project/package/pack.mcmeta"));

  const returnZip = zipOf({
    "project/package/orchestration-bridge.txt": "written via copy to agent",
    "AGENT-REPORT.md": "Added orchestration-bridge.txt.",
  });
  const preview = await api("POST", `/api/agent-bridge/tasks/${orch.tasks[1].bridgeTaskId}/imports`, {
    profileId: profile.id,
    body: { archiveBase64: returnZip.toString("base64"), fileName: "orchestration-result.zip" },
  });
  assert.equal(preview.status, 201, JSON.stringify(preview.data));
  const accepted = await api("POST", `/api/agent-bridge/imports/${preview.data.import.id}/accept`, {
    profileId: profile.id,
    body: { files: ["package/orchestration-bridge.txt"] },
  });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.data));
  const afterImport = await api("GET", `/api/orchestrations/${orch.id}`, { profileId: profile.id });
  assert.equal(afterImport.status, 200);
  const devTask = afterImport.data.orchestration.tasks.find((task: any) => task.id === orch.tasks[1].id);
  assert.equal(devTask.status, "completed");
  assert.ok(devTask.filesChanged.includes("package/orchestration-bridge.txt"));
  assert.equal(devTask.reviewStatus, "pending");
  assert.equal(afterImport.data.orchestration.status, "review");

  const reviewed = await api("POST", `/api/orchestrations/${orch.id}/tasks/${devTask.id}/review`, {
    profileId: profile.id,
    body: { action: "accept" },
  });
  assert.equal(reviewed.status, 200, JSON.stringify(reviewed.data));
  const merged = await api("POST", `/api/orchestrations/${orch.id}/merge`, {
    profileId: profile.id,
    body: { taskIds: [devTask.id] },
  });
  assert.equal(merged.status, 200, JSON.stringify(merged.data));
  assert.equal(merged.data.orchestration.status, "completed");
  assert.equal((await getFile(profile.id, project.id, "package/orchestration-bridge.txt")).data.content, "written via copy to agent");
  const rolledBack = await api("POST", `/api/orchestrations/${orch.id}/rollback`, { profileId: profile.id });
  assert.equal(rolledBack.status, 200);
  assert.equal((await getFile(profile.id, project.id, "package/orchestration-bridge.txt")).status, 404);

  const ensure = await api("POST", `/api/orchestrations/${orch.id}/tasks/${orch.tasks[0].id}/bridge`, { profileId: profile.id });
  assert.equal(ensure.status, 200, JSON.stringify(ensure.data));
  assert.equal(ensure.data.orchestration.tasks[0].mode, "copy-to-agent");
});

test("Catalog publishing includes release metadata, version history, hash verification, and download headers", async () => {
  const project = await createProject(profile.id, "Catalog Metadata Pack", "minecraft-java");
  await api("PATCH", `/api/projects/${project.id}`, {
    profileId: profile.id,
    body: {
      changelog: "Catalog changelog",
      tags: ["metadata", "release"],
      license: "MIT",
      sourceUrl: "https://example.com/catalog-metadata-pack",
      compatibility: ["Minecraft Java 1.21"],
    },
  });
  const published = await api("POST", "/api/mod-catalog/publish", {
    profileId: profile.id,
    body: {
      projectId: project.id,
      name: "Catalog Metadata Pack",
      description: "Catalog metadata test",
      changelog: "First metadata release",
      releaseNotes: "Release notes for 1.0.0",
      modVersion: "1.0.0",
      visibility: "public",
    },
  });
  assert.equal(published.status, 201, JSON.stringify(published.data));
  const listing = published.data.listing;
  assert.equal(listing.sourceUrl, "https://example.com/catalog-metadata-pack");
  assert.equal(listing.license, "MIT");
  assert.equal(listing.releaseNotes, "Release notes for 1.0.0");
  assert.equal(listing.versionHistory.length, 1);
  const version = listing.versionHistory[0];
  assert.equal(version.version, "1.0.0");
  assert.ok(version.releaseFile?.endsWith(".zip"));
  assert.ok(version.manifest?.files.length > 0);
  assert.equal(version.manifest?.fileCount, listing.manifest.fileCount);
  assert.equal(version.loader, "minecraft-resourcepack");
  assert.equal(version.sourceUrl, "https://example.com/catalog-metadata-pack");
  assert.equal(version.license, "MIT");
  assert.ok(Array.isArray(version.compatibility));

  const verified = await api("POST", `/api/mod-catalog/${listing.slug}/verify`, { profileId: viewer.id });
  assert.equal(verified.status, 200, JSON.stringify(verified.data));
  assert.equal(verified.data.verification.ok, true);
  assert.equal(verified.data.verification.expectedSha256, listing.sha256);
  assert.equal(verified.data.verification.actualSha256, listing.sha256);
  assert.equal(verified.data.verification.fileCount, listing.manifest.fileCount);

  const download = await api("GET", `/api/mod-catalog/${listing.slug}/download`, { profileId: viewer.id, raw: true });
  assert.equal(download.status, 200);
  assert.equal(download.headers.get("x-mashforge-sha256"), listing.sha256);
  assert.equal(download.headers.get("x-mashforge-version"), "1.0.0");
  assert.equal(download.headers.get("x-mashforge-files"), String(listing.manifest.fileCount));
  assert.equal(download.headers.get("x-mashforge-executables"), String(listing.manifest.executableCount));

  const archivePath = path.join(tempDir, "data", listing.archiveFile);
  const original = await fsp.readFile(archivePath);
  await fsp.writeFile(archivePath, Buffer.concat([original, Buffer.from("tampered")]));
  const tampered = await api("POST", `/api/mod-catalog/${listing.slug}/verify`, { profileId: viewer.id });
  assert.equal(tampered.status, 200);
  assert.equal(tampered.data.verification.ok, false);
  assert.ok(tampered.data.verification.warnings.some((warning: string) => warning.includes("does not match")));
  await fsp.writeFile(archivePath, original);
  const restored = await api("POST", `/api/mod-catalog/${listing.slug}/verify`, { profileId: viewer.id });
  assert.equal(restored.data.verification.ok, true);
});
