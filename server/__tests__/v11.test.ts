process.env.MASHFORGE_DEMO_BOTS = "1";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import AdmZip from "adm-zip";
import type { AgentRun, Game, ModProject, Profile } from "../../shared/types";
import { buildMashForgeContract, contractSections, renderContractForAgent } from "../agents/contract";
import { startServer, type StartedServer } from "../index";
import { makePackIcon } from "../png";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

let server: StartedServer;
let tempDir: string;
let baseUrl: string;
let profile: Profile;
let steamRoot: string;
let steamLib2: string;
let manualSteamLib: string;
let epicManifests: string;
let epicManual: string;
let fakeAgentScript: string;
let minecraftProject: ModProject;
let steamManifestHashBefore = "";
const sessionTokens = new Map<string, string>();

function authHeader(profileId: string): string {
  const token = sessionTokens.get(profileId);
  return `Bearer ${token ?? `invalid-${profileId}`}`;
}

async function api<T = any>(
  method: string,
  route: string,
  opts: { profileId?: string | null; body?: unknown; headers?: Record<string, string>; rawBody?: Buffer } = {},
): Promise<{ status: number; data: T }> {
  const headers: Record<string, string> = { ...(opts.headers || {}) };
  if (opts.profileId) headers.Authorization = authHeader(opts.profileId);
  let body: BodyInit | undefined;
  if (opts.rawBody) {
    body = opts.rawBody as unknown as BodyInit;
  } else if (opts.body !== undefined) {
    body = JSON.stringify(opts.body);
    headers["Content-Type"] = "application/json";
  }
  const res = await fetch(baseUrl + route, { method, headers, body });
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

async function inspectUpload(buffer: Buffer, fileName: string, extraHeaders: Record<string, string> = {}) {
  return api("POST", "/api/uploads/inspect", {
    profileId: profile.id,
    rawBody: buffer,
    headers: {
      "Content-Type": "application/octet-stream",
      "x-file-name": encodeURIComponent(fileName),
      ...extraHeaders,
    },
  });
}

async function waitForRun(runId: string, timeoutMs = 15_000): Promise<AgentRun> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await api("GET", `/api/ai/runs/${runId}`, { profileId: profile.id });
    assert.equal(res.status, 200);
    const run = res.data.run as AgentRun;
    if (run.status !== "queued" && run.status !== "running") return run;
    await sleep(150);
  }
  throw new Error(`Run ${runId} did not finish in time`);
}

