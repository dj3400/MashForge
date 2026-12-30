process.env.MASHFORGE_DEMO_BOTS = "1";
import assert from "node:assert/strict";
import fsp from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import AdmZip from "adm-zip";
import type { AgentRun, ModProject, Profile } from "../../shared/types";
import { startServer, type StartedServer } from "../index";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

let server: StartedServer;
let tempDir: string;
let baseUrl: string;
let profile: Profile;
let minecraftDir: string;
let launcherPath: string;
let markerPath: string;
let project: ModProject;
let mockProviderServer: http.Server;
let mockProviderUrl = "";
let mockCall = 0;
const sessionTokens = new Map<string, string>();

function authHeader(profileId: string): string {
  const token = sessionTokens.get(profileId);
  return `Bearer ${token ?? `invalid-${profileId}`}`;
}

async function api<T = any>(
  method: string,
  route: string,
  opts: { profileId?: string | null; body?: unknown; raw?: boolean } = {},
): Promise<{ status: number; data: T }> {
  const headers: Record<string, string> = {};
  if (opts.profileId) headers.Authorization = authHeader(opts.profileId);
  let body: string | undefined;
  if (opts.body !== undefined) {
    body = JSON.stringify(opts.body);
    headers["Content-Type"] = "application/json";
  }
  const res = await fetch(baseUrl + route, { method, headers, body });
  if (opts.raw) {
    const buffer = Buffer.from(await res.arrayBuffer());
    return { status: res.status, data: buffer as unknown as T };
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
  return { status: res.status, data: data as T };
}

before(async () => {
  tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), "mashforge-mods-test-"));
  minecraftDir = path.join(tempDir, ".minecraft");
  await fsp.mkdir(path.join(minecraftDir, "resourcepacks"), { recursive: true });
  markerPath = path.join(tempDir, "launcher-ran.txt");
  launcherPath = path.join(tempDir, "FakeMinecraftLauncher.cmd");
  await fsp.writeFile(launcherPath, `@echo off\r\necho launched > "${markerPath}"\r\n`, "utf8");

  mockProviderServer = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk.toString();
    });
    req.on("end", () => {
      const body = raw ? JSON.parse(raw) : {};
      const messages = Array.isArray(body.messages) ? body.messages : [];
      if (!Array.isArray(body.tools) || body.tools.length === 0) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ id: "mock", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "OK" }, finish_reason: "stop" }] }));
        return;
      }
      const hasToolResult = messages.some((message: any) => message.role === "tool");
      const toolResultCount = messages.filter((message: any) => message.role === "tool").length;
      mockCall += 1;
      let message: any;
      if (!hasToolResult) {
        message = {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: "call_write",
              type: "function",
              function: {
                name: "write_file",
                arguments: JSON.stringify({
                  path: "package/assets/minecraft/lang/en_us.json",
                  content: JSON.stringify({ "item.minecraft.diamond": "AI Crystal" }, null, 2),
                }),
              },
            },
          ],
        };
      } else if (toolResultCount === 1) {
        message = {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: "call_validate",
              type: "function",
              function: { name: "validate_project", arguments: "{}" },
            },
          ],
        };
      } else if (toolResultCount === 2) {
        message = {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: "call_finish",
              type: "function",
              function: { name: "finish", arguments: JSON.stringify({ summary: "Renamed diamond to AI Crystal and validated." }) },
            },
          ],
        };
      } else {
        message = { role: "assistant", content: "OK" };
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ id: "mock", object: "chat.completion", choices: [{ index: 0, message, finish_reason: "stop" }] }));
    });
  });
  await new Promise<void>((resolve) => mockProviderServer.listen(0, "127.0.0.1", () => resolve()));
  const address = mockProviderServer.address();
  const port = typeof address === "object" && address ? address.port : 0;
  mockProviderUrl = `http://127.0.0.1:${port}/v1`;

  server = await startServer({
    port: 0,
    host: "127.0.0.1",
    dataDir: path.join(tempDir, "data"),
    seedDir: path.join(repoRoot, "server", "__tests__", "fixtures", "seed"),
    scanRoots: { steam: [], epic: [], gog: [], riot: [], xbox: [] }, env: { ...process.env, EPIC_STATE_DIR: "", LOCALAPPDATA: "" },
    quiet: true,
  });
  baseUrl = server.url;
  const created = await api("POST", "/api/profiles", { body: { name: "Mod Tester", handle: "mod_tester" } });
  assert.equal(created.status, 201);
  profile = created.data.profile;
  sessionTokens.set(profile.id, created.data.sessionToken);
  const game = await api("PATCH", "/api/library/games/minecraft-java", {
    profileId: profile.id,
    body: { installPath: minecraftDir, executablePath: launcherPath },
  });
  assert.equal(game.status, 200);
});

