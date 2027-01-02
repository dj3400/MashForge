import crypto from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";
import express, { Router, type NextFunction, type Request, type Response } from "express";
import type {
  ArenaInput,
  CreateInstructions,
  DMMessage,
  Friend,
  Game,
  HomeData,
  LaunchResponse,
  LibraryGame,
  LibraryGamesResponse,
  Mashup,
  ModStatus,
  NetworkDiagnostics,
  NetworkInfo,
  Profile,
  Settings,
  UploadCommitInput,
} from "../shared/types";
import type { AIManager } from "./ai";
import type { AgentBridgeManager } from "./agentBridge";
import type { ExternalAgentManager } from "./agents/manager";
import type { VerificationManager } from "./verification";
import { clientAddress, isLocalRequest, type AuthManager } from "./auth";
import { AGENT_ROLES } from "./agents/roles";
import { getAdapterForGame, getAdapterForProject, supportedFormatsFor } from "./adapters";
import { buildCreateInstructions, buildDraftMashup } from "./create";
import { ensureLibrary, resolveGame, scanLibrary } from "./library";
import type { UploadManager } from "./uploads";
import { pickBotDmReply, REGION_IDS } from "./fallbackSeed";
import { countInstalledBySource, type ScanRoots } from "./gameScan";
import {
  asBoolean,
  asNumber,
  bodyOf,
  clamp,
  fail,
  isHexColor,
  normalizeHandle,
  normalizeName,
  nowIso,
  optionalString,
  requireString,
  slugify,
  wrap,
} from "./http";
import type { InstallManager } from "./installs";
import type { LobbyManager } from "./lobbies";
import type { ArenaManager } from "./arena";
import type { ModManager } from "./mods";
import type { ModStatusManager } from "./modManager";
import type { Orchestrator } from "./agents/orchestrator";
import type { ModCatalogManager } from "./modCatalog";
import type { CollabManager } from "./collab";
import type { Store, StoredRequest } from "./store";
import { sanitizeArenaInput, type WsHub } from "./ws";

export interface ApiContext {
  store: Store;
  auth: AuthManager;
  hub: WsHub;
  lobbies: LobbyManager;
  arena: ArenaManager;
  installs: InstallManager;
  mods: ModManager;
  ai: AIManager;
  uploads: UploadManager;
  agents: ExternalAgentManager;
  modStatus: ModStatusManager;
  orchestrator: Orchestrator;
  catalog: ModCatalogManager;
  collab: CollabManager;
  agentBridge: AgentBridgeManager;
  verification: VerificationManager;
  dataDir: string;
  version: string;
  scanRoots?: ScanRoots;
  scanEnv?: NodeJS.ProcessEnv;
  timers: Set<NodeJS.Timeout>;
  network: NetworkInfo;
}

function queryString(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && typeof value[0] === "string") return value[0];
  return undefined;
}

function sortByInstalls(a: Mashup, b: Mashup): number {
  return b.installs - a.installs || b.stars - a.stars || a.title.localeCompare(b.title);
}

function sortByRating(a: Mashup, b: Mashup): number {
  return b.stars - a.stars || b.installs - a.installs || a.title.localeCompare(b.title);
}

function sortByNew(a: Mashup, b: Mashup): number {
  return b.publishedAt.localeCompare(a.publishedAt) || b.updatedAt.localeCompare(a.updatedAt);
}

function searchHaystack(mashup: Mashup): string {
  return [
    mashup.title,
    mashup.tagline,
    mashup.description,
    mashup.creator.name,
    mashup.creator.handle,
    ...mashup.genres,
    ...mashup.games.flatMap((game) => [game.name, game.shortName || "", game.slug]),
  ]
    .join(" ")
    .toLowerCase();
}