function vdfEscape(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

async function writeSteamManifest(steamAppsDir: string, appId: string, name: string, installDir: string, createInstall: boolean) {
  await fsp.mkdir(steamAppsDir, { recursive: true });
  const acf = `"AppState"\n{\n\t"appid"\t\t"${appId}"\n\t"name"\t\t"${name}"\n\t"installdir"\t\t"${installDir}"\n\t"sizeondisk"\t\t"123456789"\n\t"lastupdated"\t\t"1797742228"\n\t"stateflags"\t\t"4"\n}\n`;
  await fsp.writeFile(path.join(steamAppsDir, `appmanifest_${appId}.acf`), acf, "utf8");
  if (createInstall) {
    const installPath = path.join(steamAppsDir, "common", installDir);
    await fsp.mkdir(installPath, { recursive: true });
    await fsp.writeFile(path.join(installPath, "game.exe"), "fake game", "utf8");
  }
}

async function writeEpicManifest(dir: string, fileName: string, data: Record<string, unknown>) {
  await fsp.mkdir(dir, { recursive: true });
  await fsp.writeFile(path.join(dir, fileName), JSON.stringify(data, null, 2), "utf8");
}

before(async () => {
  tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), "mashforge-v11-test-"));
  steamRoot = path.join(tempDir, "steam");
  steamLib2 = path.join(tempDir, "steam-lib2");
  manualSteamLib = path.join(tempDir, "steam-manual");
  epicManifests = path.join(tempDir, "epic-manifests");
  epicManual = path.join(tempDir, "epic-manual");

  await writeSteamManifest(path.join(steamRoot, "steamapps"), "100", "Steam Test Game", "Steam Test Game", true);
  await writeSteamManifest(path.join(steamRoot, "steamapps"), "489830", "The Elder Scrolls V: Skyrim Special Edition", "Skyrim Special Edition", true);
  await writeSteamManifest(path.join(steamLib2, "steamapps"), "200", "Secondary Drive Game", "Secondary Drive Game", true);
  await writeSteamManifest(path.join(steamLib2, "steamapps"), "300", "Missing Steam Game", "Missing Steam Game", false);
  await writeSteamManifest(path.join(manualSteamLib, "steamapps"), "400", "Manual Steam Game", "Manual Steam Game", true);
  const vdf = `"libraryfolders"\n{\n\t"0"\n\t{\n\t\t"path"\t\t"${vdfEscape(steamRoot)}"\n\t\t"apps"\n\t\t{\n\t\t\t"100"\t\t"123456789"\n\t\t}\n\t}\n\t"1"\n\t{\n\t\t"path"\t\t"${vdfEscape(steamLib2)}"\n\t\t"apps"\n\t\t{\n\t\t\t"200"\t\t"123456789"\n\t\t}\n\t}\n}\n`;
  await fsp.writeFile(path.join(steamRoot, "steamapps", "libraryfolders.vdf"), vdf, "utf8");
  steamManifestHashBefore = crypto.createHash("sha256").update(await fsp.readFile(path.join(steamRoot, "steamapps", "appmanifest_100.acf"))).digest("hex");

  const epicInstall = path.join(tempDir, "Epic Test Game");
  await fsp.mkdir(epicInstall, { recursive: true });
  await fsp.writeFile(path.join(epicInstall, "EpicTestGame.exe"), "fake epic game", "utf8");
  await writeEpicManifest(epicManifests, "EpicTestApp.item", {
    DisplayName: "Epic Test Game",
    InstallLocation: epicInstall,
    AppName: "EpicTestApp",
    CatalogItemId: "catalog-epic-test",
    AppVersion: "1.2.3",
    InstallSize: 987654321,
    LaunchExecutable: "EpicTestGame.exe",
    InstallTags: ["base"],
  });
  await writeEpicManifest(epicManifests, "EpicMissing.item", {
    DisplayName: "Epic Missing Game",
    InstallLocation: path.join(tempDir, "Epic Missing Game"),
    AppName: "EpicMissingApp",
    LaunchExecutable: "Missing.exe",
  });
  const manualEpicInstall = path.join(tempDir, "Epic Manual Game");
  await fsp.mkdir(manualEpicInstall, { recursive: true });
  await writeEpicManifest(epicManual, "EpicManual.item", {
    DisplayName: "Epic Manual Game",
    InstallLocation: manualEpicInstall,
    AppName: "EpicManualApp",
    LaunchExecutable: "Manual.exe",
  });

  fakeAgentScript = path.join(tempDir, "fake-agent.mjs");
  await fsp.writeFile(
    fakeAgentScript,
    `import fs from "node:fs";
const prompt = process.argv[2] || "";
const contract = fs.existsSync("AGENTS.md") ? fs.readFileSync("AGENTS.md", "utf8") : fs.existsSync("CLAUDE.md") ? fs.readFileSync("CLAUDE.md", "utf8") : "";
fs.mkdirSync("package", { recursive: true });
fs.writeFileSync("package/fake-agent-output.txt", "prompt=" + prompt + "\\ncontract=" + contract.includes("MashForge Task Contract") + "\\nsections=" + (contract.match(/^## /gm) || []).length + "\\n");
console.log("fake agent done: " + prompt);
`,
    "utf8",
  );

  server = await startServer({
    port: 0,
    host: "127.0.0.1",
    dataDir: path.join(tempDir, "data"),
    seedDir: path.join(repoRoot, "server", "__tests__", "fixtures", "seed"),
    scanRoots: { steam: [steamRoot], epic: [epicManifests], gog: [], riot: [], xbox: [] },
    quiet: true,
  });
  baseUrl = server.url;
  const created = await api("POST", "/api/profiles", { body: { name: "V11 Tester", handle: "v11_tester" } });
  assert.equal(created.status, 201);
  profile = created.data.profile;
  sessionTokens.set(profile.id, created.data.sessionToken);
});

