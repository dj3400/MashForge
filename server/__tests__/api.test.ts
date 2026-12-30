process.env.MASHFORGE_DEMO_BOTS = "1";
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { WebSocket } from "ws";
import type {
  ArenaPlayer,
  ArenaState,
  DMMessage,
  Friend,
  FriendRequest,
  Game,
  InstallProgress,
  InstallRecord,
  Lobby,
  LobbyChatMessage,
  LobbyPlayer,
  LobbySummary,
  Mashup,
  Notification,
  Profile,
} from "../../shared/types";
import { parseAppManifestAcf, parseLibraryFoldersVdf, mergeLibrary, scanGames } from "../gameScan";
import { startServer, type StartedServer } from "../index";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

let server: StartedServer;
let tempDir: string;
let baseUrl: string;
let wsUrl: string;

let profileA: Profile;
let profileB: Profile;
let allGames: Game[] = [];
let allMashups: Mashup[] = [];
let multiplayerMashups: Mashup[] = [];
let singlePlayerMashup: Mashup | undefined;
let firstMashupSlug = "";

const openSockets: WsClient[] = [];
const sessionTokens = new Map<string, string>();

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function authHeader(profileId: string): string {
  const token = sessionTokens.get(profileId);
  return `Bearer ${token ?? `invalid-${profileId}`}`;
}

interface ApiResult<T> {
  status: number;
  data: T;
}

async function api<T = any>(
  method: string,
  route: string,
  opts: { profileId?: string | null; body?: unknown; rawBody?: string; headers?: Record<string, string> } = {},
): Promise<ApiResult<T>> {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (opts.profileId) headers.Authorization = authHeader(opts.profileId);
  let body: string | undefined;
  if (opts.rawBody !== undefined) {
    body = opts.rawBody;
    headers["Content-Type"] = headers["Content-Type"] ?? "application/json";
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

class WsClient {
  readonly ws: WebSocket;
  private queue: any[] = [];
  private waiters: {
    predicate: (msg: any) => boolean;
    resolve: (msg: any) => void;
    reject: (err: Error) => void;
    timer: NodeJS.Timeout;
  }[] = [];

  private constructor(url: string, protocols?: string[]) {
    this.ws = protocols ? new WebSocket(url, protocols) : new WebSocket(url);
    this.ws.on("message", (raw) => {
      let msg: any;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }
      for (let i = 0; i < this.waiters.length; i += 1) {
        const waiter = this.waiters[i];
        if (waiter.predicate(msg)) {
          this.waiters.splice(i, 1);
          clearTimeout(waiter.timer);
          waiter.resolve(msg);
          return;
        }
      }
      this.queue.push(msg);
      if (this.queue.length > 2000) this.queue.splice(0, this.queue.length - 2000);
    });
  }

  static async connect(url: string, profileId?: string): Promise<WsClient> {
    const token = profileId ? sessionTokens.get(profileId) : undefined;
    if (profileId && !token) throw new Error(`No session token for ${profileId}`);
    const client = token ? new WsClient(url, ["mashforge", token]) : new WsClient(url);
    await new Promise<void>((resolve, reject) => {
      const onOpen = () => {
        client.ws.off("error", onError);
        resolve();
      };
      const onError = (err: Error) => {
        client.ws.off("open", onOpen);
        reject(err);
      };
      client.ws.once("open", onOpen);
      client.ws.once("error", onError);
    });
    openSockets.push(client);
    return client;
  }

  send(event: unknown): void {
    this.ws.send(JSON.stringify(event));
  }

  waitFor<T = any>(predicate: (msg: any) => boolean, timeoutMs = 6000, label = "message"): Promise<T> {
    const index = this.queue.findIndex(predicate);
    if (index >= 0) {
      const [msg] = this.queue.splice(index, 1);
      return Promise.resolve(msg as T);
    }
    return new Promise<T>((resolve, reject) => {
      const waiter = {
        predicate,
        resolve: resolve as (msg: any) => void,
        reject,
        timer: setTimeout(() => {
          const i = this.waiters.indexOf(waiter);
          if (i >= 0) this.waiters.splice(i, 1);
          reject(new Error(`Timed out waiting for ${label}; queued: ${this.queue.map((m) => `${m.type}${m.profileId ? `(${m.profileId.slice(0, 8)}:${m.status})` : ""}`).join(",")}`));
        }, timeoutMs),
      };
      this.waiters.push(waiter);
    });
  }

  waitForType<T = any>(type: string, timeoutMs = 6000, extra?: (msg: any) => boolean): Promise<T> {
    return this.waitFor<T>((msg) => msg && msg.type === type && (!extra || extra(msg)), timeoutMs, type);
  }

  close(): void {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

before(async () => {
  tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), "mashforge-api-test-"));
  server = await startServer({
    port: 0,
    host: "127.0.0.1",
    dataDir: path.join(tempDir, "data"),
    seedDir: process.env.MASHFORGE_TEST_SEED_DIR || path.join(repoRoot, "server", "__tests__", "fixtures", "seed"),
    scanRoots: { steam: [], epic: [], gog: [], riot: [], xbox: [] }, env: { ...process.env, EPIC_STATE_DIR: "", LOCALAPPDATA: "" },
    quiet: true,
  });
  baseUrl = server.url;
  wsUrl = `${server.url.replace(/^http/, "ws")}/ws`;
});

after(async () => {
  for (const client of openSockets) client.close();
  if (server) await server.close();
  if (tempDir) await fsp.rm(tempDir, { recursive: true, force: true });
});

test("health, initial profiles, and NO_PROFILE errors", async () => {
  const health = await api("GET", "/api/health");
  assert.equal(health.status, 200);
  assert.equal(health.data.ok, true);
  assert.equal(typeof health.data.version, "string");
  assert.equal(typeof health.data.time, "string");

  const profiles = await api("GET", "/api/profiles");
  assert.equal(profiles.status, 200);
  assert.deepEqual(profiles.data.profiles, []);

  const meNoHeader = await api("GET", "/api/me");
  assert.equal(meNoHeader.status, 401);
  assert.equal(meNoHeader.data.error.code, "UNAUTHENTICATED");

  const libraryNoHeader = await api("GET", "/api/library");
  assert.equal(libraryNoHeader.status, 401);
  assert.equal(libraryNoHeader.data.error.code, "UNAUTHENTICATED");

  const badProfile = await api("GET", "/api/me", { profileId: "not-a-real-profile" });
  assert.equal(badProfile.status, 401);
  assert.equal(badProfile.data.error.code, "INVALID_SESSION");

  const unknownApi = await api("GET", "/api/nope");
  assert.equal(unknownApi.status, 404);
  assert.equal(unknownApi.data.error.code, "NOT_FOUND");

  const badJson = await api("POST", "/api/profiles", { rawBody: "{not json" });
  assert.equal(badJson.status, 400);
  assert.equal(badJson.data.error.code, "INVALID_JSON");
});

