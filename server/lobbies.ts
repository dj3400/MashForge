import crypto from "node:crypto";
import type {
  ArenaState,
  Lobby,
  LobbyChatMessage,
  LobbyPlayer,
  LobbySummary,
  Mashup,
  Profile,
} from "../shared/types";
import type { ArenaManager } from "./arena";
import {
  BOT_LOBBY_CHAT,
  BOT_LOBBY_NAMES,
  BOT_LOBBY_REPLIES,
  LOBBY_ADJECTIVES,
  LOBBY_ANIMALS,
  LOBBY_REGIONS,
  REGION_IDS,
} from "./fallbackSeed";
import { asNumber, clamp, fail, nowIso } from "./http";
import type { Store } from "./store";
import type { WsHub } from "./ws";

export interface LobbyManagerOptions {
  store: Store;
  hub: WsHub;
  arena: ArenaManager;
}

export interface CreateLobbyInput {
  mashupSlug: string;
  name?: string;
  visibility?: string;
  maxPlayers?: unknown;
  region?: string;
  voiceEnabled?: boolean;
}

export interface PatchLobbyInput {
  visibility?: unknown;
  locked?: unknown;
  name?: unknown;
  maxPlayers?: unknown;
}

export interface VoiceInput {
  inVoice: boolean;
  muted?: boolean;
  deafened?: boolean;
}

function pick<T>(list: readonly T[]): T {
  return list[Math.floor(Math.random() * list.length)];
}

function randomSuffix(length: number): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = crypto.randomBytes(length);
  let out = "";
  for (let i = 0; i < length; i += 1) out += alphabet[bytes[i] % alphabet.length];
  return out;
}

export class LobbyManager {
  private readonly store: Store;
  private readonly hub: WsHub;
  private readonly arena: ArenaManager;
  private readonly lobbies = new Map<string, Lobby>();
  private readonly voice = new Map<string, Set<string>>();
  private readonly lobbyTimers = new Map<string, Set<NodeJS.Timeout>>();
  private readonly pendingBotReplies = new Set<string>();

  constructor(options: LobbyManagerOptions) {
    this.store = options.store;
    this.hub = options.hub;
    this.arena = options.arena;
  }

  init(): void {
    this.restore();
    this.ensureBotLobbies();
    this.persist();
  }

  // ---- setup / restore ----

  private restore(): void {
    const raw = Array.isArray(this.store.db.lobbies) ? this.store.db.lobbies : [];
    const usedCodes = new Set<string>();
    for (const item of raw) {
      if (!item || typeof item !== "object" || typeof item.id !== "string") continue;
      const mashup = this.store.findLiveMashup(item.mashupSlug);
      if (!mashup || !mashup.multiplayer) continue;
      const players = Array.isArray(item.players)
        ? item.players
            .filter((p) => p && typeof p.id === "string" && Boolean(this.store.findProfile(p.id)))
            .map((p) => ({
              ...p,
              speaking: false,
              inVoice: false,
              ready: Boolean(p.ready),
              connected: Boolean(this.store.findProfile(p.id)?.isBot) || this.hub.isOnline(p.id),
            }))
        : [];
      if (players.length === 0) continue;
      let hostId = typeof item.hostId === "string" ? item.hostId : "";
      if (!players.some((p) => p.id === hostId)) hostId = players[0].id;
      const cleanedPlayers: LobbyPlayer[] = players.map((p) => ({ ...p, isHost: p.id === hostId }));
      let code = typeof item.code === "string" && item.code ? item.code : this.generateCode();
      if (usedCodes.has(code.toLowerCase())) code = this.generateCode();
      usedCodes.add(code.toLowerCase());
      const maxAllowed = mashup.multiplayer.maxPlayers;
      const lobby: Lobby = {
        id: item.id,
        code,
        mashupSlug: item.mashupSlug,
        name: typeof item.name === "string" && item.name.trim() ? item.name.trim().slice(0, 48) : `${mashup.title} with friends`,
        hostId,
        visibility: item.visibility === "public" ? "public" : "private",
        maxPlayers: clamp(Math.round(Number(item.maxPlayers) || 8), Math.max(2, cleanedPlayers.length), maxAllowed),
        region: typeof item.region === "string" && item.region ? item.region : "us-west",
        locked: Boolean(item.locked),
        status: "waiting",
        voiceEnabled: item.voiceEnabled !== false,
        players: cleanedPlayers,
        chat: Array.isArray(item.chat) ? item.chat.slice(-100) : [],
        createdAt: typeof item.createdAt === "string" ? item.createdAt : nowIso(),
        updatedAt: nowIso(),
        arenaId: null,
      };
      if (this.lobbies.has(lobby.id)) continue;
      this.lobbies.set(lobby.id, lobby);
      for (const member of cleanedPlayers) {
        const profile = this.store.findProfile(member.id);
        if (profile && !profile.isBot) {
          profile.currentLobbyId = lobby.id;
          if (this.hub.isOnline(profile.id)) profile.status = "in-lobby";
        }
      }
    }
  }