after(async () => {
  if (server) await server.close();
  if (tempDir) await fsp.rm(tempDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 120 });
});

test("Steam discovery enumerates multiple libraries, secondary drives, missing installs, and manual folders without modifying manifests", async () => {
  const res = await api("GET", "/api/library/games", { profileId: profile.id });
  assert.equal(res.status, 200);
  const games = res.data.games as any[];
  const steamGame = games.find((game) => game.name === "Steam Test Game");
  assert.ok(steamGame, "Steam Test Game should be discovered");
  assert.equal(steamGame.source, "steam");
  assert.equal(steamGame.launcher, "steam");
  assert.equal(steamGame.launcherGameId, "100");
  assert.equal(steamGame.installStatus, "installed");
  assert.ok(steamGame.installPath.includes("Steam Test Game"));
  const secondary = games.find((game) => game.name === "Secondary Drive Game");
  assert.ok(secondary, "Secondary library game should be discovered");
  assert.equal(secondary.source, "steam");
  assert.equal(secondary.libraryPath, steamLib2);
  const missing = games.find((game) => game.name === "Missing Steam Game");
  assert.ok(missing, "Missing Steam game should still be listed");
  assert.equal(missing.installed, false);
  assert.equal(missing.installStatus, "missing");
  const skyrim = games.find((game) => game.slug === "skyrim-se");
  assert.ok(skyrim, "Catalog game should match by Steam App ID");
  assert.equal(skyrim.source, "steam");
  assert.equal(skyrim.installed, true);
  const steamLauncher = res.data.launchers.find((launcher: any) => launcher.id === "steam");
  assert.ok(steamLauncher.installed);
  assert.ok(steamLauncher.libraries.some((library: any) => library.path === steamRoot));
  assert.ok(steamLauncher.libraries.some((library: any) => library.path === steamLib2));
  assert.equal(steamLauncher.missingCount, 1);
  assert.ok(res.data.counts.steam >= 3);
  const manifestHashAfter = crypto.createHash("sha256").update(await fsp.readFile(path.join(steamRoot, "steamapps", "appmanifest_100.acf"))).digest("hex");
  assert.equal(manifestHashAfter, steamManifestHashBefore, "Steam discovery must not modify app manifests");

  const added = await api("POST", "/api/library/steam/libraries", { profileId: profile.id, body: { path: manualSteamLib } });
  assert.equal(added.status, 201);
  assert.ok(added.data.library.games.some((game: any) => game.name === "Manual Steam Game"));
  const removed = await api("DELETE", "/api/library/steam/libraries", { profileId: profile.id, body: { path: manualSteamLib } });
  assert.equal(removed.status, 200);
  assert.ok(!removed.data.library.games.some((game: any) => game.name === "Manual Steam Game"));
});

test("Epic discovery reads local manifests, detects missing installs, and supports manual manifest folders", async () => {
  const res = await api("POST", "/api/library/epic/scan", { profileId: profile.id });
  assert.equal(res.status, 200);
  const games = res.data.library.games as any[];
  const epicGame = games.find((game) => game.name === "Epic Test Game");
  assert.ok(epicGame, "Epic Test Game should be discovered");
  assert.equal(epicGame.source, "epic");
  assert.equal(epicGame.launcher, "epic");
  assert.equal(epicGame.launcherGameId, "EpicTestApp");
  assert.equal(epicGame.installStatus, "installed");
  assert.ok(epicGame.executablePath.endsWith("EpicTestGame.exe"));
  assert.equal(epicGame.installSizeBytes, 987654321);
  const missing = games.find((game) => game.name === "Epic Missing Game");
  assert.ok(missing);
  assert.equal(missing.installed, false);
  assert.equal(missing.installStatus, "missing");
  const epicLauncher = res.data.launchers.find((launcher: any) => launcher.id === "epic");
  assert.ok(epicLauncher.installed);
  assert.ok(epicLauncher.libraries.some((library: any) => library.path === epicManifests));
  assert.equal(epicLauncher.missingCount, 1);

  const added = await api("POST", "/api/library/epic/manifests", { profileId: profile.id, body: { path: epicManual } });
  assert.equal(added.status, 201);
  assert.ok(added.data.library.games.some((game: any) => game.name === "Epic Manual Game"));
  const removed = await api("DELETE", "/api/library/epic/manifests", { profileId: profile.id, body: { path: epicManual } });
  assert.equal(removed.status, 200);
  assert.ok(!removed.data.library.games.some((game: any) => game.name === "Epic Manual Game"));
});

