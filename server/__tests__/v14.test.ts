process.env.MASHFORGE_DEMO_BOTS = "1";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import AdmZip from "adm-zip";
import type { Profile, VerificationReport } from "../../shared/types";
import { launchViaSteam, normalizeRelativePath, safeJoin, spawnDetached } from "../adapters/util";
import { spawnAgentProcess, resolveBatchShim } from "../agents/registry";
import { clientAddress, isLocalRequest, isLoopbackAddress } from "../auth";
import { resolveWitcherSettingsFile } from "../adapters/witcher3";
import { startServer, type StartedServer } from "../index";
import { Store } from "../store";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

let server: StartedServer;
let tempDir: string;
let baseUrl: string;
const sessionTokens = new Map<string, string>();

function authHeader(profileId: string): string {
  const token = sessionTokens.get(profileId);
  return `Bearer ${token ?? `invalid-${profileId}`}`;
}

async function api<T = any>(
  method: string,
  route: string,
  opts: { profileId?: string | null; token?: string | null; body?: unknown; headers?: Record<string, string> } = {},
): Promise<{ status: number; data: T }> {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  else if (opts.profileId) headers.Authorization = authHeader(opts.profileId);
  let body: string | undefined;
  if (opts.body !== undefined) {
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

async function createProfile(name: string, handle: string, password?: string): Promise<{ profile: Profile; token: string }> {
  const res = await api("POST", "/api/profiles", { body: { name, handle, password } });
  assert.equal(res.status, 201, JSON.stringify(res.data));
  const profile = res.data.profile as Profile;
  const token = res.data.sessionToken as string;
  assert.ok(token, "profile creation must return a session token");
  sessionTokens.set(profile.id, token);
  return { profile, token };
}

before(async () => {
  tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), "mashforge-v14-test-"));
  server = await startServer({
    port: 0,
    host: "127.0.0.1",
    dataDir: path.join(tempDir, "data"),
    seedDir: path.join(process.env.MASHFORGE_TEST_SEED_DIR || path.join(repoRoot, "server", "__tests__", "fixtures", "seed")),
    scanRoots: { steam: [], epic: [], gog: [], riot: [], xbox: [] }, env: { ...process.env, EPIC_STATE_DIR: "", LOCALAPPDATA: "" },
    quiet: true,
  });
  baseUrl = server.url;
});

after(async () => {
  if (server) await server.close();
  if (tempDir) await fsp.rm(tempDir, { recursive: true, force: true });
});

test("network authentication rejects profile headers and accepts bearer session tokens", async () => {
  const { profile, token } = await createProfile("Auth Tester", "auth_tester", "correct-horse-1");

  const noAuth = await api("GET", "/api/me");
  assert.equal(noAuth.status, 401);
  assert.equal(noAuth.data.error.code, "UNAUTHENTICATED");

  const headerOnly = await api("GET", "/api/me", { headers: { "x-profile-id": profile.id } });
  assert.equal(headerOnly.status, 401);
  assert.equal(headerOnly.data.error.code, "UNAUTHENTICATED");

  const invalid = await api("GET", "/api/me", { token: "not-a-session-token" });
  assert.equal(invalid.status, 401);
  assert.equal(invalid.data.error.code, "INVALID_SESSION");

  const me = await api("GET", "/api/me", { token });
  assert.equal(me.status, 200);
  assert.equal(me.data.profile.id, profile.id);

  const session = await api("GET", "/api/auth/session", { token });
  assert.equal(session.status, 200);
  assert.equal(session.data.profile.id, profile.id);
  assert.equal(session.data.hasPassword, true);
  assert.equal(session.data.session.current, true);
});

