import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import type { Profile } from "../../shared/types";
import { startServer, type StartedServer } from "../index";
import { detectEpicEglv2Dirs, parseEpicEglv2Installations, scanEpic } from "../launchers/epic";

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

let stateDir: string;
let epicInstall: string;

before(async () => {
  tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "mashforge-v157-"));
  stateDir = path.join(tempDir, "com.epicgames.eglv2");
  epicInstall = path.join(tempDir, "Epic Games", "Fortnite");
  await fs.mkdir(path.join(epicInstall, "FortniteGame", "Binaries", "Win64"), { recursive: true });
  await fs.writeFile(path.join(epicInstall, "FortniteGame", "Binaries", "Win64", "FortniteBootstrapper.exe"), "fake", "utf8");
  const entries = [
    { installationId: "AAA111", complete: false, dir: epicInstall, namespace: "fn", itemId: "item-1", artifactId: "Fortnite", version: "v1", launchExecutable: "FortniteGame/Binaries/Win64/FortniteBootstrapper.exe" },
    { installationId: "AAA111", complete: true, dir: epicInstall, namespace: "fn", itemId: "item-1", artifactId: "Fortnite", version: "v2", launchExecutable: "FortniteGame/Binaries/Win64/FortniteBootstrapper.exe" },
    { installationId: "BBB222", complete: true, dir: path.join(tempDir, "Epic Games", "Gone Game"), namespace: "x", itemId: "item-2", artifactId: "GoneGame", launchExecutable: "Gone.exe" },
  ];
  await fs.mkdir(path.join(stateDir, "cache", "manifest-summaries"), { recursive: true });
  await fs.writeFile(path.join(stateDir, "installations.jsonl"), entries.map((e) => JSON.stringify(e)).join("\n"), "utf8");
  await fs.writeFile(path.join(stateDir, "cache", "manifest-summaries", "AAA111.json"), JSON.stringify({ formatVersion: 3, installSize: 169249769933 }), "utf8");

  server = await startServer({
    port: 0,
    host: "127.0.0.1",
    dataDir: path.join(tempDir, "data"),
    seedDir: path.join(repoRoot, "server", "__tests__", "fixtures", "seed"),
    scanRoots: { steam: [], epic: [], gog: [], riot: [], xbox: [] }, env: { ...process.env, EPIC_STATE_DIR: "", LOCALAPPDATA: "" },
    quiet: true,
  });
  baseUrl = server.url;
  const created = await api("POST", "/api/profiles", { body: { name: "V157 Tester", handle: "v157_tester" } });
  assert.equal(created.status, 201);
  profile = created.data.profile;
  sessionTokens.set(profile.id, created.data.sessionToken);
});

after(async () => {
  if (server) await server.close();
  if (tempDir) await fs.rm(tempDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 120 });
});

test("parseEpicEglv2Installations: last write wins per installationId, malformed lines skipped", () => {
  const text = [
    JSON.stringify({ installationId: "I1", complete: false, dir: "C:\\Games\\A", artifactId: "A" }),
    "not json",
    JSON.stringify({ installationId: "I1", complete: true, dir: "C:\\Games\\A", artifactId: "A", launchExecutable: "A.exe" }),
    JSON.stringify({ dir: "C:\\Games\\NoId" }),
  ].join("\n");
  const parsed = parseEpicEglv2Installations(text);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].complete, true);
  assert.equal(parsed[0].launchExecutable, "A.exe");
});

test("detectEpicEglv2Dirs: EPIC_STATE_DIR override honored", () => {
  const dirs = detectEpicEglv2Dirs({ EPIC_STATE_DIR: "C:\\State\\eglv2", LOCALAPPDATA: "C:\\Users\\U\\AppData\\Local" });
  assert.ok(dirs.some((d) => d.toLowerCase().includes("state") && d.toLowerCase().includes("eglv2")));
  assert.ok(dirs.some((d) => d.toLowerCase().includes("com.epicgames.eglv2")));
});

test("scanEpic reads eglv2 installations.jsonl with size + exe (LOCAL fixture)", async () => {
  const result = await scanEpic({ roots: [], env: { ...process.env, EPIC_STATE_DIR: stateDir, LOCALAPPDATA: "" } });
  const fn = result.games.find((g) => g.name === "Fortnite");
  assert.ok(fn, "Fortnite discovered via eglv2");
  assert.equal(fn.installed, true);
  assert.equal(fn.sizeBytes, 169249769933);
  assert.ok(fn.executablePath && fn.executablePath.endsWith("FortniteBootstrapper.exe"));
  assert.equal(fn.launcherGameId, "Fortnite");
  assert.equal(fn.metadata?.source, "eglv2");
  const gone = result.games.find((g) => g.name === "GoneGame");
  assert.ok(gone);
  assert.equal(gone.installed, false);
  assert.equal(result.info.id, "epic");
});