  private ensureBotLobbies(): void {
    if (!this.store.demoBots) return;
    const countBotLobbies = () =>
      [...this.lobbies.values()].filter(
        (lobby) => lobby.visibility === "public" && Boolean(this.store.findProfile(lobby.hostId)?.isBot),
      ).length;
    let count = countBotLobbies();
    let slot = 0;
    let guard = 0;
    while (count < 3 && guard < 12) {
      guard += 1;
      const created = this.createBotLobby(slot);
      slot += 1;
      if (created) count += 1;
    }
  }

  private createBotLobby(slot: number): Lobby | null {
    const multiplayerMashups = this.store.liveMashups().filter((m) => m.multiplayer);
    if (multiplayerMashups.length === 0) return null;
    const bots = this.store.bots();
    if (bots.length < 2) return null;
    const mashup = multiplayerMashups[slot % multiplayerMashups.length];
    const maxAllowed = mashup.multiplayer?.maxPlayers ?? 8;
    const hostIndex = (slot * 2) % bots.length;
    const host = bots[hostIndex];
    const playerCount = Math.max(2, Math.min(bots.length, maxAllowed, 3 + (slot % 3)));
    const players: LobbyPlayer[] = [];
    for (let i = 0; i < playerCount; i += 1) {
      const bot = bots[(hostIndex + i) % bots.length];
      if (players.some((p) => p.id === bot.id)) continue;
      players.push({
        id: bot.id,
        name: bot.name,
        handle: bot.handle,
        avatarColor: bot.avatarColor,
        avatarEmoji: bot.avatarEmoji,
        ready: i === 0 || i % 2 === 1,
        isHost: i === 0,
        joinedAt: new Date(Date.now() - (slot + 1) * 600_000 + i * 30_000).toISOString(),
        ping: 18 + ((slot * 11 + i * 7) % 24),
        muted: false,
        deafened: false,
        speaking: false,
        inVoice: false,
      });
    }
    if (players.length === 0) return null;
    let id = `lobby-bot-${slot + 1}`;
    let suffix = 2;
    while (this.lobbies.has(id)) {
      id = `lobby-bot-${slot + 1}-${suffix}`;
      suffix += 1;
    }
    const now = Date.now();
    const lines = BOT_LOBBY_CHAT[slot % BOT_LOBBY_CHAT.length];
    const chat: LobbyChatMessage[] = lines.map((text, index) => {
      const speaker = players[(index + 1) % players.length];
      return {
        id: crypto.randomUUID(),
        fromId: speaker.id,
        name: speaker.name,
        avatarColor: speaker.avatarColor,
        avatarEmoji: speaker.avatarEmoji,
        text,
        createdAt: new Date(now - (lines.length - index) * 42_000).toISOString(),
      };
    });
    const lobby: Lobby = {
      id,
      code: this.generateCode(),
      mashupSlug: mashup.slug,
      name: BOT_LOBBY_NAMES[slot % BOT_LOBBY_NAMES.length],
      hostId: host.id,
      visibility: "public",
      maxPlayers: clamp(Math.max(players.length, Math.min(8, maxAllowed)), 2, maxAllowed),
      region: LOBBY_REGIONS[slot % LOBBY_REGIONS.length],
      locked: false,
      status: "waiting",
      voiceEnabled: true,
      players,
      chat,
      createdAt: new Date(now - (slot + 1) * 600_000).toISOString(),
      updatedAt: nowIso(),
      arenaId: null,
    };
    this.lobbies.set(lobby.id, lobby);
    return lobby;
  }

  // ---- helpers ----