test("login, session revocation, and password changes are enforced", async () => {
  const { profile, token: firstToken } = await createProfile("Login Tester", "login_tester", "first-password-1");

  const wrong = await api("POST", "/api/auth/login", { body: { handle: "login_tester", password: "wrong-password" } });
  assert.equal(wrong.status, 401);
  assert.equal(wrong.data.error.code, "INVALID_CREDENTIALS");

  const login = await api("POST", "/api/auth/login", { body: { handle: "login_tester", password: "first-password-1", deviceName: "Second PC" } });
  assert.equal(login.status, 200, JSON.stringify(login.data));
  const secondToken = login.data.sessionToken as string;
  assert.ok(secondToken);
  assert.notEqual(secondToken, firstToken);
  assert.equal(login.data.profile.id, profile.id);

  const sessions = await api("GET", "/api/auth/sessions", { token: secondToken });
  assert.equal(sessions.status, 200);
  assert.equal(sessions.data.sessions.length, 2);
  const firstSession = sessions.data.sessions.find((s: any) => s.current === false);
  assert.ok(firstSession);

  const revoke = await api("DELETE", `/api/auth/sessions/${firstSession.id}`, { token: secondToken });
  assert.equal(revoke.status, 200);
  const revoked = await api("GET", "/api/me", { token: firstToken });
  assert.equal(revoked.status, 401);
  assert.equal(revoked.data.error.code, "INVALID_SESSION");
  const stillValid = await api("GET", "/api/me", { token: secondToken });
  assert.equal(stillValid.status, 200);

  const wrongCurrent = await api("POST", "/api/auth/password", {
    token: secondToken,
    body: { currentPassword: "wrong-password", newPassword: "second-password-2" },
  });
  assert.equal(wrongCurrent.status, 403);
  assert.equal(wrongCurrent.data.error.code, "INVALID_CURRENT_PASSWORD");

  const changed = await api("POST", "/api/auth/password", {
    token: secondToken,
    body: { currentPassword: "first-password-1", newPassword: "second-password-2" },
  });
  assert.equal(changed.status, 200);
  const oldLogin = await api("POST", "/api/auth/login", { body: { handle: "login_tester", password: "first-password-1" } });
  assert.equal(oldLogin.status, 401);
  const newLogin = await api("POST", "/api/auth/login", { body: { handle: "login_tester", password: "second-password-2" } });
  assert.equal(newLogin.status, 200);
});

test("failed logins lock the profile temporarily", async () => {
  await createProfile("Lockout Tester", "lockout_tester", "lockout-password-1");
  for (let i = 0; i < 4; i += 1) {
    const res = await api("POST", "/api/auth/login", { body: { handle: "lockout_tester", password: "wrong-password" } });
    assert.equal(res.status, 401);
  }
  const fifth = await api("POST", "/api/auth/login", { body: { handle: "lockout_tester", password: "wrong-password" } });
  assert.equal(fifth.status, 429);
  assert.equal(fifth.data.error.code, "ACCOUNT_LOCKED");
  const correctWhileLocked = await api("POST", "/api/auth/login", { body: { handle: "lockout_tester", password: "lockout-password-1" } });
  assert.equal(correctWhileLocked.status, 429);
});

test("authorization prevents one profile from reading another profile's project", async () => {
  const owner = await createProfile("Owner Tester", "owner_tester", "owner-password-1");
  const outsider = await createProfile("Outsider Tester", "outsider_tester", "outsider-password-1");
  const created = await api("POST", "/api/projects", {
    profileId: owner.profile.id,
    body: { name: "Owner Pack", gameSlug: "minecraft-java", description: "Owner only" },
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const projectId = created.data.project.id as string;
  const own = await api("GET", `/api/projects/${projectId}`, { profileId: owner.profile.id });
  assert.equal(own.status, 200);
  const forbidden = await api("GET", `/api/projects/${projectId}`, { profileId: outsider.profile.id });
  assert.equal(forbidden.status, 404);
});

test("loopback detection and network profile creation require credentials", async () => {
  assert.equal(isLoopbackAddress("127.0.0.1"), true);
  assert.equal(isLoopbackAddress("::1"), true);
  assert.equal(isLoopbackAddress("::ffff:127.0.0.1"), true);
  assert.equal(isLoopbackAddress("192.168.1.50"), false);

  const lanIp = Object.values(os.networkInterfaces())
    .flat()
    .find((entry) => entry && entry.family === "IPv4" && !entry.internal)?.address;
  if (!lanIp) return;
  const lanServer = await startServer({
    port: 0,
    host: "0.0.0.0",
    dataDir: path.join(tempDir, "lan-data"),
    seedDir: path.join(repoRoot, "server", "__tests__", "fixtures", "seed"),
    scanRoots: { steam: [], epic: [], gog: [], riot: [], xbox: [] }, env: { ...process.env, EPIC_STATE_DIR: "", LOCALAPPDATA: "" },
    quiet: true,
  });
  try {
    const lanBase = `http://${lanIp}:${lanServer.port}`;
    const noPassword = await fetch(`${lanBase}/api/profiles`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "LAN No Password", handle: "lan_nopass" }),
    });
    assert.equal(noPassword.status, 400);
    assert.equal((await noPassword.json()).error.code, "PASSWORD_REQUIRED");

    const withPassword = await fetch(`${lanBase}/api/profiles`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "LAN Password", handle: "lan_password", password: "lan-password-1" }),
    });
    assert.equal(withPassword.status, 201);
    const created = await withPassword.json();
    assert.ok(created.sessionToken);

    const claim = await fetch(`${lanBase}/api/auth/local-claim`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ profileId: created.profile.id }),
    });
    assert.equal(claim.status, 403);
    assert.equal((await claim.json()).error.code, "LOCAL_ONLY");
  } finally {
    await lanServer.close();
  }
});