test("upload inspection detects Minecraft resource packs, previews entries, detects duplicates, and commits a real project", async () => {
  const zip = new AdmZip();
  zip.addFile("pack.mcmeta", Buffer.from(JSON.stringify({ pack: { pack_format: 15, description: "Uploaded pack" } }), "utf8"));
  zip.addFile("pack.png", makePackIcon("upload-test", 64));
  zip.addFile("assets/minecraft/lang/en_us.json", Buffer.from(JSON.stringify({ "item.minecraft.diamond": "Uploaded Crystal" }), "utf8"));
  const buffer = zip.toBuffer();

  const inspected = await inspectUpload(buffer, "UploadedPack.zip", { "x-game-slug": "minecraft-java" });
  assert.equal(inspected.status, 201);
  const inspection = inspected.data.inspection;
  assert.equal(inspection.kind, "archive");
  assert.equal(inspection.supported, true);
  assert.equal(inspection.canImport, true);
  assert.equal(inspection.detectedAdapterId, "minecraft-resourcepack");
  assert.equal(inspection.archive.hasMinecraftPack, true);
  assert.ok(inspection.archive.entries.some((entry: any) => entry.path === "pack.mcmeta"));
  assert.equal(inspection.duplicates.length, 0);

  const committed = await api("POST", `/api/uploads/${inspection.id}/commit`, {
    profileId: profile.id,
    body: { gameSlug: "minecraft-java", adapterId: "minecraft-resourcepack", name: "Uploaded Pack", installRoot: "resourcepacks" },
  });
  assert.equal(committed.status, 201);
  minecraftProject = committed.data.project;
  assert.equal(minecraftProject.adapterId, "minecraft-resourcepack");
  assert.equal(minecraftProject.source, "import");
  assert.ok(minecraftProject.files.some((file) => file.path === "package/pack.mcmeta"));
  assert.ok(minecraftProject.files.some((file) => file.path === "package/assets/minecraft/lang/en_us.json"));
  assert.equal(minecraftProject.sourceHash, inspection.sha256);

  const duplicate = await inspectUpload(buffer, "UploadedPackCopy.zip", { "x-game-slug": "minecraft-java" });
  assert.equal(duplicate.status, 201);
  assert.ok(duplicate.data.inspection.duplicates.some((item: any) => item.projectId === minecraftProject.id && item.reason === "hash"));
  await api("DELETE", `/api/uploads/${duplicate.data.inspection.id}`, { profileId: profile.id });
});