after(async () => {
  if (server) await server.close();
  if (mockProviderServer) await new Promise<void>((resolve) => mockProviderServer.close(() => resolve()));
  if (tempDir) await fsp.rm(tempDir, { recursive: true, force: true });
});

test("adapters expose Minecraft creation/install/launch and generic import", async () => {
  const res = await api("GET", "/api/adapters");
  assert.equal(res.status, 200);
  const ids = res.data.adapters.map((adapter: any) => adapter.id);
  assert.ok(ids.includes("minecraft-resourcepack"));
  assert.ok(ids.includes("stardew-smapi"));
  assert.ok(ids.includes("generic-overlay"));
  const compat = await api("GET", "/api/adapters/compatibility?gameSlug=minecraft-java", { profileId: profile.id });
  assert.equal(compat.status, 200);
  assert.equal(compat.data.compatibility.canCreate, true);
  assert.equal(compat.data.compatibility.canInstall, true);
  assert.equal(compat.data.compatibility.canLaunch, true);
});

test("create, edit, validate, build, install, disable/enable, launch, publish, and uninstall a real Minecraft resource pack", async () => {
  const created = await api("POST", "/api/projects", {
    profileId: profile.id,
    body: { name: "Test Pack", gameSlug: "minecraft-java", description: "A test resource pack", brief: "Make diamonds blue" },
  });
  assert.equal(created.status, 201);
  project = created.data.project;
  assert.equal(project.adapterId, "minecraft-resourcepack");
  assert.ok(project.files.some((file: any) => file.path === "package/pack.mcmeta"));
  assert.ok(project.files.some((file: any) => file.path === "package/assets/minecraft/textures/item/diamond.png"));
  assert.ok(project.files.some((file: any) => file.path === "mashforge.mod.json"));

  const read = await api("GET", `/api/projects/${project.id}/files?path=package/pack.mcmeta`, { profileId: profile.id });
  assert.equal(read.status, 200);
  assert.match(read.data.content, /pack_format/);

  const editedLang = JSON.stringify({ "item.minecraft.diamond": "Edited Crystal" }, null, 2);
  const write = await api("PUT", `/api/projects/${project.id}/files`, {
    profileId: profile.id,
    body: { path: "package/assets/minecraft/lang/en_us.json", content: editedLang },
  });
  assert.equal(write.status, 200);
  const readBack = await api("GET", `/api/projects/${project.id}/files?path=package/assets/minecraft/lang/en_us.json`, {
    profileId: profile.id,
  });
  assert.equal(readBack.data.content, editedLang);

  const validation = await api("POST", `/api/projects/${project.id}/validate`, { profileId: profile.id });
  assert.equal(validation.status, 200);
  assert.equal(validation.data.ok, true, JSON.stringify(validation.data.errors));

  const build = await api("POST", `/api/projects/${project.id}/build`, { profileId: profile.id });
  assert.equal(build.status, 200);
  assert.equal(build.data.ok, true, build.data.log);
  assert.ok(build.data.artifacts.includes("dist/test-pack.zip"));
  const zipStat = await fsp.stat(path.join(project.dir, "dist", "test-pack.zip"));
  assert.ok(zipStat.size > 100);

  const installed = await api("POST", `/api/projects/${project.id}/install`, { profileId: profile.id });
  assert.equal(installed.status, 200);
  assert.equal(installed.data.install.status, "installed");
  const targetDir = installed.data.install.targetDir;
  assert.equal(targetDir, path.join(minecraftDir, "resourcepacks", "test-pack"));
  assert.ok(await fsp.stat(path.join(targetDir, "pack.mcmeta")));

  const disabled = await api("POST", `/api/projects/${project.id}/disable`, { profileId: profile.id });
  assert.equal(disabled.status, 200);
  assert.equal(disabled.data.install.status, "disabled");
  await assert.rejects(fsp.stat(targetDir));
  assert.ok(await fsp.stat(path.join(minecraftDir, "resourcepacks", ".mashforge-disabled", "test-pack", "pack.mcmeta")));

  const enabled = await api("POST", `/api/projects/${project.id}/enable`, { profileId: profile.id });
  assert.equal(enabled.status, 200);
  assert.equal(enabled.data.install.status, "installed");
  assert.ok(await fsp.stat(path.join(targetDir, "pack.mcmeta")));

  const launch = await api("POST", `/api/projects/${project.id}/launch`, { profileId: profile.id });
  assert.equal(launch.status, 200);
  assert.equal(launch.data.launch.ok, true, launch.data.launch.message);
  assert.equal(launch.data.launch.method, "launcher");
  for (let i = 0; i < 30; i += 1) {
    try {
      const marker = await fsp.readFile(markerPath, "utf8");
      if (marker.includes("launched")) break;
    } catch {
      await sleep(100);
    }
  }
  assert.match(await fsp.readFile(markerPath, "utf8"), /launched/);

  const published = await api("POST", `/api/projects/${project.id}/publish`, { profileId: profile.id });
  assert.equal(published.status, 200);
  assert.equal(published.data.mashup.modProjectId, project.id);
  assert.equal(published.data.mashup.recipe.mode, "real-mod");
  const mashupSlug = published.data.mashup.slug;
  const detail = await api("GET", `/api/mashups/${mashupSlug}`, { profileId: profile.id });
  assert.equal(detail.status, 200);
  assert.equal(detail.data.mashup.modProjectId, project.id);

  const play = await api("POST", `/api/library/${mashupSlug}/launch`, { profileId: profile.id, body: {} });
  assert.equal(play.status, 200);
  assert.equal(play.data.mode, "game");
  assert.equal(play.data.launch.ok, true);

  const uninstalled = await api("POST", `/api/projects/${project.id}/uninstall`, { profileId: profile.id });
  assert.equal(uninstalled.status, 200);
  await assert.rejects(fsp.stat(targetDir));
});