test("create profile, me, settings, and seeded social state", async () => {
  const created = await api("POST", "/api/profiles", { body: { name: "Avery Tester", handle: "avery_test" } });
  assert.equal(created.status, 201);
  profileA = created.data.profile;
  assert.ok(created.data.sessionToken);
  sessionTokens.set(profileA.id, created.data.sessionToken);
  assert.ok(profileA.id);
  assert.equal(profileA.handle, "avery_test");
  assert.equal(profileA.isBot, false);
  assert.ok(profileA.friendCode);

  const dup = await api("POST", "/api/profiles", { body: { name: "Copycat", handle: "avery_test" } });
  assert.equal(dup.status, 409);
  assert.equal(dup.data.error.code, "HANDLE_TAKEN");

  const invalid = await api("POST", "/api/profiles", { body: { name: "" } });
  assert.equal(invalid.status, 400);

  const botHandle = await api("POST", "/api/profiles", { body: { name: "Fake Maya", handle: "maya" } });
  assert.equal(botHandle.status, 409);

  const me = await api("GET", "/api/me", { profileId: profileA.id });
  assert.equal(me.status, 200);
  assert.equal(me.data.profile.id, profileA.id);
  assert.equal(me.data.settings.demoLibrary, true);
  assert.ok(Array.isArray(me.data.notifications));
  assert.ok(
    me.data.notifications.some((n: Notification) => n.type === "friend" && n.title.includes("Juno")),
    "new profile should get a friend-request notification from Juno",
  );

  const patched = await api("PATCH", "/api/me", {
    profileId: profileA.id,
    body: { bio: "Testing things", avatarEmoji: "🐼" },
  });
  assert.equal(patched.status, 200);
  assert.equal(patched.data.profile.bio, "Testing things");
  assert.equal(patched.data.profile.avatarEmoji, "🐼");

  const settings = await api("PATCH", "/api/settings", {
    profileId: profileA.id,
    body: { defaultMaxPlayers: 999, reduceMotion: true, region: "eu-west" },
  });
  assert.equal(settings.status, 200);
  assert.equal(settings.data.settings.defaultMaxPlayers, 256);
  assert.equal(settings.data.settings.reduceMotion, true);
  assert.equal(settings.data.settings.region, "eu-west");

  const badSettings = await api("PATCH", "/api/settings", { profileId: profileA.id, body: { region: "mars" } });
  assert.equal(badSettings.status, 400);

  const resetSettings = await api("PATCH", "/api/settings", {
    profileId: profileA.id,
    body: { defaultMaxPlayers: 16, reduceMotion: false, region: "auto" },
  });
  assert.equal(resetSettings.data.settings.defaultMaxPlayers, 16);

  const list = await api("GET", "/api/profiles");
  assert.equal(list.data.profiles.length, 1);
  assert.equal(list.data.profiles[0].id, profileA.id);
  assert.ok(list.data.profiles.every((p: Profile) => !p.isBot));
});

test("home, catalog, search, filters, and mashup detail", async () => {
  const home = await api("GET", "/api/home", { profileId: profileA.id });
  assert.equal(home.status, 200);
  assert.ok(home.data.featured.length > 0);
  assert.ok(home.data.picks.length > 0);
  assert.ok(home.data.new.length > 0);
  assert.ok(home.data.multiplayer.length > 0);
  assert.ok(home.data.games.length > 0);
  assert.ok(home.data.stats.mashups >= 6);
  assert.ok(home.data.stats.lobbies >= 3);
  assert.ok(home.data.stats.online >= 1);

  const catalogAll = await api("GET", "/api/catalog?limit=100", { profileId: profileA.id });
  assert.equal(catalogAll.status, 200);
  allMashups = catalogAll.data.items;
  assert.ok(allMashups.length >= 6);
  assert.equal(catalogAll.data.total, allMashups.length);
  multiplayerMashups = allMashups.filter((m) => m.multiplayer !== null);
  singlePlayerMashup = allMashups.find((m) => m.multiplayer === null);
  assert.ok(multiplayerMashups.length >= 3, "need at least 3 multiplayer mashups");
  firstMashupSlug = allMashups[0].slug;

  const paged = await api("GET", "/api/catalog?limit=5&offset=1", { profileId: profileA.id });
  assert.equal(paged.data.items.length, Math.min(5, allMashups.length - 1));
  assert.equal(paged.data.items[0].slug, allMashups[1].slug);

  const first = allMashups[0];
  const searchTerm = first.title.split(/\s+/)[0];
  const search = await api("GET", `/api/catalog?search=${encodeURIComponent(searchTerm)}`, { profileId: profileA.id });
  assert.ok(search.data.items.some((m: Mashup) => m.slug === first.slug));

  const mp = await api("GET", "/api/catalog?multiplayer=1&limit=100", { profileId: profileA.id });
  assert.ok(mp.data.items.length > 0);
  assert.ok(mp.data.items.every((m: Mashup) => m.multiplayer !== null));

  const byGame = await api("GET", `/api/catalog?game=${encodeURIComponent(first.games[0].slug)}&limit=100`, { profileId: profileA.id });
  assert.ok(byGame.data.items.length > 0);
  assert.ok(byGame.data.items.every((m: Mashup) => m.games.some((g) => g.slug === first.games[0].slug)));

  const sortedAz = await api("GET", "/api/catalog?sort=az&limit=100", { profileId: profileA.id });
  const titles = sortedAz.data.items.map((m: Mashup) => m.title);
  assert.deepEqual(titles, [...titles].sort((a, b) => a.localeCompare(b)));

  const sortedNew = await api("GET", "/api/catalog?sort=new&limit=100", { profileId: profileA.id });
  const dates = sortedNew.data.items.map((m: Mashup) => m.publishedAt);
  assert.deepEqual(dates, [...dates].sort((a, b) => b.localeCompare(a)));

  const detail = await api("GET", `/api/mashups/${first.slug}`, { profileId: profileA.id });
  assert.equal(detail.status, 200);
  assert.equal(detail.data.mashup.slug, first.slug);
  assert.ok(Array.isArray(detail.data.related));
  assert.ok(detail.data.related.length <= 4);
  assert.ok(Array.isArray(detail.data.lobbies));

  const missing = await api("GET", "/api/mashups/definitely-not-a-mashup");
  assert.equal(missing.status, 404);
  assert.equal(missing.data.error.code, "MASHUP_NOT_FOUND");
});

test("games library: demo library, scan, manual add/remove, demoLibrary setting", async () => {
  const games = await api("GET", "/api/games", { profileId: profileA.id });
  assert.equal(games.status, 200);
  allGames = games.data.games;
  assert.ok(allGames.length >= 8);
  assert.ok(games.data.installedCount >= 8);
  const demo = allGames.filter((g) => g.installed && g.source === "demo");
  assert.equal(demo.length, 8);
  assert.ok(demo.every((g) => g.installPath === "Demo library"));

  const scan = await api("POST", "/api/library/scan", { profileId: profileA.id });
  assert.equal(scan.status, 200);
  assert.equal(scan.data.demo, 8);
  assert.equal(scan.data.detected, 0);
  assert.ok(Array.isArray(scan.data.games));

  const target = demo[0];
  const added = await api("POST", "/api/library/games", {
    profileId: profileA.id,
    body: { slug: target.slug, path: "C:\\Games\\Test" },
  });
  assert.equal(added.status, 201);
  assert.equal(added.data.game.source, "manual");
  assert.equal(added.data.game.installPath, "C:\\Games\\Test");
  assert.equal(added.data.game.installed, true);

  const afterAdd = await api("GET", "/api/games", { profileId: profileA.id });
  const manualGame = afterAdd.data.games.find((g: Game) => g.slug === target.slug);
  assert.equal(manualGame.source, "manual");

  const removed = await api("DELETE", `/api/library/games/${target.slug}`, { profileId: profileA.id });
  assert.equal(removed.status, 200);
  const afterRemove = await api("GET", "/api/games", { profileId: profileA.id });
  const removedGame = afterRemove.data.games.find((g: Game) => g.slug === target.slug);
  assert.equal(removedGame.installed, false);

  const custom = await api("POST", "/api/library/games", {
    profileId: profileA.id,
    body: { name: "My Indie Gem", path: "D:\\Indie" },
  });
  assert.equal(custom.status, 201);
  assert.equal(custom.data.game.slug, "my-indie-gem");
  assert.equal(custom.data.game.source, "manual");
  const customList = await api("GET", "/api/games", { profileId: profileA.id });
  assert.ok(customList.data.games.some((g: Game) => g.slug === "my-indie-gem" && g.installed));
  const delCustom = await api("DELETE", "/api/library/games/my-indie-gem", { profileId: profileA.id });
  assert.equal(delCustom.status, 200);
  const afterCustom = await api("GET", "/api/games", { profileId: profileA.id });
  assert.ok(!afterCustom.data.games.some((g: Game) => g.slug === "my-indie-gem"));

  const rescan = await api("POST", "/api/library/scan", { profileId: profileA.id });
  assert.equal(rescan.data.demo, 8);
  assert.equal(rescan.data.games.find((g: Game) => g.slug === target.slug).source, "demo");

  const badAdd = await api("POST", "/api/library/games", { profileId: profileA.id, body: {} });
  assert.equal(badAdd.status, 400);

  const off = await api("PATCH", "/api/settings", { profileId: profileA.id, body: { demoLibrary: false } });
  assert.equal(off.data.settings.demoLibrary, false);
  const noDemo = await api("GET", "/api/games", { profileId: profileA.id });
  assert.equal(noDemo.data.games.filter((g: Game) => g.installed).length, 0);
  await api("PATCH", "/api/settings", { profileId: profileA.id, body: { demoLibrary: true } });
  const backOn = await api("GET", "/api/games", { profileId: profileA.id });
  assert.equal(backOn.data.games.filter((g: Game) => g.installed && g.source === "demo").length, 8);
});

