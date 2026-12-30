process.env.MASHFORGE_DEMO_BOTS = "1";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import AdmZip from "adm-zip";
import type { AgentRun, ModProject, OrchestrationDetail, Profile } from "../../shared/types";
import { startServer, type StartedServer } from "../index";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

let server: StartedServer;
let tempDir: string;
let baseUrl: string;
let profile: Profile;
let viewer: Profile;
let editor: Profile;
let reviewer: Profile;
let outsider: Profile;
let fakeAgentId = "";
let slowAgentId = "";
let skyrimDir: string;
let witcherDir: string;
let cyberpunkDir: string;
let bg3Dir: string;
let valheimDir: string;
let gmodDir: string;
let gtaDir: string;
let terrariaDir: string;
let minecraftDir: string;
let viewerMinecraftDir: string;
let skyrimA: ModProject;
let skyrimB: ModProject;
let skyrimC: ModProject;
let witcherA: ModProject;
let witcherB: ModProject;
let cyberpunkA: ModProject;
let cyberpunkB: ModProject;
let bg3Project: ModProject;
let bg3Project2: ModProject;
let gmodProject: ModProject;
let bepinexProject: ModProject;
let gtaProject: ModProject;
let terrariaProject: ModProject;
let minecraftProject: ModProject;
let catalogProject: ModProject;
let collabProject: ModProject;
let orchestrationProject: ModProject;
const sessionTokens = new Map<string, string>();

function authHeader(profileId: string): string {
  const token = sessionTokens.get(profileId);
  return `Bearer ${token ?? `invalid-${profileId}`}`;
}

async function api<T = any>(
  method: string,
  route: string,
  opts: {
    profileId?: string | null;
    body?: unknown;
    rawBody?: Buffer;
    headers?: Record<string, string>;
    raw?: boolean;
  } = {},
): Promise<{ status: number; data: T; headers: Headers }> {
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

async function createProject(profileId: string, name: string, gameSlug: string, description = ""): Promise<ModProject> {
  const res = await api("POST", "/api/projects", { profileId, body: { name, gameSlug, description } });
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

async function validateProject(profileId: string, projectId: string) {
  const res = await api("POST", `/api/projects/${projectId}/validate`, { profileId });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  return res.data as { ok: boolean; errors: string[]; warnings: string[] };
}

async function buildProject(profileId: string, projectId: string) {
  const res = await api("POST", `/api/projects/${projectId}/build`, { profileId });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  return res.data as { ok: boolean; log: string; artifacts: string[] };
}

async function installProject(profileId: string, projectId: string) {
  const res = await api("POST", `/api/projects/${projectId}/install`, { profileId });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  return res.data as { install: any; project: ModProject };
}

async function waitForRun(profileId: string, runId: string, timeoutMs = 15_000): Promise<AgentRun> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await api("GET", `/api/ai/runs/${runId}`, { profileId });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    const run = res.data.run as AgentRun;
    if (run.status !== "queued" && run.status !== "running") return run;
    await sleep(100);
  }
  throw new Error(`Run ${runId} did not finish in time`);
}

async function waitForOrchestration(
  profileId: string,
  orchId: string,
  predicate: (orch: OrchestrationDetail) => boolean,
  timeoutMs = 20_000,
): Promise<OrchestrationDetail> {
  const deadline = Date.now() + timeoutMs;
  let last: OrchestrationDetail | null = null;
  while (Date.now() < deadline) {
    const res = await api("GET", `/api/orchestrations/${orchId}`, { profileId });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    last = res.data.orchestration as OrchestrationDetail;
    if (predicate(last)) return last;
    await sleep(100);
  }
  throw new Error(`Orchestration ${orchId} did not reach expected state: ${JSON.stringify(last?.tasks.map((task) => ({ title: task.title, status: task.status, error: task.error })))}`);
}

function zipBuffer(files: Record<string, string | Buffer>): Buffer {
  const zip = new AdmZip();
  for (const [name, content] of Object.entries(files)) zip.addFile(name, Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8"));
  return zip.toBuffer();
}

before(async () => {
  tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), "mashforge-v12-test-"));
  skyrimDir = path.join(tempDir, "skyrim");
  witcherDir = path.join(tempDir, "witcher");
  cyberpunkDir = path.join(tempDir, "cyberpunk");
  bg3Dir = path.join(tempDir, "bg3");
  valheimDir = path.join(tempDir, "valheim");
  gmodDir = path.join(tempDir, "gmod");
  gtaDir = path.join(tempDir, "gta");
  terrariaDir = path.join(tempDir, "terraria");
  minecraftDir = path.join(tempDir, "minecraft");
  viewerMinecraftDir = path.join(tempDir, "viewer-minecraft");

  await fsp.mkdir(path.join(skyrimDir, "Data"), { recursive: true });
  await fsp.writeFile(path.join(skyrimDir, "plugins.txt"), "Skyrim.esm\n", "utf8");
  await fsp.mkdir(path.join(witcherDir, "Mods"), { recursive: true });
  await fsp.writeFile(path.join(witcherDir, "mods.settings"), "; test settings\n", "utf8");
  await fsp.mkdir(path.join(cyberpunkDir, "archive", "pc", "mod"), { recursive: true });
  await fsp.mkdir(path.join(cyberpunkDir, "r6", "scripts"), { recursive: true });
  await fsp.mkdir(path.join(cyberpunkDir, "r6", "tweaks"), { recursive: true });
  await fsp.mkdir(path.join(cyberpunkDir, "bin", "x64", "plugins", "cyber_engine_tweaks"), { recursive: true });
  await fsp.mkdir(path.join(cyberpunkDir, "mods"), { recursive: true });
  await fsp.mkdir(path.join(bg3Dir, "Mods"), { recursive: true });
  await fsp.mkdir(path.join(bg3Dir, "PlayerProfiles", "Public"), { recursive: true });
  await fsp.writeFile(
    path.join(bg3Dir, "PlayerProfiles", "Public", "modsettings.lsx"),
    `<?xml version="1.0" encoding="UTF-8"?>
<save>
  <region id="ModuleSettings">
    <node id="root">
      <children>
        <node id="Mods">
          <children>
            <node id="ModuleShortDesc">
              <attribute id="Folder" type="LSString" value="ExistingMod" />
              <attribute id="MD5" type="LSString" value="" />
              <attribute id="Name" type="LSString" value="Existing Mod" />
              <attribute id="UUID" type="FixedString" value="existing-uuid" />
              <attribute id="Version64" type="int64" value="1" />
            </node>
          </children>
        </node>
      </children>
    </node>
  </region>
</save>
`,
    "utf8",
  );
  await fsp.mkdir(path.join(valheimDir, "BepInEx", "plugins"), { recursive: true });
  await fsp.mkdir(path.join(gmodDir, "garrysmod", "addons"), { recursive: true });
  await fsp.mkdir(path.join(gtaDir, "scripts"), { recursive: true });
  await fsp.mkdir(path.join(terrariaDir, "Mods"), { recursive: true });
  await fsp.mkdir(path.join(minecraftDir, "resourcepacks"), { recursive: true });
  await fsp.mkdir(path.join(viewerMinecraftDir, "resourcepacks"), { recursive: true });

  const fakeAgentScript = path.join(tempDir, "v12-fake-agent.mjs");
  await fsp.writeFile(
    fakeAgentScript,
    `import fs from "node:fs";
const prompt = process.argv[2] || "";
const contract = fs.existsSync("AGENTS.md") ? fs.readFileSync("AGENTS.md", "utf8") : "";
fs.mkdirSync("package", { recursive: true });
if (prompt.includes("WRITE_SHARED_A")) fs.writeFileSync("package/shared.txt", "A");
else if (prompt.includes("WRITE_SHARED_B")) fs.writeFileSync("package/shared.txt", "B");
else if (prompt.includes("WRITE_UNIQUE_1")) fs.writeFileSync("package/unique1.txt", "one");
else if (prompt.includes("WRITE_UNIQUE_2")) fs.writeFileSync("package/unique2.txt", "two");
else fs.writeFileSync("package/orchestration-output.txt", "prompt=" + prompt + "\\ncontract=" + contract.includes("MashForge Task Contract") + "\\n");
console.log("v12 fake agent done");
`,
    "utf8",
  );
  const slowAgentScript = path.join(tempDir, "v12-slow-agent.mjs");
  await fsp.writeFile(slowAgentScript, `setTimeout(() => {}, 30000);\n`, "utf8");

  server = await startServer({
    port: 0,
    host: "127.0.0.1",
    dataDir: path.join(tempDir, "data"),
    seedDir: path.join(repoRoot, "server", "__tests__", "fixtures", "seed"),
    scanRoots: { steam: [], epic: [], gog: [], riot: [], xbox: [] }, env: { ...process.env, EPIC_STATE_DIR: "", LOCALAPPDATA: "" },
    quiet: true,
  });
  baseUrl = server.url;

  profile = await createProfile("V12 Tester", "v12_tester");
  viewer = await createProfile("Catalog Viewer", "catalog_viewer");
  editor = await createProfile("Collab Editor", "collab_editor");
  reviewer = await createProfile("Collab Reviewer", "collab_reviewer");
  outsider = await createProfile("Collab Outsider", "collab_outsider");

  await setGamePath(profile.id, "skyrim-se", { installPath: skyrimDir, modsDir: path.join(skyrimDir, "Data") });
  await setGamePath(profile.id, "the-witcher-3", { installPath: witcherDir, modsDir: path.join(witcherDir, "Mods") });
  await setGamePath(profile.id, "cyberpunk-2077", { installPath: cyberpunkDir });
  await setGamePath(profile.id, "baldurs-gate-3", { installPath: bg3Dir, modsDir: path.join(bg3Dir, "Mods") });
  await setGamePath(profile.id, "valheim", { installPath: valheimDir, modsDir: path.join(valheimDir, "BepInEx", "plugins") });
  await setGamePath(profile.id, "garrys-mod", { installPath: gmodDir, modsDir: path.join(gmodDir, "garrysmod", "addons") });
  await setGamePath(profile.id, "gta-v", { installPath: gtaDir });
  await setGamePath(profile.id, "terraria", { installPath: terrariaDir, modsDir: path.join(terrariaDir, "Mods") });
  await setGamePath(profile.id, "minecraft-java", { installPath: minecraftDir });
  await setGamePath(viewer.id, "minecraft-java", { installPath: viewerMinecraftDir });

  const agent = await api("POST", "/api/agents", {
    profileId: profile.id,
    body: {
      kind: "custom",
      name: "V12 Fake Agent",
      executable: process.execPath,
      argsTemplate: [fakeAgentScript, "{prompt}"],
      instructionStyle: "agents-md",
      capabilities: { toolCalling: false },
    },
  });
  assert.equal(agent.status, 201, JSON.stringify(agent.data));
  fakeAgentId = agent.data.agent.id;
  const approved = await api("POST", `/api/agents/${fakeAgentId}/approve`, {
    profileId: profile.id,
    body: { fileAccess: true, shell: true },
  });
  assert.equal(approved.status, 200, JSON.stringify(approved.data));

  const slow = await api("POST", "/api/agents", {
    profileId: profile.id,
    body: {
      kind: "custom",
      name: "V12 Slow Agent",
      executable: process.execPath,
      argsTemplate: [slowAgentScript],
      instructionStyle: "agents-md",
      capabilities: { toolCalling: false },
    },
  });
  assert.equal(slow.status, 201, JSON.stringify(slow.data));
  slowAgentId = slow.data.agent.id;
  const slowApproved = await api("POST", `/api/agents/${slowAgentId}/approve`, {
    profileId: profile.id,
    body: { fileAccess: true, shell: true },
  });
  assert.equal(slowApproved.status, 200, JSON.stringify(slowApproved.data));
});