test("verification observes a real launched process and requires evidence for manual passes", async () => {
  const { profile } = await createProfile("Verify Tester", "verify_tester", "verify-password-1");
  const gameDir = path.join(tempDir, "verify-game");
  await fsp.mkdir(gameDir, { recursive: true });
  const launcher = path.join(gameDir, "FakeGame.cmd");
  await fsp.writeFile(launcher, "@echo off\r\nping -n 8 127.0.0.1 >nul\r\n", "utf8");
  const configured = await api("PATCH", "/api/library/games/minecraft-java", {
    profileId: profile.id,
    body: { installPath: gameDir, executablePath: launcher },
  });
  assert.equal(configured.status, 200, JSON.stringify(configured.data));
  const created = await api("POST", "/api/projects", {
    profileId: profile.id,
    body: { name: "Observed Launch Pack", gameSlug: "minecraft-java", description: "Launch observation test" },
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const projectId = created.data.project.id as string;

  const verified = await api("POST", `/api/projects/${projectId}/verify`, {
    profileId: profile.id,
    body: { install: true, uninstall: false, launch: true, observeLaunch: true },
  });
  assert.equal(verified.status, 200, JSON.stringify(verified.data));
  const report = verified.data.report as VerificationReport;
  const launchStage = report.stages.find((stage) => stage.stage === "launch")!;
  assert.equal(launchStage.status, "passed", JSON.stringify(launchStage));
  assert.ok(launchStage.evidence?.includes("observed"));
  assert.equal(report.launchVerified, true);
  assert.equal(report.inGameVerified, false);

  const noEvidence = await api("POST", `/api/projects/${projectId}/verifications/manual`, {
    profileId: profile.id,
    body: { stage: "behavior", status: "passed", notes: "Saw the mod in-game." },
  });
  assert.equal(noEvidence.status, 400);
  assert.equal(noEvidence.data.error.code, "EVIDENCE_REQUIRED");

  const manual = await api("POST", `/api/projects/${projectId}/verifications/manual`, {
    profileId: profile.id,
    body: { stage: "behavior", status: "passed", notes: "Saw the mod in-game.", evidence: "Screenshot verify-game.png" },
  });
  assert.equal(manual.status, 200, JSON.stringify(manual.data));
  assert.equal(manual.data.report.inGameVerified, true);

  try {
    const observation = JSON.parse(launchStage.evidence || "{}");
    for (const proc of observation.processes ?? []) {
      spawnSync("taskkill", ["/pid", String(proc.id), "/T", "/F"], { stdio: "ignore" });
    }
  } catch {
    /* ignore cleanup */
  }
  await new Promise((resolve) => setTimeout(resolve, 250));
});

test("Witcher 3 settings resolution prefers OneDrive Documents and honors explicit overrides", async () => {
  const previousUserProfile = process.env.USERPROFILE;
  const previousOverride = process.env.MASHFORGE_WITCHER3_SETTINGS;
  const previousOneDrive = process.env.OneDrive;
  const previousOneDriveConsumer = process.env.OneDriveConsumer;
  const fakeHome = path.join(tempDir, "witcher-home");
  const oneDriveDocuments = path.join(fakeHome, "OneDrive", "Documents", "The Witcher 3");
  await fsp.mkdir(oneDriveDocuments, { recursive: true });
  const game = { slug: "the-witcher-3", installPath: path.join(tempDir, "witcher-game") } as any;
  try {
    delete process.env.MASHFORGE_WITCHER3_SETTINGS;
    delete process.env.OneDrive;
    delete process.env.OneDriveConsumer;
    process.env.USERPROFILE = fakeHome;
    assert.equal(resolveWitcherSettingsFile(game), path.join(oneDriveDocuments, "mods.settings"));

    const override = path.join(tempDir, "override-mods.settings");
    process.env.MASHFORGE_WITCHER3_SETTINGS = override;
    assert.equal(resolveWitcherSettingsFile(game), override);

    delete process.env.MASHFORGE_WITCHER3_SETTINGS;
    assert.equal(
      resolveWitcherSettingsFile({ ...game, modsDir: path.join(tempDir, "witcher-game", "Mods") }),
      path.join(tempDir, "witcher-game", "mods.settings"),
    );
  } finally {
    if (previousUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = previousUserProfile;
    if (previousOverride === undefined) delete process.env.MASHFORGE_WITCHER3_SETTINGS;
    else process.env.MASHFORGE_WITCHER3_SETTINGS = previousOverride;
    if (previousOneDrive === undefined) delete process.env.OneDrive;
    else process.env.OneDrive = previousOneDrive;
    if (previousOneDriveConsumer === undefined) delete process.env.OneDriveConsumer;
    else process.env.OneDriveConsumer = previousOneDriveConsumer;
  }
});

test("local-only endpoints reject forwarded, cross-site, and foreign-origin requests", async () => {
  const { profile } = await createProfile("Local Guard", "local_guard", "local-guard-password-1");
  const claim = (headers: Record<string, string>) =>
    api("POST", "/api/auth/local-claim", { body: { profileId: profile.id }, headers });

  const forwarded = await claim({ "cf-connecting-ip": "203.0.113.10" });
  assert.equal(forwarded.status, 403);
  assert.equal(forwarded.data.error.code, "LOCAL_ONLY");
  const xff = await claim({ "x-forwarded-for": "203.0.113.10" });
  assert.equal(xff.status, 403);
  assert.equal(xff.data.error.code, "LOCAL_ONLY");
  const crossSite = await claim({ "sec-fetch-site": "cross-site" });
  assert.equal(crossSite.status, 403);
  assert.equal(crossSite.data.error.code, "LOCAL_ONLY");
  const foreignOrigin = await claim({ origin: "https://evil.example" });
  assert.equal(foreignOrigin.status, 403);
  assert.equal(foreignOrigin.data.error.code, "ORIGIN_NOT_ALLOWED");
  const localOrigin = await claim({ origin: "http://127.0.0.1:5180", "sec-fetch-site": "same-origin" });
  assert.equal(localOrigin.status, 409);
  assert.equal(localOrigin.data.error.code, "AUTH_ALREADY_INITIALIZED");

  const signIn = (headers: Record<string, string>) =>
    api("POST", "/api/auth/local-signin", { body: { profileId: profile.id }, headers });
  const signInForwarded = await signIn({ "cf-connecting-ip": "203.0.113.10" });
  assert.equal(signInForwarded.status, 403);
  assert.equal(signInForwarded.data.error.code, "LOCAL_ONLY");
  const signInXff = await signIn({ "x-forwarded-for": "203.0.113.10" });
  assert.equal(signInXff.status, 403);
  assert.equal(signInXff.data.error.code, "LOCAL_ONLY");
  const signInCrossSite = await signIn({ "sec-fetch-site": "cross-site" });
  assert.equal(signInCrossSite.status, 403);
  assert.equal(signInCrossSite.data.error.code, "LOCAL_ONLY");
  const signInForeignOrigin = await signIn({ origin: "https://evil.example" });
  assert.equal(signInForeignOrigin.status, 403);
  const signInLocal = await signIn({ origin: "http://127.0.0.1:5180", "sec-fetch-site": "same-origin" });
  assert.equal(signInLocal.status, 200);
  assert.ok(signInLocal.data.sessionToken);
  assert.equal(signInLocal.data.hasPassword, true);

  const noPassword = (headers: Record<string, string>) =>
    api("POST", "/api/profiles", { body: { name: "Tunnel No Pass", handle: "tunnel_nopass" }, headers });
  const tunnel = await noPassword({ "cf-connecting-ip": "203.0.113.10" });
  assert.equal(tunnel.status, 400);
  assert.equal(tunnel.data.error.code, "PASSWORD_REQUIRED");
  const crossSiteProfile = await noPassword({ "sec-fetch-site": "cross-site" });
  assert.equal(crossSiteProfile.status, 400);
  assert.equal(crossSiteProfile.data.error.code, "PASSWORD_REQUIRED");
  const foreignProfile = await noPassword({ origin: "https://evil.example" });
  assert.equal(foreignProfile.status, 403);
  assert.equal(foreignProfile.data.error.code, "ORIGIN_NOT_ALLOWED");
});

test("CORS only allows same-origin, local dev, and configured public origins", async () => {
  const evil = await api("OPTIONS", "/api/health", {
    headers: { origin: "https://evil.example", "access-control-request-method": "POST" },
  });
  assert.equal(evil.status, 403);
  assert.equal(evil.data.error.code, "ORIGIN_NOT_ALLOWED");
  const evilGet = await api("GET", "/api/health", { headers: { origin: "https://evil.example" } });
  assert.equal(evilGet.status, 403);

  const dev = await api("OPTIONS", "/api/health", {
    headers: { origin: "http://127.0.0.1:5180", "access-control-request-method": "POST" },
  });
  assert.equal(dev.status, 204);
  const devGet = await fetch(`${baseUrl}/api/health`, { headers: { origin: "http://127.0.0.1:5180" } });
  assert.equal(devGet.status, 200);
  assert.equal(devGet.headers.get("access-control-allow-origin"), "http://127.0.0.1:5180");
  assert.equal(devGet.headers.get("vary"), "Origin");

  const previousPublicUrl = process.env.MASHFORGE_PUBLIC_URL;
  process.env.MASHFORGE_PUBLIC_URL = "https://demo.trycloudflare.com";
  try {
    const publicRes = await fetch(`${baseUrl}/api/health`, { headers: { origin: "https://demo.trycloudflare.com" } });
    assert.equal(publicRes.status, 200);
    assert.equal(publicRes.headers.get("access-control-allow-origin"), "https://demo.trycloudflare.com");
  } finally {
    if (previousPublicUrl === undefined) delete process.env.MASHFORGE_PUBLIC_URL;
    else process.env.MASHFORGE_PUBLIC_URL = previousPublicUrl;
  }
});

test("clientAddress trusts forwarded headers only when proxy mode is configured", () => {
  const previousPublicUrl = process.env.MASHFORGE_PUBLIC_URL;
  const previousTrustProxy = process.env.MASHFORGE_TRUST_PROXY;
  const fake = { socket: { remoteAddress: "127.0.0.1" }, headers: { "cf-connecting-ip": "203.0.113.10" } };
  try {
    delete process.env.MASHFORGE_PUBLIC_URL;
    delete process.env.MASHFORGE_TRUST_PROXY;
    assert.equal(clientAddress(fake), "127.0.0.1");
    process.env.MASHFORGE_PUBLIC_URL = "https://demo.trycloudflare.com";
    assert.equal(clientAddress(fake), "203.0.113.10");
    assert.equal(
      clientAddress({ socket: { remoteAddress: "192.168.1.20" }, headers: { "cf-connecting-ip": "203.0.113.10" } }),
      "192.168.1.20",
    );
  } finally {
    if (previousPublicUrl === undefined) delete process.env.MASHFORGE_PUBLIC_URL;
    else process.env.MASHFORGE_PUBLIC_URL = previousPublicUrl;
    if (previousTrustProxy === undefined) delete process.env.MASHFORGE_TRUST_PROXY;
    else process.env.MASHFORGE_TRUST_PROXY = previousTrustProxy;
  }
});

test("relative path normalization rejects traversal, null bytes, drive letters, UNC paths, and reserved names", () => {
  assert.equal(normalizeRelativePath("assets/textures/a.png"), "assets/textures/a.png");
  assert.equal(normalizeRelativePath("assets\\textures\\a.png"), "assets/textures/a.png");
  assert.equal(normalizeRelativePath("../evil.txt"), null);
  assert.equal(normalizeRelativePath("a/../../evil.txt"), null);
  assert.equal(normalizeRelativePath("a\0b.txt"), null);
  assert.equal(normalizeRelativePath("C:/Windows/win.ini"), null);
  assert.equal(normalizeRelativePath("\\\\server\\share\\file.txt"), null);
  assert.equal(normalizeRelativePath("CON"), null);
  assert.equal(normalizeRelativePath("nul.txt"), null);
  assert.equal(normalizeRelativePath(""), null);
});

test("safeJoin rejects junction escapes and allows links that stay inside the root", async () => {
  const root = path.join(tempDir, "safejoin-root");
  const outside = path.join(tempDir, "safejoin-outside");
  const inside = path.join(root, "inside");
  await fsp.mkdir(inside, { recursive: true });
  await fsp.mkdir(outside, { recursive: true });
  const escapeLink = path.join(root, "escape");
  const insideLink = path.join(root, "inside-link");
  const escape = spawnSync("cmd", ["/c", "mklink", "/J", escapeLink, outside], { encoding: "utf8" });
  if (escape.status !== 0) return;
  const insideResult = spawnSync("cmd", ["/c", "mklink", "/J", insideLink, inside], { encoding: "utf8" });
  try {
    assert.throws(() => safeJoin(root, "escape/evil.txt"), /escapes allowed root via a link/);
    if (insideResult.status === 0) {
      assert.equal(safeJoin(root, "inside-link/ok.txt"), path.join(insideLink, "ok.txt"));
    }
  } finally {
    spawnSync("cmd", ["/c", "rmdir", escapeLink], { stdio: "ignore" });
    if (insideResult.status === 0) spawnSync("cmd", ["/c", "rmdir", insideLink], { stdio: "ignore" });
  }
});

function zipWithRawEntryName(name: string, content: Buffer): Buffer {
  const placeholder = `xx/${"x".repeat(Math.max(0, name.length - 3))}`.slice(0, name.length);
  const zip = new AdmZip();
  zip.addFile(placeholder, content);
  const buffer = zip.toBuffer();
  const from = Buffer.from(placeholder, "utf8");
  const to = Buffer.from(name, "utf8");
  let index = buffer.indexOf(from);
  while (index >= 0) {
    to.copy(buffer, index);
    index = buffer.indexOf(from, index + from.length);
  }
  return buffer;
}

test("archive import rejects traversal paths and suspicious compression ratios", async () => {
  const { profile } = await createProfile("Archive Guard", "archive_guard", "archive-guard-password-1");
  const traversalRes = await api("POST", "/api/projects/import", {
    profileId: profile.id,
    body: {
      gameSlug: "minecraft-java",
      name: "Traversal Pack",
      archiveBase64: zipWithRawEntryName("../evil.txt", Buffer.from("escape")).toString("base64"),
    },
  });
  assert.equal(traversalRes.status, 400);
  assert.equal(traversalRes.data.error.code, "INVALID_ARCHIVE");

  const driveRes = await api("POST", "/api/projects/import", {
    profileId: profile.id,
    body: {
      gameSlug: "minecraft-java",
      name: "Drive Pack",
      archiveBase64: zipWithRawEntryName("C:/Windows/win.ini", Buffer.from("escape")).toString("base64"),
    },
  });
  assert.equal(driveRes.status, 400);
  assert.equal(driveRes.data.error.code, "INVALID_ARCHIVE");

  const bomb = new AdmZip();
  bomb.addFile("big.txt", Buffer.alloc(2 * 1024 * 1024, 0));
  const bombRes = await api("POST", "/api/projects/import", {
    profileId: profile.id,
    body: { gameSlug: "minecraft-java", name: "Bomb Pack", archiveBase64: bomb.toBuffer().toString("base64") },
  });
  assert.equal(bombRes.status, 400);
  assert.ok(["ARCHIVE_TOO_LARGE", "INVALID_ARCHIVE"].includes(bombRes.data.error.code), JSON.stringify(bombRes.data));

  const folder = await api("POST", "/api/uploads/folder", {
    profileId: profile.id,
    body: {
      name: "Unsafe Folder",
      files: [
        { path: "../evil.txt", base64: Buffer.from("escape").toString("base64") },
        { path: "C:/Windows/win.ini", base64: Buffer.from("escape").toString("base64") },
        { path: "safe/ok.txt", base64: Buffer.from("ok").toString("base64") },
      ],
    },
  });
  assert.equal(folder.status, 201, JSON.stringify(folder.data));
  assert.equal(folder.data.inspection.supported, false);
  assert.ok(folder.data.inspection.errors.some((message: string) => message.includes("Unsafe path in folder")));
});

test("batch agent shims resolve to direct executables and reject shell metacharacters", async () => {
  const dir = path.join(tempDir, "batch-agent");
  const nodeModules = path.join(dir, "node_modules", "fake");
  await fsp.mkdir(nodeModules, { recursive: true });
  const cli = path.join(nodeModules, "cli.js");
  const outFile = path.join(dir, "args.json");
  await fsp.writeFile(
    cli,
    `const fs = require("fs"); fs.writeFileSync(${JSON.stringify(outFile)}, JSON.stringify(process.argv.slice(2)));`,
    "utf8",
  );
  const shim = path.join(dir, "fake-agent.cmd");
  await fsp.writeFile(shim, `@echo off\r\n"%dp0%\\node_modules\\fake\\cli.js" %*\r\n`, "utf8");
  const resolved = resolveBatchShim(shim);
  assert.ok(resolved);
  assert.match(resolved!.executable, /node(\.exe)?$/i);
  assert.deepEqual(resolved!.argsPrefix, [cli]);
  const args = ['a" & echo INJECTED & "', "%PATH%", "100% done", "line1\nline2"];
  const child = spawnAgentProcess(shim, args, { cwd: dir });
  await new Promise<void>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", () => resolve());
  });
  assert.deepEqual(JSON.parse(await fsp.readFile(outFile, "utf8")), args);
  assert.equal(await fsp.stat(path.join(dir, "INJECTED")).catch(() => null), null);

  const unknown = path.join(dir, "unknown.cmd");
  await fsp.writeFile(unknown, `@echo off\r\necho %* > "%~dp0out.txt"\r\n`, "utf8");
  assert.throws(() => spawnAgentProcess(unknown, ['a" & echo INJECTED'], { cwd: dir }), /cannot contain quotes/);
  assert.throws(() => spawnAgentProcess(unknown, ["%PATH%"], { cwd: dir }), /%VARIABLE%/);
  const safe = spawnAgentProcess(unknown, ["hello & world", "100% done"], { cwd: dir });
  await new Promise<void>((resolve, reject) => {
    safe.on("error", reject);
    safe.on("close", () => resolve());
  });
  const out = await fsp.readFile(path.join(dir, "out.txt"), "utf8");
  assert.match(out, /hello & world/);
  assert.match(out, /100% done/);
  assert.equal(await fsp.stat(path.join(dir, "INJECTED")).catch(() => null), null);
});


test("Steam launch rejects non-numeric app ids and batch launchers reject unsafe arguments", async () => {
  const invalid = launchViaSteam("123&calc");
  assert.equal(invalid.ok, false);
  assert.match(invalid.message, /numeric/i);

  const dir = path.join(tempDir, "launcher-guard");
  await fsp.mkdir(dir, { recursive: true });
  const launcher = path.join(dir, "launcher.cmd");
  await fsp.writeFile(launcher, "@echo off\r\nexit /b 0\r\n", "utf8");
  const unsafe = spawnDetached(launcher, ['a" & echo INJECTED & "'], dir);
  assert.equal(unsafe.ok, false);
  assert.match(unsafe.message, /unsupported characters/i);
  const percent = spawnDetached(launcher, ["%PATH%"], dir);
  assert.equal(percent.ok, false);
  assert.match(percent.message, /unsupported characters/i);
});


test("corrupt project metadata is reported without crashing or losing the previous manifest", async () => {
  const { profile } = await createProfile("Corrupt Metadata", "corrupt_metadata", "corrupt-metadata-password-1");
  const created = await api("POST", "/api/projects", {
    profileId: profile.id,
    body: { name: "Corrupt Manifest Pack", gameSlug: "minecraft-java", description: "Recovery test" },
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const projectId = created.data.project.id as string;
  const written = await api("PUT", `/api/projects/${projectId}/files`, {
    profileId: profile.id,
    body: { path: "mashforge.mod.json", content: "{ not valid json" },
  });
  assert.equal(written.status, 200, JSON.stringify(written.data));
  const detail = await api("GET", `/api/projects/${projectId}`, { profileId: profile.id });
  assert.equal(detail.status, 200, JSON.stringify(detail.data));
  assert.equal(detail.data.project.manifest.name, "Corrupt Manifest Pack");
  const validation = await api("POST", `/api/projects/${projectId}/validate`, { profileId: profile.id, body: {} });
  assert.equal(validation.status, 200, JSON.stringify(validation.data));
  assert.equal(validation.data.ok, false);
  assert.ok(validation.data.errors.some((message: string) => message.includes("not valid JSON")));
});

test("uninstall recovers when a backup file is missing and duplicate installs do not stack records", async () => {
  const { profile } = await createProfile("Recovery Tester", "recovery_tester", "recovery-tester-password-1");
  const gameDir = path.join(tempDir, "recovery-game");
  await fsp.mkdir(path.join(gameDir, ".minecraft"), { recursive: true });
  const configured = await api("PATCH", "/api/library/games/minecraft-java", {
    profileId: profile.id,
    body: { installPath: gameDir },
  });
  assert.equal(configured.status, 200, JSON.stringify(configured.data));
  const created = await api("POST", "/api/projects", {
    profileId: profile.id,
    body: { name: "Recovery Pack", gameSlug: "minecraft-java", description: "Recovery test" },
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const projectId = created.data.project.id as string;
  const first = await api("POST", `/api/projects/${projectId}/install`, { profileId: profile.id, body: {} });
  assert.equal(first.status, 200, JSON.stringify(first.data));
  const second = await api("POST", `/api/projects/${projectId}/install`, { profileId: profile.id, body: {} });
  assert.equal(second.status, 200, JSON.stringify(second.data));
  const detail = await api("GET", `/api/projects/${projectId}`, { profileId: profile.id });
  const install = detail.data.install;
  assert.ok(install?.backupDir, "install should record a backup directory");
  const installedList = await api("GET", "/api/mods/installed", { profileId: profile.id });
  assert.equal(installedList.data.installs.filter((item: any) => item.projectId === projectId).length, 1);
  await fsp.rm(install.backupDir, { recursive: true, force: true });
  const uninstalled = await api("POST", `/api/projects/${projectId}/uninstall`, { profileId: profile.id, body: {} });
  assert.equal(uninstalled.status, 200, JSON.stringify(uninstalled.data));
  const after = await api("GET", `/api/projects/${projectId}`, { profileId: profile.id });
  assert.equal(after.data.install, null);
});

test("store marks interrupted installs as failed on restart", async () => {
  const dataDir = path.join(tempDir, "restart-data");
  await fsp.mkdir(dataDir, { recursive: true });
  const profileId = "profile-restart";
  const db = {
    version: 1,
    profiles: [{ id: profileId, name: "Restart Tester", handle: "restart_tester", avatarColor: "#123456", avatarEmoji: "R", createdAt: new Date().toISOString() }],
    installsByProfile: {
      [profileId]: [
        {
          slug: "interrupted-pack",
          version: "1.0.0",
          status: "installing",
          installedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          sizeBytes: 0,
          path: path.join(dataDir, "installs", profileId, "interrupted-pack"),
          manifest: [],
          progress: 40,
          step: "Applying recipe",
        },
      ],
    },
  };
  await fsp.writeFile(path.join(dataDir, "mashforge-db.json"), JSON.stringify(db), "utf8");
  const store = new Store({ dataDir, seedDir: path.join(repoRoot, "server", "__tests__", "fixtures", "seed") });
  await store.init();
  try {
    const installs = store.getInstalls(profileId);
    assert.equal(installs.length, 1);
    assert.equal(installs[0].status, "failed");
    assert.equal(installs[0].step, "Interrupted");
    assert.equal(installs[0].progress, 0);
  } finally {
    await store.close();
  }
});