test("import a zip mod archive and install it through the generic overlay", async () => {
  const zip = new AdmZip();
  zip.addFile("readme.txt", Buffer.from("imported mod", "utf8"));
  zip.addFile("data/example.txt", Buffer.from("example data", "utf8"));
  const base64 = zip.toBuffer().toString("base64");
  const imported = await api("POST", "/api/projects/import", {
    profileId: profile.id,
    body: { name: "Imported Pack", gameSlug: "minecraft-java", archiveBase64: base64, installRoot: "resourcepacks" },
  });
  assert.equal(imported.status, 201, JSON.stringify(imported.data));
  const importedProject = imported.data.project;
  assert.equal(importedProject.adapterId, "generic-overlay");
  assert.ok(importedProject.files.some((file: any) => file.path === "package/readme.txt"));
  const installed = await api("POST", `/api/projects/${importedProject.id}/install`, { profileId: profile.id });
  assert.equal(installed.status, 200, JSON.stringify(installed.data));
  const target = path.join(minecraftDir, "resourcepacks", "readme.txt");
  assert.match(await fsp.readFile(target, "utf8"), /imported mod/);
  const uninstalled = await api("POST", `/api/projects/${importedProject.id}/uninstall`, { profileId: profile.id });
  assert.equal(uninstalled.status, 200);
  await assert.rejects(fsp.stat(target));
});