after(async () => {
  if (server) await server.close();
  if (tempDir) await fsp.rm(tempDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
});

test("adapter capability matrix exposes support levels and blocks unsupported games", async () => {
  const adapters = await api("GET", "/api/adapters");
  assert.equal(adapters.status, 200);
  const byId = new Map<string, any>(adapters.data.adapters.map((adapter: any) => [adapter.id, adapter]));
  for (const id of [
    "minecraft-resourcepack",
    "stardew-smapi",
    "bethesda-data",
    "witcher3-mods",
    "cyberpunk2077",
    "bg3-pak",
    "bepinex-plugins",
    "gmod-addon",
    "gta5-scripts",
    "terraria-tmodloader",
    "unsupported-content-restricted",
    "generic-overlay",
  ]) {
    assert.ok(byId.has(id), `adapter ${id} should be registered`);
    assert.ok(Array.isArray(byId.get(id).supportNotes), `adapter ${id} should expose support notes`);
  }
  assert.equal(byId.get("minecraft-resourcepack").supportLevel, "full");
  assert.equal(byId.get("stardew-smapi").supportLevel, "partial");
  assert.equal(byId.get("bethesda-data").supportLevel, "partial");
  assert.equal(byId.get("witcher3-mods").supportLevel, "partial");
  assert.equal(byId.get("cyberpunk2077").supportLevel, "partial");
  assert.equal(byId.get("bg3-pak").supportLevel, "partial");
  assert.equal(byId.get("bepinex-plugins").supportLevel, "partial");
  assert.equal(byId.get("gmod-addon").supportLevel, "partial");
  assert.equal(byId.get("gta5-scripts").supportLevel, "import-export");
  assert.equal(byId.get("terraria-tmodloader").supportLevel, "import-export");
  assert.equal(byId.get("unsupported-content-restricted").supportLevel, "unsupported");
  assert.equal(byId.get("unsupported-content-restricted").supported, false);

  const expectations: [string, string, boolean, boolean][] = [
    ["skyrim-se", "bethesda-data", true, true],
    ["the-witcher-3", "witcher3-mods", true, true],
    ["cyberpunk-2077", "cyberpunk2077", true, true],
    ["baldurs-gate-3", "bg3-pak", true, true],
    ["valheim", "bepinex-plugins", true, true],
    ["garrys-mod", "gmod-addon", true, true],
    ["gta-v", "gta5-scripts", false, true],
    ["terraria", "terraria-tmodloader", false, true],
    ["counter-strike-2", "unsupported-content-restricted", false, false],
  ];
  for (const [slug, adapterId, canCreate, canInstall] of expectations) {
    const compat = await api("GET", `/api/adapters/compatibility?gameSlug=${slug}`, { profileId: profile.id });
    assert.equal(compat.status, 200, JSON.stringify(compat.data));
    assert.equal(compat.data.compatibility.adapterId, adapterId, `${slug} adapter`);
    assert.equal(compat.data.compatibility.canCreate, canCreate, `${slug} canCreate`);
    assert.equal(compat.data.compatibility.canInstall, canInstall, `${slug} canInstall`);
  }

  const library = await api("GET", "/api/library/games?search=witcher", { profileId: profile.id });
  assert.equal(library.status, 200);
  const witcher = library.data.games.find((game: any) => game.slug === "the-witcher-3");
  assert.ok(witcher, "The Witcher 3 should be in the seeded library");
  assert.equal(witcher.adapterId, "witcher3-mods");
  assert.equal(witcher.supportLevel, "partial");
  assert.ok(witcher.supportNotes.length > 0);

  const unsupported = await api("GET", "/api/library/games?filter=unsupported", { profileId: profile.id });
  assert.equal(unsupported.status, 200);
  assert.ok(unsupported.data.games.some((game: any) => game.slug === "counter-strike-2"));

  const blocked = await api("POST", "/api/projects", {
    profileId: profile.id,
    body: { name: "CS2 Mod", gameSlug: "counter-strike-2" },
  });
  assert.equal(blocked.status, 400);
  assert.equal(blocked.data.error.code, "ADAPTER_UNSUPPORTED");

  const cs2Upload = await inspectUpload(zipBuffer({ "scripts/test.lua": "print('no')" }), "cs2.zip", { "x-game-slug": "counter-strike-2" });
  assert.equal(cs2Upload.status, 201);
  assert.equal(cs2Upload.data.inspection.supported, false);
  assert.equal(cs2Upload.data.inspection.detectedAdapterId, "unsupported-content-restricted");
  assert.ok(cs2Upload.data.inspection.errors.some((message: string) => message.includes("Counter-Strike")));
  await api("DELETE", `/api/uploads/${cs2Upload.data.inspection.id}`, { profileId: profile.id });
});

test("Bethesda adapter installs loose files and plugins, manages plugins.txt, detects conflicts, and resolves them", async () => {
  skyrimA = await createProject(profile.id, "Skyrim Alpha", "skyrim-se", "Alpha loose files");
  assert.equal(skyrimA.adapterId, "bethesda-data");
  assert.equal(skyrimA.manifest.loader, "loose-files");
  await putFile(profile.id, skyrimA.id, "package/Data/Shared/conflict.txt", "alpha");
  await putFile(profile.id, skyrimA.id, "package/Data/PluginA.esp", "plugin a");
  const validationA = await validateProject(profile.id, skyrimA.id);
  assert.equal(validationA.ok, true, JSON.stringify(validationA.errors));
  const buildA = await buildProject(profile.id, skyrimA.id);
  assert.equal(buildA.ok, true, buildA.log);
  const installedA = await installProject(profile.id, skyrimA.id);
  assert.equal(installedA.install.status, "installed");
  assert.equal(installedA.install.targetDir, path.join(skyrimDir, "Data"));
  assert.equal(await fsp.readFile(path.join(skyrimDir, "Data", "Shared", "conflict.txt"), "utf8"), "alpha");
  assert.equal(await fsp.readFile(path.join(skyrimDir, "Data", "PluginA.esp"), "utf8"), "plugin a");
  assert.match(await fsp.readFile(path.join(skyrimDir, "plugins.txt"), "utf8"), /\*PluginA\.esp/);

  skyrimB = await createProject(profile.id, "Skyrim Beta", "skyrim-se", "Beta loose files");
  await putFile(profile.id, skyrimB.id, "package/Data/Shared/conflict.txt", "beta");
  await putFile(profile.id, skyrimB.id, "package/Data/PluginB.esp", "plugin b");
  const validationB = await validateProject(profile.id, skyrimB.id);
  assert.equal(validationB.ok, true, JSON.stringify(validationB.errors));
  const buildB = await buildProject(profile.id, skyrimB.id);
  assert.equal(buildB.ok, true, buildB.log);
  await installProject(profile.id, skyrimB.id);
  assert.equal(await fsp.readFile(path.join(skyrimDir, "Data", "Shared", "conflict.txt"), "utf8"), "beta");
  let pluginsText = await fsp.readFile(path.join(skyrimDir, "plugins.txt"), "utf8");
  assert.match(pluginsText, /\*PluginA\.esp/);
  assert.match(pluginsText, /\*PluginB\.esp/);

  const state = await api("GET", "/api/mods/status?gameSlug=skyrim-se", { profileId: profile.id });
  assert.equal(state.status, 200, JSON.stringify(state.data));
  const conflict = state.data.conflicts.find((item: any) => item.path.endsWith(path.join("Shared", "conflict.txt")));
  assert.ok(conflict, "shared loose file should be detected as a conflict");
  assert.ok(conflict.mods.length >= 2);
  const entryA = state.data.entries.find((entry: any) => entry.projectId === skyrimA.id);
  const entryB = state.data.entries.find((entry: any) => entry.projectId === skyrimB.id);
  assert.equal(entryA.status, "conflict-detected");
  assert.equal(entryB.status, "conflict-detected");
  const loadOrder = state.data.loadOrder.find((item: any) => item.gameSlug === "skyrim-se");
  assert.equal(loadOrder.supportsLoadOrder, true);
  assert.ok(loadOrder.order.includes(skyrimA.id));
  assert.ok(loadOrder.order.includes(skyrimB.id));

  const reordered = await api("PUT", "/api/mods/load-order", {
    profileId: profile.id,
    body: { gameSlug: "skyrim-se", order: [skyrimB.id, skyrimA.id] },
  });
  assert.equal(reordered.status, 200, JSON.stringify(reordered.data));
  assert.deepEqual(reordered.data.order, [skyrimB.id, skyrimA.id]);
  pluginsText = await fsp.readFile(path.join(skyrimDir, "plugins.txt"), "utf8");
  assert.ok(pluginsText.indexOf("*PluginB.esp") < pluginsText.indexOf("*PluginA.esp"), "load order should reorder managed plugins");

  const resolved = await api("POST", "/api/mods/conflicts/resolve", {
    profileId: profile.id,
    body: { gameSlug: "skyrim-se", conflictId: conflict.id, action: "disable-loser" },
  });
  assert.equal(resolved.status, 200, JSON.stringify(resolved.data));
  assert.equal(resolved.data.state.conflicts.length, 0);
  const afterResolve = resolved.data.state.entries.find((entry: any) => entry.projectId === skyrimA.id);
  const loserAfterResolve = resolved.data.state.entries.find((entry: any) => entry.projectId === skyrimB.id);
  assert.equal(afterResolve.status, "installed");
  assert.equal(loserAfterResolve.status, "disabled");
  assert.equal(await fsp.readFile(path.join(skyrimDir, "Data", "Shared", "conflict.txt"), "utf8"), "alpha");

  const reenabled = await api("POST", `/api/projects/${skyrimB.id}/enable`, { profileId: profile.id });
  assert.equal(reenabled.status, 200, JSON.stringify(reenabled.data));
  assert.equal(await fsp.readFile(path.join(skyrimDir, "Data", "Shared", "conflict.txt"), "utf8"), "beta");
  const conflictAgain = await api("GET", "/api/mods/status?gameSlug=skyrim-se", { profileId: profile.id });
  const secondConflict = conflictAgain.data.conflicts.find((item: any) => item.path.endsWith(path.join("Shared", "conflict.txt")));
  assert.ok(secondConflict, "re-enabling the loser should bring the conflict back");
  const kept = await api("POST", "/api/mods/conflicts/resolve", {
    profileId: profile.id,
    body: { gameSlug: "skyrim-se", conflictId: secondConflict.id, action: "keep-winner" },
  });
  assert.equal(kept.status, 200, JSON.stringify(kept.data));
  assert.equal(await fsp.readFile(path.join(skyrimDir, "Data", "Shared", "conflict.txt"), "utf8"), "alpha");
  assert.equal(kept.data.state.entries.find((entry: any) => entry.projectId === skyrimB.id).status, "disabled");

  skyrimC = await createProject(profile.id, "Skyrim Dependent", "skyrim-se", "Dependency test");
  const manifestRes = await getFile(profile.id, skyrimC.id, "mashforge.mod.json");
  assert.equal(manifestRes.status, 200);
  const manifest = JSON.parse(manifestRes.data.content);
  manifest.dependencies = [{ id: "missing-lib", name: "Missing Lib", version: ">=1.0.0" }];
  await putFile(profile.id, skyrimC.id, "mashforge.mod.json", JSON.stringify(manifest, null, 2));
  let depState = await api("GET", "/api/mods/status?gameSlug=skyrim-se", { profileId: profile.id });
  let depEntry = depState.data.entries.find((entry: any) => entry.projectId === skyrimC.id);
  assert.equal(depEntry.status, "missing-dependency");
  assert.equal(depEntry.dependencies[0].status, "missing");

  manifest.dependencies = [{ id: skyrimA.id, name: skyrimA.name, version: ">=9.0.0" }];
  await putFile(profile.id, skyrimC.id, "mashforge.mod.json", JSON.stringify(manifest, null, 2));
  depState = await api("GET", "/api/mods/status?gameSlug=skyrim-se", { profileId: profile.id });
  depEntry = depState.data.entries.find((entry: any) => entry.projectId === skyrimC.id);
  assert.equal(depEntry.status, "version-incompatible");
  assert.equal(depEntry.dependencies[0].status, "version-mismatch");

  manifest.dependencies = [{ id: skyrimA.id, name: skyrimA.name, version: ">=0.1.0" }];
  await putFile(profile.id, skyrimC.id, "mashforge.mod.json", JSON.stringify(manifest, null, 2));
  depState = await api("GET", "/api/mods/status?gameSlug=skyrim-se", { profileId: profile.id });
  depEntry = depState.data.entries.find((entry: any) => entry.projectId === skyrimC.id);
  assert.equal(depEntry.status, "ready");
  assert.equal(depEntry.dependencies[0].status, "ok");
  assert.ok(depState.data.dependencyGraph.edges.some((edge: any) => edge.from === skyrimC.id && edge.to === skyrimA.id && edge.satisfied === true));

  const uninstallA = await api("POST", `/api/projects/${skyrimA.id}/uninstall`, { profileId: profile.id });
  assert.equal(uninstallA.status, 200, JSON.stringify(uninstallA.data));
  pluginsText = await fsp.readFile(path.join(skyrimDir, "plugins.txt"), "utf8");
  assert.ok(!pluginsText.includes("PluginA.esp"), "uninstalling A should remove only A's plugin");
  assert.ok(pluginsText.includes("PluginB.esp"), "uninstalling A should preserve B's plugin line");
  assert.ok(pluginsText.includes("Skyrim.esm"), "uninstalling A should preserve pre-existing plugins");
  const uninstallB = await api("POST", `/api/projects/${skyrimB.id}/uninstall`, { profileId: profile.id });
  assert.equal(uninstallB.status, 200, JSON.stringify(uninstallB.data));
  pluginsText = await fsp.readFile(path.join(skyrimDir, "plugins.txt"), "utf8");
  assert.ok(!pluginsText.includes("PluginB.esp"));
  assert.ok(pluginsText.includes("Skyrim.esm"));
  await assert.rejects(fsp.stat(path.join(skyrimDir, "Data", "PluginA.esp")));
  await assert.rejects(fsp.stat(path.join(skyrimDir, "Data", "PluginB.esp")));
  await assert.rejects(fsp.stat(path.join(skyrimDir, "Data", "Shared", "conflict.txt")));
  await assert.rejects(fsp.stat(path.join(skyrimDir, "Data", "Shared")), "empty mod folders should be pruned on uninstall");
  await assert.rejects(fsp.stat(path.join(skyrimDir, "Data", "SKSE")), "empty scaffold folders should be pruned on uninstall");
  await assert.rejects(fsp.stat(path.join(skyrimDir, "Data", "Interface")), "empty scaffold folders should be pruned on uninstall");
});

test("Witcher 3 adapter installs mod<slug> folders, manages mods.settings, and preserves other mods on uninstall", async () => {
  witcherA = await createProject(profile.id, "Witcher Alpha", "the-witcher-3", "Alpha folder mod");
  assert.equal(witcherA.adapterId, "witcher3-mods");
  assert.equal(witcherA.manifest.loader, "witcher3-folder-mod");
  const validationA = await validateProject(profile.id, witcherA.id);
  assert.equal(validationA.ok, true, JSON.stringify(validationA.errors));
  const buildA = await buildProject(profile.id, witcherA.id);
  assert.equal(buildA.ok, true, buildA.log);
  const installedA = await installProject(profile.id, witcherA.id);
  const folderA = path.basename(installedA.install.targetDir);
  assert.ok(folderA.startsWith("mod"), `Witcher folder should start with mod: ${folderA}`);
  assert.equal(installedA.install.targetDir, path.join(witcherDir, "Mods", folderA));
  assert.ok(await fsp.stat(path.join(installedA.install.targetDir, "content", "mashforge", witcherA.slug, "README.txt")));
  let settings = await fsp.readFile(path.join(witcherDir, "mods.settings"), "utf8");
  assert.match(settings, new RegExp(`\\[${folderA}\\]`));
  assert.match(settings, /Enabled=true/);
  assert.match(settings, /Priority=100/);

  witcherB = await createProject(profile.id, "Witcher Beta", "the-witcher-3", "Beta folder mod");
  const installedB = await installProject(profile.id, witcherB.id);
  const folderB = path.basename(installedB.install.targetDir);
  assert.ok(folderB.startsWith("mod"));
  settings = await fsp.readFile(path.join(witcherDir, "mods.settings"), "utf8");
  assert.ok(settings.includes(`[${folderA}]`) && settings.includes(`[${folderB}]`));

  const reordered = await api("PUT", "/api/mods/load-order", {
    profileId: profile.id,
    body: { gameSlug: "the-witcher-3", order: [witcherB.id, witcherA.id] },
  });
  assert.equal(reordered.status, 200, JSON.stringify(reordered.data));
  assert.equal(reordered.data.supportsLoadOrder, true);
  settings = await fsp.readFile(path.join(witcherDir, "mods.settings"), "utf8");
  const sectionB = settings.indexOf(`[${folderB}]`);
  const sectionA = settings.indexOf(`[${folderA}]`);
  assert.ok(sectionB >= 0 && sectionA > sectionB, "mods.settings should follow the requested order");
  assert.match(settings.slice(sectionB, sectionA), /Priority=1/);
  assert.match(settings.slice(sectionA), /Priority=2/);

  const disabled = await api("POST", `/api/projects/${witcherA.id}/disable`, { profileId: profile.id });
  assert.equal(disabled.status, 200, JSON.stringify(disabled.data));
  settings = await fsp.readFile(path.join(witcherDir, "mods.settings"), "utf8");
  assert.match(settings.slice(settings.indexOf(`[${folderA}]`)), /Enabled=false/);
  const enabled = await api("POST", `/api/projects/${witcherA.id}/enable`, { profileId: profile.id });
  assert.equal(enabled.status, 200, JSON.stringify(enabled.data));
  settings = await fsp.readFile(path.join(witcherDir, "mods.settings"), "utf8");
  assert.match(settings.slice(settings.indexOf(`[${folderA}]`)), /Enabled=true/);

  const uninstallA = await api("POST", `/api/projects/${witcherA.id}/uninstall`, { profileId: profile.id });
  assert.equal(uninstallA.status, 200, JSON.stringify(uninstallA.data));
  await assert.rejects(fsp.stat(path.join(witcherDir, "Mods", folderA)));
  settings = await fsp.readFile(path.join(witcherDir, "mods.settings"), "utf8");
  assert.ok(!settings.includes(`[${folderA}]`), "uninstalling A should remove only A's section");
  assert.ok(settings.includes(`[${folderB}]`), "uninstalling A should preserve B's section");

  const uninstallB = await api("POST", `/api/projects/${witcherB.id}/uninstall`, { profileId: profile.id });
  assert.equal(uninstallB.status, 200, JSON.stringify(uninstallB.data));
  await assert.rejects(fsp.stat(path.join(witcherDir, "Mods", folderB)));
  const emptyOrder = await api("GET", "/api/mods/load-order?gameSlug=the-witcher-3", { profileId: profile.id });
  assert.equal(emptyOrder.status, 200, JSON.stringify(emptyOrder.data));
  assert.equal(emptyOrder.data.supportsLoadOrder, true, "load order capability should come from the game adapter even with no projects");
});

test("Cyberpunk adapter installs root-relative files, detects loaders, resolves conflicts, and rejects load order", async () => {
  cyberpunkA = await createProject(profile.id, "Cyberpunk Alpha", "cyberpunk-2077", "Alpha root mod");
  assert.equal(cyberpunkA.adapterId, "cyberpunk2077");
  await putFile(profile.id, cyberpunkA.id, "package/archive/pc/mod/alpha.archive", "archive-a");
  await putFile(profile.id, cyberpunkA.id, "package/r6/scripts/alpha.reds", "reds-a");
  const validationA = await validateProject(profile.id, cyberpunkA.id);
  assert.equal(validationA.ok, true, JSON.stringify(validationA.errors));
  const buildA = await buildProject(profile.id, cyberpunkA.id);
  assert.equal(buildA.ok, true, buildA.log);
  const installedA = await installProject(profile.id, cyberpunkA.id);
  assert.equal(installedA.install.targetDir, cyberpunkDir);
  assert.equal(await fsp.readFile(path.join(cyberpunkDir, "archive", "pc", "mod", "alpha.archive"), "utf8"), "archive-a");
  assert.equal(await fsp.readFile(path.join(cyberpunkDir, "r6", "scripts", "alpha.reds"), "utf8"), "reds-a");
  const compat = await api("GET", "/api/adapters/compatibility?gameSlug=cyberpunk-2077", { profileId: profile.id });
  assert.equal(compat.status, 200);
  assert.ok(compat.data.compatibility.notes.some((note: string) => note.includes("Cyber Engine Tweaks")));
  assert.ok(compat.data.compatibility.notes.some((note: string) => note.includes("redscript")));
  assert.ok(compat.data.compatibility.notes.some((note: string) => note.includes("REDmod")));

  const disabled = await api("POST", `/api/projects/${cyberpunkA.id}/disable`, { profileId: profile.id });
  assert.equal(disabled.status, 200, JSON.stringify(disabled.data));
  await assert.rejects(fsp.stat(path.join(cyberpunkDir, "archive", "pc", "mod", "alpha.archive")));
  assert.ok(await fsp.stat(path.join(installedA.install.backupDir, "disabled", "archive", "pc", "mod", "alpha.archive")));
  const enabled = await api("POST", `/api/projects/${cyberpunkA.id}/enable`, { profileId: profile.id });
  assert.equal(enabled.status, 200, JSON.stringify(enabled.data));
  assert.equal(await fsp.readFile(path.join(cyberpunkDir, "archive", "pc", "mod", "alpha.archive"), "utf8"), "archive-a");

  cyberpunkB = await createProject(profile.id, "Cyberpunk Beta", "cyberpunk-2077", "Beta root mod");
  await putFile(profile.id, cyberpunkB.id, "package/archive/pc/mod/alpha.archive", "archive-b");
  await putFile(profile.id, cyberpunkB.id, "package/r6/scripts/beta.reds", "reds-b");
  const validationB = await validateProject(profile.id, cyberpunkB.id);
  assert.equal(validationB.ok, true, JSON.stringify(validationB.errors));
  await installProject(profile.id, cyberpunkB.id);
  assert.equal(await fsp.readFile(path.join(cyberpunkDir, "archive", "pc", "mod", "alpha.archive"), "utf8"), "archive-b");

  const state = await api("GET", "/api/mods/status?gameSlug=cyberpunk-2077", { profileId: profile.id });
  assert.equal(state.status, 200, JSON.stringify(state.data));
  const conflict = state.data.conflicts.find((item: any) => item.path.endsWith(path.join("archive", "pc", "mod", "alpha.archive")));
  assert.ok(conflict, "overlapping root-relative files should conflict");
  const resolved = await api("POST", "/api/mods/conflicts/resolve", {
    profileId: profile.id,
    body: { gameSlug: "cyberpunk-2077", conflictId: conflict.id, action: "disable-loser" },
  });
  assert.equal(resolved.status, 200, JSON.stringify(resolved.data));
  assert.equal(await fsp.readFile(path.join(cyberpunkDir, "archive", "pc", "mod", "alpha.archive"), "utf8"), "archive-b");
  assert.equal(resolved.data.state.entries.find((entry: any) => entry.projectId === cyberpunkA.id).status, "disabled");

  const loadOrder = await api("PUT", "/api/mods/load-order", {
    profileId: profile.id,
    body: { gameSlug: "cyberpunk-2077", order: [cyberpunkA.id, cyberpunkB.id] },
  });
  assert.equal(loadOrder.status, 400);
  assert.equal(loadOrder.data.error.code, "LOAD_ORDER_UNSUPPORTED");

  const uninstallB = await api("POST", `/api/projects/${cyberpunkB.id}/uninstall`, { profileId: profile.id });
  assert.equal(uninstallB.status, 200, JSON.stringify(uninstallB.data));
  await assert.rejects(fsp.stat(path.join(cyberpunkDir, "archive", "pc", "mod", "alpha.archive")), "disabled loser files should not be resurrected");
  const uninstallA = await api("POST", `/api/projects/${cyberpunkA.id}/uninstall`, { profileId: profile.id });
  assert.equal(uninstallA.status, 200, JSON.stringify(uninstallA.data));
});

test("Baldur's Gate 3 adapter installs .pak files, updates modsettings.lsx, and preserves unrelated modules", async () => {
  const upload = await inspectUpload(
    zipBuffer({
      "info.json": JSON.stringify({ Mods: [{ UUID: "uuid-alpha", Folder: "BG3Alpha", Name: "BG3 Alpha", Version64: "123" }] }),
      "BG3Alpha.pak": "pak-alpha",
    }),
    "BG3Alpha.zip",
    { "x-game-slug": "baldurs-gate-3" },
  );
  assert.equal(upload.status, 201, JSON.stringify(upload.data));
  assert.equal(upload.data.inspection.detectedAdapterId, "bg3-pak");
  assert.equal(upload.data.inspection.suggestedGameSlug, "baldurs-gate-3");
  assert.equal(upload.data.inspection.suggestedInstallRoot, "Mods");
  const committed = await api("POST", `/api/uploads/${upload.data.inspection.id}/commit`, {
    profileId: profile.id,
    body: { gameSlug: "baldurs-gate-3", adapterId: "bg3-pak", name: "BG3 Alpha", mode: "new-project" },
  });
  assert.equal(committed.status, 201, JSON.stringify(committed.data));
  bg3Project = committed.data.project;
  assert.equal(bg3Project.adapterId, "bg3-pak");
  assert.ok(bg3Project.files.some((file: any) => file.path === "package/BG3Alpha.pak"));
  const validation = await validateProject(profile.id, bg3Project.id);
  assert.equal(validation.ok, true, JSON.stringify(validation.errors));
  const installed = await installProject(profile.id, bg3Project.id);
  assert.equal(installed.install.targetDir, path.join(bg3Dir, "Mods"));
  assert.equal(await fsp.readFile(path.join(bg3Dir, "Mods", "BG3Alpha.pak"), "utf8"), "pak-alpha");
  assert.ok(Array.isArray(installed.install.metadata.modules));
  assert.equal(installed.install.metadata.modules[0].uuid, "uuid-alpha");
  let settings = await fsp.readFile(path.join(bg3Dir, "PlayerProfiles", "Public", "modsettings.lsx"), "utf8");
  assert.match(settings, /uuid-alpha/);
  assert.match(settings, /existing-uuid/);

  const disabled = await api("POST", `/api/projects/${bg3Project.id}/disable`, { profileId: profile.id });
  assert.equal(disabled.status, 200, JSON.stringify(disabled.data));
  settings = await fsp.readFile(path.join(bg3Dir, "PlayerProfiles", "Public", "modsettings.lsx"), "utf8");
  assert.ok(!settings.includes("uuid-alpha"));
  assert.ok(settings.includes("existing-uuid"));
  assert.ok(await fsp.stat(path.join(bg3Dir, "Mods", "BG3Alpha.pak")));
  const enabled = await api("POST", `/api/projects/${bg3Project.id}/enable`, { profileId: profile.id });
  assert.equal(enabled.status, 200, JSON.stringify(enabled.data));
  settings = await fsp.readFile(path.join(bg3Dir, "PlayerProfiles", "Public", "modsettings.lsx"), "utf8");
  assert.match(settings, /uuid-alpha/);

  const upload2 = await inspectUpload(
    zipBuffer({
      "info.json": JSON.stringify({ Mods: [{ UUID: "uuid-beta", Folder: "BG3Beta", Name: "BG3 Beta", Version64: "456" }] }),
      "BG3Beta.pak": "pak-beta",
    }),
    "BG3Beta.zip",
    { "x-game-slug": "baldurs-gate-3" },
  );
  assert.equal(upload2.status, 201, JSON.stringify(upload2.data));
  const committed2 = await api("POST", `/api/uploads/${upload2.data.inspection.id}/commit`, {
    profileId: profile.id,
    body: { gameSlug: "baldurs-gate-3", adapterId: "bg3-pak", name: "BG3 Beta", mode: "new-project" },
  });
  assert.equal(committed2.status, 201, JSON.stringify(committed2.data));
  bg3Project2 = committed2.data.project;
  await installProject(profile.id, bg3Project2.id);
  settings = await fsp.readFile(path.join(bg3Dir, "PlayerProfiles", "Public", "modsettings.lsx"), "utf8");
  assert.match(settings, /uuid-alpha/);
  assert.match(settings, /uuid-beta/);
  assert.match(settings, /existing-uuid/);

  const reordered = await api("PUT", "/api/mods/load-order", {
    profileId: profile.id,
    body: { gameSlug: "baldurs-gate-3", order: [bg3Project2.id, bg3Project.id] },
  });
  assert.equal(reordered.status, 200, JSON.stringify(reordered.data));
  settings = await fsp.readFile(path.join(bg3Dir, "PlayerProfiles", "Public", "modsettings.lsx"), "utf8");
  assert.ok(settings.indexOf("uuid-beta") < settings.indexOf("uuid-alpha"), "modsettings.lsx should follow load order");

  const uninstallA = await api("POST", `/api/projects/${bg3Project.id}/uninstall`, { profileId: profile.id });
  assert.equal(uninstallA.status, 200, JSON.stringify(uninstallA.data));
  await assert.rejects(fsp.stat(path.join(bg3Dir, "Mods", "BG3Alpha.pak")));
  settings = await fsp.readFile(path.join(bg3Dir, "PlayerProfiles", "Public", "modsettings.lsx"), "utf8");
  assert.ok(!settings.includes("uuid-alpha"));
  assert.match(settings, /uuid-beta/);
  assert.match(settings, /existing-uuid/);

  const uninstallB = await api("POST", `/api/projects/${bg3Project2.id}/uninstall`, { profileId: profile.id });
  assert.equal(uninstallB.status, 200, JSON.stringify(uninstallB.data));
  await assert.rejects(fsp.stat(path.join(bg3Dir, "Mods", "BG3Beta.pak")));
  settings = await fsp.readFile(path.join(bg3Dir, "PlayerProfiles", "Public", "modsettings.lsx"), "utf8");
  assert.ok(!settings.includes("uuid-beta"));
  assert.match(settings, /existing-uuid/);
});

test("Garry's Mod, BepInEx, GTA V, and Terraria adapters install, disable, enable, and uninstall real files", async () => {
  gmodProject = await createProject(profile.id, "GMod Test Addon", "garrys-mod", "Lua addon");
  assert.equal(gmodProject.adapterId, "gmod-addon");
  const gmodLua = await getFile(profile.id, gmodProject.id, "package/lua/autorun/gmod_test_addon_init.lua");
  assert.equal(gmodLua.status, 200);
  assert.match(gmodLua.data.content, /if SERVER then/);
  assert.match(gmodLua.data.content, /CreateConVar/);
  const gmodValidation = await validateProject(profile.id, gmodProject.id);
  assert.equal(gmodValidation.ok, true, JSON.stringify(gmodValidation.errors));
  const gmodBuild = await buildProject(profile.id, gmodProject.id);
  assert.equal(gmodBuild.ok, true, gmodBuild.log);
  const gmodInstalled = await installProject(profile.id, gmodProject.id);
  assert.equal(gmodInstalled.install.targetDir, path.join(gmodDir, "garrysmod", "addons", gmodProject.slug));
  assert.ok(await fsp.stat(path.join(gmodInstalled.install.targetDir, "addon.json")));
  const gmodDisabled = await api("POST", `/api/projects/${gmodProject.id}/disable`, { profileId: profile.id });
  assert.equal(gmodDisabled.status, 200, JSON.stringify(gmodDisabled.data));
  await assert.rejects(fsp.stat(gmodInstalled.install.targetDir));
  assert.ok(await fsp.stat(path.join(gmodDir, "garrysmod", "addons-disabled", gmodProject.slug, "addon.json")));
  const gmodEnabled = await api("POST", `/api/projects/${gmodProject.id}/enable`, { profileId: profile.id });
  assert.equal(gmodEnabled.status, 200, JSON.stringify(gmodEnabled.data));
  assert.ok(await fsp.stat(path.join(gmodInstalled.install.targetDir, "addon.json")));
  const gmodUninstall = await api("POST", `/api/projects/${gmodProject.id}/uninstall`, { profileId: profile.id });
  assert.equal(gmodUninstall.status, 200, JSON.stringify(gmodUninstall.data));
  await assert.rejects(fsp.stat(gmodInstalled.install.targetDir));

  const bepUpload = await inspectUpload(
    zipBuffer({
      "manifest.json": JSON.stringify({ name: "BepInEx Test", version_number: "1.2.3", description: "test plugin", dependencies: [] }),
      "plugins/TestPlugin.dll": "fake dll",
    }),
    "BepInExTest.zip",
    { "x-game-slug": "valheim" },
  );
  assert.equal(bepUpload.status, 201, JSON.stringify(bepUpload.data));
  assert.equal(bepUpload.data.inspection.detectedAdapterId, "bepinex-plugins");
  assert.equal(bepUpload.data.inspection.suggestedInstallRoot, "BepInEx/plugins");
  const bepCommit = await api("POST", `/api/uploads/${bepUpload.data.inspection.id}/commit`, {
    profileId: profile.id,
    body: { gameSlug: "valheim", adapterId: "bepinex-plugins", name: "BepInEx Test", mode: "new-project" },
  });
  assert.equal(bepCommit.status, 201, JSON.stringify(bepCommit.data));
  bepinexProject = bepCommit.data.project;
  assert.equal(bepinexProject.adapterId, "bepinex-plugins");
  const bepValidation = await validateProject(profile.id, bepinexProject.id);
  assert.equal(bepValidation.ok, true, JSON.stringify(bepValidation.errors));
  const bepInstalled = await installProject(profile.id, bepinexProject.id);
  assert.equal(bepInstalled.install.targetDir, path.join(valheimDir, "BepInEx", "plugins", bepinexProject.slug));
  assert.ok(await fsp.stat(path.join(bepInstalled.install.targetDir, "TestPlugin.dll")));
  assert.ok(await fsp.stat(path.join(bepInstalled.install.targetDir, "manifest.json")));
  const bepDisabled = await api("POST", `/api/projects/${bepinexProject.id}/disable`, { profileId: profile.id });
  assert.equal(bepDisabled.status, 200, JSON.stringify(bepDisabled.data));
  await assert.rejects(fsp.stat(bepInstalled.install.targetDir));
  assert.ok(await fsp.stat(path.join(valheimDir, "BepInEx", "plugins-disabled", bepinexProject.slug, "TestPlugin.dll")));
  const bepEnabled = await api("POST", `/api/projects/${bepinexProject.id}/enable`, { profileId: profile.id });
  assert.equal(bepEnabled.status, 200, JSON.stringify(bepEnabled.data));
  assert.ok(await fsp.stat(path.join(bepInstalled.install.targetDir, "TestPlugin.dll")));
  const bepUninstall = await api("POST", `/api/projects/${bepinexProject.id}/uninstall`, { profileId: profile.id });
  assert.equal(bepUninstall.status, 200, JSON.stringify(bepUninstall.data));
  await assert.rejects(fsp.stat(bepInstalled.install.targetDir));

  const gtaUpload = await inspectUpload(
    zipBuffer({ "scripts/TestScript.dll": "fake script dll", "Test.asi": "fake asi" }),
    "GtaTestScript.zip",
    { "x-game-slug": "gta-v" },
  );
  assert.equal(gtaUpload.status, 201, JSON.stringify(gtaUpload.data));
  assert.equal(gtaUpload.data.inspection.detectedAdapterId, "gta5-scripts");
  assert.equal(gtaUpload.data.inspection.suggestedInstallRoot, ".");
  const gtaCommit = await api("POST", `/api/uploads/${gtaUpload.data.inspection.id}/commit`, {
    profileId: profile.id,
    body: { gameSlug: "gta-v", adapterId: "gta5-scripts", name: "GTA Test Script", mode: "new-project" },
  });
  assert.equal(gtaCommit.status, 201, JSON.stringify(gtaCommit.data));
  gtaProject = gtaCommit.data.project;
  assert.equal(gtaProject.adapterId, "gta5-scripts");
  const gtaValidation = await validateProject(profile.id, gtaProject.id);
  assert.equal(gtaValidation.ok, true, JSON.stringify(gtaValidation.errors));
  assert.ok(gtaValidation.warnings.some((warning: string) => warning.includes("GTA Online")));
  const gtaInstalled = await installProject(profile.id, gtaProject.id);
  assert.equal(gtaInstalled.install.targetDir, gtaDir);
  assert.equal(await fsp.readFile(path.join(gtaDir, "Test.asi"), "utf8"), "fake asi");
  assert.equal(await fsp.readFile(path.join(gtaDir, "scripts", "TestScript.dll"), "utf8"), "fake script dll");
  const gtaDisabled = await api("POST", `/api/projects/${gtaProject.id}/disable`, { profileId: profile.id });
  assert.equal(gtaDisabled.status, 200, JSON.stringify(gtaDisabled.data));
  await assert.rejects(fsp.stat(path.join(gtaDir, "Test.asi")));
  const gtaEnabled = await api("POST", `/api/projects/${gtaProject.id}/enable`, { profileId: profile.id });
  assert.equal(gtaEnabled.status, 200, JSON.stringify(gtaEnabled.data));
  assert.equal(await fsp.readFile(path.join(gtaDir, "Test.asi"), "utf8"), "fake asi");
  const gtaUninstall = await api("POST", `/api/projects/${gtaProject.id}/uninstall`, { profileId: profile.id });
  assert.equal(gtaUninstall.status, 200, JSON.stringify(gtaUninstall.data));
  await assert.rejects(fsp.stat(path.join(gtaDir, "Test.asi")));

  const tmodUpload = await inspectUpload(Buffer.from("tmod-data", "utf8"), "TestMod.tmod");
  assert.equal(tmodUpload.status, 201, JSON.stringify(tmodUpload.data));
  assert.equal(tmodUpload.data.inspection.detectedAdapterId, "terraria-tmodloader");
  assert.equal(tmodUpload.data.inspection.suggestedGameSlug, "terraria");
  assert.equal(tmodUpload.data.inspection.suggestedInstallRoot, "Mods");
  const tmodCommit = await api("POST", `/api/uploads/${tmodUpload.data.inspection.id}/commit`, {
    profileId: profile.id,
    body: { gameSlug: "terraria", adapterId: "terraria-tmodloader", name: "Terraria Test Mod", mode: "new-project" },
  });
  assert.equal(tmodCommit.status, 201, JSON.stringify(tmodCommit.data));
  terrariaProject = tmodCommit.data.project;
  assert.equal(terrariaProject.adapterId, "terraria-tmodloader");
  const tmodValidation = await validateProject(profile.id, terrariaProject.id);
  assert.equal(tmodValidation.ok, true, JSON.stringify(tmodValidation.errors));
  const tmodInstalled = await installProject(profile.id, terrariaProject.id);
  assert.equal(tmodInstalled.install.targetDir, path.join(terrariaDir, "Mods"));
  assert.equal(await fsp.readFile(path.join(terrariaDir, "Mods", "TestMod.tmod"), "utf8"), "tmod-data");
  const tmodDisabled = await api("POST", `/api/projects/${terrariaProject.id}/disable`, { profileId: profile.id });
  assert.equal(tmodDisabled.status, 200, JSON.stringify(tmodDisabled.data));
  await assert.rejects(fsp.stat(path.join(terrariaDir, "Mods", "TestMod.tmod")));
  assert.equal(await fsp.readFile(path.join(terrariaDir, "Mods-disabled", "TestMod.tmod"), "utf8"), "tmod-data");
  const tmodEnabled = await api("POST", `/api/projects/${terrariaProject.id}/enable`, { profileId: profile.id });
  assert.equal(tmodEnabled.status, 200, JSON.stringify(tmodEnabled.data));
  assert.equal(await fsp.readFile(path.join(terrariaDir, "Mods", "TestMod.tmod"), "utf8"), "tmod-data");
  const tmodUninstall = await api("POST", `/api/projects/${terrariaProject.id}/uninstall`, { profileId: profile.id });
  assert.equal(tmodUninstall.status, 200, JSON.stringify(tmodUninstall.data));
  await assert.rejects(fsp.stat(path.join(terrariaDir, "Mods", "TestMod.tmod")));
  await assert.rejects(fsp.stat(path.join(terrariaDir, "Mods-disabled", "TestMod.tmod")));
});

test("upload inspection detects new adapter formats and keeps executable warnings", async () => {
  const gmod = await inspectUpload(
    zipBuffer({ "addon.json": JSON.stringify({ title: "Uploaded GMod Addon", type: "ServerContent" }), "lua/autorun/uploaded.lua": "print('hi')" }),
    "UploadedGMod.zip",
  );
  assert.equal(gmod.status, 201, JSON.stringify(gmod.data));
  assert.equal(gmod.data.inspection.detectedAdapterId, "gmod-addon");
  assert.equal(gmod.data.inspection.suggestedGameSlug, "garrys-mod");
  assert.equal(gmod.data.inspection.suggestedInstallRoot, "garrysmod/addons");
  assert.ok(gmod.data.inspection.warnings.some((warning: string) => warning.includes("never executed")));
  await api("DELETE", `/api/uploads/${gmod.data.inspection.id}`, { profileId: profile.id });

  const bethesda = await inspectUpload(
    zipBuffer({ "Data/Test.esp": "plugin", "Data/Interface/Translations/test.txt": "translation" }),
    "Bethesda.zip",
    { "x-game-slug": "skyrim-se" },
  );
  assert.equal(bethesda.status, 201, JSON.stringify(bethesda.data));
  assert.equal(bethesda.data.inspection.detectedAdapterId, "bethesda-data");
  assert.equal(bethesda.data.inspection.suggestedInstallRoot, "Data");
  await api("DELETE", `/api/uploads/${bethesda.data.inspection.id}`, { profileId: profile.id });

  const witcher = await inspectUpload(
    zipBuffer({ "content/scripts/test.ws": "script", "bin/config/test.txt": "config" }),
    "Witcher.zip",
    { "x-game-slug": "the-witcher-3" },
  );
  assert.equal(witcher.status, 201, JSON.stringify(witcher.data));
  assert.equal(witcher.data.inspection.detectedAdapterId, "witcher3-mods");
  assert.equal(witcher.data.inspection.suggestedInstallRoot, "Mods");
  await api("DELETE", `/api/uploads/${witcher.data.inspection.id}`, { profileId: profile.id });

  const cyberpunk = await inspectUpload(
    zipBuffer({ "archive/pc/mod/test.archive": "archive", "r6/scripts/test.reds": "script" }),
    "Cyberpunk.zip",
    { "x-game-slug": "cyberpunk-2077" },
  );
  assert.equal(cyberpunk.status, 201, JSON.stringify(cyberpunk.data));
  assert.equal(cyberpunk.data.inspection.detectedAdapterId, "cyberpunk2077");
  assert.equal(cyberpunk.data.inspection.suggestedInstallRoot, ".");
  await api("DELETE", `/api/uploads/${cyberpunk.data.inspection.id}`, { profileId: profile.id });
});

test("multi-agent orchestration isolates tasks, reviews diffs, merges, detects conflicts, rolls back, and cancels", async () => {
  orchestrationProject = await createProject(profile.id, "Orchestration Pack", "minecraft-java", "Multi-agent test project");
  const builtin = await api("POST", `/api/projects/${orchestrationProject.id}/orchestrations`, {
    profileId: profile.id,
    body: { prompt: "Built-in should be rejected", tasks: [{ title: "Builtin", prompt: "do work", agentId: "builtin" }] },
  });
  assert.equal(builtin.status, 400);
  assert.equal(builtin.data.error.code, "ORCHESTRATION_EXTERNAL_ONLY");

  const created = await api("POST", `/api/projects/${orchestrationProject.id}/orchestrations`, {
    profileId: profile.id,
    body: {
      title: "Multi-agent test",
      prompt: "Run four isolated tasks",
      tasks: [
        { title: "Unique One", prompt: "WRITE_UNIQUE_1", agentId: fakeAgentId },
        { title: "Unique Two", prompt: "WRITE_UNIQUE_2", agentId: fakeAgentId },
        { title: "Shared A", prompt: "WRITE_SHARED_A", agentId: fakeAgentId },
        { title: "Shared B", prompt: "WRITE_SHARED_B", agentId: fakeAgentId },
      ],
    },
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const orchId = created.data.orchestration.id as string;
  assert.equal(created.data.orchestration.tasks.length, 4);
  let detail = await waitForOrchestration(profile.id, orchId, (orch) => orch.tasks.every((task) => task.status !== "queued" && task.status !== "running"));
  assert.equal(detail.status, "review", JSON.stringify(detail.tasks.map((task) => ({ status: task.status, error: task.error }))));
  const [task1, task2, task3, task4] = detail.tasks;
  assert.equal(task1.status, "completed");
  assert.equal(task2.status, "completed");
  assert.equal(task3.status, "completed");
  assert.equal(task4.status, "completed");
  assert.ok(task1.filesChanged.includes("package/unique1.txt"));
  assert.ok(task2.filesChanged.includes("package/unique2.txt"));
  assert.ok(task3.filesChanged.includes("package/shared.txt"));
  assert.ok(task4.filesChanged.includes("package/shared.txt"));
  assert.notEqual(task1.workDir, task1.baseDir);
  assert.notEqual(task1.workDir, orchestrationProject.dir);
  assert.equal(detail.diffs[task1.id].find((diff) => diff.path === "package/unique1.txt")?.current, "one");
  assert.equal(detail.diffs[task3.id].find((diff) => diff.path === "package/shared.txt")?.current, "A");
  assert.equal(detail.diffs[task4.id].find((diff) => diff.path === "package/shared.txt")?.current, "B");
  const beforeMerge = await api("GET", `/api/projects/${orchestrationProject.id}`, { profileId: profile.id });
  assert.ok(!beforeMerge.data.project.files.some((file: any) => file.path === "package/unique1.txt"), "primary project must stay unchanged before merge");
  assert.ok(await fsp.stat(path.join(orchestrationProject.dir, ".mashforge", "orchestrations", orchId, task1.id, "contract.md")));

  const runRes = await api("GET", `/api/ai/runs/${task1.runId}`, { profileId: profile.id });
  assert.equal(runRes.status, 200, JSON.stringify(runRes.data));
  assert.equal(runRes.data.run.orchestrationId, orchId);
  assert.equal(runRes.data.run.taskId, task1.id);
  assert.equal(runRes.data.run.isolated, true);
  const blockedReview = await api("POST", `/api/ai/runs/${task1.runId}/review`, { profileId: profile.id, body: { action: "accept" } });
  assert.equal(blockedReview.status, 400);
  assert.equal(blockedReview.data.error.code, "ORCHESTRATED_RUN");

  for (const task of [task1, task2, task3]) {
    const accepted = await api("POST", `/api/orchestrations/${orchId}/tasks/${task.id}/review`, {
      profileId: profile.id,
      body: { action: "accept" },
    });
    assert.equal(accepted.status, 200, JSON.stringify(accepted.data));
  }
  const rejected = await api("POST", `/api/orchestrations/${orchId}/tasks/${task4.id}/review`, {
    profileId: profile.id,
    body: { action: "reject" },
  });
  assert.equal(rejected.status, 200, JSON.stringify(rejected.data));
  assert.equal(rejected.data.orchestration.tasks.find((task: any) => task.id === task4.id).status, "rejected");

  const merged = await api("POST", `/api/orchestrations/${orchId}/merge`, {
    profileId: profile.id,
    body: { taskIds: [task1.id, task2.id, task3.id] },
  });
  assert.equal(merged.status, 200, JSON.stringify(merged.data));
  assert.equal(merged.data.orchestration.status, "completed");
  assert.ok(merged.data.orchestration.revisionId);
  const afterMerge = await api("GET", `/api/projects/${orchestrationProject.id}`, { profileId: profile.id });
  assert.ok(afterMerge.data.project.files.some((file: any) => file.path === "package/unique1.txt"));
  assert.ok(afterMerge.data.project.files.some((file: any) => file.path === "package/unique2.txt"));
  assert.equal(await fsp.readFile(path.join(orchestrationProject.dir, "package", "shared.txt"), "utf8"), "A");
  assert.ok(afterMerge.data.project.revisions.some((revision: any) => revision.id === merged.data.orchestration.revisionId));

  const rolledBack = await api("POST", `/api/orchestrations/${orchId}/rollback`, { profileId: profile.id });
  assert.equal(rolledBack.status, 200, JSON.stringify(rolledBack.data));
  assert.equal(rolledBack.data.orchestration.status, "review");
  const afterRollback = await api("GET", `/api/projects/${orchestrationProject.id}`, { profileId: profile.id });
  assert.ok(!afterRollback.data.project.files.some((file: any) => file.path === "package/unique1.txt"));
  assert.ok(!afterRollback.data.project.files.some((file: any) => file.path === "package/unique2.txt"));
  await assert.rejects(fsp.stat(path.join(orchestrationProject.dir, "package", "shared.txt")));

  const retried = await api("POST", `/api/orchestrations/${orchId}/tasks/${task4.id}/retry`, { profileId: profile.id });
  assert.equal(retried.status, 200, JSON.stringify(retried.data));
  detail = await waitForOrchestration(profile.id, orchId, (orch) => {
    const task = orch.tasks.find((item) => item.id === task4.id);
    return Boolean(task && task.status === "completed");
  });
  const retriedTask4 = detail.tasks.find((task) => task.id === task4.id)!;
  for (const task of [detail.tasks.find((item) => item.id === task3.id)!, retriedTask4]) {
    const accepted = await api("POST", `/api/orchestrations/${orchId}/tasks/${task.id}/review`, {
      profileId: profile.id,
      body: { action: "accept" },
    });
    assert.equal(accepted.status, 200, JSON.stringify(accepted.data));
  }
  const conflictMerge = await api("POST", `/api/orchestrations/${orchId}/merge`, {
    profileId: profile.id,
    body: { taskIds: [task3.id, task4.id], strategy: "fail-on-conflict" },
  });
  assert.equal(conflictMerge.status, 409, JSON.stringify(conflictMerge.data));
  assert.equal(conflictMerge.data.error.code, "MERGE_CONFLICT");
  const lastWins = await api("POST", `/api/orchestrations/${orchId}/merge`, {
    profileId: profile.id,
    body: { taskIds: [task3.id, task4.id], strategy: "last-wins" },
  });
  assert.equal(lastWins.status, 200, JSON.stringify(lastWins.data));
  assert.equal(await fsp.readFile(path.join(orchestrationProject.dir, "package", "shared.txt"), "utf8"), "B");
  const finalRollback = await api("POST", `/api/orchestrations/${orchId}/rollback`, { profileId: profile.id });
  assert.equal(finalRollback.status, 200, JSON.stringify(finalRollback.data));

  const slow = await api("POST", `/api/projects/${orchestrationProject.id}/orchestrations`, {
    profileId: profile.id,
    body: { title: "Slow orchestration", prompt: "Slow task", tasks: [{ title: "Slow", prompt: "sleep", agentId: slowAgentId }] },
  });
  assert.equal(slow.status, 201, JSON.stringify(slow.data));
  const slowId = slow.data.orchestration.id as string;
  const running = await waitForOrchestration(profile.id, slowId, (orch) => Boolean(orch.tasks[0]?.runId && orch.tasks[0].status === "running"));
  const slowRunId = running.tasks[0].runId!;
  const cancelled = await api("POST", `/api/orchestrations/${slowId}/cancel`, { profileId: profile.id });
  assert.equal(cancelled.status, 200, JSON.stringify(cancelled.data));
  assert.equal(cancelled.data.orchestration.status, "cancelled");
  assert.equal(cancelled.data.orchestration.tasks[0].status, "cancelled");
  const slowRun = await waitForRun(profile.id, slowRunId, 10_000);
  assert.equal(slowRun.status, "cancelled");
});

test("online mod catalog publishes, searches, downloads with hash verification, favorites, installs, and unpublishes", async () => {
  catalogProject = await createProject(profile.id, "Catalog Pack", "minecraft-java", "Catalog test resource pack");
  await putFile(profile.id, catalogProject.id, "package/tools/helper.exe", "not a real executable");
  const validation = await validateProject(profile.id, catalogProject.id);
  assert.equal(validation.ok, true, JSON.stringify(validation.errors));
  const build = await buildProject(profile.id, catalogProject.id);
  assert.equal(build.ok, true, build.log);

  const published = await api("POST", "/api/mod-catalog/publish", {
    profileId: profile.id,
    body: {
      projectId: catalogProject.id,
      name: "Catalog Pack",
      description: "A catalog test resource pack",
      changelog: "Initial release",
      modVersion: "1.0.0",
      tags: ["test", "catalog"],
      categories: ["resourcepacks"],
      visibility: "public",
    },
  });
  assert.equal(published.status, 201, JSON.stringify(published.data));
  const listing = published.data.listing;
  assert.equal(listing.status, "published");
  assert.equal(listing.visibility, "public");
  assert.equal(listing.downloads, 0);
  assert.equal(listing.favorites, 0);
  assert.equal(listing.sha256.length, 64);
  assert.equal(listing.manifest.executableCount, 1);
  assert.equal(listing.versionHistory.length, 1);
  assert.equal(listing.loader, "minecraft-resourcepack");
  const projectAfterPublish = await api("GET", `/api/projects/${catalogProject.id}`, { profileId: profile.id });
  assert.equal(projectAfterPublish.data.project.catalogListingId, listing.id);

  const search = await api("GET", "/api/mod-catalog?search=Catalog&game=minecraft-java", { profileId: viewer.id });
  assert.equal(search.status, 200, JSON.stringify(search.data));
  assert.ok(search.data.listings.some((item: any) => item.slug === listing.slug));
  assert.ok(search.data.filters.games.some((item: any) => item.slug === "minecraft-java"));
  const publicGet = await api("GET", `/api/mod-catalog/${listing.slug}`, { profileId: viewer.id });
  assert.equal(publicGet.status, 200, JSON.stringify(publicGet.data));
  const anonymousGet = await api("GET", `/api/mod-catalog/${listing.slug}`);
  assert.equal(anonymousGet.status, 200, JSON.stringify(anonymousGet.data));

  const privatePublish = await api("POST", "/api/mod-catalog/publish", {
    profileId: profile.id,
    body: { projectId: catalogProject.id, modVersion: "1.0.1", changelog: "Private test", visibility: "private" },
  });
  assert.equal(privatePublish.status, 201, JSON.stringify(privatePublish.data));
  assert.equal(privatePublish.data.listing.visibility, "private");
  const hiddenList = await api("GET", "/api/mod-catalog?search=Catalog", { profileId: viewer.id });
  assert.ok(!hiddenList.data.listings.some((item: any) => item.slug === listing.slug));
  const ownerList = await api("GET", "/api/mod-catalog?search=Catalog", { profileId: profile.id });
  assert.ok(ownerList.data.listings.some((item: any) => item.slug === listing.slug));
  const hiddenGet = await api("GET", `/api/mod-catalog/${listing.slug}`, { profileId: viewer.id });
  assert.equal(hiddenGet.status, 404);

  const republished = await api("POST", "/api/mod-catalog/publish", {
    profileId: profile.id,
    body: { projectId: catalogProject.id, modVersion: "1.0.2", changelog: "Public again", visibility: "public" },
  });
  assert.equal(republished.status, 201, JSON.stringify(republished.data));
  const currentListing = republished.data.listing;
  assert.equal(currentListing.visibility, "public");
  assert.equal(currentListing.versionHistory.length, 3);

  const download = await api("GET", `/api/mod-catalog/${currentListing.slug}/download`, { profileId: viewer.id, raw: true });
  assert.equal(download.status, 200);
  assert.equal(download.headers.get("x-mashforge-sha256"), currentListing.sha256);
  assert.equal(crypto.createHash("sha256").update(download.data).digest("hex"), currentListing.sha256);
  const downloadedZip = new AdmZip(download.data);
  assert.ok(downloadedZip.getEntries().some((entry) => entry.entryName === "mashforge.mod.json"));
  const afterDownload = await api("GET", `/api/mod-catalog/${currentListing.slug}`, { profileId: viewer.id });
  assert.equal(afterDownload.data.listing.downloads, 1);
  const history = await api("GET", "/api/mod-catalog/history", { profileId: viewer.id });
  assert.equal(history.status, 200, JSON.stringify(history.data));
  assert.equal(history.data.downloads.length, 1);
  assert.equal(history.data.downloads[0].listingSlug, currentListing.slug);

  const favorite = await api("POST", `/api/mod-catalog/${currentListing.slug}/favorite`, {
    profileId: viewer.id,
    body: { favorite: true },
  });
  assert.equal(favorite.status, 200, JSON.stringify(favorite.data));
  assert.equal(favorite.data.favorite, true);
  assert.equal(favorite.data.listing.favorites, 1);
  assert.equal(favorite.data.listing.isFavorite, true);
  const unfavorite = await api("POST", `/api/mod-catalog/${currentListing.slug}/favorite`, {
    profileId: viewer.id,
    body: { favorite: false },
  });
  assert.equal(unfavorite.status, 200, JSON.stringify(unfavorite.data));
  assert.equal(unfavorite.data.favorite, false);
  assert.equal(unfavorite.data.listing.favorites, 0);

  const installed = await api("POST", `/api/mod-catalog/${currentListing.slug}/install`, { profileId: viewer.id });
  assert.equal(installed.status, 201, JSON.stringify(installed.data));
  const importedProject = installed.data.project;
  assert.equal(importedProject.source, "import");
  assert.equal(importedProject.importedFrom, `catalog:${currentListing.slug}@1.0.2`);
  assert.equal(importedProject.catalogListingId, currentListing.id);
  assert.equal(importedProject.adapterId, "minecraft-resourcepack");
  assert.ok(importedProject.files.some((file: any) => file.path === "package/pack.mcmeta"));
  assert.ok(importedProject.files.some((file: any) => file.path === "package/tools/helper.exe"));
  const importedValidation = await validateProject(viewer.id, importedProject.id);
  assert.equal(importedValidation.ok, true, JSON.stringify(importedValidation.errors));
  const importedInstall = await installProject(viewer.id, importedProject.id);
  assert.ok(importedInstall.install.targetDir.startsWith(path.join(viewerMinecraftDir, "resourcepacks")));
  assert.ok(await fsp.stat(path.join(importedInstall.install.targetDir, "tools", "helper.exe")));

  const archivePath = path.join(tempDir, "data", currentListing.archiveFile);
  const originalArchive = await fsp.readFile(archivePath);
  await fsp.writeFile(archivePath, "tampered archive", "utf8");
  const tampered = await api("GET", `/api/mod-catalog/${currentListing.slug}/download`, { profileId: viewer.id });
  assert.equal(tampered.status, 500);
  assert.equal(tampered.data.error.code, "ARCHIVE_HASH_MISMATCH");
  await fsp.writeFile(archivePath, originalArchive);

  const bg3Publish = await api("POST", "/api/mod-catalog/publish", {
    profileId: profile.id,
    body: { projectId: bg3Project.id, name: "BG3 Catalog Mod", description: "Catalog BG3 pak", modVersion: "1.0.0", visibility: "public" },
  });
  assert.equal(bg3Publish.status, 201, JSON.stringify(bg3Publish.data));
  assert.equal(bg3Publish.data.listing.adapterId, "bg3-pak");
  const bg3CatalogInstall = await api("POST", `/api/mod-catalog/${bg3Publish.data.listing.slug}/install`, { profileId: viewer.id });
  assert.equal(bg3CatalogInstall.status, 201, JSON.stringify(bg3CatalogInstall.data));
  assert.equal(bg3CatalogInstall.data.project.adapterId, "bg3-pak");
  assert.ok(bg3CatalogInstall.data.project.files.some((file: any) => file.path === "package/BG3Alpha.pak"));

  const unpublished = await api("POST", `/api/mod-catalog/${currentListing.slug}/unpublish`, { profileId: profile.id });
  assert.equal(unpublished.status, 200, JSON.stringify(unpublished.data));
  assert.equal(unpublished.data.listing.status, "unpublished");
  const afterUnpublish = await api("GET", "/api/mod-catalog?search=Catalog", { profileId: viewer.id });
  assert.ok(!afterUnpublish.data.listings.some((item: any) => item.slug === currentListing.slug));
  const ownerStillSees = await api("GET", `/api/mod-catalog/${currentListing.slug}`, { profileId: profile.id });
  assert.equal(ownerStillSees.status, 200);
  const removed = await api("DELETE", `/api/mod-catalog/${currentListing.slug}`, { profileId: profile.id });
  assert.equal(removed.status, 200, JSON.stringify(removed.data));
  const gone = await api("GET", `/api/mod-catalog/${currentListing.slug}`, { profileId: profile.id });
  assert.equal(gone.status, 404);
});

test("collaboration sessions enforce roles, require review before apply, snapshot changes, and isolate non-members", async () => {
  collabProject = await createProject(profile.id, "Collab Pack", "minecraft-java", "Collaboration test");
  await putFile(profile.id, collabProject.id, "package/assets/minecraft/lang/en_us.json", JSON.stringify({ "item.minecraft.diamond": "Original" }, null, 2));
  const sessionRes = await api("POST", `/api/projects/${collabProject.id}/collab`, { profileId: profile.id, body: { title: "Collab test session" } });
  assert.equal(sessionRes.status, 201, JSON.stringify(sessionRes.data));
  let session = sessionRes.data.session;
  assert.equal(session.members.length, 1);
  assert.equal(session.members[0].role, "owner");

  for (const [handle, role] of [["collab_editor", "editor"], ["collab_reviewer", "reviewer"], ["catalog_viewer", "viewer"]]) {
    const invited = await api("POST", `/api/projects/${collabProject.id}/collab/invite`, {
      profileId: profile.id,
      body: { handle, role },
    });
    assert.equal(invited.status, 200, JSON.stringify(invited.data));
    assert.ok(invited.data.session.members.some((member: any) => member.handle === handle && member.role === role));
    session = invited.data.session;
  }

  const outsiderGet = await api("GET", `/api/projects/${collabProject.id}/collab`, { profileId: outsider.id });
  assert.equal(outsiderGet.status, 403);
  assert.equal(outsiderGet.data.error.code, "COLLAB_FORBIDDEN");
  const outsiderSync = await api("GET", `/api/projects/${collabProject.id}/collab/sync`, { profileId: outsider.id });
  assert.equal(outsiderSync.status, 403);
  const outsiderProposal = await api("POST", `/api/projects/${collabProject.id}/collab/proposals`, {
    profileId: outsider.id,
    body: { title: "Outsider edit", files: [{ path: "package/outsider.txt", content: "no" }] },
  });
  assert.equal(outsiderProposal.status, 403);
  const outsiderSessions = await api("GET", "/api/collab/sessions", { profileId: outsider.id });
  assert.equal(outsiderSessions.status, 200);
  assert.equal(outsiderSessions.data.sessions.length, 0);

  const viewerProposal = await api("POST", `/api/projects/${collabProject.id}/collab/proposals`, {
    profileId: viewer.id,
    body: { title: "Viewer edit", files: [{ path: "package/viewer.txt", content: "no" }] },
  });
  assert.equal(viewerProposal.status, 403);
  const reviewerProposal = await api("POST", `/api/projects/${collabProject.id}/collab/proposals`, {
    profileId: reviewer.id,
    body: { title: "Reviewer edit", files: [{ path: "package/reviewer.txt", content: "no" }] },
  });
  assert.equal(reviewerProposal.status, 403);

  const editorProposal = await api("POST", `/api/projects/${collabProject.id}/collab/proposals`, {
    profileId: editor.id,
    body: {
      title: "Editor language edit",
      description: "Update the diamond name",
      files: [{ path: "package/assets/minecraft/lang/en_us.json", content: JSON.stringify({ "item.minecraft.diamond": "Edited by collab" }, null, 2) }],
    },
  });
  assert.equal(editorProposal.status, 201, JSON.stringify(editorProposal.data));
  const proposal = editorProposal.data.proposal;
  assert.equal(proposal.status, "pending");
  const editorReview = await api("POST", `/api/collab/proposals/${proposal.id}/review`, {
    profileId: editor.id,
    body: { action: "approve" },
  });
  assert.equal(editorReview.status, 403);
  const approved = await api("POST", `/api/collab/proposals/${proposal.id}/review`, {
    profileId: reviewer.id,
    body: { action: "approve", note: "Looks good" },
  });
  assert.equal(approved.status, 200, JSON.stringify(approved.data));
  assert.equal(approved.data.proposal.status, "approved");
  const applied = await api("POST", `/api/collab/proposals/${proposal.id}/apply`, { profileId: editor.id });
  assert.equal(applied.status, 200, JSON.stringify(applied.data));
  assert.equal(applied.data.proposal.status, "applied");
  assert.ok(applied.data.proposal.revisionId);
  const updatedFile = await getFile(profile.id, collabProject.id, "package/assets/minecraft/lang/en_us.json");
  assert.equal(updatedFile.status, 200);
  assert.match(updatedFile.data.content, /Edited by collab/);
  const projectDetail = await api("GET", `/api/projects/${collabProject.id}`, { profileId: profile.id });
  assert.ok(projectDetail.data.project.revisions.some((revision: any) => revision.id === applied.data.proposal.revisionId));
  const sync = await api("GET", `/api/projects/${collabProject.id}/collab/sync`, { profileId: editor.id });
  assert.equal(sync.status, 200, JSON.stringify(sync.data));
  assert.ok(sync.data.sync.files.some((file: any) => file.path === "package/assets/minecraft/lang/en_us.json"));
  assert.ok(sync.data.sync.version > 1);

  const ownerProposal = await api("POST", `/api/projects/${collabProject.id}/collab/proposals`, {
    profileId: profile.id,
    body: { title: "Owner edit", files: [{ path: "package/assets/minecraft/lang/en_us.json", content: JSON.stringify({ "item.minecraft.diamond": "Owner edit" }, null, 2) }] },
  });
  assert.equal(ownerProposal.status, 201, JSON.stringify(ownerProposal.data));
  const rejected = await api("POST", `/api/collab/proposals/${ownerProposal.data.proposal.id}/review`, {
    profileId: reviewer.id,
    body: { action: "reject", note: "Not now" },
  });
  assert.equal(rejected.status, 200, JSON.stringify(rejected.data));
  assert.equal(rejected.data.proposal.status, "rejected");
  const applyRejected = await api("POST", `/api/collab/proposals/${ownerProposal.data.proposal.id}/apply`, { profileId: profile.id });
  assert.equal(applyRejected.status, 400);
  assert.equal(applyRejected.data.error.code, "PROPOSAL_NOT_APPROVED");

  const deleteProposal = await api("POST", `/api/projects/${collabProject.id}/collab/proposals`, {
    profileId: editor.id,
    body: { title: "Delete language file", files: [{ path: "package/assets/minecraft/lang/en_us.json", delete: true }] },
  });
  assert.equal(deleteProposal.status, 201, JSON.stringify(deleteProposal.data));
  const withdrawn = await api("POST", `/api/collab/proposals/${deleteProposal.data.proposal.id}/withdraw`, { profileId: editor.id });
  assert.equal(withdrawn.status, 200, JSON.stringify(withdrawn.data));
  assert.equal(withdrawn.data.proposal.status, "withdrawn");
  const applyWithdrawn = await api("POST", `/api/collab/proposals/${deleteProposal.data.proposal.id}/apply`, { profileId: editor.id });
  assert.equal(applyWithdrawn.status, 400);

  const traversal = await api("POST", `/api/projects/${collabProject.id}/collab/proposals`, {
    profileId: editor.id,
    body: { title: "Traversal", files: [{ path: "../evil.txt", content: "no" }] },
  });
  assert.equal(traversal.status, 400);
  assert.equal(traversal.data.error.code, "INVALID_PATH");
  const hidden = await api("POST", `/api/projects/${collabProject.id}/collab/proposals`, {
    profileId: editor.id,
    body: { title: "Hidden", files: [{ path: ".mashforge/evil.txt", content: "no" }] },
  });
  assert.equal(hidden.status, 400);
  assert.equal(hidden.data.error.code, "INVALID_PATH");

  const editorMember = session.members.find((member: any) => member.handle === "collab_editor");
  const viewerMember = session.members.find((member: any) => member.handle === "catalog_viewer");
  const demoted = await api("PATCH", `/api/projects/${collabProject.id}/collab/members/${editorMember.profileId}`, {
    profileId: profile.id,
    body: { role: "viewer" },
  });
  assert.equal(demoted.status, 200, JSON.stringify(demoted.data));
  const demotedProposal = await api("POST", `/api/projects/${collabProject.id}/collab/proposals`, {
    profileId: editor.id,
    body: { title: "Demoted edit", files: [{ path: "package/demoted.txt", content: "no" }] },
  });
  assert.equal(demotedProposal.status, 403);
  const restored = await api("PATCH", `/api/projects/${collabProject.id}/collab/members/${editorMember.profileId}`, {
    profileId: profile.id,
    body: { role: "editor" },
  });
  assert.equal(restored.status, 200, JSON.stringify(restored.data));
  const removed = await api("DELETE", `/api/projects/${collabProject.id}/collab/members/${viewerMember.profileId}`, { profileId: profile.id });
  assert.equal(removed.status, 200, JSON.stringify(removed.data));
  const removedGet = await api("GET", `/api/projects/${collabProject.id}/collab`, { profileId: viewer.id });
  assert.equal(removedGet.status, 403);

  const rollback = await api("POST", `/api/projects/${collabProject.id}/rollback`, {
    profileId: profile.id,
    body: { revisionId: applied.data.proposal.revisionId },
  });
  assert.equal(rollback.status, 200, JSON.stringify(rollback.data));
  const restoredFile = await getFile(profile.id, collabProject.id, "package/assets/minecraft/lang/en_us.json");
  assert.equal(restoredFile.status, 200);
  assert.match(restoredFile.data.content, /Original/);
});

test("library favorites, workspace views, and network diagnostics expose the 1.2 state", async () => {
  const witcherList = await api("GET", "/api/library/games?search=witcher", { profileId: profile.id });
  assert.equal(witcherList.status, 200, JSON.stringify(witcherList.data));
  const witcher = witcherList.data.games.find((game: any) => game.slug === "the-witcher-3");
  assert.ok(witcher);
  assert.equal(witcher.favorite, false);
  const favorited = await api("PATCH", "/api/library/games/the-witcher-3/favorite", { profileId: profile.id, body: { favorite: true } });
  assert.equal(favorited.status, 200, JSON.stringify(favorited.data));
  assert.equal(favorited.data.favorite, true);
  const favorites = await api("GET", "/api/library/games?filter=favorites", { profileId: profile.id });
  assert.equal(favorites.status, 200);
  assert.ok(favorites.data.games.some((game: any) => game.slug === "the-witcher-3"));
  assert.ok(favorites.data.counts.favorites >= 1);
  const unfavorited = await api("PATCH", "/api/library/games/the-witcher-3/favorite", { profileId: profile.id, body: { favorite: false } });
  assert.equal(unfavorited.status, 200);
  assert.equal(unfavorited.data.favorite, false);

  const partial = await api("GET", "/api/library/games?filter=partial", { profileId: profile.id });
  assert.equal(partial.status, 200);
  for (const slug of ["skyrim-se", "the-witcher-3", "cyberpunk-2077", "valheim", "garrys-mod"]) {
    assert.ok(partial.data.games.some((game: any) => game.slug === slug), `${slug} should be partial`);
  }
  const importable = await api("GET", "/api/library/games?filter=importable", { profileId: profile.id });
  assert.equal(importable.status, 200);
  for (const slug of ["baldurs-gate-3", "gta-v", "terraria"]) {
    assert.ok(importable.data.games.some((game: any) => game.slug === slug), `${slug} should be importable`);
  }
  const sorted = await api("GET", "/api/library/games?sort=support", { profileId: profile.id });
  assert.equal(sorted.status, 200);
  assert.equal(sorted.data.games[0].supportLevel, "full");

  const workspace = await api("GET", "/api/games/skyrim-se/workspace", { profileId: profile.id });
  assert.equal(workspace.status, 200, JSON.stringify(workspace.data));
  assert.equal(workspace.data.game.slug, "skyrim-se");
  assert.equal(workspace.data.adapter.id, "bethesda-data");
  assert.equal(workspace.data.compatibility.canCreate, true);
  assert.ok(workspace.data.projects.some((project: any) => project.id === skyrimA.id));
  assert.equal(workspace.data.loadOrder.supportsLoadOrder, true);
  assert.ok(workspace.data.modStatus.entries.some((entry: any) => entry.projectId === skyrimC.id));

  const unsupportedWorkspace = await api("GET", "/api/games/counter-strike-2/workspace", { profileId: profile.id });
  assert.equal(unsupportedWorkspace.status, 200, JSON.stringify(unsupportedWorkspace.data));
  assert.equal(unsupportedWorkspace.data.adapter.supportLevel, "unsupported");
  assert.equal(unsupportedWorkspace.data.compatibility.supported, false);
  assert.equal(unsupportedWorkspace.data.projects.length, 0);
  assert.equal(unsupportedWorkspace.data.loadOrder.supportsLoadOrder, false);

  const health = await api("GET", "/api/health");
  assert.equal(health.status, 200);
  const diagnostics = await api("GET", "/api/network/diagnostics");
  assert.equal(diagnostics.status, 200, JSON.stringify(diagnostics.data));
  assert.equal(diagnostics.data.version, health.data.version);
  assert.equal(diagnostics.data.mode, "local");
  assert.equal(diagnostics.data.stunConfigured, true);
  assert.equal(diagnostics.data.turnConfigured, false);
  assert.ok(Array.isArray(diagnostics.data.iceServers));
  assert.ok(diagnostics.data.iceServers.length > 0);
  assert.ok(Array.isArray(diagnostics.data.notes));
  assert.ok(diagnostics.data.notes.some((note: string) => note.includes("Local-only")));
});