test("upload supports single textures, folders, add-to-project, executable warnings, and safe fallback for unsupported files", async () => {
  const png = makePackIcon("texture-upload", 32);
  const texture = await inspectUpload(png, "custom-gem.png", { "x-game-slug": "minecraft-java" });
  assert.equal(texture.status, 201);
  assert.equal(texture.data.inspection.kind, "texture");
  assert.equal(texture.data.inspection.detectedAdapterId, "minecraft-resourcepack");
  const textureCommit = await api("POST", `/api/uploads/${texture.data.inspection.id}/commit`, {
    profileId: profile.id,
    body: { gameSlug: "minecraft-java", adapterId: "minecraft-resourcepack", name: "Texture Import" },
  });
  assert.equal(textureCommit.status, 201);
  assert.ok(textureCommit.data.project.files.some((file: any) => file.path === "package/assets/minecraft/textures/imported/custom-gem.png"));

  const folder = await api("POST", "/api/uploads/folder", {
    profileId: profile.id,
    body: {
      name: "Folder Pack",
      gameSlug: "minecraft-java",
      files: [
        { path: "Folder Pack/pack.mcmeta", base64: Buffer.from(JSON.stringify({ pack: { pack_format: 15, description: "Folder pack" } })).toString("base64") },
        { path: "Folder Pack/assets/minecraft/lang/en_us.json", base64: Buffer.from(JSON.stringify({ "item.minecraft.diamond": "Folder Crystal" })).toString("base64") },
      ],
    },
  });
  assert.equal(folder.status, 201);
  assert.equal(folder.data.inspection.kind, "folder");
  assert.equal(folder.data.inspection.archive.hasMinecraftPack, true);
  assert.equal(folder.data.inspection.archive.root, "Folder Pack");
  const folderCommit = await api("POST", `/api/uploads/${folder.data.inspection.id}/commit`, {
    profileId: profile.id,
    body: { gameSlug: "minecraft-java", adapterId: "minecraft-resourcepack", name: "Folder Pack" },
  });
  assert.equal(folderCommit.status, 201);
  assert.ok(folderCommit.data.project.files.some((file: any) => file.path === "package/pack.mcmeta"));

  const extraZip = new AdmZip();
  extraZip.addFile("extra/readme.txt", Buffer.from("added to existing project", "utf8"));
  const extraInspect = await inspectUpload(extraZip.toBuffer(), "extra.zip", { "x-game-slug": "minecraft-java", "x-project-id": minecraftProject.id });
  assert.equal(extraInspect.status, 201);
  const before = await api("GET", `/api/projects/${minecraftProject.id}`, { profileId: profile.id });
  const revisionsBefore = before.data.project.revisions.length;
  const added = await api("POST", `/api/uploads/${extraInspect.data.inspection.id}/commit`, {
    profileId: profile.id,
    body: { gameSlug: "minecraft-java", projectId: minecraftProject.id, mode: "add-to-project" },
  });
  assert.equal(added.status, 201);
  assert.equal(added.data.mode, "add-to-project");
  assert.ok(added.data.addedFiles.includes("package/readme.txt"));
  const afterAdd = await api("GET", `/api/projects/${minecraftProject.id}`, { profileId: profile.id });
  assert.ok(afterAdd.data.project.revisions.length > revisionsBefore, "Adding files should create a rollback snapshot");

  const exe = await inspectUpload(Buffer.from("MZ fake executable"), "helper.exe", { "x-game-slug": "minecraft-java" });
  assert.equal(exe.status, 201);
  assert.equal(exe.data.inspection.executable, true);
  assert.equal(exe.data.inspection.canImport, true);
  assert.ok(exe.data.inspection.warnings.some((warning: string) => warning.includes("never executed automatically")));
  await api("DELETE", `/api/uploads/${exe.data.inspection.id}`, { profileId: profile.id });

  const unsupported = await inspectUpload(Buffer.from("unknown binary"), "mystery.xyz", { "x-game-slug": "minecraft-java" });
  assert.equal(unsupported.status, 201);
  assert.equal(unsupported.data.inspection.supported, false);
  assert.equal(unsupported.data.inspection.canImport, false);
  assert.ok(unsupported.data.inspection.safeFallback);
  await api("DELETE", `/api/uploads/${unsupported.data.inspection.id}`, { profileId: profile.id });
});