export function createApiRouter(ctx: ApiContext): Router {
  const { store, auth, hub, lobbies, arena, installs, mods, ai, uploads, agents, modStatus, orchestrator, catalog, collab, agentBridge, verification } = ctx;
  const router = Router();

  const scheduleTimer = (fn: () => void, ms: number): void => {
    const timer = setTimeout(() => {
      ctx.timers.delete(timer);
      fn();
    }, ms);
    ctx.timers.add(timer);
  };

  const requireProfile = (req: Request, res: Response, next: NextFunction): void => {
    const authenticated = auth.authenticateRequest(req);
    if (!authenticated) {
      const hasHeader = Boolean(req.header("authorization"));
      res.status(401).json({
        error: hasHeader
          ? { code: "INVALID_SESSION", message: "Session is invalid, expired, or revoked" }
          : { code: "UNAUTHENTICATED", message: "Authentication required" },
      });
      return;
    }
    req.profile = authenticated.profile;
    req.authSession = authenticated.session;
    next();
  };

  const optionalProfile = (req: Request, _res: Response, next: NextFunction): void => {
    const authenticated = auth.authenticateRequest(req);
    if (authenticated) {
      req.profile = authenticated.profile;
      req.authSession = authenticated.session;
    }
    next();
  };

  const sessionMeta = (req: Request) => ({
    deviceName: optionalString(bodyOf(req).deviceName, 120),
    ip: clientAddress(req),
    userAgent: req.header("user-agent") ?? null,
  });

  const hydrateFriend = (profile: Profile): Friend => {
    const online = profile.isBot ? true : hub.isOnline(profile.id);
    const status = profile.isBot
      ? "online"
      : online
        ? profile.currentLobbyId
          ? "in-lobby"
          : "online"
        : "offline";
    return {
      profile,
      online,
      status,
      inLobby: profile.currentLobbyId ?? null,
    };
  };

  const friendListFor = (profileId: string): Friend[] => {
    return store
      .getFriendIds(profileId)
      .map((id) => store.findProfile(id))
      .filter((profile): profile is Profile => Boolean(profile))
      .map((profile) => hydrateFriend(profile));
  };

  const emitFriendUpdate = (profileId: string): void => {
    hub.sendToProfile(profileId, {
      type: "friend:update",
      friends: friendListFor(profileId),
      requests: store.incomingRequests(profileId),
    });
  };

  const acceptRequestInternal = (request: StoredRequest, actor: Profile): void => {
    request.status = "accepted";
    store.addFriend(request.fromId, request.toId);
    store.scheduleSave();
    const notification = store.addNotification(request.fromId, {
      type: "friend",
      title: `${actor.name} accepted your friend request`,
      body: `You and ${actor.name} are now friends.`,
      link: "/friends",
    });
    hub.sendToProfile(request.fromId, { type: "notification", notification });
    emitFriendUpdate(request.fromId);
    emitFriendUpdate(request.toId);
  };

  const libraryFor = (profile: Profile, force = false): Promise<Game[]> =>
    ensureLibrary(store, profile, ctx.scanRoots, { force }, ctx.scanEnv);

  const aggregateModStatus = (statuses: ModStatus[]): ModStatus | undefined => {
    const priority: ModStatus[] = [
      "conflict-detected",
      "missing-dependency",
      "version-incompatible",
      "build-failed",
      "installation-failed",
      "disabled",
      "installed",
      "ready",
      "unsupported",
    ];
    for (const status of priority) {
      if (statuses.includes(status)) return status;
    }
    return undefined;
  };

  const libraryGamesFor = async (profile: Profile, force = false): Promise<LibraryGamesResponse> => {
    const games = await libraryFor(profile, force);
    const projects = mods.listProjects(profile);
    const installs = mods.listInstalls(profile);
    const favorites = new Set(store.getFavoriteGames(profile.id));
    const modState = await modStatus.state(profile);
    const enriched: LibraryGame[] = games.map((game) => {
      const adapter = getAdapterForGame(game.slug);
      const compatibility = adapter.compatibility(game, null);
      const projectList = projects.filter((project) => project.gameSlug === game.slug);
      const installedMods = installs.filter((install) => install.gameSlug === game.slug && install.status !== "restored");
      const moddingStatus: LibraryGame["moddingStatus"] = adapter.capabilities.create
        ? "create"
        : adapter.capabilities.import
          ? "import"
          : "unsupported";
      const gameEntries = modState.entries.filter((entry) => entry.gameSlug === game.slug);
      const lastProjectUpdatedAt = projectList.map((project) => project.updatedAt).sort().slice(-1)[0] ?? null;
      return {
        ...game,
        adapterId: adapter.id,
        adapterName: adapter.name,
        moddingStatus,
        supportedFormats: supportedFormatsFor(adapter.id),
        compatibility,
        projectCount: projectList.length,
        installedModCount: installedMods.length,
        projects: projectList.map((project) => ({ id: project.id, name: project.name, status: project.status })),
        favorite: favorites.has(game.slug),
        lastProjectUpdatedAt,
        supportLevel: adapter.supportLevel,
        supportNotes: adapter.supportNotes,
        modStatus: aggregateModStatus(gameEntries.map((entry) => entry.status)),
      };
    });
    const launchers = store.getLibrary(profile.id).launchers ?? [];
    return {
      games: enriched,
      launchers,
      counts: {
        installed: enriched.filter((game) => game.installed).length,
        steam: enriched.filter((game) => game.installed && game.source === "steam").length,
        epic: enriched.filter((game) => game.installed && game.source === "epic").length,
        manual: enriched.filter((game) => game.installed && game.source === "manual").length,
        demo: enriched.filter((game) => game.installed && game.source === "demo").length,
        supported: enriched.filter((game) => game.moddingStatus === "create").length,
        importable: enriched.filter((game) => game.moddingStatus !== "unsupported").length,
        partial: enriched.filter((game) => game.supportLevel === "partial").length,
        unsupported: enriched.filter((game) => game.supportLevel === "unsupported" || game.supportLevel === "detection-only").length,
        favorites: enriched.filter((game) => game.favorite).length,
        missing: enriched.filter((game) => game.installStatus === "missing").length,
      },
    };
  };

  const resolveGames = async (profile: Profile, rawSlugs: unknown): Promise<Game[]> => {
    if (!Array.isArray(rawSlugs) || rawSlugs.length === 0) {
      fail(400, "INVALID_INPUT", "gameSlugs must be a non-empty array");
    }
    const slugs: string[] = [];
    for (const item of rawSlugs) {
      if (typeof item !== "string" || !item.trim()) fail(400, "INVALID_INPUT", "gameSlugs must contain game slugs");
      const slug = item.trim();
      if (!slugs.includes(slug)) slugs.push(slug);
    }
    const library = await libraryFor(profile);
    const games: Game[] = [];
    for (const slug of slugs) {
      const game = library.find((g) => g.slug === slug) ?? store.db.seedGames.find((g) => g.slug === slug);
      if (!game) fail(404, "GAME_NOT_FOUND", `Unknown game: ${slug}`);
      games.push(game);
    }
    return games;
  };

  // ---- health ----

  router.get("/health", (_req, res) => {
    res.json({ ok: true, version: ctx.version, time: nowIso() });
  });

  router.get("/network", (req, res) => {
    const exposeLanIps = !ctx.network.publicUrl || isLocalRequest(req);
    res.json({ ...ctx.network, lanIps: exposeLanIps ? ctx.network.lanIps : [] });
  });

  router.get("/network/diagnostics", (req, res) => {
    const iceUrls = ctx.network.iceServers.flatMap((server) => (Array.isArray(server.urls) ? server.urls : [server.urls]));
    const stunConfigured = iceUrls.some((url) => url.toLowerCase().startsWith("stun:"));
    const turnConfigured = iceUrls.some((url) => url.toLowerCase().startsWith("turn:") || url.toLowerCase().startsWith("turns:"));
    const publicUrl = ctx.network.publicUrl;
    const mode: NetworkDiagnostics["mode"] = publicUrl ? "public" : ctx.network.lanEnabled ? "lan" : "local";
    const notes: string[] = [];
    if (mode === "public") notes.push(publicUrl!.startsWith("https://") ? "Public HTTPS URL configured; WebSockets use wss://." : "Public URL is not HTTPS; microphone access and secure WebSockets may be blocked.");
    else if (mode === "lan") notes.push("LAN mode: other players on the same network can use the LAN address.");
    else notes.push("Local-only mode: only this PC can connect. Use LAN or a public tunnel for other players.");
    notes.push(stunConfigured ? "STUN servers configured for WebRTC voice." : "No STUN server configured.");
    notes.push(turnConfigured ? "TURN relay configured for strict NAT." : "No TURN relay configured; strict/symmetric NAT may block voice.");
    const diagnostics: NetworkDiagnostics = {
      version: ctx.version,
      host: ctx.network.host,
      port: ctx.network.port,
      lanEnabled: ctx.network.lanEnabled,
      lanIps: !ctx.network.publicUrl || isLocalRequest(req) ? ctx.network.lanIps : [],
      publicUrl,
      secure: Boolean(publicUrl && publicUrl.startsWith("https://")),
      mode,
      iceServers: ctx.network.iceServers,
      stunConfigured,
      turnConfigured,
      onlineProfiles: hub.onlineProfileCount(),
      wsConnections: hub.connectionCount(),
      lobbies: lobbies.listSummaries({}).length,
      serverTime: nowIso(),
      notes,
    };
    res.json(diagnostics);
  });

  // ---- authentication ----

  router.post(
    "/auth/login",
    wrap((req, res) => {
      const body = bodyOf(req);
      const handle = requireString(body.handle, "handle", { min: 1, max: 40 });
      const password = requireString(body.password, "password", { min: 1, max: 256, trim: false });
      const result = auth.login(handle, password, {
        ...sessionMeta(req),
        deviceName: optionalString(body.deviceName, 120),
      });
      res.json({
        profile: result.profile,
        sessionToken: result.token,
        expiresAt: result.session.expiresAt,
        session: auth.sessionInfo(result.session, result.session.id),
        hasPassword: true,
      });
    }),
  );

  router.post(
    "/auth/logout",
    requireProfile,
    wrap((req, res) => {
      auth.revokeSession(req.profile!.id, req.authSession!.id);
      hub.disconnectSession(req.authSession!.id);
      res.json({ ok: true });
    }),
  );

  router.get("/auth/session", requireProfile, (req, res) => {
    res.json({
      profile: req.profile,
      session: auth.sessionInfo(req.authSession!, req.authSession!.id),
      hasPassword: auth.hasPassword(req.profile!.id),
    });
  });

  router.post(
    "/auth/password",
    requireProfile,
    wrap((req, res) => {
      const body = bodyOf(req);
      const newPassword = requireString(body.newPassword, "newPassword", { min: 8, max: 256, trim: false });
      const currentPassword = typeof body.currentPassword === "string" ? body.currentPassword : undefined;
      auth.setPassword(req.profile!.id, newPassword, currentPassword, req.authSession!.id);
      hub.disconnectProfileSessions(req.profile!.id, req.authSession!.id);
      res.json({ ok: true, hasPassword: true });
    }),
  );

  router.get("/auth/sessions", requireProfile, (req, res) => {
    res.json({ sessions: auth.listSessions(req.profile!.id, req.authSession!.id) });
  });

  router.delete(
    "/auth/sessions/:id",
    requireProfile,
    wrap((req, res) => {
      const sessionId = String(req.params.id ?? "");
      const ok = auth.revokeSession(req.profile!.id, sessionId);
      if (!ok) fail(404, "SESSION_NOT_FOUND", "Session not found");
      hub.disconnectSession(sessionId);
      res.json({ ok: true });
    }),
  );

  router.post("/auth/sessions/revoke-others", requireProfile, (req, res) => {
    const revoked = auth.revokeOtherSessions(req.profile!.id, req.authSession!.id);
    hub.disconnectProfileSessions(req.profile!.id, req.authSession!.id);
    res.json({ ok: true, revoked });
  });

  router.post(
    "/auth/local-claim",
    wrap((req, res) => {
      if (!isLocalRequest(req)) {
        fail(403, "LOCAL_ONLY", "Local profile claim is only available from this computer");
      }
      if (process.env.MASHFORGE_ALLOW_LOCAL_CLAIM === "0") {
        fail(403, "LOCAL_CLAIM_DISABLED", "Local profile claim is disabled");
      }
      const body = bodyOf(req);
      const profileId = requireString(body.profileId, "profileId", { min: 1, max: 120 });
      const result = auth.localClaim(profileId, sessionMeta(req));
      res.json({
        profile: result.profile,
        sessionToken: result.token,
        expiresAt: result.session.expiresAt,
        session: auth.sessionInfo(result.session, result.session.id),
        hasPassword: false,
      });
    }),
  );

  router.post(
    "/auth/local-signin",
    wrap((req, res) => {
      if (!isLocalRequest(req)) {
        fail(403, "LOCAL_ONLY", "Local sign-in is only available from this computer");
      }
      if (process.env.MASHFORGE_ALLOW_LOCAL_CLAIM === "0") {
        fail(403, "LOCAL_CLAIM_DISABLED", "Local sign-in is disabled");
      }
      const body = bodyOf(req);
      const profileId = requireString(body.profileId, "profileId", { min: 1, max: 120 });
      const result = auth.localSignIn(profileId, sessionMeta(req));
      res.json({
        profile: result.profile,
        sessionToken: result.token,
        expiresAt: result.session.expiresAt,
        session: auth.sessionInfo(result.session, result.session.id),
        hasPassword: auth.hasPassword(profileId),
      });
    }),
  );

  // ---- profiles ----

  router.get("/profiles", (_req, res) => {
    res.json({ profiles: store.humanProfiles() });
  });

  router.post(
    "/profiles",
    wrap(async (req, res) => {
      const body = bodyOf(req);
      const name = requireString(body.name, "name", { min: 1, max: 32 });
      let handle: string;
      if (body.handle !== undefined && body.handle !== null && body.handle !== "") {
        if (typeof body.handle !== "string") fail(400, "INVALID_HANDLE", "Handle must be a string");
        handle = normalizeHandle(body.handle);
        if (!/^[a-z0-9_]{3,20}$/.test(handle)) {
          fail(400, "INVALID_HANDLE", "Handle must be 3-20 characters using letters, numbers, or underscores");
        }
        if (store.findProfileByHandle(handle)) fail(409, "HANDLE_TAKEN", "That handle is already taken");
      } else {
        handle = store.generateHandle(name);
      }
      const password = typeof body.password === "string" && body.password.length > 0 ? body.password : undefined;
      if (!isLocalRequest(req) && !password) {
        fail(400, "PASSWORD_REQUIRED", "Creating a profile from another device requires a network password");
      }
      if (password && password.length < 8) {
        fail(400, "WEAK_PASSWORD", "Password must be at least 8 characters");
      }
      const avatarColor = isHexColor(body.avatarColor) ? body.avatarColor : store.pickColor(`${name}:${handle}`);
      const avatarEmoji =
        typeof body.avatarEmoji === "string" && body.avatarEmoji.trim()
          ? body.avatarEmoji.trim().slice(0, 8)
          : store.pickEmoji(`${name}:${handle}`);
      const bio = optionalString(body.bio, 200);
      const profile = store.createProfile({ name, handle, avatarColor, avatarEmoji, bio });
      auth.ensureAuthRecord(profile.id);
      if (password) auth.setPassword(profile.id, password);
      const created = auth.createSession(profile.id, {
        ...sessionMeta(req),
        deviceName: optionalString(body.deviceName, 120),
      });
      await store.flushNow();
      res.status(201).json({
        profile,
        sessionToken: created.token,
        expiresAt: created.session.expiresAt,
        session: auth.sessionInfo(created.session, created.session.id),
        hasPassword: Boolean(password),
      });
    }),
  );

  router.get("/me", requireProfile, (req, res) => {
    const profile = req.profile!;
    res.json({
      profile,
      settings: store.getSettings(profile.id),
      notifications: store.getNotifications(profile.id),
    });
  });

  router.patch(
    "/me",
    requireProfile,
    wrap((req, res) => {
      const profile = req.profile!;
      const body = bodyOf(req);
      const patch: Partial<Pick<Profile, "name" | "handle" | "avatarColor" | "avatarEmoji" | "bio">> = {};
      if (body.name !== undefined) {
        patch.name = requireString(body.name, "name", { min: 1, max: 32 });
      }
      if (body.handle !== undefined) {
        if (typeof body.handle !== "string") fail(400, "INVALID_HANDLE", "Handle must be a string");
        const handle = normalizeHandle(body.handle);
        if (!/^[a-z0-9_]{3,20}$/.test(handle)) {
          fail(400, "INVALID_HANDLE", "Handle must be 3-20 characters using letters, numbers, or underscores");
        }
        const existing = store.findProfileByHandle(handle);
        if (existing && existing.id !== profile.id) fail(409, "HANDLE_TAKEN", "That handle is already taken");
        patch.handle = handle;
      }
      if (body.avatarColor !== undefined) {
        if (!isHexColor(body.avatarColor)) fail(400, "INVALID_INPUT", "avatarColor must be a hex color");
        patch.avatarColor = body.avatarColor;
      }
      if (body.avatarEmoji !== undefined) {
        if (typeof body.avatarEmoji !== "string" || !body.avatarEmoji.trim()) {
          fail(400, "INVALID_INPUT", "avatarEmoji must be a non-empty string");
        }
        patch.avatarEmoji = body.avatarEmoji.trim().slice(0, 8);
      }
      if (body.bio !== undefined) {
        if (typeof body.bio !== "string") fail(400, "INVALID_INPUT", "bio must be a string");
        patch.bio = body.bio.trim().slice(0, 200);
      }
      const updated = store.updateProfile(profile.id, patch);
      if (updated) {
        lobbies.syncProfile(updated);
        for (const friendId of store.getFriendIds(profile.id)) {
          emitFriendUpdate(friendId);
        }
      }
      res.json({ profile: updated });
    }),
  );

  router.patch(
    "/settings",
    requireProfile,
    wrap((req, res) => {
      const profile = req.profile!;
      const body = bodyOf(req);
      const patch: Partial<Settings> = {};
      const boolKeys: (keyof Settings)[] = ["overlay", "reduceMotion", "sidebarCollapsed", "demoLibrary", "autoScan", "sounds"];
      for (const key of boolKeys) {
        if (body[key] !== undefined) {
          const value = asBoolean(body[key]);
          if (value === undefined) fail(400, "INVALID_INPUT", `${key} must be a boolean`);
          (patch as Record<string, unknown>)[key] = value;
        }
      }
      if (body.region !== undefined) {
        if (typeof body.region !== "string" || !REGION_IDS.includes(body.region as (typeof REGION_IDS)[number])) {
          fail(400, "INVALID_INPUT", "Unknown region");
        }
        patch.region = body.region;
      }
      if (body.defaultMaxPlayers !== undefined) {
        const value = asNumber(body.defaultMaxPlayers);
        if (value === null) fail(400, "INVALID_INPUT", "defaultMaxPlayers must be a number");
        patch.defaultMaxPlayers = clamp(Math.round(value), 2, 256);
      }
      for (const key of ["voiceInput", "voiceOutput", "installPath"] as const) {
        if (body[key] !== undefined) {
          if (typeof body[key] !== "string") fail(400, "INVALID_INPUT", `${key} must be a string`);
          patch[key] = (body[key] as string).trim().slice(0, 260);
        }
      }
      const settings = store.updateSettings(profile.id, patch);
      res.json({ settings });
    }),
  );

  // ---- discovery ----

  router.get("/home", optionalProfile, (_req, res) => {
    const live = store.liveMashups();
    let featured = live.filter((m) => m.featured).sort(sortByInstalls);
    if (featured.length === 0) featured = [...live].sort(sortByRating).slice(0, 5);
    let picks = live.filter((m) => m.launchPick).sort(sortByInstalls);
    if (picks.length === 0) picks = [...live].sort(sortByRating).slice(0, 8);
    const fresh = [...live].sort(sortByNew).slice(0, 8);
    const multiplayer = live.filter((m) => m.multiplayer).sort(sortByInstalls).slice(0, 8);

    const counts = new Map<string, { game: Game; count: number }>();
    for (const mashup of live) {
      for (const game of mashup.games) {
        const existing = counts.get(game.slug);
        if (existing) existing.count += 1;
        else {
          const base = store.db.seedGames.find((g) => g.slug === game.slug) ?? game;
          counts.set(game.slug, { game: { ...base, installed: false, installPath: null, source: "catalog", owned: false }, count: 1 });
        }
      }
    }
    const games = [...counts.values()].sort((a, b) => b.count - a.count || a.game.name.localeCompare(b.game.name)).slice(0, 12);
    const publicLobbies = lobbies.listSummaries({ visibility: "public" }).length;
    const data: HomeData = {
      featured: featured.slice(0, 8),
      picks: picks.slice(0, 8),
      new: fresh,
      multiplayer,
      games,
      stats: {
        mashups: live.length,
        players: store.humanProfiles().length + store.bots().length,
        lobbies: publicLobbies,
        online: hub.onlineCount(),
      },
    };
    res.json(data);
  });

  router.get("/catalog", optionalProfile, (req, res) => {
    const search = (queryString(req.query.search) ?? "").trim().toLowerCase();
    const game = (queryString(req.query.game) ?? "").trim();
    const genre = (queryString(req.query.genre) ?? "").trim().toLowerCase();
    const sort = queryString(req.query.sort) ?? "popular";
    const multiplayerOnly = ["1", "true", "yes"].includes((queryString(req.query.multiplayer) ?? "").toLowerCase());
    const limitRaw = asNumber(queryString(req.query.limit));
    const offsetRaw = asNumber(queryString(req.query.offset));
    const limit = limitRaw === null ? 24 : clamp(Math.round(limitRaw), 1, 100);
    const offset = offsetRaw === null ? 0 : Math.max(0, Math.round(offsetRaw));
    const terms = search.split(/\s+/).filter(Boolean);

    let items = store.liveMashups().filter((mashup) => {
      if (game && !mashup.games.some((g) => g.slug === game)) return false;
      if (genre && !mashup.genres.includes(genre)) return false;
      if (multiplayerOnly && !mashup.multiplayer) return false;
      if (terms.length > 0) {
        const haystack = searchHaystack(mashup);
        if (!terms.every((term) => haystack.includes(term))) return false;
      }
      return true;
    });

    if (sort === "new") items.sort(sortByNew);
    else if (sort === "rating") items.sort(sortByRating);
    else if (sort === "az") items.sort((a, b) => a.title.localeCompare(b.title));
    else items.sort(sortByInstalls);

    const total = items.length;
    items = items.slice(offset, offset + limit);
    res.json({ items, total });
  });

  router.get("/mashups/:slug", optionalProfile, (req, res) => {
    const slug = String(req.params.slug ?? "");
    const mashup = store.findLiveMashup(slug);
    if (!mashup) fail(404, "MASHUP_NOT_FOUND", "Mashup not found");
    const live = store.liveMashups().filter((m) => m.slug !== mashup.slug);
    const scored = live
      .map((candidate) => {
        const sharedGames = candidate.games.filter((g) => mashup.games.some((mg) => mg.slug === g.slug)).length;
        const sharedGenres = candidate.genres.filter((g) => mashup.genres.includes(g)).length;
        const sameCreator = candidate.creator.id === mashup.creator.id ? 1 : 0;
        return { candidate, score: sharedGames * 10 + sharedGenres * 2 + sameCreator };
      })
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score || sortByInstalls(a.candidate, b.candidate));
    const related = scored.slice(0, 4).map((entry) => entry.candidate);
    if (related.length < 4) {
      for (const candidate of [...live].sort(sortByInstalls)) {
        if (related.length >= 4) break;
        if (!related.some((m) => m.slug === candidate.slug)) related.push(candidate);
      }
    }
    const openLobbies = lobbies
      .listSummaries({ mashup: mashup.slug, visibility: "public" })
      .filter((summary) => summary.status === "waiting");
    res.json({ mashup, related, lobbies: openLobbies });
  });

  // ---- games & library ----

  router.get(
    "/games",
    requireProfile,
    wrap(async (req, res) => {
      const profile = req.profile!;
      const games = await libraryFor(profile);
      res.json({
        games,
        installedCount: games.filter((g) => g.installed).length,
        launchers: store.getLibrary(profile.id).launchers ?? [],
      });
    }),
  );

  router.get(
    "/library/games",
    requireProfile,
    wrap(async (req, res) => {
      const data = await libraryGamesFor(req.profile!);
      const search = (queryString(req.query.search) || "").trim().toLowerCase();
      const filter = queryString(req.query.filter) || "all";
      const sort = queryString(req.query.sort) || "name";
      let games = [...data.games];
      if (search) {
        games = games.filter((game) =>
          [game.name, game.shortName, game.slug, game.launcher || "", game.adapterName, ...(game.supportNotes || [])].join(" ").toLowerCase().includes(search),
        );
      }
      if (filter === "installed") games = games.filter((game) => game.installed);
      else if (filter === "uninstalled") games = games.filter((game) => !game.installed);
      else if (filter === "manual") games = games.filter((game) => game.source === "manual");
      else if (filter === "favorites") games = games.filter((game) => game.favorite);
      else if (filter === "supported") games = games.filter((game) => game.moddingStatus === "create");
      else if (filter === "partial") games = games.filter((game) => game.supportLevel === "partial");
      else if (filter === "importable") games = games.filter((game) => game.moddingStatus !== "unsupported");
      else if (filter === "unsupported") games = games.filter((game) => game.supportLevel === "unsupported" || game.supportLevel === "detection-only");
      else if (filter === "missing") games = games.filter((game) => game.installStatus === "missing");
      else if (filter === "with-projects") games = games.filter((game) => game.projectCount > 0);
      else if (filter === "with-mods") games = games.filter((game) => game.installedModCount > 0);
      const supportRank: Record<string, number> = { full: 0, partial: 1, "import-export": 2, "detection-only": 3, unsupported: 4 };
      games.sort((a, b) => {
        if (sort === "recent") return (b.lastProjectUpdatedAt || "").localeCompare(a.lastProjectUpdatedAt || "") || a.name.localeCompare(b.name);
        if (sort === "projects") return b.projectCount - a.projectCount || a.name.localeCompare(b.name);
        if (sort === "mods") return b.installedModCount - a.installedModCount || a.name.localeCompare(b.name);
        if (sort === "support") return (supportRank[a.supportLevel || "import-export"] ?? 9) - (supportRank[b.supportLevel || "import-export"] ?? 9) || a.name.localeCompare(b.name);
        if (sort === "installed") return Number(Boolean(b.installed)) - Number(Boolean(a.installed)) || a.name.localeCompare(b.name);
        return a.name.localeCompare(b.name);
      });
      res.json({ ...data, games, total: games.length });
    }),
  );

  router.patch(
    "/library/games/:slug/favorite",
    requireProfile,
    wrap((req, res) => {
      const profile = req.profile!;
      const slug = String(req.params.slug ?? "");
      const body = bodyOf(req);
      const current = store.getFavoriteGames(profile.id).includes(slug);
      const favorite = typeof body.favorite === "boolean" ? body.favorite : !current;
      const favorites = store.setFavoriteGame(profile.id, slug, favorite);
      res.json({ favorite, favorites });
    }),
  );

  router.get(
    "/games/:slug/workspace",
    requireProfile,
    wrap(async (req, res) => {
      const profile = req.profile!;
      const slug = String(req.params.slug ?? "");
      const data = await libraryGamesFor(profile);
      const game = data.games.find((item) => item.slug === slug);
      if (!game) fail(404, "GAME_NOT_FOUND", "Game not found");
      const adapter = getAdapterForGame(slug);
      const projects = mods.listProjects(profile).filter((project) => project.gameSlug === slug);
      const installs = mods.listInstalls(profile).filter((install) => install.gameSlug === slug);
      const modState = await modStatus.state(profile, slug);
      const loadOrder = await modStatus.loadOrder(profile, slug);
      res.json({
        game,
        adapter: adapter.info(),
        compatibility: game.compatibility,
        projects,
        installs,
        modStatus: modState,
        loadOrder,
      });
    }),
  );

  router.get(
    "/library/launchers",
    requireProfile,
    wrap(async (req, res) => {
      const profile = req.profile!;
      const lib = store.getLibrary(profile.id);
      if (!lib.scannedAt) await scanLibrary(store, profile, ctx.scanRoots, ctx.scanEnv);
      res.json({ launchers: store.getLibrary(profile.id).launchers ?? [] });
    }),
  );

  router.post(
    "/library/scan",
    requireProfile,
    wrap(async (req, res) => {
      if (!isLocalRequest(req)) fail(403, "LOCAL_ONLY", "Scanning local games is only available on the host PC");
      const profile = req.profile!;
      const lib = store.getLibrary(profile.id);
      lib.removed = [];
      const scanned = await scanLibrary(store, profile, ctx.scanRoots, ctx.scanEnv);
      const games = await libraryFor(profile);
      const counts = countInstalledBySource(games);
      res.json({ games, detected: counts.detected, demo: counts.demo, launchers: scanned.launchers });
    }),
  );

  router.post(
    "/library/steam/scan",
    requireProfile,
    wrap(async (req, res) => {
      if (!isLocalRequest(req)) fail(403, "LOCAL_ONLY", "Scanning Steam libraries is only available on the host PC");
      const profile = req.profile!;
      store.getLibrary(profile.id).removed = [];
      const scanned = await scanLibrary(store, profile, ctx.scanRoots, ctx.scanEnv);
      res.json({ launchers: scanned.launchers, library: await libraryGamesFor(profile) });
    }),
  );

  router.post(
    "/library/steam/libraries",
    requireProfile,
    wrap(async (req, res) => {
      if (!isLocalRequest(req)) fail(403, "LOCAL_ONLY", "Managing local Steam libraries is only available on the host PC");
      const profile = req.profile!;
      const body = bodyOf(req);
      const rawPath = typeof body.path === "string" ? body.path.trim() : "";
      if (!rawPath) fail(400, "INVALID_INPUT", "path is required");
      const normalized = rawPath.replace(/\//g, "\\");
      let stat;
      try {
        stat = await fsp.stat(normalized);
      } catch {
        fail(400, "LIBRARY_NOT_FOUND", `Steam library folder not found: ${normalized}`);
      }
      if (!stat.isDirectory()) fail(400, "INVALID_LIBRARY", "Steam library path must be a folder");
      const hasSteamApps = await fsp.access(path.join(normalized, "steamapps")).then(() => true).catch(() => false);
      const hasVdf = await fsp.access(path.join(normalized, "libraryfolders.vdf")).then(() => true).catch(() => false);
      if (!hasSteamApps && !hasVdf) fail(400, "INVALID_LIBRARY", "That folder is not a Steam library (missing steamapps or libraryfolders.vdf)");
      const lib = store.getLibrary(profile.id);
      const extras = lib.steamExtraLibraries ?? [];
      if (!extras.some((item) => item.toLowerCase() === normalized.toLowerCase())) extras.push(normalized);
      lib.steamExtraLibraries = extras;
      store.scheduleSave();
      const scanned = await scanLibrary(store, profile, ctx.scanRoots, ctx.scanEnv);
      res.status(201).json({ launchers: scanned.launchers, library: await libraryGamesFor(profile) });
    }),
  );

  router.delete(
    "/library/steam/libraries",
    requireProfile,
    wrap(async (req, res) => {
      if (!isLocalRequest(req)) fail(403, "LOCAL_ONLY", "Managing local Steam libraries is only available on the host PC");
      const profile = req.profile!;
      const body = bodyOf(req);
      const rawPath = typeof body.path === "string" ? body.path.trim().replace(/\//g, "\\").toLowerCase() : "";
      if (!rawPath) fail(400, "INVALID_INPUT", "path is required");
      const lib = store.getLibrary(profile.id);
      lib.steamExtraLibraries = (lib.steamExtraLibraries ?? []).filter(
        (item) => item.replace(/\//g, "\\").toLowerCase() !== rawPath,
      );
      store.scheduleSave();
      const scanned = await scanLibrary(store, profile, ctx.scanRoots, ctx.scanEnv);
      res.json({ launchers: scanned.launchers, library: await libraryGamesFor(profile) });
    }),
  );

  router.post(
    "/library/epic/scan",
    requireProfile,
    wrap(async (req, res) => {
      if (!isLocalRequest(req)) fail(403, "LOCAL_ONLY", "Scanning Epic libraries is only available on the host PC");
      const profile = req.profile!;
      store.getLibrary(profile.id).removed = [];
      const scanned = await scanLibrary(store, profile, ctx.scanRoots, ctx.scanEnv);
      res.json({ launchers: scanned.launchers, library: await libraryGamesFor(profile) });
    }),
  );

  router.post(
    "/library/epic/manifests",
    requireProfile,
    wrap(async (req, res) => {
      if (!isLocalRequest(req)) fail(403, "LOCAL_ONLY", "Managing local Epic manifest folders is only available on the host PC");
      const profile = req.profile!;
      const body = bodyOf(req);
      const rawPath = typeof body.path === "string" ? body.path.trim() : "";
      if (!rawPath) fail(400, "INVALID_INPUT", "path is required");
      const normalized = rawPath.replace(/\//g, "\\");
      const stat = await fsp.stat(normalized).catch(() => null);
      if (!stat || !stat.isDirectory()) fail(400, "MANIFEST_DIR_NOT_FOUND", `Epic manifest folder not found: ${normalized}`);
      const lib = store.getLibrary(profile.id);
      const extras = lib.epicExtraManifests ?? [];
      if (!extras.some((item) => item.toLowerCase() === normalized.toLowerCase())) extras.push(normalized);
      lib.epicExtraManifests = extras;
      lib.removed = [];
      store.scheduleSave();
      const scanned = await scanLibrary(store, profile, ctx.scanRoots, ctx.scanEnv);
      res.status(201).json({ launchers: scanned.launchers, library: await libraryGamesFor(profile) });
    }),
  );

  router.delete(
    "/library/epic/manifests",
    requireProfile,
    wrap(async (req, res) => {
      if (!isLocalRequest(req)) fail(403, "LOCAL_ONLY", "Managing local Epic manifest folders is only available on the host PC");
      const profile = req.profile!;
      const body = bodyOf(req);
      const rawPath = typeof body.path === "string" ? body.path.trim().replace(/\//g, "\\").toLowerCase() : "";
      if (!rawPath) fail(400, "INVALID_INPUT", "path is required");
      const lib = store.getLibrary(profile.id);
      lib.epicExtraManifests = (lib.epicExtraManifests ?? []).filter(
        (item) => item.replace(/\//g, "\\").toLowerCase() !== rawPath,
      );
      lib.removed = [];
      store.scheduleSave();
      const scanned = await scanLibrary(store, profile, ctx.scanRoots, ctx.scanEnv);
      res.json({ launchers: scanned.launchers, library: await libraryGamesFor(profile) });
    }),
  );

  router.post(
    "/library/games",
    requireProfile,
    wrap(async (req, res) => {
      const profile = req.profile!;
      const body = bodyOf(req);
      const slugInput = typeof body.slug === "string" ? body.slug.trim() : "";
      const nameInput = typeof body.name === "string" ? body.name.trim() : "";
      const pathInput = typeof body.path === "string" ? body.path.trim().slice(0, 260) : "";
      if (!slugInput && !nameInput) fail(400, "INVALID_INPUT", "Provide a game slug or name");
      const lib = store.getLibrary(profile.id);
      const merged = await libraryFor(profile);
      const match =
        (slugInput ? merged.find((g) => g.slug === slugInput) : undefined) ??
        (nameInput
          ? merged.find(
              (g) =>
                normalizeName(g.name) === normalizeName(nameInput) ||
                normalizeName(g.shortName || "") === normalizeName(nameInput),
            )
          : undefined);
      let manualGame: Game;
      if (match) {
        manualGame = {
          ...match,
          installed: true,
          installStatus: "installed",
          installPath: pathInput || "Manual library",
          source: "manual",
          owned: true,
          launcher: match.launcher ?? "manual",
        };
        lib.manual = [...lib.manual.filter((g) => g.slug !== match.slug), manualGame];
        lib.removed = lib.removed.filter((slug) => slug !== match.slug);
      } else {
        const baseSlug = slugify(slugInput || nameInput);
        const used = new Set(merged.map((g) => g.slug));
        let slug = baseSlug;
        let counter = 2;
        while (used.has(slug)) {
          slug = `${baseSlug}-${counter}`;
          counter += 1;
        }
        const displayName = nameInput || slugInput;
        manualGame = {
          slug,
          name: displayName,
          shortName: displayName,
          steamAppId: null,
          cover: `/media/games/${slug}.jpg`,
          storeUrl: null,
          installed: true,
          installStatus: "installed",
          installPath: pathInput || "Manual library",
          source: "manual",
          owned: true,
          launcher: "manual",
        };
        lib.manual.push(manualGame);
      }
      store.scheduleSave();
      res.status(201).json({ game: manualGame });
    }),
  );

  router.patch(
    "/library/games/:slug",
    requireProfile,
    wrap(async (req, res) => {
      const profile = req.profile!;
      const slug = String(req.params.slug ?? "");
      const body = bodyOf(req);
      const lib = store.getLibrary(profile.id);
      const merged = await libraryFor(profile);
      const existing = merged.find((g) => g.slug === slug);
      if (!existing) fail(404, "GAME_NOT_FOUND", "Game not found");
      const patch: Partial<Game> = {};
      if (typeof body.installPath === "string") patch.installPath = body.installPath.trim().slice(0, 400) || null;
      if (typeof body.executablePath === "string") patch.executablePath = body.executablePath.trim().slice(0, 400) || null;
      if (typeof body.modsDir === "string") patch.modsDir = body.modsDir.trim().slice(0, 400) || null;
      if (typeof body.steamAppId === "string") patch.steamAppId = body.steamAppId.trim().slice(0, 40) || null;
      const updated: Game = {
        ...existing,
        ...patch,
        installed: Boolean((patch.installPath ?? existing.installPath) && (patch.installPath ?? existing.installPath) !== "Demo library") || existing.installed === true,
        installStatus: "installed",
        source: existing.source === "demo" && patch.installPath && patch.installPath !== "Demo library" ? "manual" : existing.source,
      };
      lib.manual = [...lib.manual.filter((g) => g.slug !== slug), updated];
      lib.removed = lib.removed.filter((item) => item !== slug);
      store.scheduleSave();
      res.json({ game: updated });
    }),
  );

  router.delete(
    "/library/games/:slug",
    requireProfile,
    wrap(async (req, res) => {
      const profile = req.profile!;
      const slug = String(req.params.slug ?? "");
      const lib = store.getLibrary(profile.id);
      const merged = await libraryFor(profile);
      if (!merged.some((g) => g.slug === slug)) fail(404, "GAME_NOT_FOUND", "Game not found");
      lib.manual = lib.manual.filter((g) => g.slug !== slug);
      if (!lib.removed.includes(slug)) lib.removed.push(slug);
      store.scheduleSave();
      res.json({ ok: true });
    }),
  );

  router.get("/library", requireProfile, (req, res) => {
    const profile = req.profile!;
    res.json({
      installs: installs.reconcile(profile.id),
      favorites: store.getFavorites(profile.id),
      recent: store.getRecent(profile.id),
    });
  });

  router.post("/library/:slug/install", requireProfile, (req, res) => {
    const result = installs.install(req.profile!, String(req.params.slug ?? ""));
    res.status(result.status).json({ install: result.install });
  });

  router.post(
    "/library/:slug/uninstall",
    requireProfile,
    wrap(async (req, res) => {
      await installs.uninstall(req.profile!, String(req.params.slug ?? ""));
      res.json({ ok: true });
    }),
  );

  router.post("/library/:slug/update", requireProfile, (req, res) => {
    const result = installs.update(req.profile!, String(req.params.slug ?? ""));
    res.status(result.status).json({ install: result.install });
  });

  router.post(
    "/library/:slug/favorite",
    requireProfile,
    wrap((req, res) => {
      const profile = req.profile!;
      const slug = String(req.params.slug ?? "");
      const mashup = store.findLiveMashup(slug);
      if (!mashup) fail(404, "MASHUP_NOT_FOUND", "Mashup not found");
      const body = bodyOf(req);
      const favorites = [...store.getFavorites(profile.id)];
      const isFav = favorites.includes(slug);
      const want = typeof body.favorite === "boolean" ? body.favorite : !isFav;
      let next: string[];
      if (want) next = isFav ? favorites : [...favorites, slug];
      else next = favorites.filter((item) => item !== slug);
      store.setFavorites(profile.id, next);
      res.json({ favorites: next });
    }),
  );

  router.post(
    "/library/:slug/launch",
    requireProfile,
    wrap(async (req, res) => {
      const profile = req.profile!;
      const slug = String(req.params.slug ?? "");
      const mashup = store.findLiveMashup(slug);
      if (!mashup) fail(404, "MASHUP_NOT_FOUND", "Mashup not found");
      const body = bodyOf(req);
      const lobbyId = typeof body.lobbyId === "string" && body.lobbyId.trim() ? body.lobbyId.trim() : null;
      if (mashup.modProjectId) {
        const project = store.findModProject(profile.id, mashup.modProjectId);
        if (!project) {
          const response: LaunchResponse = {
            mode: "blocked",
            projectId: mashup.modProjectId,
            reason:
              "This is a real mod project published from another profile or PC. Export the project archive from its creator and import it here to install and launch it.",
          };
          res.json(response);
          return;
        }
        const game = await resolveGame(store, profile, project.gameSlug, ctx.scanRoots);
        const adapter = getAdapterForProject(project);
        const compatibility = adapter.compatibility(game, project);
        if (!compatibility.canInstall || !compatibility.canLaunch) {
          const response: LaunchResponse = {
            mode: "blocked",
            projectId: project.id,
            reason: [...compatibility.issues, ...compatibility.warnings].join(" ") || "This game integration is not ready.",
            compatibility,
          };
          res.json(response);
          return;
        }
        if (!isLocalRequest(req)) {
          const response: LaunchResponse = {
            mode: "blocked",
            projectId: project.id,
            reason: "Launching real games directly only works on the PC running that game locally.",
          };
          res.json(response);
          return;
        }
        let install = mods.getInstall(profile, project.id);
        if (!install || install.status === "failed") {
          const installed = await mods.installProject(profile, project.id);
          install = installed.install;
        } else if (install.status === "disabled") {
          install = (await mods.setEnabled(profile, project.id, true)).install;
        }
        const launch = await mods.launchProject(profile, project.id);
        store.addRecent(profile.id, slug);
        const response: LaunchResponse = launch.ok
          ? { mode: "game", projectId: project.id, install, launch, lobbyId }
          : { mode: "blocked", projectId: project.id, install, launch, reason: launch.message, compatibility };
        res.json(response);
        return;
      }
      let arenaId: string;
      if (lobbyId) {
        const lobby = lobbies.getLobby(lobbyId);
        if (!lobby) fail(404, "LOBBY_NOT_FOUND", "Lobby not found");
        if (!lobby.players.some((player) => player.id === profile.id)) {
          fail(403, "NOT_IN_LOBBY", "You are not in this lobby");
        }
        if (lobby.mashupSlug !== slug) {
          fail(400, "LOBBY_MASHUP_MISMATCH", "Lobby is configured for a different mashup");
        }
        const existingArena = arena.findActiveByLobby(lobby.id);
        if (!existingArena && lobby.hostId !== profile.id) {
          fail(403, "NOT_HOST", "Only the host can start the lobby match");
        }
        arenaId = lobbies.launchArena(lobby);
      } else {
        arenaId = arena.createSoloArena(profile, mashup).arenaId;
      }
      const record = store.getInstall(profile.id, slug);
      if (record && record.status === "installed") store.addRecent(profile.id, slug);
      const response: LaunchResponse = { mode: "arena", arenaId, lobbyId, preview: true };
      res.json(response);
    }),
  );

  // ---- create ----

  router.post(
    "/create/instructions",
    requireProfile,
    wrap(async (req, res) => {
      const profile = req.profile!;
      const body = bodyOf(req);
      const mode = body.mode === "mod" || body.mode === "mash" ? body.mode : null;
      if (!mode) fail(400, "INVALID_INPUT", "mode must be \"mod\" or \"mash\"");
      const games = await resolveGames(profile, body.gameSlugs);
      if (mode === "mod" && games.length !== 1) fail(400, "INVALID_INPUT", "Mod with AI takes exactly one game");
      if (mode === "mash" && (games.length < 1 || games.length > 2)) {
        fail(400, "INVALID_INPUT", "Mash with AI takes one or two games");
      }
      let sourceMashup: Mashup | null = null;
      if (typeof body.remixOf === "string" && body.remixOf.trim()) {
        sourceMashup = store.findLiveMashup(body.remixOf.trim()) ?? null;
        if (!sourceMashup) fail(404, "MASHUP_NOT_FOUND", "Remix source mashup not found");
      }
      const brief = typeof body.brief === "string" ? body.brief.trim().slice(0, 2000) : "";
      const instructions: CreateInstructions = buildCreateInstructions({
        profile,
        mode,
        games,
        brief,
        sourceMashup,
      });
      res.json(instructions);
    }),
  );

  router.post(
    "/create/drafts",
    requireProfile,
    wrap(async (req, res) => {
      const profile = req.profile!;
      const body = bodyOf(req);
      const title = requireString(body.title, "title", { min: 1, max: 80 });
      const brief = requireString(body.brief, "brief", { min: 1, max: 4000 });
      const games = await resolveGames(profile, body.gameSlugs);
      if (games.length > 2) fail(400, "INVALID_INPUT", "A mashup can use at most two games");
      let remixOf: string | null = null;
      let sourceMashup: Mashup | null = null;
      if (typeof body.remixOf === "string" && body.remixOf.trim()) {
        remixOf = body.remixOf.trim();
        sourceMashup = store.findLiveMashup(remixOf) ?? null;
        if (!sourceMashup) fail(404, "MASHUP_NOT_FOUND", "Remix source mashup not found");
      }
      let tagline = typeof body.tagline === "string" ? body.tagline.trim().slice(0, 140) : "";
      if (!tagline) {
        tagline = `${games.map((game) => game.shortName || game.name).join(" × ")} — a community mashup.`;
      }
      let cover: string | null = null;
      if (typeof body.cover === "string" && body.cover.trim()) {
        const candidate = body.cover.trim();
        if ((candidate.startsWith("/") && !candidate.startsWith("//")) || candidate.startsWith("http://") || candidate.startsWith("https://")) {
          cover = candidate.slice(0, 300);
        }
      }
      const slug = store.uniqueSlug(title);
      const mashup = buildDraftMashup({
        profile,
        slug,
        title,
        tagline,
        brief,
        games,
        remixOf,
        cover,
        sourceMashup,
      });
      store.addLocalMashup(mashup);
      res.status(201).json({ mashup });
    }),
  );

  router.get("/my-mashups", requireProfile, (req, res) => {
    const profile = req.profile!;
    const items = store.db.localMashups
      .filter((m) => m.creator.id === profile.id)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    res.json({ items });
  });

  router.post(
    "/my-mashups/:slug/publish",
    requireProfile,
    wrap((req, res) => {
      const profile = req.profile!;
      const slug = String(req.params.slug ?? "");
      const mashup = store.localMashup(slug);
      if (!mashup || mashup.creator.id !== profile.id) fail(404, "MASHUP_NOT_FOUND", "Mashup not found");
      if (mashup.status !== "live") {
        mashup.status = "live";
        mashup.publishedAt = nowIso();
        mashup.updatedAt = nowIso();
        store.scheduleSave();
      }
      res.json({ mashup });
    }),
  );

  router.delete(
    "/my-mashups/:slug",
    requireProfile,
    wrap((req, res) => {
      const profile = req.profile!;
      const slug = String(req.params.slug ?? "");
      const mashup = store.localMashup(slug);
      if (!mashup || mashup.creator.id !== profile.id) fail(404, "MASHUP_NOT_FOUND", "Mashup not found");
      store.removeLocalMashup(slug);
      lobbies.closeLobbiesForMashup(slug, "The mashup was removed by its creator");
      res.json({ ok: true });
    }),
  );

  // ---- real mod platform ----

  router.get("/adapters", (_req, res) => {
    res.json({ adapters: mods.listAdapters() });
  });

  router.get(
    "/adapters/compatibility",
    requireProfile,
    wrap(async (req, res) => {
      const gameSlug = (queryString(req.query.gameSlug) ?? "").trim();
      if (!gameSlug) fail(400, "INVALID_INPUT", "gameSlug is required");
      const projectId = (queryString(req.query.projectId) ?? "").trim() || undefined;
      const compatibility = await mods.compatibility(req.profile!, gameSlug, projectId);
      res.json({ compatibility });
    }),
  );

  router.get("/projects", requireProfile, (req, res) => {
    res.json({ projects: mods.listProjects(req.profile!) });
  });

  router.post(
    "/projects",
    requireProfile,
    wrap(async (req, res) => {
      const body = bodyOf(req);
      const name = requireString(body.name, "name", { min: 2, max: 80 });
      const gameSlug = requireString(body.gameSlug, "gameSlug", { min: 1, max: 80 });
      const description = typeof body.description === "string" ? body.description.trim().slice(0, 2000) : "";
      const brief = typeof body.brief === "string" ? body.brief.trim().slice(0, 4000) : "";
      const version = typeof body.version === "string" ? body.version.trim().slice(0, 20) : "0.1.0";
      const templateId = typeof body.templateId === "string" ? body.templateId.trim().slice(0, 120) : undefined;
      const modType = typeof body.modType === "string" ? body.modType.trim().slice(0, 120) : undefined;
      const project = await mods.createProject(req.profile!, { name, gameSlug, description, brief, version, templateId, modType });
      await store.flushNow();
      res.status(201).json({ project });
    }),
  );

  router.post(
    "/projects/import",
    requireProfile,
    wrap(async (req, res) => {
      const body = bodyOf(req);
      const gameSlug = requireString(body.gameSlug, "gameSlug", { min: 1, max: 80 });
      const project = await mods.importProject(req.profile!, {
        gameSlug,
        name: typeof body.name === "string" ? body.name.trim().slice(0, 80) : undefined,
        archivePath:
          typeof body.archivePath === "string" && body.archivePath.trim()
            ? isLocalRequest(req)
              ? body.archivePath.trim()
              : fail(403, "LOCAL_ONLY", "Importing by local file path is only available on the host PC")
            : undefined,
        archiveBase64: typeof body.archiveBase64 === "string" ? body.archiveBase64 : undefined,
        installRoot: typeof body.installRoot === "string" ? body.installRoot.trim().slice(0, 200) : undefined,
        adapterId: typeof body.adapterId === "string" ? body.adapterId.trim() : undefined,
      });
      await store.flushNow();
      res.status(201).json({ project });
    }),
  );

  router.get(
    "/projects/:id",
    requireProfile,
    wrap(async (req, res) => {
      const projectId = String(req.params.id ?? "");
      try {
        const project = await mods.getProjectDetail(req.profile!, projectId);
        res.json({ project, install: mods.getInstall(req.profile!, project.id) });
      } catch (err) {
        const session = store.findCollabSessionByProject(projectId);
        if (!session || !session.members.some((member) => member.profileId === req.profile!.id)) throw err;
        const record = store.db.modProjects.find((item) => item.id === projectId);
        if (!record) throw err;
        const owner = store.findProfile(record.profileId);
        if (!owner) throw err;
        const project = await mods.getProjectDetail(owner, projectId);
        res.json({ project, install: null });
      }
    }),
  );

  router.patch(
    "/projects/:id",
    requireProfile,
    wrap(async (req, res) => {
      const body = bodyOf(req);
      const project = await mods.updateProjectMetadata(req.profile!, String(req.params.id ?? ""), {
        name: typeof body.name === "string" ? body.name : undefined,
        description: typeof body.description === "string" ? body.description : undefined,
        version: typeof body.version === "string" ? body.version : undefined,
        changelog: typeof body.changelog === "string" ? body.changelog : undefined,
        tags: Array.isArray(body.tags) ? body.tags.map((item: unknown) => String(item)) : undefined,
        gameVersion: body.gameVersion === null ? null : typeof body.gameVersion === "string" ? body.gameVersion : undefined,
        loader: body.loader === null ? null : typeof body.loader === "string" ? body.loader : undefined,
        license: body.license === null ? null : typeof body.license === "string" ? body.license : undefined,
        sourceUrl: body.sourceUrl === null ? null : typeof body.sourceUrl === "string" ? body.sourceUrl : undefined,
        compatibility: Array.isArray(body.compatibility) ? body.compatibility.map((item: unknown) => String(item)) : undefined,
        buildConfig: body.buildConfig && typeof body.buildConfig === "object" && !Array.isArray(body.buildConfig) ? (body.buildConfig as Record<string, unknown>) : undefined,
        dependencies: Array.isArray(body.dependencies) ? (body.dependencies as never) : undefined,
      });
      res.json({ project });
    }),
  );

  const resolveReadableOwner = (viewer: Profile, projectId: string): Profile => {
    const owned = store.findModProject(viewer.id, projectId);
    if (owned) return viewer;
    const session = store.findCollabSessionByProject(projectId);
    if (session && session.members.some((member) => member.profileId === viewer.id)) {
      const record = store.db.modProjects.find((item) => item.id === projectId);
      const owner = record ? store.findProfile(record.profileId) : undefined;
      if (owner) return owner;
    }
    return viewer;
  };

  router.get(
    "/projects/:id/files",
    requireProfile,
    wrap(async (req, res) => {
      const projectId = String(req.params.id ?? "");
      const rel = queryString(req.query.path) ?? "";
      const owner = resolveReadableOwner(req.profile!, projectId);
      const file = await mods.readFile(owner, projectId, rel);
      res.json(file);
    }),
  );

  router.put(
    "/projects/:id/files",
    requireProfile,
    wrap(async (req, res) => {
      const body = bodyOf(req);
      const rel = requireString(body.path, "path", { min: 1, max: 400 });
      if (typeof body.content !== "string") fail(400, "INVALID_INPUT", "content must be a string");
      const project = await mods.writeFile(req.profile!, String(req.params.id ?? ""), rel, body.content);
      res.json({ project });
    }),
  );

  router.delete(
    "/projects/:id/files",
    requireProfile,
    wrap(async (req, res) => {
      const rel = queryString(req.query.path) ?? "";
      const project = await mods.deleteFile(req.profile!, String(req.params.id ?? ""), rel);
      res.json({ project });
    }),
  );

  router.post(
    "/projects/:id/validate",
    requireProfile,
    wrap(async (req, res) => {
      const result = await mods.validateProject(req.profile!, String(req.params.id ?? ""));
      res.json(result);
    }),
  );

  router.post(
    "/projects/:id/build",
    requireProfile,
    wrap(async (req, res) => {
      const result = await mods.buildProject(req.profile!, String(req.params.id ?? ""));
      res.json(result);
    }),
  );

  router.post(
    "/projects/:id/install",
    requireProfile,
    wrap(async (req, res) => {
      if (!isLocalRequest(req)) fail(403, "LOCAL_ONLY", "Installing mods into local games is only available on the host PC");
      const result = await mods.installProject(req.profile!, String(req.params.id ?? ""));
      res.json(result);
    }),
  );

  router.post(
    "/projects/:id/uninstall",
    requireProfile,
    wrap(async (req, res) => {
      if (!isLocalRequest(req)) fail(403, "LOCAL_ONLY", "Uninstalling mods from local games is only available on the host PC");
      const result = await mods.uninstallProject(req.profile!, String(req.params.id ?? ""));
      res.json(result);
    }),
  );

  router.post(
    "/projects/:id/enable",
    requireProfile,
    wrap(async (req, res) => {
      if (!isLocalRequest(req)) fail(403, "LOCAL_ONLY", "Enabling local game mods is only available on the host PC");
      const result = await mods.setEnabled(req.profile!, String(req.params.id ?? ""), true);
      res.json(result);
    }),
  );

  router.post(
    "/projects/:id/disable",
    requireProfile,
    wrap(async (req, res) => {
      if (!isLocalRequest(req)) fail(403, "LOCAL_ONLY", "Disabling local game mods is only available on the host PC");
      const result = await mods.setEnabled(req.profile!, String(req.params.id ?? ""), false);
      res.json(result);
    }),
  );

  router.post(
    "/projects/:id/launch",
    requireProfile,
    wrap(async (req, res) => {
      if (!isLocalRequest(req)) fail(403, "LOCAL_ONLY", "Launching local games is only available on the host PC");
      const result = await mods.launchProject(req.profile!, String(req.params.id ?? ""));
      res.json({ launch: result });
    }),
  );

  router.post(
    "/projects/:id/publish",
    requireProfile,
    wrap(async (req, res) => {
      const result = await mods.publishProject(req.profile!, String(req.params.id ?? ""));
      res.json(result);
    }),
  );

  router.get(
    "/projects/:id/export",
    requireProfile,
    wrap(async (req, res) => {
      const projectId = String(req.params.id ?? "");
      const owner = resolveReadableOwner(req.profile!, projectId);
      const project = mods.getProject(owner, projectId);
      const buffer = await mods.exportProject(owner, project.id);
      res.setHeader("Content-Type", "application/zip");
      res.setHeader("Content-Disposition", `attachment; filename="${project.slug}.mashforge.zip"`);
      res.send(buffer);
    }),
  );

  router.get(
    "/projects/:id/artifacts",
    requireProfile,
    wrap(async (req, res) => {
      const project = await mods.getProjectDetail(req.profile!, String(req.params.id ?? ""));
      const rel = (queryString(req.query.path) ?? "").trim();
      if (!rel) fail(400, "INVALID_INPUT", "path is required");
      const artifact = (project.releaseArtifacts || []).find((item) => item.path === rel || item.name === rel);
      if (!artifact) fail(404, "ARTIFACT_NOT_FOUND", "Release artifact not found");
      const full = path.resolve(project.dir, artifact.path);
      const root = path.resolve(project.dir);
      if (full !== root && !full.startsWith(root + path.sep)) fail(400, "INVALID_PATH", "Invalid artifact path");
      let buffer: Buffer;
      try {
        buffer = await fsp.readFile(full);
      } catch {
        fail(404, "ARTIFACT_MISSING", "Release artifact is missing from disk");
      }
      res.setHeader("Content-Type", "application/octet-stream");
      res.setHeader("Content-Disposition", `attachment; filename="${artifact.name.replace(/"/g, "")}"`);
      res.setHeader("x-mashforge-sha256", artifact.sha256);
      res.send(buffer);
    }),
  );

  router.delete(
    "/projects/:id",
    requireProfile,
    wrap(async (req, res) => {
      const result = await mods.deleteProject(req.profile!, String(req.params.id ?? ""));
      res.json(result);
    }),
  );

  // ---- verification workflow ----

  router.post(
    "/projects/:id/verify",
    requireProfile,
    wrap(async (req, res) => {
      if (!isLocalRequest(req)) fail(403, "LOCAL_ONLY", "Game verification runs local tools and is only available on the host PC");
      const body = bodyOf(req);
      const report = await verification.run(req.profile!, String(req.params.id ?? ""), {
        install: body.install === false ? false : body.install === true ? true : undefined,
        uninstall: body.uninstall === false ? false : body.uninstall === true ? true : undefined,
        launch: body.launch === true,
        observeLaunch: body.observeLaunch === true,
        notes: typeof body.notes === "string" ? body.notes : undefined,
      });
      res.json({ report });
    }),
  );

  router.get(
    "/projects/:id/verifications",
    requireProfile,
    wrap((req, res) => {
      const project = mods.getProject(req.profile!, String(req.params.id ?? ""));
      res.json({ reports: verification.list(req.profile!, project.id) });
    }),
  );

  router.get(
    "/projects/:id/verifications/latest",
    requireProfile,
    wrap((req, res) => {
      const project = mods.getProject(req.profile!, String(req.params.id ?? ""));
      res.json({ report: verification.latest(req.profile!, project.id) });
    }),
  );

  router.post(
    "/projects/:id/verifications/manual",
    requireProfile,
    wrap(async (req, res) => {
      const body = bodyOf(req);
      const stage = body.stage === "launch" || body.stage === "install" || body.stage === "build" || body.stage === "other" ? body.stage : "behavior";
      const status = body.status === "passed" || body.status === "failed" || body.status === "blocked" || body.status === "not-tested" ? body.status : null;
      if (!status) fail(400, "INVALID_INPUT", "status must be passed, failed, blocked, or not-tested");
      const notes = requireString(body.notes, "notes", { min: 1, max: 4000 });
      const report = await verification.manual(req.profile!, String(req.params.id ?? ""), {
        stage,
        status,
        notes,
        evidence: typeof body.evidence === "string" ? body.evidence : undefined,
      });
      res.json({ report });
    }),
  );

  router.get(
    "/verifications/:id",
    requireProfile,
    wrap((req, res) => {
      res.json({ report: verification.get(req.profile!, String(req.params.id ?? "")) });
    }),
  );

  // ---- Agent Bridge (Copy to Agent) ----

  router.get("/agent-bridge", requireProfile, (req, res) => {
    res.json(agentBridge.listState(req.profile!));
  });

  router.get("/agent-bridge/roles", (_req, res) => {
    res.json({ roles: AGENT_ROLES });
  });

  router.get(
    "/projects/:id/agent-bridge/tasks",
    requireProfile,
    wrap((req, res) => {
      const project = mods.getProject(req.profile!, String(req.params.id ?? ""));
      res.json({ tasks: agentBridge.listTasks(req.profile!, project.id) });
    }),
  );

  router.post(
    "/projects/:id/agent-bridge/tasks",
    requireProfile,
    wrap(async (req, res) => {
      const body = bodyOf(req);
      const prompt = requireString(body.prompt, "prompt", { min: 1, max: 12000 });
      const task = await agentBridge.createTask(req.profile!, String(req.params.id ?? ""), {
        title: typeof body.title === "string" ? body.title : undefined,
        prompt,
        role: typeof body.role === "string" ? (body.role as never) : undefined,
        mode: typeof body.mode === "string" ? (body.mode as never) : undefined,
        files: Array.isArray(body.files) ? body.files.map((item: unknown) => String(item)) : undefined,
        includeContext: body.includeContext !== false,
        agentLabel: typeof body.agentLabel === "string" ? body.agentLabel : undefined,
        notes: typeof body.notes === "string" ? body.notes : undefined,
      });
      res.status(201).json({ task });
    }),
  );

  router.get(
    "/agent-bridge/tasks/:id",
    requireProfile,
    wrap(async (req, res) => {
      res.json({ task: await agentBridge.getTaskDetail(req.profile!, String(req.params.id ?? "")) });
    }),
  );

  router.post(
    "/agent-bridge/tasks/:id/regenerate",
    requireProfile,
    wrap(async (req, res) => {
      res.json({ task: await agentBridge.regenerateTask(req.profile!, String(req.params.id ?? "")) });
    }),
  );

  router.get(
    "/agent-bridge/tasks/:id/export",
    requireProfile,
    wrap(async (req, res) => {
      const result = await agentBridge.exportTask(req.profile!, String(req.params.id ?? ""));
      res.setHeader("Content-Type", "application/zip");
      res.setHeader("Content-Disposition", `attachment; filename="${result.fileName.replace(/"/g, "")}"`);
      res.send(result.buffer);
    }),
  );

  router.delete(
    "/agent-bridge/tasks/:id",
    requireProfile,
    wrap(async (req, res) => {
      res.json(await agentBridge.deleteTask(req.profile!, String(req.params.id ?? "")));
    }),
  );

  router.get(
    "/agent-bridge/imports",
    requireProfile,
    wrap((req, res) => {
      const projectId = (queryString(req.query.projectId) ?? "").trim() || undefined;
      const taskId = (queryString(req.query.taskId) ?? "").trim() || undefined;
      res.json({ imports: agentBridge.listImports(req.profile!, projectId, taskId) });
    }),
  );

  router.post(
    "/agent-bridge/tasks/:id/imports",
    requireProfile,
    wrap(async (req, res) => {
      const body = bodyOf(req);
      const files = Array.isArray(body.files)
        ? body.files
            .filter((item: unknown): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
            .map((item: Record<string, unknown>) => ({
              path: typeof item.path === "string" ? item.path : "",
              base64: typeof item.base64 === "string" ? item.base64 : undefined,
              content: typeof item.content === "string" ? item.content : undefined,
            }))
        : undefined;
      const record = await agentBridge.previewImport(req.profile!, String(req.params.id ?? ""), {
        archiveBase64: typeof body.archiveBase64 === "string" ? body.archiveBase64 : undefined,
        fileName: typeof body.fileName === "string" ? body.fileName : undefined,
        files,
        reportText: typeof body.reportText === "string" ? body.reportText : undefined,
      });
      res.status(201).json({ import: record });
    }),
  );

  router.get(
    "/agent-bridge/imports/:id",
    requireProfile,
    wrap((req, res) => {
      res.json({ import: agentBridge.getImport(req.profile!, String(req.params.id ?? "")) });
    }),
  );

  router.post(
    "/agent-bridge/imports/:id/accept",
    requireProfile,
    wrap(async (req, res) => {
      const body = bodyOf(req);
      const result = await agentBridge.acceptImport(req.profile!, String(req.params.id ?? ""), {
        files: Array.isArray(body.files) ? body.files.map((item: unknown) => String(item)) : undefined,
        acceptAll: body.acceptAll === true,
        acceptRisky: body.acceptRisky === true,
        rejectFiles: Array.isArray(body.rejectFiles) ? body.rejectFiles.map((item: unknown) => String(item)) : undefined,
      });
      res.json(result);
    }),
  );

  router.post(
    "/agent-bridge/imports/:id/reject",
    requireProfile,
    wrap((req, res) => {
      const body = bodyOf(req);
      const record = agentBridge.rejectImport(
        req.profile!,
        String(req.params.id ?? ""),
        Array.isArray(body.files) ? body.files.map((item: unknown) => String(item)) : undefined,
      );
      res.json({ import: record });
    }),
  );

  router.post(
    "/agent-bridge/imports/:id/rollback",
    requireProfile,
    wrap(async (req, res) => {
      res.json(await agentBridge.rollbackImport(req.profile!, String(req.params.id ?? "")));
    }),
  );

  router.get("/mods/installed", requireProfile, (req, res) => {
    res.json({ installs: mods.listInstalls(req.profile!) });
  });

  router.get(
    "/mods/status",
    requireProfile,
    wrap(async (req, res) => {
      const gameSlug = queryString(req.query.gameSlug);
      res.json(await modStatus.state(req.profile!, gameSlug));
    }),
  );

  router.get(
    "/mods/load-order",
    requireProfile,
    wrap(async (req, res) => {
      const gameSlug = queryString(req.query.gameSlug);
      if (!gameSlug) fail(400, "INVALID_INPUT", "gameSlug is required");
      res.json(await modStatus.loadOrder(req.profile!, gameSlug));
    }),
  );

  router.put(
    "/mods/load-order",
    requireProfile,
    wrap(async (req, res) => {
      const body = bodyOf(req);
      const gameSlug = requireString(body.gameSlug, "gameSlug", { min: 1, max: 120 });
      const order = Array.isArray(body.order) ? body.order.map((item: unknown) => String(item)) : [];
      res.json(await modStatus.setLoadOrder(req.profile!, gameSlug, order));
    }),
  );

  router.post(
    "/mods/conflicts/resolve",
    requireProfile,
    wrap(async (req, res) => {
      const body = bodyOf(req);
      const gameSlug = requireString(body.gameSlug, "gameSlug", { min: 1, max: 120 });
      const conflictId = requireString(body.conflictId, "conflictId", { min: 1, max: 120 });
      const action = body.action === "keep-winner" ? "keep-winner" : body.action === "disable-loser" ? "disable-loser" : null;
      if (!action) fail(400, "INVALID_INPUT", "action must be \"disable-loser\" or \"keep-winner\"");
      res.json(await modStatus.resolveConflict(req.profile!, { gameSlug, conflictId, action }));
    }),
  );

  // ---- uploads ----

  router.post(
    "/uploads/inspect",
    requireProfile,
    express.raw({ type: () => true, limit: "200mb" }),
    wrap(async (req, res) => {
      const profile = req.profile!;
      const buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const fileName = req.header("x-file-name") || "upload.bin";
      const gameSlug = req.header("x-game-slug") || null;
      const adapterId = req.header("x-adapter-id") || null;
      const installRoot = req.header("x-install-root") || null;
      const projectId = req.header("x-project-id") || null;
      const inspection = await uploads.inspectBuffer(profile, {
        fileName,
        buffer,
        gameSlug,
        adapterId,
        installRoot,
        projectId,
      });
      res.status(201).json({ inspection });
    }),
  );

  router.post(
    "/uploads/chunked/init",
    requireProfile,
    wrap(async (req, res) => {
      const body = bodyOf(req);
      const fileName = typeof body.fileName === "string" && body.fileName.trim() ? body.fileName.trim() : "upload.bin";
      const sizeBytes = Number(body.sizeBytes);
      const chunkSize = body.chunkSize !== undefined ? Number(body.chunkSize) : undefined;
      const result = await uploads.initChunkedUpload(req.profile!, {
        fileName,
        sizeBytes,
        chunkSize,
        gameSlug: typeof body.gameSlug === "string" ? body.gameSlug : null,
        adapterId: typeof body.adapterId === "string" ? body.adapterId : null,
        installRoot: typeof body.installRoot === "string" ? body.installRoot : null,
        projectId: typeof body.projectId === "string" ? body.projectId : null,
      });
      res.status(201).json(result);
    }),
  );

  router.put(
    "/uploads/chunked/:id/chunk",
    requireProfile,
    express.raw({ type: () => true, limit: "16mb" }),
    wrap(async (req, res) => {
      const indexRaw = queryString(req.query.index) ?? req.header("x-chunk-index") ?? "";
      const index = Number(indexRaw);
      const buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const result = await uploads.writeChunk(req.profile!, String(req.params.id ?? ""), index, buffer);
      res.json(result);
    }),
  );

  router.post(
    "/uploads/chunked/:id/complete",
    requireProfile,
    wrap(async (req, res) => {
      const inspection = await uploads.completeChunkedUpload(req.profile!, String(req.params.id ?? ""));
      res.status(201).json({ inspection });
    }),
  );

  router.delete(
    "/uploads/chunked/:id",
    requireProfile,
    wrap(async (req, res) => {
      await uploads.abortChunkedUpload(req.profile!, String(req.params.id ?? ""));
      res.json({ ok: true });
    }),
  );

  router.post(
    "/uploads/folder",
    requireProfile,
    wrap(async (req, res) => {
      const profile = req.profile!;
      const body = bodyOf(req);
      const name = typeof body.name === "string" ? body.name.trim().slice(0, 120) : "Imported Folder";
      const files = Array.isArray(body.files)
        ? body.files
            .filter((file): file is Record<string, unknown> => Boolean(file) && typeof file === "object")
            .map((file) => ({ path: typeof file.path === "string" ? file.path : "", base64: typeof file.base64 === "string" ? file.base64 : "" }))
        : [];
      const inspection = await uploads.inspectFolder(profile, {
        name,
        files,
        gameSlug: typeof body.gameSlug === "string" ? body.gameSlug : null,
        adapterId: typeof body.adapterId === "string" ? body.adapterId : null,
        installRoot: typeof body.installRoot === "string" ? body.installRoot : null,
        projectId: typeof body.projectId === "string" ? body.projectId : null,
      });
      res.status(201).json({ inspection });
    }),
  );

  router.get(
    "/uploads/:id",
    requireProfile,
    wrap(async (req, res) => {
      const staged = await uploads.getStagedAsync(req.profile!, String(req.params.id ?? ""));
      res.json({ inspection: staged.inspection });
    }),
  );

  router.post(
    "/uploads/:id/commit",
    requireProfile,
    wrap(async (req, res) => {
      const body = bodyOf(req);
      const input: UploadCommitInput = {
        gameSlug: typeof body.gameSlug === "string" ? body.gameSlug : "",
        adapterId: typeof body.adapterId === "string" ? body.adapterId : undefined,
        name: typeof body.name === "string" ? body.name : undefined,
        installRoot: typeof body.installRoot === "string" ? body.installRoot : undefined,
        projectId: typeof body.projectId === "string" ? body.projectId : undefined,
        mode: body.mode === "add-to-project" ? "add-to-project" : "new-project",
      };
      const result = await uploads.commit(req.profile!, String(req.params.id ?? ""), input);
      res.status(201).json(result);
    }),
  );

  router.delete(
    "/uploads/:id",
    requireProfile,
    wrap(async (req, res) => {
      await uploads.discard(req.profile!, String(req.params.id ?? ""));
      res.json({ ok: true });
    }),
  );

  // ---- AI providers & agent ----

  router.get("/ai/providers", requireProfile, (req, res) => {
    res.json({ providers: ai.listProviders(req.profile!.id), settings: ai.getSettings(req.profile!.id) });
  });

  router.post(
    "/ai/providers",
    requireProfile,
    wrap((req, res) => {
      const body = bodyOf(req);
      const provider = ai.upsertProvider(req.profile!.id, {
        name: typeof body.name === "string" ? body.name : undefined,
        kind: typeof body.kind === "string" ? (body.kind as never) : undefined,
        baseUrl: typeof body.baseUrl === "string" ? body.baseUrl : undefined,
        model: typeof body.model === "string" ? body.model : undefined,
        apiKey: typeof body.apiKey === "string" ? body.apiKey : undefined,
        clearApiKey: body.clearApiKey === true,
        headers: body.headers && typeof body.headers === "object" && !Array.isArray(body.headers) ? (body.headers as Record<string, string>) : undefined,
        temperature: typeof body.temperature === "number" ? body.temperature : undefined,
        maxTokens: typeof body.maxTokens === "number" ? body.maxTokens : undefined,
        contextLimit: typeof body.contextLimit === "number" ? body.contextLimit : undefined,
        timeoutMs: typeof body.timeoutMs === "number" ? body.timeoutMs : undefined,
        maxRetries: typeof body.maxRetries === "number" ? body.maxRetries : undefined,
        workspaceAccess: typeof body.workspaceAccess === "string" ? (body.workspaceAccess as never) : undefined,
        enabled: typeof body.enabled === "boolean" ? body.enabled : undefined,
      });
      res.status(201).json({ provider });
    }),
  );

  router.patch(
    "/ai/providers/:id",
    requireProfile,
    wrap((req, res) => {
      const body = bodyOf(req);
      const provider = ai.upsertProvider(req.profile!.id, {
        id: String(req.params.id ?? ""),
        name: typeof body.name === "string" ? body.name : undefined,
        kind: typeof body.kind === "string" ? (body.kind as never) : undefined,
        baseUrl: typeof body.baseUrl === "string" ? body.baseUrl : undefined,
        model: typeof body.model === "string" ? body.model : undefined,
        apiKey: typeof body.apiKey === "string" ? body.apiKey : undefined,
        clearApiKey: body.clearApiKey === true,
        headers: body.headers && typeof body.headers === "object" && !Array.isArray(body.headers) ? (body.headers as Record<string, string>) : undefined,
        temperature: typeof body.temperature === "number" ? body.temperature : undefined,
        maxTokens: typeof body.maxTokens === "number" ? body.maxTokens : undefined,
        contextLimit: typeof body.contextLimit === "number" ? body.contextLimit : undefined,
        timeoutMs: typeof body.timeoutMs === "number" ? body.timeoutMs : undefined,
        maxRetries: typeof body.maxRetries === "number" ? body.maxRetries : undefined,
        workspaceAccess: typeof body.workspaceAccess === "string" ? (body.workspaceAccess as never) : undefined,
        enabled: typeof body.enabled === "boolean" ? body.enabled : undefined,
      });
      res.json({ provider });
    }),
  );

  router.delete(
    "/ai/providers/:id",
    requireProfile,
    wrap((req, res) => {
      ai.deleteProvider(req.profile!.id, String(req.params.id ?? ""));
      res.json({ ok: true });
    }),
  );

  router.post(
    "/ai/providers/:id/test",
    requireProfile,
    wrap(async (req, res) => {
      const result = await ai.testProvider(req.profile!.id, String(req.params.id ?? ""));
      res.json(result);
    }),
  );

  router.get(
    "/ai/models",
    requireProfile,
    wrap(async (req, res) => {
      const result = await ai.discoverModels(req.profile!.id, {
        kind: (queryString(req.query.kind) as never) || undefined,
        baseUrl: queryString(req.query.baseUrl) || undefined,
        providerId: queryString(req.query.providerId) || undefined,
      });
      res.json(result);
    }),
  );

  router.post(
    "/ai/providers/:id/models",
    requireProfile,
    wrap(async (req, res) => {
      const result = await ai.discoverModels(req.profile!.id, { providerId: String(req.params.id ?? "") });
      res.json(result);
    }),
  );

  router.get("/ai/settings", requireProfile, (req, res) => {
    res.json({ settings: ai.getSettings(req.profile!.id) });
  });

  router.patch(
    "/ai/settings",
    requireProfile,
    wrap((req, res) => {
      const body = bodyOf(req);
      if (body.allowCommands === true && !isLocalRequest(req)) {
        fail(403, "LOCAL_ONLY", "Enabling shell commands for AI runs is only available on the host PC");
      }
      const settings = ai.updateSettings(req.profile!.id, {
        defaultProviderId: body.defaultProviderId === null ? null : typeof body.defaultProviderId === "string" ? body.defaultProviderId : undefined,
        allowCommands: typeof body.allowCommands === "boolean" ? body.allowCommands : undefined,
        maxIterations: typeof body.maxIterations === "number" ? body.maxIterations : undefined,
        defaultAgentId: typeof body.defaultAgentId === "string" ? body.defaultAgentId : undefined,
        fallbackProviderId: body.fallbackProviderId === null ? null : typeof body.fallbackProviderId === "string" ? body.fallbackProviderId : undefined,
        allowFallback: typeof body.allowFallback === "boolean" ? body.allowFallback : undefined,
        defaultRole: typeof body.defaultRole === "string" ? (body.defaultRole as never) : undefined,
      });
      res.json({ settings });
    }),
  );

  router.get("/ai/runs", requireProfile, (req, res) => {
    const projectId = (queryString(req.query.projectId) ?? "").trim() || undefined;
    res.json({ runs: ai.listRuns(req.profile!.id, projectId) });
  });

  router.get(
    "/projects/:id/agent/runs",
    requireProfile,
    wrap((req, res) => {
      const project = mods.getProject(req.profile!, String(req.params.id ?? ""));
      res.json({ runs: ai.listRuns(req.profile!.id, project.id) });
    }),
  );

  router.post(
    "/projects/:id/agent/runs",
    requireProfile,
    wrap(async (req, res) => {
      const profile = req.profile!;
      const project = mods.getProject(profile, String(req.params.id ?? ""));
      const body = bodyOf(req);
      const prompt = typeof body.prompt === "string" ? body.prompt.trim().slice(0, 8000) : "";
      if (!prompt) fail(400, "INVALID_INPUT", "prompt is required");
      const resolved = agents.resolveAgentForProject(profile, project.id, typeof body.agentId === "string" ? body.agentId : undefined);
      if (resolved.builtin) {
        const run = ai.startRun(profile, project.id, {
          prompt,
          providerId: typeof body.providerId === "string" ? body.providerId : undefined,
          role: typeof body.role === "string" ? (body.role as never) : undefined,
        });
        res.status(202).json({ run });
        return;
      }
      if (!isLocalRequest(req)) {
        fail(403, "LOCAL_ONLY", "Running external CLI agents is only available on the host PC");
      }
      const run = await agents.startExternalRun(profile, project, resolved.agent, prompt);
      res.status(202).json({ run });
    }),
  );

  router.get(
    "/ai/runs/:id",
    requireProfile,
    wrap((req, res) => {
      res.json({ run: ai.getRun(req.profile!.id, String(req.params.id ?? "")) });
    }),
  );

  router.post(
    "/ai/runs/:id/cancel",
    requireProfile,
    wrap((req, res) => {
      const profile = req.profile!;
      const runId = String(req.params.id ?? "");
      const existing = store.findAgentRun(profile.id, runId);
      if (!existing) fail(404, "RUN_NOT_FOUND", "Agent run not found");
      const run = existing.external ? agents.cancelRun(profile, runId) : ai.cancelRun(profile.id, runId);
      res.json({ run });
    }),
  );

  router.post(
    "/ai/runs/:id/review",
    requireProfile,
    wrap(async (req, res) => {
      const body = bodyOf(req);
      const action = body.action === "reject" ? "reject" : body.action === "accept" ? "accept" : null;
      if (!action) fail(400, "INVALID_INPUT", "action must be \"accept\" or \"reject\"");
      const run = await agents.reviewRun(req.profile!, String(req.params.id ?? ""), action);
      res.json({ run });
    }),
  );

  // ---- agent manager (BYOA) ----

  router.get(
    "/agents",
    requireProfile,
    wrap(async (req, res) => {
      res.json(await agents.listState(req.profile!));
    }),
  );

  router.post(
    "/agents/detect",
    requireProfile,
    wrap(async (req, res) => {
      if (!isLocalRequest(req)) fail(403, "LOCAL_ONLY", "Detecting local CLI agents is only available on the host PC");
      res.json({ detected: await agents.detectAgents(true) });
    }),
  );

  router.post(
    "/agents",
    requireProfile,
    wrap(async (req, res) => {
      if (!isLocalRequest(req)) fail(403, "LOCAL_ONLY", "Registering external CLI agents is only available on the host PC");
      const body = bodyOf(req);
      const agent = await agents.createAgent(req.profile!, {
        kind: typeof body.kind === "string" ? (body.kind as never) : undefined,
        name: typeof body.name === "string" ? body.name : undefined,
        executable: typeof body.executable === "string" ? body.executable : undefined,
        argsTemplate: Array.isArray(body.argsTemplate) ? body.argsTemplate.map((arg: unknown) => String(arg)) : undefined,
        instructionStyle: typeof body.instructionStyle === "string" ? (body.instructionStyle as never) : undefined,
        instructionFile: typeof body.instructionFile === "string" ? body.instructionFile : undefined,
        workingDir: typeof body.workingDir === "string" ? body.workingDir : undefined,
        model: typeof body.model === "string" ? body.model : undefined,
        provider: typeof body.provider === "string" ? body.provider : undefined,
        env: body.env && typeof body.env === "object" && !Array.isArray(body.env) ? (body.env as Record<string, string>) : undefined,
        enabled: typeof body.enabled === "boolean" ? body.enabled : undefined,
        permissions: body.permissions && typeof body.permissions === "object" ? (body.permissions as never) : undefined,
        capabilities: body.capabilities && typeof body.capabilities === "object" ? (body.capabilities as never) : undefined,
      });
      res.status(201).json({ agent });
    }),
  );

  router.post(
    "/agents/default",
    requireProfile,
    wrap(async (req, res) => {
      const body = bodyOf(req);
      const agentId = requireString(body.agentId, "agentId", { min: 1, max: 100 });
      await agents.setDefaultAgent(req.profile!, agentId);
      res.json({ defaultAgentId: agentId });
    }),
  );

  router.patch(
    "/agents/:id",
    requireProfile,
    wrap(async (req, res) => {
      const body = bodyOf(req);
      const agent = await agents.updateAgent(req.profile!, String(req.params.id ?? ""), {
        kind: typeof body.kind === "string" ? (body.kind as never) : undefined,
        name: typeof body.name === "string" ? body.name : undefined,
        executable: typeof body.executable === "string" ? body.executable : undefined,
        argsTemplate: Array.isArray(body.argsTemplate) ? body.argsTemplate.map((arg: unknown) => String(arg)) : undefined,
        instructionStyle: typeof body.instructionStyle === "string" ? (body.instructionStyle as never) : undefined,
        instructionFile: typeof body.instructionFile === "string" ? body.instructionFile : undefined,
        workingDir: typeof body.workingDir === "string" ? body.workingDir : undefined,
        model: typeof body.model === "string" ? body.model : undefined,
        provider: typeof body.provider === "string" ? body.provider : undefined,
        env: body.env && typeof body.env === "object" && !Array.isArray(body.env) ? (body.env as Record<string, string>) : undefined,
        enabled: typeof body.enabled === "boolean" ? body.enabled : undefined,
        permissions: body.permissions && typeof body.permissions === "object" ? (body.permissions as never) : undefined,
        capabilities: body.capabilities && typeof body.capabilities === "object" ? (body.capabilities as never) : undefined,
      });
      res.json({ agent });
    }),
  );

  router.delete(
    "/agents/:id",
    requireProfile,
    wrap((req, res) => {
      agents.deleteAgent(req.profile!, String(req.params.id ?? ""));
      res.json({ ok: true });
    }),
  );

  router.post(
    "/agents/:id/approve",
    requireProfile,
    wrap(async (req, res) => {
      const body = bodyOf(req);
      const agent = await agents.approveAgent(req.profile!, String(req.params.id ?? ""), {
        fileAccess: body.fileAccess === true,
        shell: body.shell === true,
      });
      res.json({ agent });
    }),
  );

  router.post(
    "/agents/:id/test",
    requireProfile,
    wrap(async (req, res) => {
      const result = await agents.testAgent(req.profile!, String(req.params.id ?? ""));
      res.json(result);
    }),
  );

  router.post(
    "/agents/:id/acceptance",
    requireProfile,
    wrap((req, res) => {
      const body = bodyOf(req);
      const status = requireString(body.status, "status", { min: 1, max: 40 }) as never;
      const evidence = Array.isArray(body.evidence)
        ? body.evidence.map((item: unknown) => String(item))
        : typeof body.evidence === "string"
          ? body.evidence.split(/\r?\n/).map((item) => item.trim()).filter(Boolean)
          : [];
      const agent = agents.recordAcceptance(req.profile!, String(req.params.id ?? ""), {
        status,
        evidence,
        notes: typeof body.notes === "string" ? body.notes : null,
      });
      res.json({ agent });
    }),
  );

  router.post(
    "/projects/:id/agents/:agentId/copy-task",
    requireProfile,
    wrap(async (req, res) => {
      const body = bodyOf(req);
      const prompt = requireString(body.prompt, "prompt", { min: 1, max: 12000 });
      const task = await agents.createCopyToAgentTask(
        req.profile!,
        String(req.params.id ?? ""),
        String(req.params.agentId ?? ""),
        prompt,
        {
          title: typeof body.title === "string" ? body.title : undefined,
          notes: typeof body.notes === "string" ? body.notes : undefined,
        },
      );
      res.status(201).json({ task });
    }),
  );

  router.post(
    "/projects/:id/agent/assign",
    requireProfile,
    wrap((req, res) => {
      const profile = req.profile!;
      const project = mods.getProject(profile, String(req.params.id ?? ""));
      const body = bodyOf(req);
      const agentId = requireString(body.agentId, "agentId", { min: 1, max: 100 });
      const assignments = agents.assignAgent(profile, project.id, agentId);
      res.json({ assignments });
    }),
  );

  router.post(
    "/projects/:id/rollback",
    requireProfile,
    wrap(async (req, res) => {
      const body = bodyOf(req);
      const revisionId = requireString(body.revisionId, "revisionId", { min: 1, max: 100 });
      const project = await mods.rollbackRevision(req.profile!, String(req.params.id ?? ""), revisionId);
      res.json({ project });
    }),
  );

  // ---- multi-agent orchestration ----

  router.get(
    "/orchestrations",
    requireProfile,
    wrap((req, res) => {
      const projectId = queryString(req.query.projectId);
      res.json({ orchestrations: orchestrator.list(req.profile!, projectId) });
    }),
  );

  router.post(
    "/projects/:id/orchestrations",
    requireProfile,
    wrap(async (req, res) => {
      const body = bodyOf(req);
      const prompt = requireString(body.prompt, "prompt", { min: 1, max: 4000 });
      const tasks = Array.isArray(body.tasks)
        ? body.tasks
            .filter((item: unknown): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
            .map((item: Record<string, unknown>) => ({
              title: typeof item.title === "string" ? item.title : undefined,
              prompt: typeof item.prompt === "string" ? item.prompt : "",
              agentId: typeof item.agentId === "string" ? item.agentId : undefined,
              role: typeof item.role === "string" ? (item.role as never) : undefined,
              mode: item.mode === "copy-to-agent" ? ("copy-to-agent" as const) : item.mode === "agent" ? ("agent" as const) : undefined,
              files: Array.isArray(item.files) ? item.files.map((file: unknown) => String(file)) : undefined,
            }))
            .filter((item: { prompt: string }) => item.prompt.trim().length > 0)
        : undefined;
      const roles = Array.isArray(body.roles) ? body.roles.map((item: unknown) => String(item)) : undefined;
      const orchestration = await orchestrator.create(req.profile!, String(req.params.id ?? ""), {
        title: typeof body.title === "string" ? body.title : undefined,
        prompt,
        agentId: typeof body.agentId === "string" ? body.agentId : undefined,
        tasks,
        autoSplit: body.autoSplit === true,
        roles: roles as never,
      });
      res.status(201).json({ orchestration });
    }),
  );

  router.get(
    "/orchestrations/:id",
    requireProfile,
    wrap(async (req, res) => {
      res.json({ orchestration: await orchestrator.get(req.profile!, String(req.params.id ?? "")) });
    }),
  );

  router.post(
    "/orchestrations/:id/tasks/:taskId/review",
    requireProfile,
    wrap(async (req, res) => {
      const body = bodyOf(req);
      const action = body.action === "reject" ? "reject" : body.action === "accept" ? "accept" : null;
      if (!action) fail(400, "INVALID_INPUT", "action must be \"accept\" or \"reject\"");
      const files = Array.isArray(body.files) ? body.files.map((item: unknown) => String(item)) : undefined;
      const orchestration = await orchestrator.reviewTask(req.profile!, String(req.params.id ?? ""), String(req.params.taskId ?? ""), action, files);
      res.json({ orchestration });
    }),
  );

  router.post(
    "/orchestrations/:id/merge",
    requireProfile,
    wrap(async (req, res) => {
      const body = bodyOf(req);
      const taskIds = Array.isArray(body.taskIds) ? body.taskIds.map((item: unknown) => String(item)) : undefined;
      const files = body.files && typeof body.files === "object" && !Array.isArray(body.files) ? (body.files as Record<string, string[]>) : undefined;
      const strategy = body.strategy === "last-wins" ? "last-wins" : "fail-on-conflict";
      const orchestration = await orchestrator.merge(req.profile!, String(req.params.id ?? ""), { taskIds, files, strategy });
      res.json({ orchestration });
    }),
  );

  router.post(
    "/orchestrations/:id/rollback",
    requireProfile,
    wrap(async (req, res) => {
      res.json({ orchestration: await orchestrator.rollback(req.profile!, String(req.params.id ?? "")) });
    }),
  );

  router.post(
    "/orchestrations/:id/tasks/:taskId/retry",
    requireProfile,
    wrap(async (req, res) => {
      res.json({ orchestration: await orchestrator.retryTask(req.profile!, String(req.params.id ?? ""), String(req.params.taskId ?? "")) });
    }),
  );

  router.post(
    "/orchestrations/:id/cancel",
    requireProfile,
    wrap(async (req, res) => {
      res.json({ orchestration: await orchestrator.cancel(req.profile!, String(req.params.id ?? "")) });
    }),
  );

  router.post(
    "/orchestrations/:id/tasks/:taskId/bridge",
    requireProfile,
    wrap(async (req, res) => {
      res.json({
        orchestration: await orchestrator.ensureBridgeTask(
          req.profile!,
          String(req.params.id ?? ""),
          String(req.params.taskId ?? ""),
        ),
      });
    }),
  );

  // ---- online mod catalog ----

  router.get(
    "/mod-catalog",
    optionalProfile,
    wrap((req, res) => {
      const query = {
        search: queryString(req.query.search),
        game: queryString(req.query.game),
        loader: queryString(req.query.loader),
        category: queryString(req.query.category),
        tag: queryString(req.query.tag),
        author: queryString(req.query.author),
        sort: queryString(req.query.sort) as "trending" | "recently-updated" | "recently-published" | "name" | "downloads" | undefined,
      };
      res.json(catalog.list(req.profile, query));
    }),
  );

  router.get(
    "/mod-catalog/history",
    requireProfile,
    wrap((req, res) => {
      res.json({ downloads: catalog.history(req.profile!) });
    }),
  );

  router.post(
    "/mod-catalog/publish",
    requireProfile,
    wrap(async (req, res) => {
      const body = bodyOf(req);
      const projectId = requireString(body.projectId, "projectId", { min: 1, max: 120 });
      const listing = await catalog.publish(req.profile!, {
        projectId,
        listingId: typeof body.listingId === "string" ? body.listingId : undefined,
        name: typeof body.name === "string" ? body.name : undefined,
        description: typeof body.description === "string" ? body.description : undefined,
        changelog: typeof body.changelog === "string" ? body.changelog : undefined,
        gameVersion: typeof body.gameVersion === "string" ? body.gameVersion : undefined,
        modVersion: typeof body.modVersion === "string" ? body.modVersion : undefined,
        loader: typeof body.loader === "string" ? body.loader : undefined,
        tags: Array.isArray(body.tags) ? body.tags.map((item: unknown) => String(item)) : undefined,
        categories: Array.isArray(body.categories) ? body.categories.map((item: unknown) => String(item)) : undefined,
        screenshots: Array.isArray(body.screenshots) ? body.screenshots.map((item: unknown) => String(item)) : undefined,
        previewImage: typeof body.previewImage === "string" ? body.previewImage : undefined,
        installInstructions: typeof body.installInstructions === "string" ? body.installInstructions : undefined,
        compatibility: Array.isArray(body.compatibility) ? body.compatibility.map((item: unknown) => String(item)) : undefined,
        sourceUrl: typeof body.sourceUrl === "string" ? body.sourceUrl : undefined,
        license: typeof body.license === "string" ? body.license : undefined,
        releaseNotes: typeof body.releaseNotes === "string" ? body.releaseNotes : undefined,
        visibility: body.visibility === "unlisted" || body.visibility === "private" ? body.visibility : body.visibility === "public" ? "public" : undefined,
      });
      res.status(201).json({ listing });
    }),
  );

  router.get(
    "/mod-catalog/:slug",
    optionalProfile,
    wrap((req, res) => {
      res.json({ listing: catalog.get(req.profile, String(req.params.slug ?? "")) });
    }),
  );

  router.post(
    "/mod-catalog/:slug/unpublish",
    requireProfile,
    wrap(async (req, res) => {
      res.json({ listing: await catalog.unpublish(req.profile!, String(req.params.slug ?? "")) });
    }),
  );

  router.delete(
    "/mod-catalog/:slug",
    requireProfile,
    wrap(async (req, res) => {
      res.json(await catalog.remove(req.profile!, String(req.params.slug ?? "")));
    }),
  );

  router.post(
    "/mod-catalog/:slug/favorite",
    requireProfile,
    wrap(async (req, res) => {
      const body = bodyOf(req);
      const favorite = typeof body.favorite === "boolean" ? body.favorite : undefined;
      res.json(await catalog.favorite(req.profile!, String(req.params.slug ?? ""), favorite));
    }),
  );

  router.get(
    "/mod-catalog/:slug/download",
    optionalProfile,
    wrap(async (req, res) => {
      const result = await catalog.download(req.profile, String(req.params.slug ?? ""));
      res.setHeader("Content-Type", "application/zip");
      res.setHeader("Content-Disposition", `attachment; filename="${result.fileName.replace(/"/g, "")}"`);
      res.setHeader("x-mashforge-sha256", result.sha256);
      res.setHeader("x-mashforge-version", result.listing.modVersion);
      res.setHeader("x-mashforge-files", String(result.listing.manifest.fileCount));
      res.setHeader("x-mashforge-executables", String(result.listing.manifest.executableCount));
      res.send(result.buffer);
    }),
  );

  router.post(
    "/mod-catalog/:slug/install",
    requireProfile,
    wrap(async (req, res) => {
      const result = await catalog.install(req.profile!, String(req.params.slug ?? ""));
      res.status(201).json(result);
    }),
  );

  router.post(
    "/mod-catalog/:slug/verify",
    optionalProfile,
    wrap(async (req, res) => {
      res.json({ verification: await catalog.verify(req.profile, String(req.params.slug ?? "")) });
    }),
  );

  // ---- collaborative project sessions ----

  router.get(
    "/collab/sessions",
    requireProfile,
    wrap((req, res) => {
      res.json({ sessions: collab.listSessions(req.profile!) });
    }),
  );

  router.post(
    "/projects/:id/collab",
    requireProfile,
    wrap(async (req, res) => {
      const body = bodyOf(req);
      const session = await collab.ensureSession(req.profile!, String(req.params.id ?? ""), typeof body.title === "string" ? body.title : undefined);
      res.status(201).json({ session });
    }),
  );

  router.get(
    "/projects/:id/collab",
    requireProfile,
    wrap((req, res) => {
      res.json({ session: collab.getSession(req.profile!, String(req.params.id ?? "")) });
    }),
  );

  router.get(
    "/projects/:id/collab/sync",
    requireProfile,
    wrap(async (req, res) => {
      res.json({ sync: await collab.sync(req.profile!, String(req.params.id ?? "")) });
    }),
  );

  router.post(
    "/projects/:id/collab/invite",
    requireProfile,
    wrap(async (req, res) => {
      const body = bodyOf(req);
      const role = body.role === "editor" || body.role === "reviewer" || body.role === "viewer" ? body.role : null;
      if (!role) fail(400, "INVALID_INPUT", "role must be editor, reviewer, or viewer");
      const session = await collab.invite(req.profile!, String(req.params.id ?? ""), {
        profileId: typeof body.profileId === "string" ? body.profileId : undefined,
        handle: typeof body.handle === "string" ? body.handle : undefined,
        role,
      });
      res.json({ session });
    }),
  );

  router.patch(
    "/projects/:id/collab/members/:memberId",
    requireProfile,
    wrap(async (req, res) => {
      const body = bodyOf(req);
      const role = body.role === "editor" || body.role === "reviewer" || body.role === "viewer" ? body.role : null;
      if (!role) fail(400, "INVALID_INPUT", "role must be editor, reviewer, or viewer");
      const session = await collab.updateMember(req.profile!, String(req.params.id ?? ""), String(req.params.memberId ?? ""), role);
      res.json({ session });
    }),
  );

  router.delete(
    "/projects/:id/collab/members/:memberId",
    requireProfile,
    wrap(async (req, res) => {
      const session = await collab.removeMember(req.profile!, String(req.params.id ?? ""), String(req.params.memberId ?? ""));
      res.json({ session });
    }),
  );

  router.post(
    "/projects/:id/collab/proposals",
    requireProfile,
    wrap(async (req, res) => {
      const body = bodyOf(req);
      const title = requireString(body.title, "title", { min: 1, max: 160 });
      const files = Array.isArray(body.files)
        ? body.files
            .filter((item: unknown): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
            .map((item: Record<string, unknown>) => ({
              path: typeof item.path === "string" ? item.path : "",
              content: typeof item.content === "string" ? item.content : undefined,
              base64: typeof item.base64 === "string" ? item.base64 : undefined,
              delete: item.delete === true,
            }))
        : [];
      const proposal = await collab.createProposal(req.profile!, String(req.params.id ?? ""), {
        title,
        description: typeof body.description === "string" ? body.description : undefined,
        files,
      });
      res.status(201).json({ proposal });
    }),
  );

  router.post(
    "/collab/proposals/:id/review",
    requireProfile,
    wrap(async (req, res) => {
      const body = bodyOf(req);
      const action = body.action === "approve" ? "approve" : body.action === "reject" ? "reject" : null;
      if (!action) fail(400, "INVALID_INPUT", "action must be \"approve\" or \"reject\"");
      const proposal = await collab.reviewProposal(req.profile!, String(req.params.id ?? ""), action, typeof body.note === "string" ? body.note : undefined);
      res.json({ proposal });
    }),
  );

  router.post(
    "/collab/proposals/:id/apply",
    requireProfile,
    wrap(async (req, res) => {
      res.json(await collab.applyProposal(req.profile!, String(req.params.id ?? "")));
    }),
  );

  router.post(
    "/collab/proposals/:id/withdraw",
    requireProfile,
    wrap(async (req, res) => {
      res.json({ proposal: await collab.withdrawProposal(req.profile!, String(req.params.id ?? "")) });
    }),
  );

  // ---- lobbies ----

  router.get("/lobbies", optionalProfile, (req, res) => {
    const mashup = queryString(req.query.mashup);
    const visibility = queryString(req.query.visibility);
    res.json({ lobbies: lobbies.listSummaries({ profileId: req.profile?.id, mashup, visibility }) });
  });

  router.post(
    "/lobbies",
    requireProfile,
    wrap((req, res) => {
      const body = bodyOf(req);
      const mashupSlug = requireString(body.mashupSlug, "mashupSlug", { min: 1, max: 120 });
      const lobby = lobbies.createLobby(req.profile!, {
        mashupSlug,
        name: typeof body.name === "string" ? body.name : undefined,
        visibility: typeof body.visibility === "string" ? body.visibility : undefined,
        maxPlayers: body.maxPlayers,
        region: typeof body.region === "string" ? body.region : undefined,
        voiceEnabled: body.voiceEnabled !== false,
      });
      res.status(201).json({ lobby });
    }),
  );

  router.post(
    "/lobbies/join",
    requireProfile,
    wrap((req, res) => {
      const body = bodyOf(req);
      const lobby = lobbies.joinLobby(req.profile!, {
        code: typeof body.code === "string" ? body.code : undefined,
        lobbyId: typeof body.lobbyId === "string" ? body.lobbyId : undefined,
      });
      res.json({ lobby });
    }),
  );

  router.get("/lobbies/:id", optionalProfile, (req, res) => {
    const lobby = lobbies.getLobby(String(req.params.id ?? ""));
    if (!lobby) fail(404, "LOBBY_NOT_FOUND", "Lobby not found");
    if (lobby.visibility === "private" && !isLocalRequest(req)) {
      if (!req.profile) fail(401, "UNAUTHENTICATED", "Sign in to view this lobby");
      const isMember = lobby.players.some((p) => p.id === req.profile!.id);
      if (!isMember) {
        res.json({ lobby: { ...lobby, chat: [] } });
        return;
      }
    }
    res.json({ lobby });
  });

  router.post(
    "/lobbies/:id/leave",
    requireProfile,
    wrap((req, res) => {
      lobbies.leaveLobby(req.profile!.id, String(req.params.id ?? ""));
      res.json({ ok: true });
    }),
  );

  router.post(
    "/lobbies/:id/ready",
    requireProfile,
    wrap((req, res) => {
      const body = bodyOf(req);
      const ready = typeof body.ready === "boolean" ? body.ready : undefined;
      const lobby = lobbies.ready(req.profile!.id, String(req.params.id ?? ""), ready);
      res.json({ lobby });
    }),
  );

  router.post(
    "/lobbies/:id/start",
    requireProfile,
    wrap(async (req, res) => {
      const profile = req.profile!;
      const lobby = lobbies.getLobby(String(req.params.id ?? ""));
      if (!lobby) fail(404, "LOBBY_NOT_FOUND", "Lobby not found");
      if (lobby.hostId !== profile.id) fail(403, "NOT_HOST", "Only the host can start the match");
      const mashup = store.findLiveMashup(lobby.mashupSlug);
      if (mashup?.modProjectId && isLocalRequest(req)) {
        const project = store.findModProject(profile.id, mashup.modProjectId);
        if (project) {
          const game = await resolveGame(store, profile, project.gameSlug, ctx.scanRoots);
          const adapter = getAdapterForProject(project);
          const compatibility = adapter.compatibility(game, project);
          if (compatibility.canInstall && compatibility.canLaunch) {
            let install = mods.getInstall(profile, project.id);
            if (!install || install.status === "failed") install = (await mods.installProject(profile, project.id)).install;
            else if (install.status === "disabled") install = (await mods.setEnabled(profile, project.id, true)).install;
            const launch = await mods.launchProject(profile, project.id);
            if (launch.ok) {
              const result = lobbies.startGame(profile.id, lobby.id);
              res.json({ lobby: result.lobby, arenaId: "", mode: "game", launch });
              return;
            }
          }
        }
      }
      const result = lobbies.start(profile.id, lobby.id);
      res.json({ lobby: result.lobby, arenaId: result.arenaId, mode: "arena" });
    }),
  );

  router.post(
    "/lobbies/:id/reset",
    requireProfile,
    wrap((req, res) => {
      const lobby = lobbies.resetToWaiting(req.profile!.id, String(req.params.id ?? ""));
      res.json({ lobby });
    }),
  );

  router.post(
    "/lobbies/:id/kick",
    requireProfile,
    wrap((req, res) => {
      const body = bodyOf(req);
      const playerId = requireString(body.playerId, "playerId", { min: 1, max: 120 });
      const lobby = lobbies.kick(req.profile!.id, String(req.params.id ?? ""), playerId);
      res.json({ lobby });
    }),
  );

  router.patch(
    "/lobbies/:id",
    requireProfile,
    wrap((req, res) => {
      const body = bodyOf(req);
      const lobby = lobbies.patch(req.profile!.id, String(req.params.id ?? ""), {
        visibility: body.visibility,
        locked: body.locked,
        name: body.name,
        maxPlayers: body.maxPlayers,
      });
      res.json({ lobby });
    }),
  );

  router.post(
    "/lobbies/:id/chat",
    requireProfile,
    wrap((req, res) => {
      const body = bodyOf(req);
      const text = requireString(body.text, "text", { min: 1, max: 200 });
      const message = lobbies.chat(req.profile!.id, String(req.params.id ?? ""), text);
      res.status(201).json({ message });
    }),
  );

  router.post(
    "/lobbies/:id/voice",
    requireProfile,
    wrap((req, res) => {
      const body = bodyOf(req);
      if (typeof body.inVoice !== "boolean") fail(400, "INVALID_INPUT", "inVoice must be a boolean");
      const lobby = lobbies.setVoice(req.profile!.id, String(req.params.id ?? ""), {
        inVoice: body.inVoice,
        muted: typeof body.muted === "boolean" ? body.muted : undefined,
        deafened: typeof body.deafened === "boolean" ? body.deafened : undefined,
      });
      res.json({ lobby });
    }),
  );

  router.post(
    "/lobbies/:id/invite",
    requireProfile,
    wrap((req, res) => {
      const body = bodyOf(req);
      const friendId = requireString(body.friendId, "friendId", { min: 1, max: 120 });
      lobbies.invite(req.profile!.id, String(req.params.id ?? ""), friendId);
      res.json({ ok: true });
    }),
  );

  // ---- friends & DMs ----

  router.get("/friends", requireProfile, (req, res) => {
    const profile = req.profile!;
    const friends = friendListFor(profile.id);
    const friendIds = new Set(friends.map((friend) => friend.profile.id));
    const requests = store.incomingRequests(profile.id);
    const pendingWith = new Set<string>();
    for (const request of store.db.requests) {
      if (request.status !== "pending") continue;
      if (request.fromId === profile.id) pendingWith.add(request.toId);
      if (request.toId === profile.id) pendingWith.add(request.fromId);
    }
    const suggestions = store.db.profiles
      .filter(
        (candidate) =>
          candidate.id !== profile.id &&
          !friendIds.has(candidate.id) &&
          !pendingWith.has(candidate.id),
      )
      .sort((a, b) => Number(Boolean(a.isBot)) - Number(Boolean(b.isBot)) || a.name.localeCompare(b.name))
      .slice(0, 12);
    res.json({ friends, requests, suggestions });
  });

  router.get("/players/search", requireProfile, (req, res) => {
    const profile = req.profile!;
    const q = (queryString(req.query.q) ?? "").trim();
    if (!q) {
      res.json({ players: [] });
      return;
    }
    const needle = q.replace(/^@/, "").toLowerCase();
    const codeNeedle = q.replace(/^[#@]/, "").replace(/[^a-z0-9]/gi, "").toUpperCase();
    const friendIds = new Set(friendListFor(profile.id).map((friend) => friend.profile.id));
    const pendingWith = new Set<string>();
    for (const request of store.db.requests) {
      if (request.status !== "pending") continue;
      if (request.fromId === profile.id) pendingWith.add(request.toId);
      if (request.toId === profile.id) pendingWith.add(request.fromId);
    }
    const players = store.db.profiles
      .filter((candidate) => candidate.id !== profile.id)
      .filter((candidate) => {
        const name = candidate.name.toLowerCase();
        const handle = candidate.handle.toLowerCase();
        const code = (candidate.friendCode || "").toLowerCase();
        const normalizedCode = (candidate.friendCode || "").replace(/[^a-z0-9]/gi, "").toUpperCase();
        return (
          name.includes(needle) ||
          handle.includes(needle) ||
          code.includes(needle) ||
          (codeNeedle.length >= 2 && normalizedCode.includes(codeNeedle))
        );
      })
      .sort((a, b) => {
        const exact = (candidate: Profile) =>
          candidate.handle.toLowerCase() === needle ||
          candidate.name.toLowerCase() === needle ||
          (candidate.friendCode || "").toLowerCase() === needle;
        return Number(exact(b)) - Number(exact(a)) || a.name.localeCompare(b.name);
      })
      .slice(0, 20)
      .map((candidate) => ({
        ...candidate,
        relation: friendIds.has(candidate.id) ? "friend" : pendingWith.has(candidate.id) ? "pending" : "none",
      }));
    res.json({ players });
  });

  router.post(
    "/friends/request",
    requireProfile,
    wrap((req, res) => {
      const profile = req.profile!;
      const body = bodyOf(req);
      const rawIdentifier = requireString(body.handle ?? body.query ?? body.friendCode ?? body.identifier, "handle", { min: 1, max: 64 });
      const lookup = store.findProfileByIdentifier(rawIdentifier);
      if (lookup.ambiguousName) {
        fail(409, "AMBIGUOUS_PLAYER", "Multiple players share that name. Use their handle or friend code.");
      }
      const target = lookup.profile;
      if (!target) fail(404, "PROFILE_NOT_FOUND", "No player found with that handle, friend code, or name on this server.");
      if (target.id === profile.id) fail(400, "CANNOT_FRIEND_SELF", "You cannot add yourself");
      if (store.areFriends(profile.id, target.id)) fail(409, "ALREADY_FRIENDS", "You are already friends");

      const existing = store.pendingRequestBetween(profile.id, target.id);
      if (existing) {
        if (existing.fromId === profile.id) {
          res.json({ request: store.hydrateRequest(existing), target: hydrateFriend(target) });
          return;
        }
        acceptRequestInternal(existing, profile);
        const friendProfile = store.findProfile(existing.fromId);
        res.json({
          request: store.hydrateRequest(existing),
          friend: friendProfile ? hydrateFriend(friendProfile) : undefined,
          target: hydrateFriend(target),
        });
        return;
      }

      const request = store.createRequest(profile.id, target.id);
      if (target.isBot) {
        scheduleTimer(() => {
          if (request.status !== "pending") return;
          const bot = store.findProfile(target.id);
          if (!bot) return;
          acceptRequestInternal(request, bot);
        }, 1200);
        res.status(201).json({ request: store.hydrateRequest(request), target: hydrateFriend(target) });
        return;
      }

      const notification = store.addNotification(target.id, {
        type: "friend",
        title: `${profile.name} sent you a friend request`,
        body: `@${profile.handle} wants to be friends.`,
        link: "/friends",
      });
      hub.sendToProfile(target.id, { type: "notification", notification });
      emitFriendUpdate(target.id);
      emitFriendUpdate(profile.id);
      res.status(201).json({ request: store.hydrateRequest(request), target: hydrateFriend(target) });
    }),
  );

  router.post(
    "/friends/requests/:id/accept",
    requireProfile,
    wrap((req, res) => {
      const profile = req.profile!;
      const request = store.findRequest(String(req.params.id ?? ""));
      if (!request || request.toId !== profile.id) fail(404, "REQUEST_NOT_FOUND", "Friend request not found");
      if (request.status !== "pending") fail(409, "REQUEST_NOT_PENDING", "This request is no longer pending");
      acceptRequestInternal(request, profile);
      const fromProfile = store.findProfile(request.fromId);
      if (!fromProfile) fail(404, "PROFILE_NOT_FOUND", "Player not found");
      res.json({ friend: hydrateFriend(fromProfile) });
    }),
  );

  router.post(
    "/friends/requests/:id/decline",
    requireProfile,
    wrap((req, res) => {
      const profile = req.profile!;
      const request = store.findRequest(String(req.params.id ?? ""));
      if (!request || request.toId !== profile.id) fail(404, "REQUEST_NOT_FOUND", "Friend request not found");
      if (request.status !== "pending") fail(409, "REQUEST_NOT_PENDING", "This request is no longer pending");
      request.status = "declined";
      store.scheduleSave();
      emitFriendUpdate(request.fromId);
      emitFriendUpdate(request.toId);
      res.json({ ok: true });
    }),
  );

  router.delete(
    "/friends/:id",
    requireProfile,
    wrap((req, res) => {
      const profile = req.profile!;
      const friendId = String(req.params.id ?? "");
      if (!store.areFriends(profile.id, friendId)) fail(404, "FRIEND_NOT_FOUND", "That player is not your friend");
      store.removeFriend(profile.id, friendId);
      emitFriendUpdate(profile.id);
      emitFriendUpdate(friendId);
      res.json({ ok: true });
    }),
  );

  router.get(
    "/dm/:friendId",
    requireProfile,
    wrap((req, res) => {
      const profile = req.profile!;
      const friendId = String(req.params.friendId ?? "");
      const friend = store.findProfile(friendId);
      if (!friend) fail(404, "PROFILE_NOT_FOUND", "Player not found");
      store.markDmsRead(profile.id, friendId);
      res.json({ messages: store.getDms(profile.id, friendId) });
    }),
  );

  router.post(
    "/dm/:friendId",
    requireProfile,
    wrap((req, res) => {
      const profile = req.profile!;
      const friendId = String(req.params.friendId ?? "");
      const friend = store.findProfile(friendId);
      if (!friend) fail(404, "PROFILE_NOT_FOUND", "Player not found");
      const body = bodyOf(req);
      const text = requireString(body.text, "text", { min: 1, max: 1000 });
      const message: DMMessage = {
        id: crypto.randomUUID(),
        fromId: profile.id,
        toId: friend.id,
        text,
        createdAt: nowIso(),
        read: false,
      };
      store.addDm(message);
      hub.sendToProfile(profile.id, { type: "dm:message", message });
      hub.sendToProfile(friend.id, { type: "dm:message", message });
      if (!friend.isBot && !hub.isOnline(friend.id)) {
        store.addNotification(friend.id, {
          type: "friend",
          title: `Message from ${profile.name}`,
          body: text.slice(0, 120),
          link: "/friends",
        });
      }
      if (friend.isBot) {
        scheduleTimer(() => {
          const bot = store.findProfile(friend.id);
          const sender = store.findProfile(profile.id);
          if (!bot || !sender) return;
          const reply: DMMessage = {
            id: crypto.randomUUID(),
            fromId: bot.id,
            toId: sender.id,
            text: pickBotDmReply(text),
            createdAt: nowIso(),
            read: false,
          };
          store.markDmsRead(bot.id, sender.id);
          store.addDm(reply);
          hub.sendToProfile(sender.id, { type: "dm:message", message: reply });
        }, 1500);
      }
      res.status(201).json({ message });
    }),
  );

  // ---- notifications ----

  router.get("/notifications", requireProfile, (req, res) => {
    res.json({ notifications: store.getNotifications(req.profile!.id) });
  });

  router.post(
    "/notifications/read",
    requireProfile,
    wrap((req, res) => {
      const body = bodyOf(req);
      const ids = Array.isArray(body.ids)
        ? body.ids.filter((id): id is string => typeof id === "string")
        : undefined;
      store.markNotificationsRead(req.profile!.id, ids);
      res.json({ ok: true });
    }),
  );

  // ---- arena ----

  router.post(
    "/arena/solo",
    requireProfile,
    wrap((req, res) => {
      const profile = req.profile!;
      const body = bodyOf(req);
      const mashupSlug = requireString(body.mashupSlug, "mashupSlug", { min: 1, max: 120 });
      const mashup = store.findLiveMashup(mashupSlug);
      if (!mashup) fail(404, "MASHUP_NOT_FOUND", "Mashup not found");
      const { arenaId, state } = arena.createSoloArena(profile, mashup);
      res.status(201).json({ arenaId, state });
    }),
  );

  router.get("/arena/:id", optionalProfile, (req, res) => {
    const state = arena.getState(String(req.params.id ?? ""));
    if (!state) fail(404, "ARENA_NOT_FOUND", "Arena session not found");
    res.json({ state });
  });

  router.post(
    "/arena/:id/input",
    requireProfile,
    wrap((req, res) => {
      const profile = req.profile!;
      const body = bodyOf(req);
      const raw: ArenaInput = sanitizeArenaInput(body.input !== undefined ? body.input : body);
      const ok = arena.handleInput(String(req.params.id ?? ""), profile.id, raw);
      if (!ok) fail(404, "ARENA_NOT_FOUND", "Arena session not found");
      res.json({ ok: true });
    }),
  );

  router.post(
    "/arena/:id/restart",
    requireProfile,
    wrap((req, res) => {
      const arenaId = String(req.params.id ?? "");
      const existing = arena.getState(arenaId);
      if (!existing) fail(404, "ARENA_NOT_FOUND", "Arena session not found");
      if (existing.lobbyId) {
        const lobby = lobbies.getLobby(existing.lobbyId);
        if (lobby && lobby.hostId !== req.profile!.id) {
          fail(403, "NOT_HOST", "Only the lobby host can restart the arena");
        }
      } else if (!existing.players.some((p) => p.id === req.profile!.id)) {
        fail(403, "FORBIDDEN", "You are not a participant in this arena");
      }
      const state = arena.restart(arenaId);
      if (!state) fail(404, "ARENA_NOT_FOUND", "Arena session not found");
      res.json({ state });
    }),
  );

  router.post(
    "/arena/:id/leave",
    requireProfile,
    wrap((req, res) => {
      const ok = arena.leave(String(req.params.id ?? ""), req.profile!.id);
      if (!ok) fail(404, "ARENA_NOT_FOUND", "Arena session not found");
      res.json({ ok: true });
    }),
  );

  return router;
}