test("install flow: WS progress, staging files, update, favorite, launch, uninstall", async () => {
  const mashup = allMashups[0];
  const ws = await WsClient.connect(wsUrl, profileA.id);
  const hello = await ws.waitForType("hello");
  assert.equal(hello.profileId, profileA.id);

  const install = await api("POST", `/api/library/${mashup.slug}/install`, { profileId: profileA.id });
  assert.equal(install.status, 202);
  assert.equal(install.data.install.status, "installing");
  assert.equal(install.data.install.slug, mashup.slug);

  const dup = await api("POST", `/api/library/${mashup.slug}/install`, { profileId: profileA.id });
  assert.equal(dup.status, 200);
  assert.equal(dup.data.install.status, "installing");

  const progressEvents: InstallProgress[] = [];
  let done: InstallRecord | null = null;
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline && !done) {
    const msg = await ws.waitFor(
      (m) => m.type === "install:progress" || m.type === "install:done",
      Math.max(500, deadline - Date.now()),
      "install event",
    );
    if (msg.type === "install:progress") progressEvents.push(msg.progress as InstallProgress);
    if (msg.type === "install:done") done = msg.install as InstallRecord;
  }
  assert.ok(done, "install:done should arrive");
  assert.equal(done!.status, "installed");
  assert.equal(done!.version, mashup.version);
  assert.ok(progressEvents.length >= 3, "expected multiple progress events");
  assert.ok(progressEvents.some((p) => p.status === "installing" && p.progress > 0 && p.progress < 100));
  assert.equal(progressEvents[progressEvents.length - 1].progress, 100);

  const staging = path.join(tempDir, "data", "installs", profileA.id, mashup.slug);
  assert.ok(fs.existsSync(path.join(staging, "recipe.json")));
  assert.ok(fs.existsSync(path.join(staging, "manifest.json")));
  assert.ok(fs.existsSync(path.join(staging, "README.txt")));
  const manifest = JSON.parse(fs.readFileSync(path.join(staging, "manifest.json"), "utf8"));
  assert.equal(manifest.slug, mashup.slug);
  assert.ok(manifest.files.length >= 3);
  assert.ok(done!.manifest.includes("recipe.json"));
  assert.ok(done!.manifest.includes("manifest.json"));
  assert.ok(done!.manifest.includes("README.txt"));
  assert.equal(done!.path, staging);
  const readme = fs.readFileSync(path.join(staging, "README.txt"), "utf8");
  assert.ok(readme.includes(mashup.title));

  const again = await api("POST", `/api/library/${mashup.slug}/install`, { profileId: profileA.id });
  assert.equal(again.status, 200);
  assert.equal(again.data.install.status, "installed");

  const lib = await api("GET", "/api/library", { profileId: profileA.id });
  assert.ok(lib.data.installs.some((i: InstallRecord) => i.slug === mashup.slug && i.status === "installed"));

  const update = await api("POST", `/api/library/${mashup.slug}/update`, { profileId: profileA.id });
  assert.equal(update.status, 202);
  assert.equal(update.data.install.status, "installing");
  const done2 = await ws.waitForType<{ install: InstallRecord }>("install:done", 12000);
  assert.equal(done2.install.status, "installed");

  const fav = await api("POST", `/api/library/${mashup.slug}/favorite`, {
    profileId: profileA.id,
    body: { favorite: true },
  });
  assert.deepEqual(fav.data.favorites, [mashup.slug]);
  const unfav = await api("POST", `/api/library/${mashup.slug}/favorite`, {
    profileId: profileA.id,
    body: { favorite: false },
  });
  assert.deepEqual(unfav.data.favorites, []);

  const launch = await api("POST", `/api/library/${mashup.slug}/launch`, { profileId: profileA.id, body: {} });
  assert.equal(launch.status, 200);
  assert.equal(launch.data.mode, "arena");
  assert.ok(launch.data.arenaId);
  const lib2 = await api("GET", "/api/library", { profileId: profileA.id });
  assert.equal(lib2.data.recent[0].slug, mashup.slug);
  await api("POST", `/api/arena/${launch.data.arenaId}/leave`, { profileId: profileA.id });

  const uninstall = await api("POST", `/api/library/${mashup.slug}/uninstall`, { profileId: profileA.id });
  assert.equal(uninstall.status, 200);
  assert.equal(fs.existsSync(staging), false);
  const lib3 = await api("GET", "/api/library", { profileId: profileA.id });
  assert.ok(!lib3.data.installs.some((i: InstallRecord) => i.slug === mashup.slug));
  const uninstallAgain = await api("POST", `/api/library/${mashup.slug}/uninstall`, { profileId: profileA.id });
  assert.equal(uninstallAgain.status, 404);

  ws.close();
});