  private generateCode(): string {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const code = `${pick(LOBBY_ADJECTIVES)}-${pick(LOBBY_ANIMALS)}-${randomSuffix(4)}`;
      let taken = false;
      for (const lobby of this.lobbies.values()) {
        if (lobby.code.toLowerCase() === code || lobby.id === code) {
          taken = true;
          break;
        }
      }
      if (!taken) return code;
    }
    return `mashforge-${pick(LOBBY_ANIMALS)}-${randomSuffix(8)}`;
  }

  private playerIds(lobby: Lobby): string[] {
    return lobby.players.map((player) => player.id);
  }

  private isBot(profileId: string): boolean {
    return Boolean(this.store.findProfile(profileId)?.isBot);
  }

  private makePlayer(profile: Profile, isHost: boolean): LobbyPlayer {
    return {
      id: profile.id,
      name: profile.name,
      handle: profile.handle,
      avatarColor: profile.avatarColor,
      avatarEmoji: profile.avatarEmoji,
      ready: false,
      isHost,
      joinedAt: nowIso(),
      ping: 0,
      muted: false,
      deafened: false,
      speaking: false,
      inVoice: false,
      connected: true,
    };
  }

  private systemMessage(text: string): LobbyChatMessage {
    return {
      id: crypto.randomUUID(),
      fromId: "system",
      name: "MashForge",
      avatarColor: "#008cfd",
      avatarEmoji: "⚡",
      text,
      createdAt: nowIso(),
      system: true,
    };
  }

  private appendChat(lobby: Lobby, message: LobbyChatMessage): void {
    lobby.chat.push(message);
    if (lobby.chat.length > 100) lobby.chat.splice(0, lobby.chat.length - 100);
    lobby.updatedAt = nowIso();
  }

  private cloneLobby(lobby: Lobby): Lobby {
    return structuredClone(lobby);
  }

  private persist(): void {
    this.store.setLobbySnapshot([...this.lobbies.values()].map((lobby) => this.cloneLobby(lobby)));
  }

  private broadcastLobbyUpdate(lobby: Lobby): void {
    this.hub.sendToLobby(lobby.id, this.playerIds(lobby), {
      type: "lobby:update",
      lobby: this.cloneLobby(lobby),
    });
  }

  private broadcastLobbyList(): void {
    const publicList = this.listSummaries({});
    const connected = this.hub.connectedProfileIds();
    const sentTo = new Set<string>();
    for (const profileId of connected) {
      sentTo.add(profileId);
      this.hub.sendToProfile(profileId, { type: "lobby:list", lobbies: this.listSummaries({ profileId }) });
    }
    if (sentTo.size === 0) {
      this.hub.broadcast({ type: "lobby:list", lobbies: publicList });
    }
  }

  private broadcastVoiceState(lobby: Lobby, player: LobbyPlayer): void {
    this.hub.sendToLobby(lobby.id, this.playerIds(lobby), {
      type: "voice:state",
      lobbyId: lobby.id,
      playerId: player.id,
      speaking: player.speaking,
      muted: player.muted,
      deafened: player.deafened,
      inVoice: player.inVoice,
    });
  }

  private broadcastVoicePeers(lobby: Lobby): void {
    const set = this.voice.get(lobby.id);
    if (!set || set.size === 0) return;
    const members = [...set];
    for (const memberId of members) {
      this.hub.sendToProfile(memberId, {
        type: "voice:peers",
        lobbyId: lobby.id,
        peers: members.filter((id) => id !== memberId),
      });
    }
  }

  private setProfileLobby(profile: Profile | undefined, lobbyId: string | null): void {
    if (!profile || profile.isBot) return;
    profile.currentLobbyId = lobbyId;
    profile.status = !this.hub.isOnline(profile.id) ? "offline" : lobbyId ? "in-lobby" : "online";
    this.store.scheduleSave();
    this.hub.broadcastPresence(profile.id);
  }

  syncProfile(profile: Profile): void {
    let changed = false;
    for (const lobby of this.lobbies.values()) {
      const member = lobby.players.find((p) => p.id === profile.id);
      if (!member) continue;
      member.name = profile.name;
      member.handle = profile.handle;
      member.avatarColor = profile.avatarColor;
      member.avatarEmoji = profile.avatarEmoji;
      lobby.updatedAt = nowIso();
      this.broadcastLobbyUpdate(lobby);
      changed = true;
    }
    if (changed) {
      this.broadcastLobbyList();
      this.persist();
    }
  }

  private clearLobbyTimer(lobbyId: string): void {
    const timers = this.lobbyTimers.get(lobbyId);
    if (!timers) return;
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
    this.lobbyTimers.delete(lobbyId);
    this.pendingBotReplies.delete(lobbyId);
  }

  // ---- queries ----

  getLobby(idOrCode: string | undefined | null): Lobby | undefined {
    if (!idOrCode) return undefined;
    const direct = this.lobbies.get(idOrCode);
    if (direct) return direct;
    const lower = idOrCode.trim().toLowerCase();
    for (const lobby of this.lobbies.values()) {
      if (lobby.code.toLowerCase() === lower) return lobby;
    }
    return undefined;
  }

  summary(lobby: Lobby): LobbySummary {
    const mashup = this.store.findMashup(lobby.mashupSlug);
    const host =
      lobby.players.find((player) => player.isHost) ??
      lobby.players.find((player) => player.id === lobby.hostId) ??
      lobby.players[0];
    return {
      id: lobby.id,
      code: lobby.code,
      mashupSlug: lobby.mashupSlug,
      mashupTitle: mashup?.title ?? lobby.mashupSlug,
      mashupCover: mashup?.cover ?? `/media/covers/${lobby.mashupSlug}.jpg`,
      name: lobby.name,
      hostName: host?.name ?? "Host",
      visibility: lobby.visibility,
      maxPlayers: lobby.maxPlayers,
      playerCount: lobby.players.length,
      region: lobby.region,
      locked: lobby.locked,
      status: lobby.status,
      createdAt: lobby.createdAt,
      voiceEnabled: lobby.voiceEnabled,
    };
  }

  listSummaries(opts: { profileId?: string; mashup?: string; visibility?: string } = {}): LobbySummary[] {
    const visibility = opts.visibility === "public" || opts.visibility === "private" ? opts.visibility : undefined;
    const list = [...this.lobbies.values()].filter((lobby) => {
      if (opts.mashup && lobby.mashupSlug !== opts.mashup) return false;
      const isMember = Boolean(opts.profileId && lobby.players.some((player) => player.id === opts.profileId));
      if (visibility === "public") return lobby.visibility === "public";
      if (visibility === "private") return lobby.visibility === "private" && isMember;
      return lobby.visibility === "public" || isMember;
    });
    list.sort((a, b) => {
      const statusDiff = (a.status === "waiting" ? 0 : 1) - (b.status === "waiting" ? 0 : 1);
      if (statusDiff !== 0) return statusDiff;
      const countDiff = b.players.length - a.players.length;
      if (countDiff !== 0) return countDiff;
      return b.createdAt.localeCompare(a.createdAt);
    });
    return list.map((lobby) => this.summary(lobby));
  }

  // ---- mutations ----

  createLobby(profile: Profile, input: CreateLobbyInput): Lobby {
    const mashup = this.store.findLiveMashup(input.mashupSlug);
    if (!mashup) fail(404, "MASHUP_NOT_FOUND", "Mashup not found");
    if (!mashup.multiplayer) {
      fail(400, "MASHUP_NOT_MULTIPLAYER", "This mashup does not support MashForge Net multiplayer");
    }
    let visibility: "private" | "public" = "private";
    if (input.visibility !== undefined) {
      if (input.visibility !== "private" && input.visibility !== "public") {
        fail(400, "INVALID_INPUT", "visibility must be private or public");
      }
      visibility = input.visibility;
    }
    const settings = this.store.getSettings(profile.id);
    const maxAllowed = mashup.multiplayer.maxPlayers;
    const requested = asNumber(input.maxPlayers) ?? settings.defaultMaxPlayers ?? 16;
    const maxPlayers = clamp(Math.round(requested), 2, maxAllowed);
    const name = (input.name ?? "").trim().slice(0, 48) || `${mashup.title} with friends`;
    let region = typeof input.region === "string" ? input.region : settings.region;
    if (!region || region === "auto" || !REGION_IDS.includes(region as (typeof REGION_IDS)[number])) {
      region = "us-west";
    }
    const voiceEnabled = input.voiceEnabled !== false;

    this.leaveOtherLobbies(profile.id);

    const now = nowIso();
    const lobby: Lobby = {
      id: crypto.randomUUID(),
      code: this.generateCode(),
      mashupSlug: mashup.slug,
      name,
      hostId: profile.id,
      visibility,
      maxPlayers,
      region,
      locked: false,
      status: "waiting",
      voiceEnabled,
      players: [this.makePlayer(profile, true)],
      chat: [this.systemMessage(`${profile.name} created the lobby`)],
      createdAt: now,
      updatedAt: now,
      arenaId: null,
    };
    this.lobbies.set(lobby.id, lobby);
    this.setProfileLobby(profile, lobby.id);
    this.broadcastLobbyUpdate(lobby);
    this.broadcastLobbyList();
    this.persist();
    return lobby;
  }

  joinLobby(profile: Profile, input: { code?: string; lobbyId?: string }): Lobby {
    const key = input.lobbyId || input.code;
    if (!key) fail(400, "INVALID_INPUT", "Provide a lobby code or lobbyId");
    const lobby = this.getLobby(key);
    if (!lobby) fail(404, "LOBBY_NOT_FOUND", "Lobby not found");
    const existing = lobby.players.find((player) => player.id === profile.id);
    if (existing) {
      existing.connected = this.hub.isOnline(profile.id);
      if (profile.currentLobbyId !== lobby.id) this.setProfileLobby(profile, lobby.id);
      return lobby;
    }
    if (lobby.locked) fail(403, "LOBBY_LOCKED", "This lobby is locked");
    if (lobby.status === "playing") fail(409, "LOBBY_PLAYING", "This lobby is already in a match");
    if (lobby.players.length >= lobby.maxPlayers) fail(409, "LOBBY_FULL", "This lobby is full");

    this.leaveOtherLobbies(profile.id);

    lobby.players.push(this.makePlayer(profile, false));
    this.appendChat(lobby, this.systemMessage(`${profile.name} joined the lobby`));
    this.setProfileLobby(profile, lobby.id);
    this.broadcastLobbyUpdate(lobby);
    this.broadcastLobbyList();
    this.persist();
    return lobby;
  }

  private leaveOtherLobbies(profileId: string): void {
    for (const lobby of [...this.lobbies.values()]) {
      const index = lobby.players.findIndex((player) => player.id === profileId);
      if (index >= 0) this.removePlayerFromLobby(lobby, index, { kicked: false });
    }
  }

  leaveLobby(profileId: string, lobbyIdOrCode: string): void {
    const lobby = this.getLobby(lobbyIdOrCode);
    if (!lobby) fail(404, "LOBBY_NOT_FOUND", "Lobby not found");
    const index = lobby.players.findIndex((player) => player.id === profileId);
    if (index < 0) fail(404, "NOT_IN_LOBBY", "You are not in this lobby");
    this.removePlayerFromLobby(lobby, index, { kicked: false });
  }

  private removePlayerFromLobby(lobby: Lobby, index: number, opts: { kicked: boolean }): void {
    const [player] = lobby.players.splice(index, 1);
    if (!player) return;
    const voiceSet = this.voice.get(lobby.id);
    const hadVoice = voiceSet ? voiceSet.delete(player.id) : false;
    if (voiceSet && voiceSet.size === 0) this.voice.delete(lobby.id);

    this.appendChat(
      lobby,
      this.systemMessage(opts.kicked ? `${player.name} was kicked` : `${player.name} left the lobby`),
    );

    const profile = this.store.findProfile(player.id);
    if (profile && profile.currentLobbyId === lobby.id) this.setProfileLobby(profile, null);

    if (lobby.arenaId) {
      this.arena.leave(lobby.arenaId, player.id);
    }

    if (lobby.players.length === 0) {
      this.closeLobby(lobby, opts.kicked ? "The lobby is now empty" : "Everyone left the lobby");
      return;
    }

    if (lobby.hostId === player.id || player.isHost) {
      const newHost = lobby.players[0];
      for (const member of lobby.players) member.isHost = member.id === newHost.id;
      lobby.hostId = newHost.id;
      this.appendChat(lobby, this.systemMessage(`${newHost.name} is now the host`));
    }

    lobby.updatedAt = nowIso();
    if (hadVoice) this.broadcastVoicePeers(lobby);
    this.broadcastLobbyUpdate(lobby);
    this.broadcastLobbyList();
    this.persist();
  }

  private closeLobby(lobby: Lobby, reason: string): void {
    this.lobbies.delete(lobby.id);
    this.voice.delete(lobby.id);
    this.clearLobbyTimer(lobby.id);
    const playerIds = this.playerIds(lobby);
    if (lobby.arenaId) {
      this.arena.closeArena(lobby.arenaId);
    }
    for (const playerId of playerIds) {
      const profile = this.store.findProfile(playerId);
      if (profile && profile.currentLobbyId === lobby.id) this.setProfileLobby(profile, null);
    }
    this.hub.sendToLobby(lobby.id, playerIds, { type: "lobby:closed", lobbyId: lobby.id, reason });
    this.broadcastLobbyList();
    this.persist();
  }

  closeLobbiesForMashup(slug: string, reason: string): void {
    for (const lobby of [...this.lobbies.values()]) {
      if (lobby.mashupSlug === slug) this.closeLobby(lobby, reason);
    }
  }

  ready(profileId: string, lobbyIdOrCode: string, ready: boolean | undefined): Lobby {
    const lobby = this.getLobby(lobbyIdOrCode);
    if (!lobby) fail(404, "LOBBY_NOT_FOUND", "Lobby not found");
    const player = lobby.players.find((p) => p.id === profileId);
    if (!player) fail(403, "NOT_IN_LOBBY", "You are not in this lobby");
    player.ready = ready === undefined ? !player.ready : Boolean(ready);
    lobby.updatedAt = nowIso();
    this.broadcastLobbyUpdate(lobby);
    this.persist();
    return lobby;
  }

  start(profileId: string, lobbyIdOrCode: string): { lobby: Lobby; arenaId: string } {
    const lobby = this.getLobby(lobbyIdOrCode);
    if (!lobby) fail(404, "LOBBY_NOT_FOUND", "Lobby not found");
    if (lobby.hostId !== profileId) fail(403, "NOT_HOST", "Only the host can start the match");
    const arenaId = this.launchArena(lobby);
    return { lobby, arenaId };
  }

  startGame(profileId: string, lobbyIdOrCode: string): { lobby: Lobby } {
    const lobby = this.getLobby(lobbyIdOrCode);
    if (!lobby) fail(404, "LOBBY_NOT_FOUND", "Lobby not found");
    if (lobby.hostId !== profileId) fail(403, "NOT_HOST", "Only the host can start the match");
    lobby.status = "playing";
    lobby.arenaId = null;
    lobby.updatedAt = nowIso();
    this.broadcastLobbyUpdate(lobby);
    this.hub.sendToLobby(lobby.id, this.playerIds(lobby), {
      type: "lobby:started",
      lobbyId: lobby.id,
      arenaId: "",
      mashupSlug: lobby.mashupSlug,
      mode: "game",
    });
    this.broadcastLobbyList();
    this.persist();
    return { lobby };
  }

  resetToWaiting(profileId: string, lobbyIdOrCode: string): Lobby {
    const lobby = this.getLobby(lobbyIdOrCode);
    if (!lobby) fail(404, "LOBBY_NOT_FOUND", "Lobby not found");
    if (lobby.hostId !== profileId) fail(403, "NOT_HOST", "Only the host can reset the lobby");
    if (lobby.arenaId) {
      this.arena.closeArena(lobby.arenaId);
    }
    lobby.status = "waiting";
    lobby.arenaId = null;
    lobby.updatedAt = nowIso();
    this.broadcastLobbyUpdate(lobby);
    this.broadcastLobbyList();
    this.persist();
    return lobby;
  }

  launchArena(lobby: Lobby): string {
    const existing = this.arena.findActiveByLobby(lobby.id);
    if (existing) {
      if (lobby.arenaId !== existing.id) {
        lobby.arenaId = existing.id;
        lobby.status = "playing";
        this.broadcastLobbyUpdate(lobby);
        this.persist();
      }
      return existing.id;
    }
    const mashup = this.store.findLiveMashup(lobby.mashupSlug);
    if (!mashup) fail(404, "MASHUP_NOT_FOUND", "Mashup not found");
    const { arenaId } = this.arena.createLobbyArena(lobby, mashup);
    lobby.arenaId = arenaId;
    lobby.status = "playing";
    lobby.updatedAt = nowIso();
    this.broadcastLobbyUpdate(lobby);
    this.hub.sendToLobby(lobby.id, this.playerIds(lobby), {
      type: "lobby:started",
      lobbyId: lobby.id,
      arenaId,
      mashupSlug: lobby.mashupSlug,
    });
    this.broadcastLobbyList();
    this.persist();
    return arenaId;
  }

  kick(profileId: string, lobbyIdOrCode: string, targetId: string): Lobby {
    const lobby = this.getLobby(lobbyIdOrCode);
    if (!lobby) fail(404, "LOBBY_NOT_FOUND", "Lobby not found");
    if (lobby.hostId !== profileId) fail(403, "NOT_HOST", "Only the host can kick players");
    if (targetId === profileId) fail(400, "CANNOT_KICK_SELF", "You cannot kick yourself");
    const index = lobby.players.findIndex((player) => player.id === targetId);
    if (index < 0) fail(404, "PLAYER_NOT_FOUND", "That player is not in this lobby");
    const target = lobby.players[index];
    this.hub.unsubscribeProfileFromLobby(lobby.id, targetId);
    this.removePlayerFromLobby(lobby, index, { kicked: true });
    this.hub.sendToProfile(targetId, {
      type: "lobby:closed",
      lobbyId: lobby.id,
      reason: "You were kicked from the lobby",
    });
    return lobby;
  }

  patch(profileId: string, lobbyIdOrCode: string, input: PatchLobbyInput): Lobby {
    const lobby = this.getLobby(lobbyIdOrCode);
    if (!lobby) fail(404, "LOBBY_NOT_FOUND", "Lobby not found");
    if (lobby.hostId !== profileId) fail(403, "NOT_HOST", "Only the host can edit the lobby");
    if (input.visibility !== undefined) {
      if (input.visibility !== "private" && input.visibility !== "public") {
        fail(400, "INVALID_INPUT", "visibility must be private or public");
      }
      lobby.visibility = input.visibility;
    }
    if (input.locked !== undefined) {
      if (typeof input.locked !== "boolean") fail(400, "INVALID_INPUT", "locked must be a boolean");
      lobby.locked = input.locked;
    }
    if (input.name !== undefined) {
      if (typeof input.name !== "string") fail(400, "INVALID_INPUT", "name must be a string");
      const name = input.name.trim().slice(0, 48);
      if (!name) fail(400, "INVALID_INPUT", "name cannot be empty");
      lobby.name = name;
    }
    if (input.maxPlayers !== undefined) {
      const requested = asNumber(input.maxPlayers);
      if (requested === null) fail(400, "INVALID_INPUT", "maxPlayers must be a number");
      const mashup = this.store.findMashup(lobby.mashupSlug);
      const maxAllowed = mashup?.multiplayer?.maxPlayers ?? 16;
      const minAllowed = Math.max(2, lobby.players.length);
      lobby.maxPlayers = clamp(Math.round(requested), minAllowed, Math.max(minAllowed, maxAllowed));
    }
    lobby.updatedAt = nowIso();
    this.broadcastLobbyUpdate(lobby);
    this.broadcastLobbyList();
    this.persist();
    return lobby;
  }

  chat(profileId: string, lobbyIdOrCode: string, rawText: string): LobbyChatMessage {
    const lobby = this.getLobby(lobbyIdOrCode);
    if (!lobby) fail(404, "LOBBY_NOT_FOUND", "Lobby not found");
    const player = lobby.players.find((p) => p.id === profileId);
    if (!player) fail(403, "NOT_IN_LOBBY", "You are not in this lobby");
    const text = rawText.trim().slice(0, 200);
    if (!text) fail(400, "EMPTY_MESSAGE", "Message cannot be empty");
    const message: LobbyChatMessage = {
      id: crypto.randomUUID(),
      fromId: player.id,
      name: player.name,
      avatarColor: player.avatarColor,
      avatarEmoji: player.avatarEmoji,
      text,
      createdAt: nowIso(),
    };
    this.appendChat(lobby, message);
    this.hub.sendToLobby(lobby.id, this.playerIds(lobby), { type: "lobby:chat", lobbyId: lobby.id, message });
    this.broadcastLobbyUpdate(lobby);
    this.persist();
    if (!this.isBot(profileId)) this.scheduleBotReply(lobby);
    return message;
  }

  private scheduleBotReply(lobby: Lobby): void {
    if (this.pendingBotReplies.has(lobby.id)) return;
    const bots = lobby.players.filter((player) => this.isBot(player.id));
    if (bots.length === 0) return;
    this.pendingBotReplies.add(lobby.id);
    const delay = 1400 + Math.floor(Math.random() * 900);
    const timer = setTimeout(() => {
      this.pendingBotReplies.delete(lobby.id);
      const timers = this.lobbyTimers.get(lobby.id);
      if (timers) {
        timers.delete(timer);
        if (timers.size === 0) this.lobbyTimers.delete(lobby.id);
      }
      const current = this.lobbies.get(lobby.id);
      if (!current) return;
      const currentBots = current.players.filter((player) => this.isBot(player.id));
      if (currentBots.length === 0) return;
      const bot = pick(currentBots);
      const message: LobbyChatMessage = {
        id: crypto.randomUUID(),
        fromId: bot.id,
        name: bot.name,
        avatarColor: bot.avatarColor,
        avatarEmoji: bot.avatarEmoji,
        text: pick(BOT_LOBBY_REPLIES),
        createdAt: nowIso(),
      };
      this.appendChat(current, message);
      this.hub.sendToLobby(current.id, this.playerIds(current), {
        type: "lobby:chat",
        lobbyId: current.id,
        message,
      });
      this.broadcastLobbyUpdate(current);
      this.persist();
    }, delay);
    let timers = this.lobbyTimers.get(lobby.id);
    if (!timers) {
      timers = new Set();
      this.lobbyTimers.set(lobby.id, timers);
    }
    timers.add(timer);
  }

  // ---- voice ----

  setVoice(profileId: string, lobbyIdOrCode: string, input: VoiceInput): Lobby {
    const lobby = this.getLobby(lobbyIdOrCode);
    if (!lobby) fail(404, "LOBBY_NOT_FOUND", "Lobby not found");
    const player = lobby.players.find((p) => p.id === profileId);
    if (!player) fail(403, "NOT_IN_LOBBY", "You are not in this lobby");
    if (input.inVoice && !lobby.voiceEnabled) {
      fail(403, "VOICE_DISABLED", "Voice chat is disabled in this lobby");
    }
    player.inVoice = Boolean(input.inVoice);
    if (input.muted !== undefined) player.muted = Boolean(input.muted);
    if (input.deafened !== undefined) player.deafened = Boolean(input.deafened);
    if (!player.inVoice) player.speaking = false;
    let set = this.voice.get(lobby.id);
    if (player.inVoice) {
      if (!set) {
        set = new Set();
        this.voice.set(lobby.id, set);
      }
      set.add(profileId);
    } else if (set) {
      set.delete(profileId);
      if (set.size === 0) this.voice.delete(lobby.id);
    }
    lobby.updatedAt = nowIso();
    this.broadcastVoiceState(lobby, player);
    this.broadcastLobbyUpdate(lobby);
    this.broadcastVoicePeers(lobby);
    this.persist();
    return lobby;
  }

  voiceJoin(profileId: string, lobbyIdOrCode: string): string[] | null {
    const lobby = this.getLobby(lobbyIdOrCode);
    if (!lobby || !lobby.voiceEnabled) return null;
    const player = lobby.players.find((p) => p.id === profileId);
    if (!player) return null;
    let set = this.voice.get(lobby.id);
    if (!set) {
      set = new Set();
      this.voice.set(lobby.id, set);
    }
    set.add(profileId);
    player.inVoice = true;
    player.speaking = false;
    lobby.updatedAt = nowIso();
    this.broadcastVoiceState(lobby, player);
    this.broadcastLobbyUpdate(lobby);
    this.broadcastVoicePeers(lobby);
    this.persist();
    return [...set].filter((id) => id !== profileId);
  }

  voiceLeave(profileId: string, lobbyIdOrCode: string): void {
    const lobby = this.getLobby(lobbyIdOrCode);
    if (!lobby) return;
    const set = this.voice.get(lobby.id);
    const wasInVoice = set ? set.delete(profileId) : false;
    if (set && set.size === 0) this.voice.delete(lobby.id);
    const player = lobby.players.find((p) => p.id === profileId);
    const wasSpeaking = Boolean(player?.speaking);
    if (player) {
      player.inVoice = false;
      player.speaking = false;
    }
    if (!wasInVoice && !wasSpeaking && !player) return;
    if (player) {
      lobby.updatedAt = nowIso();
      this.broadcastVoiceState(lobby, player);
      this.broadcastLobbyUpdate(lobby);
    }
    this.broadcastVoicePeers(lobby);
    this.persist();
  }

  canSignalVoice(fromProfileId: string, toProfileId: string): boolean {
    if (!fromProfileId || !toProfileId || fromProfileId === toProfileId) return false;
    for (const set of this.voice.values()) {
      if (set.has(fromProfileId) && set.has(toProfileId)) return true;
    }
    return false;
  }

  setSpeaking(profileId: string, lobbyIdOrCode: string, speaking: boolean): void {
    const lobby = this.getLobby(lobbyIdOrCode);
    if (!lobby) return;
    const player = lobby.players.find((p) => p.id === profileId);
    if (!player) return;
    const next = Boolean(speaking);
    if (player.speaking === next) return;
    player.speaking = next;
    this.broadcastVoiceState(lobby, player);
  }

  handleConnect(profileId: string): void {
    for (const lobby of [...this.lobbies.values()]) {
      const player = lobby.players.find((p) => p.id === profileId);
      if (!player || player.connected === true) continue;
      player.connected = true;
      lobby.updatedAt = nowIso();
      this.broadcastLobbyUpdate(lobby);
      this.persist();
    }
  }

  handleDisconnect(profileId: string): void {
    for (const lobby of [...this.lobbies.values()]) {
      const set = this.voice.get(lobby.id);
      const player = lobby.players.find((p) => p.id === profileId);
      if ((set && set.has(profileId)) || player?.speaking) {
        this.voiceLeave(profileId, lobby.id);
      }
      if (player && player.connected !== false) {
        player.connected = false;
        lobby.updatedAt = nowIso();
        this.broadcastLobbyUpdate(lobby);
        this.persist();
      }
    }
  }

  // ---- invites ----

  invite(profileId: string, lobbyIdOrCode: string, friendId: string): void {
    const lobby = this.getLobby(lobbyIdOrCode);
    if (!lobby) fail(404, "LOBBY_NOT_FOUND", "Lobby not found");
    const from = this.store.findProfile(profileId);
    if (!from) fail(404, "NO_PROFILE", "No profile");
    if (!lobby.players.some((player) => player.id === profileId)) {
      fail(403, "NOT_IN_LOBBY", "You are not in this lobby");
    }
    const target = this.store.findProfile(friendId);
    if (!target) fail(404, "PROFILE_NOT_FOUND", "Player not found");
    if (target.id === profileId) fail(400, "INVALID_INPUT", "You cannot invite yourself");
    if (lobby.locked) fail(403, "LOBBY_LOCKED", "Unlock the lobby before inviting players");
    if (lobby.players.length >= lobby.maxPlayers) fail(409, "LOBBY_FULL", "This lobby is full");
    const notification = this.store.addNotification(target.id, {
      type: "lobby",
      title: `${from.name} invited you to ${lobby.name}`,
      body: `Join with code ${lobby.code}`,
      link: `/net/lobby/${lobby.id}`,
    });
    this.hub.sendToProfile(target.id, { type: "notification", notification });
    this.hub.sendToProfile(target.id, { type: "lobby:invited", lobby: this.summary(lobby), from });
  }

  // ---- arena callbacks ----

  handleArenaRestarted(state: ArenaState): void {
    if (!state.lobbyId) return;
    const lobby = this.lobbies.get(state.lobbyId);
    if (!lobby) return;
    lobby.arenaId = state.id;
    lobby.status = "playing";
    lobby.updatedAt = nowIso();
    this.broadcastLobbyUpdate(lobby);
    this.hub.sendToLobby(lobby.id, this.playerIds(lobby), {
      type: "lobby:started",
      lobbyId: lobby.id,
      arenaId: state.id,
      mashupSlug: lobby.mashupSlug,
    });
    this.broadcastLobbyList();
    this.persist();
  }

  handleArenaEnded(state: ArenaState): void {
    if (!state.lobbyId) return;
    const lobby = this.lobbies.get(state.lobbyId);
    if (!lobby || lobby.arenaId !== state.id) return;
    lobby.status = "waiting";
    for (const player of lobby.players) {
      const arenaPlayer = state.players.find((p) => p.id === player.id);
      if (arenaPlayer) player.score = arenaPlayer.score;
    }
    lobby.updatedAt = nowIso();
    this.broadcastLobbyUpdate(lobby);
    this.broadcastLobbyList();
    this.persist();
  }

  handleArenaClosed(info: { id: string; lobbyId: string | null }): void {
    if (!info.lobbyId) return;
    const lobby = this.lobbies.get(info.lobbyId);
    if (!lobby || lobby.arenaId !== info.id) return;
    lobby.arenaId = null;
    if (lobby.status === "playing") lobby.status = "waiting";
    lobby.updatedAt = nowIso();
    this.broadcastLobbyUpdate(lobby);
    this.broadcastLobbyList();
    this.persist();
  }

  close(): void {
    for (const lobbyId of [...this.lobbyTimers.keys()]) this.clearLobbyTimer(lobbyId);
    this.lobbyTimers.clear();
    this.pendingBotReplies.clear();
    this.lobbies.clear();
    this.voice.clear();
  }
}