test("external agents require approval, permissions, and executable integrity; runs snapshot, stream, review, and roll back", async () => {
  const created = await api("POST", "/api/agents", {
    profileId: profile.id,
    body: {
      kind: "custom",
      name: "Fake External Agent",
      executable: process.execPath,
      argsTemplate: [fakeAgentScript, "{prompt}"],
      instructionStyle: "agents-md",
      capabilities: { toolCalling: false },
    },
  });
  assert.equal(created.status, 201);
  const agent = created.data.agent;
  assert.equal(agent.approved, false);

  const unapproved = await api("POST", `/api/projects/${minecraftProject.id}/agent/runs`, {
    profileId: profile.id,
    body: { prompt: "Write the fake output file", agentId: agent.id },
  });
  assert.equal(unapproved.status, 400);
  assert.equal(unapproved.data.error.code, "AGENT_NOT_APPROVED");

  const approvedNoShell = await api("POST", `/api/agents/${agent.id}/approve`, {
    profileId: profile.id,
    body: { fileAccess: true, shell: false },
  });
  assert.equal(approvedNoShell.status, 200);
  assert.equal(approvedNoShell.data.agent.approved, true);
  const noShellRun = await api("POST", `/api/projects/${minecraftProject.id}/agent/runs`, {
    profileId: profile.id,
    body: { prompt: "Write the fake output file", agentId: agent.id },
  });
  assert.equal(noShellRun.status, 400);
  assert.equal(noShellRun.data.error.code, "AGENT_NO_SHELL_ACCESS");

  const approved = await api("POST", `/api/agents/${agent.id}/approve`, {
    profileId: profile.id,
    body: { fileAccess: true, shell: true },
  });
  assert.equal(approved.status, 200);
  const tested = await api("POST", `/api/agents/${agent.id}/test`, { profileId: profile.id });
  assert.equal(tested.status, 200);
  assert.equal(tested.data.ok, true);

  const started = await api("POST", `/api/projects/${minecraftProject.id}/agent/runs`, {
    profileId: profile.id,
    body: { prompt: "Write the fake output file", agentId: agent.id },
  });
  assert.equal(started.status, 202);
  const run = await waitForRun(started.data.run.id);
  assert.equal(run.status, "completed", run.error || "run should complete");
  assert.equal(run.external, true);
  assert.equal(run.agentKind, "custom");
  assert.ok(run.filesChanged.includes("package/fake-agent-output.txt"));
  assert.equal(run.reviewStatus, "pending");
  assert.ok(run.revisionId);

  const output = await api("GET", `/api/projects/${minecraftProject.id}/files?path=package/fake-agent-output.txt`, { profileId: profile.id });
  assert.equal(output.status, 200);
  assert.ok(output.data.content.includes("prompt=Write the fake output file"));
  assert.ok(output.data.content.includes("contract=true"));
  assert.ok(output.data.content.includes("sections=10"));
  const projectDetail = await api("GET", `/api/projects/${minecraftProject.id}`, { profileId: profile.id });
  assert.ok(!projectDetail.data.project.files.some((file: any) => file.path === "AGENTS.md"), "Temporary instruction file should be restored after the run");
  const auditContract = await fsp.readFile(path.join(projectDetail.data.project.dir, ".mashforge", "agents", run.id, "contract.md"), "utf8");
  assert.ok(auditContract.includes("MashForge Task Contract"));
  assert.ok(auditContract.includes("Write the fake output file"));

  const rejected = await api("POST", `/api/ai/runs/${run.id}/review`, { profileId: profile.id, body: { action: "reject" } });
  assert.equal(rejected.status, 200);
  assert.equal(rejected.data.run.reviewStatus, "rejected");
  const afterReject = await api("GET", `/api/projects/${minecraftProject.id}/files?path=package/fake-agent-output.txt`, { profileId: profile.id });
  assert.equal(afterReject.status, 404, "Rejecting should roll back the pre-run snapshot");

  const second = await api("POST", `/api/projects/${minecraftProject.id}/agent/runs`, {
    profileId: profile.id,
    body: { prompt: "Write it again", agentId: agent.id },
  });
  assert.equal(second.status, 202);
  const secondRun = await waitForRun(second.data.run.id);
  assert.equal(secondRun.status, "completed");
  const accepted = await api("POST", `/api/ai/runs/${secondRun.id}/review`, { profileId: profile.id, body: { action: "accept" } });
  assert.equal(accepted.status, 200);
  assert.equal(accepted.data.run.reviewStatus, "accepted");
  const afterAccept = await api("GET", `/api/projects/${minecraftProject.id}/files?path=package/fake-agent-output.txt`, { profileId: profile.id });
  assert.equal(afterAccept.status, 200);

  const updated = await api("PATCH", `/api/agents/${agent.id}`, {
    profileId: profile.id,
    body: { argsTemplate: [fakeAgentScript, "{prompt}", "--extra"] },
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.data.agent.approved, false, "Changing the args template should reset approval");
  const afterChange = await api("POST", `/api/projects/${minecraftProject.id}/agent/runs`, {
    profileId: profile.id,
    body: { prompt: "Should be blocked", agentId: agent.id },
  });
  assert.equal(afterChange.status, 400);
  assert.equal(afterChange.data.error.code, "AGENT_NOT_APPROVED");
});

test("external agents support empty-arg stdin contracts, cancellation, and reject changed executables", async () => {
  const stdinScript = path.join(tempDir, "stdin-agent.mjs");
  await fsp.writeFile(
    stdinScript,
    `import fs from "node:fs";
let input = "";
process.stdin.setEncoding("utf8");
for await (const chunk of process.stdin) input += chunk;
fs.mkdirSync("package", { recursive: true });
fs.writeFileSync("package/stdin-contract.txt", "contract=" + input.includes("MashForge Task Contract") + "\\nprompt=" + input.includes("stdin test") + "\\n");
setTimeout(() => {}, 30000);
`,
    "utf8",
  );
  const stdinCmd = path.join(tempDir, "stdin-agent.cmd");
  await fsp.writeFile(stdinCmd, `@echo off\r\n"${process.execPath}" "${stdinScript}"\r\n`, "utf8");
  const created = await api("POST", "/api/agents", {
    profileId: profile.id,
    body: {
      kind: "custom",
      name: "Stdin Slow Agent",
      executable: stdinCmd,
      argsTemplate: [],
      instructionStyle: "stdin",
      capabilities: { toolCalling: false },
    },
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const agent = created.data.agent;
  assert.deepEqual(agent.argsTemplate, [], "An explicit empty args template should be preserved");
  const approved = await api("POST", `/api/agents/${agent.id}/approve`, {
    profileId: profile.id,
    body: { fileAccess: true, shell: true },
  });
  assert.equal(approved.status, 200);
  const started = await api("POST", `/api/projects/${minecraftProject.id}/agent/runs`, {
    profileId: profile.id,
    body: { prompt: "stdin test", agentId: agent.id },
  });
  assert.equal(started.status, 202, JSON.stringify(started.data));
  const runId = started.data.run.id;
  let contractFile: { status: number; data: any } | null = null;
  for (let i = 0; i < 80; i += 1) {
    contractFile = await api("GET", `/api/projects/${minecraftProject.id}/files?path=package/stdin-contract.txt`, {
      profileId: profile.id,
    });
    if (contractFile.status === 200) break;
    await sleep(100);
  }
  assert.equal(contractFile?.status, 200, "stdin agent should write its contract check file");
  assert.match(contractFile!.data.content, /contract=true/);
  assert.match(contractFile!.data.content, /prompt=true/);
  const cancelled = await api("POST", `/api/ai/runs/${runId}/cancel`, { profileId: profile.id });
  assert.equal(cancelled.status, 200, JSON.stringify(cancelled.data));
  const run = await waitForRun(runId);
  assert.equal(run.status, "cancelled");

  await fsp.appendFile(stdinCmd, "rem changed after approval\r\n", "utf8");
  const tested = await api("POST", `/api/agents/${agent.id}/test`, { profileId: profile.id });
  assert.equal(tested.status, 200);
  assert.equal(tested.data.ok, false);
  assert.match(tested.data.message, /changed since approval/i);
  const blocked = await api("POST", `/api/projects/${minecraftProject.id}/agent/runs`, {
    profileId: profile.id,
    body: { prompt: "should be blocked", agentId: agent.id },
  });
  assert.equal(blocked.status, 400);
  assert.equal(blocked.data.error.code, "AGENT_EXECUTABLE_CHANGED");
});

test("every agent instruction style receives the same MashForge task contract sections", async () => {
  const gamesRes = await api("GET", "/api/games", { profileId: profile.id });
  const game = (gamesRes.data.games as Game[]).find((item) => item.slug === "minecraft-java");
  assert.ok(game);
  const projectRes = await api("GET", `/api/projects/${minecraftProject.id}`, { profileId: profile.id });
  const project = projectRes.data.project as ModProject;
  const contract = buildMashForgeContract({
    project,
    game,
    prompt: "Make the pack use a blue diamond theme",
    compatibility: {
      adapterId: "minecraft-resourcepack",
      gameSlug: "minecraft-java",
      supported: true,
      gameDetected: true,
      gamePath: game.installPath || null,
      canCreate: true,
      canBuild: true,
      canInstall: true,
      canLaunch: true,
      issues: [],
      warnings: [],
      notes: ["Test note"],
    },
    adapterName: "Minecraft Java Resource Pack",
    installRoot: "resourcepacks",
  });
  const styles = ["agents-md", "claude-md", "conventions-md", "clinerules", "roo-rules", "continue-rules", "system-prompt", "stdin"] as const;
  const expectedTitles = [
    "1. Project identity and target game",
    "2. Game installation path and modding environment",
    "3. Project structure and relevant files",
    "4. User's requested modification",
    "5. Required behavior and visual goals",
    "6. Compatibility requirements",
    "7. Build and validation requirements",
    "8. Installation and deployment restrictions",
    "9. Backup and rollback requirements",
    "10. Reporting and completion criteria",
  ];
  let baseline: Record<string, string> | null = null;
  for (const style of styles) {
    const rendered = renderContractForAgent(style, contract);
    assert.ok(rendered.fileName.length > 0);
    const sections = contractSections(rendered.content);
    assert.deepEqual(Object.keys(sections), expectedTitles, `section titles for ${style}`);
    if (!baseline) baseline = sections;
    else assert.deepEqual(sections, baseline, `section bodies for ${style} must match agents-md`);
  }
  assert.ok(renderContractForAgent("agents-md", contract).fileName === "AGENTS.md");
  assert.ok(renderContractForAgent("claude-md", contract).fileName === "CLAUDE.md");
  assert.ok(renderContractForAgent("conventions-md", contract).fileName === "CONVENTIONS.md");
  assert.ok(renderContractForAgent("clinerules", contract).fileName === ".clinerules/mashforge.md");
  assert.ok(renderContractForAgent("roo-rules", contract).fileName === ".roo/rules/mashforge.md");
  assert.ok(renderContractForAgent("continue-rules", contract).fileName === ".continue/rules/mashforge.md");
});

test("agent manager lists detected CLIs with capabilities and supports default and per-project assignment", async () => {
  const state = await api("GET", "/api/agents", { profileId: profile.id });
  assert.equal(state.status, 200);
  assert.equal(state.data.builtin.id, "builtin");
  assert.ok(Array.isArray(state.data.detected));
  const kinds = state.data.detected.map((item: any) => item.kind);
  for (const kind of ["opencode", "claude-code", "codex", "aider", "continue", "cline", "roo-code"]) {
    assert.ok(kinds.includes(kind), `detected list should include ${kind}`);
  }
  for (const item of state.data.detected) {
    for (const key of ["fileRead", "fileEdit", "shell", "build", "toolCalling", "streaming", "cancellation", "permissions", "snapshotRollback"]) {
      assert.equal(typeof item.capabilities[key], "boolean", `${item.kind}.${key}`);
    }
  }
  const agentId = state.data.agents[0]?.id;
  assert.ok(agentId);
  const setDefault = await api("POST", "/api/agents/default", { profileId: profile.id, body: { agentId } });
  assert.equal(setDefault.status, 200);
  const assign = await api("POST", `/api/projects/${minecraftProject.id}/agent/assign`, { profileId: profile.id, body: { agentId: "builtin" } });
  assert.equal(assign.status, 200);
  assert.equal(assign.data.assignments[minecraftProject.id], "builtin");
  const stateAfter = await api("GET", "/api/agents", { profileId: profile.id });
  assert.equal(stateAfter.data.defaultAgentId, agentId);
  assert.equal(stateAfter.data.assignments[minecraftProject.id], "builtin");
});
