import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import type { Profile } from "../../shared/types";
import { startServer, type StartedServer } from "../index";
import { parseEpicManifest, scanEpic } from "../launchers/epic";
import { epicLaunchUri, launchGenericGame, launchViaEpic } from "../adapters/util";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
let server: StartedServer;
let tempDir: string;
let baseUrl = "";
let profile: Profile;
const sessionTokens = new Map<string, string>();

async function api(method: string, pathname: string, opts: { profileId?: string; body?: unknown } = {}) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (opts.profileId && opts.profileId !== "anon") {
    const token = sessionTokens.get(opts.profileId);
    if (token) headers.authorization = `Bearer ${token}`;
  }
  const res = await fetch(baseUrl + pathname, {
    method,
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const text = await res.text();
  let data: any = null;
  try { data = JSON.parse(text); } catch { data = { raw: text }; }
  return { status: res.status, data };
}

before(async () => {
  tempDir = await fspMk();
  const epicManifests = path.join(tempDir, "epic-manifests");
  const epicInstall = path.join(tempDir, "Epic Protocol Game");
  await fs.mkdir(epicInstall, { recursive: true });
  await fs.writeFile(path.join(epicInstall, "EpicProtocolGame.exe"), "fake", "utf8");
  await writeManifest(epicManifests, "EpicTestApp.item", {
    DisplayName: "Epic Protocol Game",
    InstallLocation: epicInstall,
    AppName: "EpicTestApp",
    Namespace: "testns",
    CatalogItemId: "catalog-1",
    LaunchExecutable: "EpicProtocolGame.exe",
  });
  await writeManifest(epicManifests, "BadApp.item", {
    DisplayName: "Epic Bad App Game",
    InstallLocation: epicInstall,
    AppName: "../evil",
    LaunchExecutable: "EpicProtocolGame.exe",
  });
  server = await startServer({
    port: 0,
    host: "127.0.0.1",
    dataDir: path.join(tempDir, "data"),
    seedDir: path.join(repoRoot, "server", "__tests__", "fixtures", "seed"),
    scanRoots: { steam: [], epic: [epicManifests], gog: [], riot: [], xbox: [] },
    quiet: true,
  });
  baseUrl = server.url;
  const created = await api("POST", "/api/profiles", { body: { name: "V156 Tester", handle: "v156_tester" } });
  assert.equal(created.status, 201);
  profile = created.data.profile;
  sessionTokens.set(profile.id, created.data.sessionToken);
});

async function fspMk() { return fs.mkdtemp(path.join(os.tmpdir(), "mashforge-v156-")); }
async function writeManifest(dir: string, name: string, data: Record<string, unknown>) {
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, name), JSON.stringify(data, null, 2), "utf8");
}

after(async () => {
  if (server) await server.close();
  if (tempDir) await fs.rm(tempDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 120 });
});

test("epicLaunchUri: builds the protocol URL and rejects unsafe AppNames", () => {
  assert.equal(epicLaunchUri("EpicTestApp"), "com.epicgames.launcher://apps/EpicTestApp?action=launch&silent=true");
  assert.equal(epicLaunchUri("Fortnite"), "com.epicgames.launcher://apps/Fortnite?action=launch&silent=true");
  assert.equal(epicLaunchUri("../evil"), null);
  assert.equal(epicLaunchUri("a/b"), null);
  assert.equal(epicLaunchUri("a b"), null);
  assert.equal(epicLaunchUri(""), null);
  const invalid = launchViaEpic("../evil&calc");
  assert.equal(invalid.ok, false);
  assert.match(invalid.message, /Invalid Epic AppName/);
});

test("parseEpicManifest: reads Namespace and keeps raw AppName for validation", () => {
  const m = parseEpicManifest(JSON.stringify({ DisplayName: "X Game", InstallLocation: "C:\\Games\\X", AppName: "XGame_1", Namespace: "ns1", CatalogItemId: "c1", LaunchExecutable: "X.exe" }));
  assert.ok(m);
  assert.equal(m.namespace, "ns1");
  assert.equal(m.appName, "XGame_1");
  const bad = parseEpicManifest(JSON.stringify({ DisplayName: "Y Game", InstallLocation: "C:\\Games\\Y", AppName: "../evil" }));
  assert.ok(bad);
  assert.equal(bad.appName, "../evil");
});

test("Epic scan reports invalid AppName, and rescan after remove brings the game back (LOCAL)", async () => {
  const res = await api("POST", "/api/library/epic/scan", { profileId: profile.id });
  assert.equal(res.status, 200);
  const games = res.data.library.games as any[];
  const good = games.find((g) => g.name === "Epic Protocol Game");
  assert.ok(good, "Epic game discovered");
  assert.equal(good.source, "epic");
  assert.equal(good.launcherGameId, "EpicTestApp");
  const bad = games.find((g) => g.name === "Epic Bad App Game");
  assert.ok(bad, "bad-AppName game still discovered for direct-exe launch");
  const epicLauncher = res.data.launchers.find((l: any) => l.id === "epic");
  assert.ok(epicLauncher.errors.some((e: string) => /invalid AppName/.test(e)), "error notes invalid AppName");

  const removed = await api("DELETE", `/api/library/games/${encodeURIComponent(good.slug)}`, { profileId: profile.id });
  assert.equal(removed.status, 200);
  const afterRemove = await api("GET", "/api/library/games", { profileId: profile.id });
  assert.ok(!afterRemove.data.games.some((g: any) => g.name === "Epic Protocol Game"), "removed game hidden");

  const rescanned = await api("POST", "/api/library/epic/scan", { profileId: profile.id });
  assert.equal(rescanned.status, 200);
  assert.ok(rescanned.data.library.games.some((g: any) => g.name === "Epic Protocol Game"), "rescan brings removed Epic game back");
});

test("launchGenericGame: Epic game without a direct exe falls back to the Epic protocol (no spawn)", () => {
  // Pure unit proof of dispatch logic: a missing exe path + valid Epic AppName
  // must produce the launcher URI, never a Steam URI or a dead end.
  const result = launchGenericGame({
    slug: "epic-protocol-game",
    name: "Epic Protocol Game",
    shortName: "Epic Protocol Game",
    cover: "",
    source: "epic",
    launcher: "epic",
    launcherGameId: "EpicTestApp",
    installPath: path.join(tempDir, "does-not-exist"),
    executablePath: null,
    installed: true,
  });
  assert.equal(result.ok, true);
  assert.equal(result.method, "launcher");
  assert.equal(result.command, "com.epicgames.launcher://apps/EpicTestApp?action=launch&silent=true");
});

test("launchGenericGame: Epic game with invalid AppName and no exe fails with Epic guidance", () => {
  const result = launchGenericGame({
    slug: "epic-bad",
    name: "Epic Bad App Game",
    shortName: "Epic Bad App Game",
    cover: "",
    source: "epic",
    launcher: "epic",
    launcherGameId: "../evil",
    installPath: path.join(tempDir, "does-not-exist"),
    executablePath: null,
    installed: true,
  });
  assert.equal(result.ok, false);
  assert.match(result.message, /Epic/);
  assert.match(result.message, /Rescan the Epic library/);
});