test("create: instructions, draft, publish, catalog visibility, install, delete", async () => {
  const gameSlugs = allGames.slice(0, 2).map((g) => g.slug);
  const instructions = await api("POST", "/api/create/instructions", {
    profileId: profileA.id,
    body: { gameSlugs, mode: "mash", brief: "Make it rain cheese" },
  });
  assert.equal(instructions.status, 200);
  assert.equal(instructions.data.mode, "mash");
  assert.equal(instructions.data.games.length, 2);
  const text: string = instructions.data.text;
  assert.ok(text.includes("Mash with AI"));
  assert.ok(text.includes("Make it rain cheese"));
  for (const game of instructions.data.games as Game[]) assert.ok(text.includes(game.name));
  assert.ok(text.toLowerCase().includes("recipe"));
  assert.ok(text.toLowerCase().includes("test locally"));
  assert.ok(text.toLowerCase().includes("publish"));
  assert.ok(text.includes("POST /api/create/drafts"));
  assert.ok(text.includes("POST /api/my-mashups/"));

  const modInstructions = await api("POST", "/api/create/instructions", {
    profileId: profileA.id,
    body: { gameSlugs: [gameSlugs[0]], mode: "mod" },
  });
  assert.equal(modInstructions.status, 200);
  assert.ok(modInstructions.data.text.includes("Mod with AI"));

  const badMode = await api("POST", "/api/create/instructions", {
    profileId: profileA.id,
    body: { gameSlugs, mode: "mod" },
  });
  assert.equal(badMode.status, 400);

  const unknownGame = await api("POST", "/api/create/instructions", {
    profileId: profileA.id,
    body: { gameSlugs: ["not-a-game"], mode: "mod" },
  });
  assert.equal(unknownGame.status, 404);

  const remix = await api("POST", "/api/create/instructions", {
    profileId: profileA.id,
    body: { gameSlugs, mode: "mash", remixOf: firstMashupSlug },
  });
  assert.equal(remix.status, 200);
  assert.ok(remix.data.sourceMashup);
  assert.ok(remix.data.text.includes("Remix source"));

  const title = "Test Mashup Deluxe";
  const draft = await api("POST", "/api/create/drafts", {
    profileId: profileA.id,
    body: { title, tagline: "Cheese falls from the sky", brief: "A cheesy mashup for testing.", gameSlugs },
  });
  assert.equal(draft.status, 201);
  const mashup: Mashup = draft.data.mashup;
  assert.equal(mashup.slug, "test-mashup-deluxe");
  assert.equal(mashup.status, "draft");
  assert.equal(mashup.source, "local");
  assert.equal(mashup.userCreated, true);
  assert.equal(mashup.creator.id, profileA.id);
  assert.ok(mashup.cover.startsWith("/media/covers/"));
  assert.ok(mashup.recipe.steps.length >= 3);
  assert.ok(mashup.multiplayer);

  const mine = await api("GET", "/api/my-mashups", { profileId: profileA.id });
  assert.ok(mine.data.items.some((m: Mashup) => m.slug === mashup.slug));

  const hidden = await api("GET", `/api/catalog?search=${encodeURIComponent(title)}`, { profileId: profileA.id });
  assert.ok(!hidden.data.items.some((m: Mashup) => m.slug === mashup.slug));
  const hiddenDetail = await api("GET", `/api/mashups/${mashup.slug}`);
  assert.equal(hiddenDetail.status, 404);

  const published = await api("POST", `/api/my-mashups/${mashup.slug}/publish`, { profileId: profileA.id });
  assert.equal(published.status, 200);
  assert.equal(published.data.mashup.status, "live");

  const visible = await api("GET", `/api/catalog?search=${encodeURIComponent(title)}`, { profileId: profileA.id });
  assert.ok(visible.data.items.some((m: Mashup) => m.slug === mashup.slug));
  const detail = await api("GET", `/api/mashups/${mashup.slug}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.data.mashup.title, title);

  const other = await api("POST", "/api/profiles", { body: { name: "Second Player", handle: "second_player" } });
  assert.equal(other.status, 201);
  profileB = other.data.profile;
  sessionTokens.set(profileB.id, other.data.sessionToken);
  const forbidden = await api("POST", `/api/my-mashups/${mashup.slug}/publish`, { profileId: profileB.id });
  assert.equal(forbidden.status, 404);

  const install = await api("POST", `/api/library/${mashup.slug}/install`, { profileId: profileA.id });
  assert.equal(install.status, 202);
  let installed = false;
  for (let i = 0; i < 80 && !installed; i += 1) {
    await sleep(100);
    const lib = await api("GET", "/api/library", { profileId: profileA.id });
    installed = lib.data.installs.some((r: InstallRecord) => r.slug === mashup.slug && r.status === "installed");
  }
  assert.ok(installed, "published local mashup should install");
  await api("POST", `/api/library/${mashup.slug}/uninstall`, { profileId: profileA.id });

  const deleted = await api("DELETE", `/api/my-mashups/${mashup.slug}`, { profileId: profileA.id });
  assert.equal(deleted.status, 200);
  const gone = await api("GET", `/api/catalog?search=${encodeURIComponent(title)}`, { profileId: profileA.id });
  assert.ok(!gone.data.items.some((m: Mashup) => m.slug === mashup.slug));
});

test("lobbies: seeded bot lobbies, create, join, ready, chat, patch, voice, invite, start, kick, close", async () => {
  const publicList = await api("GET", "/api/lobbies?visibility=public", { profileId: profileA.id });
  assert.equal(publicList.status, 200);
  const botNames = ["Maya", "Ives", "Tomas", "Kital", "Juno", "Rook"];
  const botLobbies = publicList.data.lobbies.filter((l: LobbySummary) => botNames.includes(l.hostName));
  assert.ok(botLobbies.length >= 3, "expected 3 seeded bot lobbies");
  for (const summary of botLobbies.slice(0, 3)) {
    assert.match(summary.code, /^[a-z]+-[a-z]+-[a-z0-9]{4}$/);
    assert.equal(summary.visibility, "public");
    assert.ok(summary.playerCount >= 2 && summary.playerCount <= 5);
    const detail = await api("GET", `/api/lobbies/${summary.id}`);
    assert.equal(detail.status, 200);
    assert.ok(detail.data.lobby.chat.length > 0);
    assert.ok(detail.data.lobby.players.every((p: LobbyPlayer) => p.id.startsWith("bot-")));
  }

  const mpMashup = multiplayerMashups[0];
  const created = await api("POST", "/api/lobbies", {
    profileId: profileA.id,
    body: { mashupSlug: mpMashup.slug, maxPlayers: 9999 },
  });
  assert.equal(created.status, 201);
  const lobby: Lobby = created.data.lobby;
  assert.match(lobby.code, /^[a-z]+-[a-z]+-[a-z0-9]{4}$/);
  assert.equal(lobby.visibility, "private");
  assert.equal(lobby.status, "waiting");
  assert.equal(lobby.maxPlayers, mpMashup.multiplayer!.maxPlayers);
  assert.equal(lobby.hostId, profileA.id);
  assert.equal(lobby.players.length, 1);
  assert.equal(lobby.players[0].isHost, true);
  assert.equal(lobby.name, `${mpMashup.title} with friends`);

  if (singlePlayerMashup) {
    const bad = await api("POST", "/api/lobbies", {
      profileId: profileA.id,
      body: { mashupSlug: singlePlayerMashup.slug },
    });
    assert.equal(bad.status, 400);
    assert.equal(bad.data.error.code, "MASHUP_NOT_MULTIPLAYER");
  }
  const missing = await api("POST", "/api/lobbies", { profileId: profileA.id, body: { mashupSlug: "nope-nope" } });
  assert.equal(missing.status, 404);

  const wsA = await WsClient.connect(wsUrl, profileA.id);
  await wsA.waitForType("hello");
  wsA.send({ type: "lobby:subscribe", lobbyId: lobby.id });
  const initialUpdate = await wsA.waitForType("lobby:update", 3000, (m) => m.lobby.id === lobby.id);
  assert.equal(initialUpdate.lobby.players.length, 1);

  const joined = await api("POST", "/api/lobbies/join", {
    profileId: profileB.id,
    body: { code: lobby.code.toUpperCase() },
  });
  assert.equal(joined.status, 200);
  assert.equal(joined.data.lobby.players.length, 2);
  assert.ok(joined.data.lobby.chat.some((c: LobbyChatMessage) => c.system && c.text.includes(profileB.name)));
  const broadcast = await wsA.waitForType(
    "lobby:update",
    3000,
    (m) => m.lobby.id === lobby.id && m.lobby.players.length === 2,
  );
  assert.equal(broadcast.lobby.players.length, 2);

  const rejoin = await api("POST", "/api/lobbies/join", { profileId: profileB.id, body: { lobbyId: lobby.id } });
  assert.equal(rejoin.status, 200);
  assert.equal(rejoin.data.lobby.players.length, 2);

  const ready = await api("POST", `/api/lobbies/${lobby.id}/ready`, {
    profileId: profileB.id,
    body: { ready: true },
  });
  assert.equal(ready.status, 200);
  assert.equal(ready.data.lobby.players.find((p: LobbyPlayer) => p.id === profileB.id).ready, true);

  const chat = await api("POST", `/api/lobbies/${lobby.id}/chat`, {
    profileId: profileB.id,
    body: { text: "hello lobby!" },
  });
  assert.equal(chat.status, 201);
  assert.equal(chat.data.message.text, "hello lobby!");
  assert.equal(chat.data.message.fromId, profileB.id);
  const chatBroadcast = await wsA.waitForType(
    "lobby:chat",
    3000,
    (m) => m.lobbyId === lobby.id && m.message.text === "hello lobby!",
  );
  assert.equal(chatBroadcast.message.fromId, profileB.id);
  const longChat = await api("POST", `/api/lobbies/${lobby.id}/chat`, {
    profileId: profileB.id,
    body: { text: "x".repeat(260) },
  });
  assert.equal(longChat.data.message.text.length, 200);
  const emptyChat = await api("POST", `/api/lobbies/${lobby.id}/chat`, {
    profileId: profileB.id,
    body: { text: "   " },
  });
  assert.equal(emptyChat.status, 400);

  const notHostStart = await api("POST", `/api/lobbies/${lobby.id}/start`, { profileId: profileB.id });
  assert.equal(notHostStart.status, 403);
  assert.equal(notHostStart.data.error.code, "NOT_HOST");
  const notHostPatch = await api("PATCH", `/api/lobbies/${lobby.id}`, {
    profileId: profileB.id,
    body: { locked: true },
  });
  assert.equal(notHostPatch.status, 403);

  const patched = await api("PATCH", `/api/lobbies/${lobby.id}`, {
    profileId: profileA.id,
    body: { name: "Test Lobby", visibility: "public", maxPlayers: 1 },
  });
  assert.equal(patched.status, 200);
  assert.equal(patched.data.lobby.name, "Test Lobby");
  assert.equal(patched.data.lobby.visibility, "public");
  assert.equal(patched.data.lobby.maxPlayers, 2);

  await api("PATCH", `/api/lobbies/${lobby.id}`, { profileId: profileA.id, body: { locked: true } });
  const profileCCreated = await api("POST", "/api/profiles", { body: { name: "Third Player" } });
  const profileC = profileCCreated.data.profile as Profile;
  sessionTokens.set(profileC.id, profileCCreated.data.sessionToken);
  const lockedJoin = await api("POST", "/api/lobbies/join", {
    profileId: profileC.id,
    body: { code: lobby.code },
  });
  assert.equal(lockedJoin.status, 403);
  assert.equal(lockedJoin.data.error.code, "LOBBY_LOCKED");
  await api("PATCH", `/api/lobbies/${lobby.id}`, { profileId: profileA.id, body: { locked: false } });

  const fullJoin = await api("POST", "/api/lobbies/join", {
    profileId: profileC.id,
    body: { code: lobby.code },
  });
  assert.equal(fullJoin.status, 409);
  assert.equal(fullJoin.data.error.code, "LOBBY_FULL");
  await api("PATCH", `/api/lobbies/${lobby.id}`, { profileId: profileA.id, body: { maxPlayers: 8 } });

  const voice = await api("POST", `/api/lobbies/${lobby.id}/voice`, {
    profileId: profileB.id,
    body: { inVoice: true, muted: true },
  });
  assert.equal(voice.status, 200);
  const voicePlayer = voice.data.lobby.players.find((p: LobbyPlayer) => p.id === profileB.id);
  assert.equal(voicePlayer.inVoice, true);
  assert.equal(voicePlayer.muted, true);

  const invite = await api("POST", `/api/lobbies/${lobby.id}/invite`, {
    profileId: profileA.id,
    body: { friendId: "bot-maya" },
  });
  assert.equal(invite.status, 200);

  const started = await api("POST", `/api/lobbies/${lobby.id}/start`, { profileId: profileA.id });
  assert.equal(started.status, 200);
  assert.ok(started.data.arenaId);
  assert.equal(started.data.lobby.status, "playing");
  assert.equal(started.data.lobby.arenaId, started.data.arenaId);
  const startedEvent = await wsA.waitForType("lobby:started", 3000, (m) => m.lobbyId === lobby.id);
  assert.equal(startedEvent.arenaId, started.data.arenaId);
  assert.equal(startedEvent.mashupSlug, mpMashup.slug);

  const arenaState = await api("GET", `/api/arena/${started.data.arenaId}`, { profileId: profileA.id });
  assert.equal(arenaState.status, 200);
  const ids = arenaState.data.state.players.map((p: ArenaPlayer) => p.id);
  assert.ok(ids.includes(profileA.id));
  assert.ok(ids.includes(profileB.id));
  assert.equal(arenaState.data.state.lobbyId, lobby.id);

  const playingJoin = await api("POST", "/api/lobbies/join", {
    profileId: profileC.id,
    body: { code: lobby.code },
  });
  assert.equal(playingJoin.status, 409);
  assert.equal(playingJoin.data.error.code, "LOBBY_PLAYING");

  const kicked = await api("POST", `/api/lobbies/${lobby.id}/kick`, {
    profileId: profileA.id,
    body: { playerId: profileB.id },
  });
  assert.equal(kicked.status, 200);
  assert.equal(kicked.data.lobby.players.length, 1);
  assert.ok(kicked.data.lobby.chat.some((c: LobbyChatMessage) => c.text.includes("kicked")));

  const closedWait = wsA.waitForType("lobby:closed", 3000, (m) => m.lobbyId === lobby.id);
  const left = await api("POST", `/api/lobbies/${lobby.id}/leave`, { profileId: profileA.id });
  assert.equal(left.status, 200);
  const closedEvent = await closedWait;
  assert.equal(closedEvent.lobbyId, lobby.id);
  const gone = await api("GET", `/api/lobbies/${lobby.id}`);
  assert.equal(gone.status, 404);
  wsA.close();
});

test("lobby host transfer when the host leaves", async () => {
  const mpMashup = multiplayerMashups[0];
  const lobby = (
    await api("POST", "/api/lobbies", {
      profileId: profileA.id,
      body: { mashupSlug: mpMashup.slug, maxPlayers: 4 },
    })
  ).data.lobby as Lobby;
  const joined = await api("POST", "/api/lobbies/join", { profileId: profileB.id, body: { code: lobby.code } });
  assert.equal(joined.status, 200);
  const left = await api("POST", `/api/lobbies/${lobby.id}/leave`, { profileId: profileA.id });
  assert.equal(left.status, 200);
  const after = await api("GET", `/api/lobbies/${lobby.id}`);
  assert.equal(after.status, 200);
  assert.equal(after.data.lobby.hostId, profileB.id);
  assert.equal(after.data.lobby.players.length, 1);
  assert.equal(after.data.lobby.players[0].isHost, true);
  assert.ok(after.data.lobby.chat.some((c: LobbyChatMessage) => c.text.includes("now the host")));
  await api("POST", `/api/lobbies/${lobby.id}/leave`, { profileId: profileB.id });
  const gone = await api("GET", `/api/lobbies/${lobby.id}`);
  assert.equal(gone.status, 404);
});

test("arena solo: state, HTTP and WS input, dash, restart, leave", async () => {
  const solo = await api("POST", "/api/arena/solo", {
    profileId: profileA.id,
    body: { mashupSlug: firstMashupSlug },
  });
  assert.equal(solo.status, 201);
  const arenaId: string = solo.data.arenaId;
  const state: ArenaState = solo.data.state;
  assert.equal(state.id, arenaId);
  assert.equal(state.status, "countdown");
  assert.equal(state.players.length, 4);
  assert.equal(state.players.filter((p) => p.isBot).length, 3);
  assert.equal(state.players.filter((p) => !p.isBot).length, 1);
  assert.equal(state.orbs.length, 14);
  assert.equal(state.orbs.filter((o) => o.kind === "gold").length, 3);
  assert.equal(state.orbs.filter((o) => o.kind === "blue").length, 11);
  assert.ok(state.orbs.every((o) => o.value === (o.kind === "gold" ? 3 : 1)));
  assert.equal(state.durationMs, 180000);
  assert.equal(state.endsAt - state.startsAt, 180000);
  assert.ok(state.startsAt > Date.now() + 1500);
  assert.equal(state.leaderboard.length, 4);

  const ws = await WsClient.connect(wsUrl, profileA.id);
  await ws.waitForType("hello");
  ws.send({ type: "arena:input", arenaId, input: { right: true } });
  const wsState = await ws.waitForType<{ state: ArenaState }>(
    "arena:state",
    3000,
    (m) => m.state.id === arenaId,
  );
  assert.equal(wsState.state.id, arenaId);

  let playing: ArenaState | null = null;
  const deadline = Date.now() + 7000;
  while (Date.now() < deadline) {
    const res = await api("GET", `/api/arena/${arenaId}`, { profileId: profileA.id });
    if (res.data.state.status === "playing") {
      playing = res.data.state;
      break;
    }
    await sleep(120);
  }
  assert.ok(playing, "arena should enter playing state");
  const startX = playing!.players.find((p) => p.id === profileA.id)!.x;

  const inputRes = await api("POST", `/api/arena/${arenaId}/input`, {
    profileId: profileA.id,
    body: { input: { right: true } },
  });
  assert.equal(inputRes.status, 200);
  await sleep(400);
  await api("POST", `/api/arena/${arenaId}/input`, { profileId: profileA.id, body: { input: {} } });
  const afterMove = await api("GET", `/api/arena/${arenaId}`, { profileId: profileA.id });
  const moved = afterMove.data.state.players.find((p: ArenaPlayer) => p.id === profileA.id)!;
  assert.ok(moved.x > startX + 40, `expected x to increase (start ${startX}, now ${moved.x})`);
  assert.ok(moved.x <= 1600 - 18 + 0.01);
  assert.ok(afterMove.data.state.tick > playing!.tick);

  ws.send({ type: "arena:input", arenaId, input: { left: true } });
  await sleep(350);
  ws.send({ type: "arena:input", arenaId, input: {} });
  const afterWs = await api("GET", `/api/arena/${arenaId}`, { profileId: profileA.id });
  const movedLeft = afterWs.data.state.players.find((p: ArenaPlayer) => p.id === profileA.id)!;
  assert.ok(movedLeft.x < moved.x - 30, "expected WS input to move player left");

  const beforeDash = movedLeft.x;
  await api("POST", `/api/arena/${arenaId}/input`, {
    profileId: profileA.id,
    body: { input: { right: true, dash: true } },
  });
  await sleep(170);
  const duringDash = await api("GET", `/api/arena/${arenaId}`, { profileId: profileA.id });
  const dashPlayer = duringDash.data.state.players.find((p: ArenaPlayer) => p.id === profileA.id)!;
  assert.ok(
    dashPlayer.x - beforeDash > 55,
    `dash should cover more ground (moved ${dashPlayer.x - beforeDash})`,
  );
  await api("POST", `/api/arena/${arenaId}/input`, { profileId: profileA.id, body: { input: {} } });

  const restarted = await api("POST", `/api/arena/${arenaId}/restart`, { profileId: profileA.id });
  assert.equal(restarted.status, 200);
  assert.equal(restarted.data.state.status, "countdown");
  assert.equal(restarted.data.state.tick, 0);
  assert.ok(restarted.data.state.players.every((p: ArenaPlayer) => p.score === 0));
  assert.equal(restarted.data.state.orbs.length, 14);
  assert.equal(restarted.data.state.winnerId, null);

  const left = await api("POST", `/api/arena/${arenaId}/leave`, { profileId: profileA.id });
  assert.equal(left.status, 200);
  const gone = await api("GET", `/api/arena/${arenaId}`, { profileId: profileA.id });
  assert.equal(gone.status, 404);
  const missingInput = await api("POST", `/api/arena/${arenaId}/input`, {
    profileId: profileA.id,
    body: { input: { up: true } },
  });
  assert.equal(missingInput.status, 404);
  ws.close();
});

test("friends, requests, bot auto-accept, DMs, notifications", async () => {
  const friends = await api("GET", "/api/friends", { profileId: profileA.id });
  assert.equal(friends.status, 200);
  const names = friends.data.friends.map((f: Friend) => f.profile.name).sort();
  assert.deepEqual(names, ["Ives", "Maya", "Tomas"]);
  assert.ok(friends.data.friends.every((f: Friend) => f.online === true));
  assert.equal(friends.data.requests.length, 1);
  assert.equal(friends.data.requests[0].from.handle, "juno");
  assert.ok(friends.data.suggestions.some((p: Profile) => p.handle === "kital"));
  assert.ok(!friends.data.suggestions.some((p: Profile) => p.handle === "maya"));

  const ws = await WsClient.connect(wsUrl, profileA.id);
  await ws.waitForType("hello");

  const junoRequest = friends.data.requests[0] as FriendRequest;
  const accepted = await api("POST", `/api/friends/requests/${junoRequest.id}/accept`, {
    profileId: profileA.id,
  });
  assert.equal(accepted.status, 200);
  assert.equal(accepted.data.friend.profile.handle, "juno");
  const friendUpdate = await ws.waitForType(
    "friend:update",
    3000,
    (m) => m.friends.some((f: Friend) => f.profile.handle === "juno"),
  );
  assert.ok(friendUpdate.friends.some((f: Friend) => f.profile.handle === "juno"));
  assert.equal(friendUpdate.requests.length, 0);

  const reqKital = await api("POST", "/api/friends/request", {
    profileId: profileA.id,
    body: { handle: "@Kital" },
  });
  assert.equal(reqKital.status, 201);
  assert.equal(reqKital.data.request.status, "pending");
  const kitalUpdate = await ws.waitForType(
    "friend:update",
    5000,
    (m) => m.friends.some((f: Friend) => f.profile.handle === "kital"),
  );
  assert.ok(kitalUpdate.friends.some((f: Friend) => f.profile.handle === "kital"));
  const notifKital = await ws.waitForType(
    "notification",
    3000,
    (m) => typeof m.notification.title === "string" && m.notification.title.includes("Kital"),
  );
  assert.ok(notifKital.notification.title.includes("accepted"));

  const reqB = await api("POST", "/api/friends/request", {
    profileId: profileA.id,
    body: { handle: profileB.friendCode!.toLowerCase() },
  });
  assert.equal(reqB.status, 201);
  assert.equal(reqB.data.request.status, "pending");
  assert.equal(reqB.data.target.profile.id, profileB.id);
  const bFriends = await api("GET", "/api/friends", { profileId: profileB.id });
  const incoming = bFriends.data.requests.find((r: FriendRequest) => r.from.id === profileA.id);
  assert.ok(incoming, "profile B should see the incoming request");
  const bAccept = await api("POST", `/api/friends/requests/${incoming.id}/accept`, {
    profileId: profileB.id,
  });
  assert.equal(bAccept.status, 200);
  assert.equal(bAccept.data.friend.profile.id, profileA.id);
  const aFriends = await api("GET", "/api/friends", { profileId: profileA.id });
  assert.ok(aFriends.data.friends.some((f: Friend) => f.profile.id === profileB.id));

  const third = await api("POST", "/api/profiles", {
    body: { name: "Name Lookup Player", handle: "name_lookup_handle" },
  });
  assert.equal(third.status, 201);
  const reqByName = await api("POST", "/api/friends/request", {
    profileId: profileA.id,
    body: { handle: "Name Lookup Player" },
  });
  assert.equal(reqByName.status, 201);
  assert.equal(reqByName.data.request.toId, third.data.profile.id);
  assert.equal(reqByName.data.target.profile.id, third.data.profile.id);

  const searchByName = await api("GET", "/api/players/search?q=Name%20Lookup", { profileId: profileA.id });
  assert.equal(searchByName.status, 200);
  assert.ok(searchByName.data.players.some((p: any) => p.id === third.data.profile.id));
  const searchByCode = await api("GET", `/api/players/search?q=${encodeURIComponent(profileB.friendCode!)}`, { profileId: profileA.id });
  assert.equal(searchByCode.status, 200);
  const foundB = searchByCode.data.players.find((p: any) => p.id === profileB.id);
  assert.ok(foundB);
  assert.equal(foundB.relation, "friend");
  const searchByHandle = await api("GET", `/api/players/search?q=${encodeURIComponent(`@${profileB.handle}`)}`, { profileId: profileA.id });
  assert.equal(searchByHandle.status, 200);
  assert.ok(searchByHandle.data.players.some((p: any) => p.id === profileB.id));

  const dupReq = await api("POST", "/api/friends/request", {
    profileId: profileA.id,
    body: { handle: profileB.handle },
  });
  assert.equal(dupReq.status, 409);
  assert.equal(dupReq.data.error.code, "ALREADY_FRIENDS");

  const selfReq = await api("POST", "/api/friends/request", {
    profileId: profileA.id,
    body: { handle: profileA.handle },
  });
  assert.equal(selfReq.status, 400);

  const sent = await api("POST", "/api/dm/bot-maya", {
    profileId: profileA.id,
    body: { text: "hey Maya, want to play a round?" },
  });
  assert.equal(sent.status, 201);
  assert.equal(sent.data.message.fromId, profileA.id);
  assert.equal(sent.data.message.toId, "bot-maya");
  const echoed = await ws.waitForType("dm:message", 3000, (m) => m.message.id === sent.data.message.id);
  assert.equal(echoed.message.text, "hey Maya, want to play a round?");
  const reply = await ws.waitForType(
    "dm:message",
    5000,
    (m) => m.message.fromId === "bot-maya" && m.message.toId === profileA.id,
  );
  assert.ok(reply.message.text.length > 0);
  const thread = await api("GET", "/api/dm/bot-maya", { profileId: profileA.id });
  assert.ok(thread.data.messages.length >= 2);
  assert.equal(thread.data.messages[0].id, sent.data.message.id);
  assert.ok(thread.data.messages.every((m: DMMessage) => m.read === true));

  const dmB = await api("POST", `/api/dm/${profileB.id}`, {
    profileId: profileA.id,
    body: { text: "gg!" },
  });
  assert.equal(dmB.status, 201);
  const threadB = await api("GET", `/api/dm/${profileA.id}`, { profileId: profileB.id });
  assert.ok(threadB.data.messages.some((m: DMMessage) => m.text === "gg!"));

  const removed = await api("DELETE", `/api/friends/${profileB.id}`, { profileId: profileA.id });
  assert.equal(removed.status, 200);
  const afterRemove = await api("GET", "/api/friends", { profileId: profileA.id });
  assert.ok(!afterRemove.data.friends.some((f: Friend) => f.profile.id === profileB.id));

  const notifications = await api("GET", "/api/notifications", { profileId: profileA.id });
  assert.ok(notifications.data.notifications.length > 0);
  const readAll = await api("POST", "/api/notifications/read", { profileId: profileA.id, body: {} });
  assert.equal(readAll.status, 200);
  const afterRead = await api("GET", "/api/notifications", { profileId: profileA.id });
  assert.ok(afterRead.data.notifications.every((n: Notification) => n.read === true));
  ws.close();
});

test("websocket: hello, ping/pong, lobby subscribe, voice peers, signal relay, presence", async () => {
  const wsA = await WsClient.connect(wsUrl, profileA.id);
  const helloA = await wsA.waitForType("hello");
  assert.equal(helloA.profileId, profileA.id);
  assert.ok(helloA.online >= 1);

  wsA.send({ type: "ping", t: 123456 });
  const pong = await wsA.waitForType("pong");
  assert.equal(pong.t, 123456);

  const wsB = await WsClient.connect(wsUrl, profileB.id);
  const helloB = await wsB.waitForType("hello");
  assert.equal(helloB.profileId, profileB.id);

  const presence = await wsA.waitForType(
    "presence:update",
    3000,
    (m) => m.profileId === profileB.id && m.status === "online",
  );
  assert.equal(presence.status, "online");

  const mpMashup = multiplayerMashups[1] ?? multiplayerMashups[0];
  const lobby = (
    await api("POST", "/api/lobbies", {
      profileId: profileA.id,
      body: { mashupSlug: mpMashup.slug, visibility: "public", maxPlayers: 4 },
    })
  ).data.lobby as Lobby;
  wsA.send({ type: "lobby:subscribe", lobbyId: lobby.id });
  await wsA.waitForType("lobby:update", 3000, (m) => m.lobby.id === lobby.id);
  const join = await api("POST", "/api/lobbies/join", { profileId: profileB.id, body: { code: lobby.code } });
  assert.equal(join.status, 200);
  const listMsg = await wsB.waitForType(
    "lobby:list",
    3000,
    (m) => Array.isArray(m.lobbies) && m.lobbies.some((l: LobbySummary) => l.id === lobby.id),
  );
  assert.ok(listMsg.lobbies.some((l: LobbySummary) => l.id === lobby.id));
  const updateB = await wsB.waitForType(
    "lobby:update",
    3000,
    (m) => m.lobby.id === lobby.id && m.lobby.players.length === 2,
  );
  assert.equal(updateB.lobby.players.length, 2);

  wsA.send({ type: "voice:join", lobbyId: lobby.id });
  const peersA1 = await wsA.waitForType("voice:peers", 3000, (m) => m.lobbyId === lobby.id);
  assert.deepEqual(peersA1.peers, []);
  const voiceStateA = await wsA.waitForType(
    "voice:state",
    3000,
    (m) => m.lobbyId === lobby.id && m.playerId === profileA.id && m.inVoice === true,
  );
  assert.equal(voiceStateA.inVoice, true);

  wsB.send({ type: "voice:join", lobbyId: lobby.id });
  const peersB = await wsB.waitForType(
    "voice:peers",
    3000,
    (m) => m.lobbyId === lobby.id && m.peers.includes(profileA.id),
  );
  assert.deepEqual(peersB.peers, [profileA.id]);
  const peersA2 = await wsA.waitForType(
    "voice:peers",
    3000,
    (m) => m.lobbyId === lobby.id && m.peers.includes(profileB.id),
  );
  assert.deepEqual(peersA2.peers, [profileB.id]);

  wsA.send({ type: "voice:signal", to: profileB.id, data: { sdp: "offer-test", n: 1 } });
  const signal = await wsB.waitForType("voice:signal", 3000, (m) => m.from === profileA.id);
  assert.equal(signal.to, profileB.id);
  assert.deepEqual(signal.data, { sdp: "offer-test", n: 1 });

  wsB.send({ type: "voice:speaking", lobbyId: lobby.id, speaking: true });
  const speaking = await wsA.waitForType(
    "voice:state",
    3000,
    (m) => m.lobbyId === lobby.id && m.playerId === profileB.id && m.speaking === true,
  );
  assert.equal(speaking.speaking, true);

  wsB.send({ type: "voice:leave", lobbyId: lobby.id });
  const peersA3 = await wsA.waitForType(
    "voice:peers",
    3000,
    (m) => m.lobbyId === lobby.id && m.peers.length === 0,
  );
  assert.deepEqual(peersA3.peers, []);
  const stateB = await wsA.waitForType(
    "voice:state",
    3000,
    (m) => m.lobbyId === lobby.id && m.playerId === profileB.id && m.inVoice === false,
  );
  assert.equal(stateB.inVoice, false);

  await api("POST", `/api/lobbies/${lobby.id}/leave`, { profileId: profileB.id });
  await api("POST", `/api/lobbies/${lobby.id}/leave`, { profileId: profileA.id });

  wsB.close();
  const offline = await wsA.waitForType(
    "presence:update",
    4000,
    (m) => m.profileId === profileB.id && m.status === "offline",
  );
  assert.equal(offline.status, "offline");
  wsA.close();
});

test("gameScan: parses Steam/Epic/GOG/Riot/Xbox installs and maps them to catalog games", async () => {
  const vdf = `"libraryfolders"\n{\n  "0"\n  {\n    "path" "C:\\\\Program Files (x86)\\\\Steam"\n  }\n  "1"\n  {\n    "path" "D:\\\\SteamLibrary"\n  }\n}\n`;
  assert.deepEqual(parseLibraryFoldersVdf(vdf), ["C:\\Program Files (x86)\\Steam", "D:\\SteamLibrary"]);
  const acf = `"AppState"\n{\n  "appid" "489830"\n  "name" "The Elder Scrolls V: Skyrim Special Edition"\n  "installdir" "Skyrim Special Edition"\n}\n`;
  assert.deepEqual(parseAppManifestAcf(acf), {
    appId: "489830",
    name: "The Elder Scrolls V: Skyrim Special Edition",
    installDir: "Skyrim Special Edition",
  });

  const root = path.join(tempDir, "scan");
  const steamLib = path.join(root, "SteamLibrary");
  await fsp.mkdir(path.join(steamLib, "steamapps", "common", "Skyrim Special Edition"), { recursive: true });
  await fsp.writeFile(
    path.join(steamLib, "steamapps", "libraryfolders.vdf"),
    `"libraryfolders"\n{\n  "0"\n  {\n    "path" "${steamLib.replace(/\\/g, "\\\\")}"\n  }\n}\n`,
  );
  await fsp.writeFile(path.join(steamLib, "steamapps", "appmanifest_489830.acf"), acf);

  const epicDir = path.join(root, "EpicManifests");
  await fsp.mkdir(epicDir, { recursive: true });
  await fsp.mkdir(path.join(root, "EpicGames", "EldenRing"), { recursive: true });
  await fsp.writeFile(
    path.join(epicDir, "elden.item"),
    JSON.stringify({
      DisplayName: "Elden Ring",
      InstallLocation: path.join(root, "EpicGames", "EldenRing"),
      AppName: "EldenRing",
    }),
  );

  const gogRoot = path.join(root, "GOG Games");
  await fsp.mkdir(path.join(gogRoot, "Stardew Valley"), { recursive: true });
  await fsp.writeFile(
    path.join(gogRoot, "Stardew Valley", "goggame-1453375253.info"),
    JSON.stringify({ name: "Stardew Valley" }),
  );

  const riotRoot = path.join(root, "Riot Games");
  await fsp.mkdir(path.join(riotRoot, "VALORANT"), { recursive: true });

  const xboxRoot = path.join(root, "XboxGames");
  await fsp.mkdir(path.join(xboxRoot, "Halo Infinite", "Content"), { recursive: true });

  const detected = await scanGames({
    roots: {
      steam: [steamLib],
      epic: [epicDir],
      gog: [gogRoot],
      riot: [riotRoot],
      xbox: [xboxRoot],
    },
  });
  const bySource = new Map(detected.map((item) => [item.source, item]));
  assert.equal(bySource.get("steam")?.steamAppId, "489830");
  assert.equal(bySource.get("steam")?.name, "The Elder Scrolls V: Skyrim Special Edition");
  assert.ok(bySource.get("steam")?.installPath.endsWith(path.join("common", "Skyrim Special Edition")));
  assert.equal(bySource.get("epic")?.name, "Elden Ring");
  assert.equal(bySource.get("gog")?.name, "Stardew Valley");
  assert.equal(bySource.get("riot")?.name, "VALORANT");
  assert.equal(bySource.get("xbox")?.name, "Halo Infinite");

  const catalogGames = allGames.map((game) => ({
    ...game,
    installed: false,
    installPath: null,
    source: "catalog" as const,
    owned: false,
  }));
  const merged = mergeLibrary({
    catalogGames,
    detected,
    manual: [],
    removed: [],
    demoLibrary: false,
  });
  const skyrim = merged.find((g) => g.steamAppId === "489830" || g.slug === "skyrim-se" || g.slug === "skyrim");
  assert.ok(skyrim, "Skyrim should exist in catalog");
  assert.equal(skyrim!.installed, true);
  assert.equal(skyrim!.source, "steam");
  assert.ok(skyrim!.installPath?.includes("Skyrim Special Edition"));
  const elden = merged.find((g) => g.slug === "elden-ring");
  assert.equal(elden!.installed, true);
  assert.equal(elden!.source, "epic");
  const stardew = merged.find((g) => g.slug === "stardew-valley");
  assert.equal(stardew!.installed, true);
  assert.equal(stardew!.source, "gog");
  const valorant = merged.find((g) => g.slug === "valorant");
  assert.ok(valorant, "unknown detected game should be added");
  assert.equal(valorant!.source, "riot");
  assert.equal(valorant!.installed, true);
  const halo = merged.find((g) => g.slug === "halo-infinite");
  assert.ok(halo, "unknown Xbox game should be added");
  assert.equal(halo!.source, "xbox");

  const withDemo = mergeLibrary({
    catalogGames,
    detected,
    manual: [],
    removed: [],
    demoLibrary: true,
  });
  assert.equal(withDemo.find((g) => g.slug === skyrim!.slug)!.source, "steam", "real installs override demo");
  assert.equal(withDemo.filter((g) => g.installed && g.source === "demo").length, 5);

  const emptyStateDir = path.join(tempDir, "empty-eglv2");
  await fsp.mkdir(emptyStateDir, { recursive: true });
  const empty = await scanGames({ roots: { steam: [], epic: [], gog: [], riot: [], xbox: [] }, env: { ...process.env, EPIC_STATE_DIR: emptyStateDir, LOCALAPPDATA: emptyStateDir } });
  assert.deepEqual(empty, []);
});

test("network info reports LAN mode and ICE servers", async () => {
  const lan = await startServer({
    port: 0,
    host: "0.0.0.0",
    dataDir: path.join(tempDir, "data-net"),
    seedDir: path.join(repoRoot, "server", "__tests__", "fixtures", "seed"),
    quiet: true,
    scanRoots: { steam: [], epic: [], gog: [], riot: [], xbox: [] }, env: { ...process.env, EPIC_STATE_DIR: "", LOCALAPPDATA: "" },
  });
  try {
    const res = await fetch(`${lan.url}/api/network`);
    assert.equal(res.status, 200);
    const info = await res.json();
    assert.equal(info.host, "0.0.0.0");
    assert.equal(info.port, lan.port);
    assert.equal(info.lanEnabled, true);
    assert.ok(Array.isArray(info.lanIps));
    assert.equal(info.publicUrl, null);
    assert.ok(Array.isArray(info.iceServers) && info.iceServers.length >= 1);
    assert.ok(Array.isArray(info.iceServers[0].urls) && info.iceServers[0].urls.some((u: string) => u.startsWith("stun:")));
  } finally {
    await lan.close();
  }
});

test("staticDir SPA fallback, CORS, and graceful close", async () => {
  const staticDir = path.join(tempDir, "static");
  await fsp.mkdir(staticDir, { recursive: true });
  await fsp.writeFile(path.join(staticDir, "index.html"), "<!doctype html><title>MashForge Test</title><div id=root></div>");
  await fsp.writeFile(path.join(staticDir, "asset.txt"), "hello-static");

  const second = await startServer({
    port: 0,
    host: "127.0.0.1",
    dataDir: path.join(tempDir, "data2"),
    seedDir: path.join(repoRoot, "server", "__tests__", "fixtures", "seed"),
    staticDir,
    scanRoots: { steam: [], epic: [], gog: [], riot: [], xbox: [] }, env: { ...process.env, EPIC_STATE_DIR: "", LOCALAPPDATA: "" },
    quiet: true,
  });
  try {
    const rootRes = await fetch(`${second.url}/`);
    assert.equal(rootRes.status, 200);
    assert.ok((await rootRes.text()).includes("MashForge Test"));

    const spaRes = await fetch(`${second.url}/m/some-mashup`, { headers: { Origin: "http://localhost:5173" } });
    assert.equal(spaRes.status, 200);
    assert.ok((await spaRes.text()).includes("MashForge Test"));
    assert.equal(spaRes.headers.get("access-control-allow-origin"), "http://localhost:5173");

    const assetRes = await fetch(`${second.url}/asset.txt`);
    assert.equal(assetRes.status, 200);
    assert.equal(await assetRes.text(), "hello-static");

    const apiRes = await fetch(`${second.url}/api/health`);
    assert.equal(apiRes.status, 200);
    assert.equal((await apiRes.json()).ok, true);

    const missingApi = await fetch(`${second.url}/api/does-not-exist`);
    assert.equal(missingApi.status, 404);
    assert.equal((await missingApi.json()).error.code, "NOT_FOUND");

    const preflight = await fetch(`${second.url}/api/profiles`, {
      method: "OPTIONS",
      headers: {
        Origin: "http://localhost:5173",
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "content-type,authorization",
      },
    });
    assert.ok(preflight.status === 204 || preflight.status === 200);
  } finally {
    await second.close();
  }

  const dbFile = path.join(tempDir, "data", "mashforge-db.json");
  assert.ok(fs.existsSync(dbFile), "db file should be persisted on close");
  const db = JSON.parse(fs.readFileSync(dbFile, "utf8"));
  assert.equal(db.seeded, true);
  assert.ok(db.profiles.some((p: Profile) => p.id === profileA.id));
  assert.ok(db.profiles.some((p: Profile) => p.isBot && p.name === "Maya"));
  assert.ok(db.seedCatalog.length >= 6);
  assert.ok(db.lobbies.length >= 3);
});