test("AI provider config, real agent tool loop, file edits, validation, and rollback", async () => {
  const providerRes = await api("POST", "/api/ai/providers", {
    profileId: profile.id,
    body: {
      name: "Mock OpenAI",
      kind: "openai-compatible",
      baseUrl: mockProviderUrl,
      model: "mock-model",
      apiKey: "sk-test-secret",
    },
  });
  assert.equal(providerRes.status, 201, JSON.stringify(providerRes.data));
  const provider = providerRes.data.provider;
  assert.equal(provider.hasApiKey, true);
  assert.equal(provider.apiKey, "");
  assert.match(provider.apiKeyPreview, /sk-t/);

  const testRes = await api("POST", `/api/ai/providers/${provider.id}/test`, { profileId: profile.id });
  assert.equal(testRes.status, 200);
  assert.equal(testRes.data.ok, true);
  assert.match(testRes.data.text, /OK/);

  const before = await api("GET", `/api/projects/${project.id}/files?path=package/assets/minecraft/lang/en_us.json`, {
    profileId: profile.id,
  });
  const runRes = await api("POST", `/api/projects/${project.id}/agent/runs`, {
    profileId: profile.id,
    body: { prompt: "Rename diamond to AI Crystal and validate the project.", providerId: provider.id },
  });
  assert.equal(runRes.status, 202, JSON.stringify(runRes.data));
  const runId = runRes.data.run.id;
  let run: AgentRun | null = null;
  for (let i = 0; i < 100; i += 1) {
    const poll = await api("GET", `/api/ai/runs/${runId}`, { profileId: profile.id });
    run = poll.data.run;
    if (run && (run.status === "completed" || run.status === "failed" || run.status === "cancelled")) break;
    await sleep(100);
  }
  assert.ok(run);
  assert.equal(run.status, "completed", run.error || JSON.stringify(run.steps));
  assert.ok(run.filesChanged.includes("package/assets/minecraft/lang/en_us.json"));
  assert.ok(run.steps.some((step) => step.type === "write"));
  assert.ok(run.steps.some((step) => step.type === "validate"));
  assert.ok(run.revisionId);
  const after = await api("GET", `/api/projects/${project.id}/files?path=package/assets/minecraft/lang/en_us.json`, {
    profileId: profile.id,
  });
  assert.match(after.data.content, /AI Crystal/);
  assert.notEqual(after.data.content, before.data.content);

  const rollback = await api("POST", `/api/projects/${project.id}/rollback`, {
    profileId: profile.id,
    body: { revisionId: run.revisionId },
  });
  assert.equal(rollback.status, 200, JSON.stringify(rollback.data));
  const restored = await api("GET", `/api/projects/${project.id}/files?path=package/assets/minecraft/lang/en_us.json`, {
    profileId: profile.id,
  });
  assert.equal(restored.data.content, before.data.content);
});

test("lobby snapshot restores human host and members after server restart", async () => {
  const restartDir = await fsp.mkdtemp(path.join(os.tmpdir(), "mashforge-restart-test-"));
  const first = await startServer({
    port: 0,
    host: "127.0.0.1",
    dataDir: path.join(restartDir, "data"),
    seedDir: path.join(repoRoot, "server", "__tests__", "fixtures", "seed"),
    scanRoots: { steam: [], epic: [], gog: [], riot: [], xbox: [] }, env: { ...process.env, EPIC_STATE_DIR: "", LOCALAPPDATA: "" },
    quiet: true,
  });
  const firstUrl = first.url;
  const createProfile = async (name: string, handle: string) => {
    const res = await fetch(`${firstUrl}/api/profiles`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, handle }),
    });
    const data = await res.json();
    sessionTokens.set(data.profile.id, data.sessionToken);
    return data.profile as Profile;
  };
  const host = await createProfile("Restart Host", "restart_host");
  const guest = await createProfile("Restart Guest", "restart_guest");
  const createLobby = await fetch(`${firstUrl}/api/lobbies`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: authHeader(host.id) },
    body: JSON.stringify({ mashupSlug: "minecraft-ring", name: "Restart Lobby", visibility: "private", maxPlayers: 8 }),
  });
  const lobby = (await createLobby.json()).lobby;
  assert.ok(lobby.id);
  const join = await fetch(`${firstUrl}/api/lobbies/join`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: authHeader(guest.id) },
    body: JSON.stringify({ lobbyId: lobby.id }),
  });
  assert.equal(join.status, 200);
  await first.close();

  const second = await startServer({
    port: 0,
    host: "127.0.0.1",
    dataDir: path.join(restartDir, "data"),
    seedDir: path.join(repoRoot, "server", "__tests__", "fixtures", "seed"),
    scanRoots: { steam: [], epic: [], gog: [], riot: [], xbox: [] }, env: { ...process.env, EPIC_STATE_DIR: "", LOCALAPPDATA: "" },
    quiet: true,
  });
  try {
    const res = await fetch(`${second.url}/api/lobbies/${lobby.id}`, { headers: { Authorization: authHeader(host.id) } });
    assert.equal(res.status, 200);
    const restored = (await res.json()).lobby;
    assert.equal(restored.name, "Restart Lobby");
    assert.equal(restored.hostId, host.id);
    assert.ok(restored.players.some((player: any) => player.id === host.id && player.isHost));
    assert.ok(restored.players.some((player: any) => player.id === guest.id));
    const start = await fetch(`${second.url}/api/lobbies/${lobby.id}/start`, {
      method: "POST",
      headers: { Authorization: authHeader(host.id) },
    });
    assert.equal(start.status, 200, await start.text());
  } finally {
    await second.close();
    await fsp.rm(restartDir, { recursive: true, force: true });
  }
});
