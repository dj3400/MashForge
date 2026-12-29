import crypto from "node:crypto";
import type {
  ArenaInput,
  ArenaLeaderboardEntry,
  ArenaOrb,
  ArenaPlayer,
  ArenaState,
  Lobby,
  Mashup,
  Profile,
} from "../shared/types";
import { clamp, nowIso, round } from "./http";
import type { Store } from "./store";
import type { WsHub } from "./ws";

export const ARENA_WIDTH = 1600;
export const ARENA_HEIGHT = 900;
export const ARENA_SPEED = 260;
export const ARENA_DASH_MULTIPLIER = 2.2;
export const ARENA_DASH_MS = 180;
export const ARENA_DASH_COOLDOWN_MS = 1600;
export const ARENA_ORB_COUNT = 14;
export const ARENA_DURATION_MS = 180_000;
export const ARENA_COUNTDOWN_MS = 3_000;
export const ARENA_TICK_MS = 50;
export const ARENA_CLEANUP_MS = 120_000;

const PLAYER_RADIUS = 18;
const ORB_RADIUS = 12;
const COLLECT_DIST = PLAYER_RADIUS + ORB_RADIUS;
const ORB_MARGIN = 70;
const PLAYER_MARGIN = 40;
const BOT_SPEED_FACTOR = 0.88;

interface InternalPlayer extends ArenaPlayer {
  input: ArenaInput;
  prevDash: boolean;
  dashReadyAt: number;
  dashDirX: number;
  dashDirY: number;
  speedFactor: number;
  botWanderX: number;
  botWanderY: number;
  botWanderUntil: number;
}

interface InternalArena {
  id: string;
  lobbyId: string | null;
  mashupSlug: string;
  status: "countdown" | "playing" | "ended";
  startsAt: number;
  endsAt: number;
  tick: number;
  durationMs: number;
  players: InternalPlayer[];
  orbs: ArenaOrb[];
  winnerId: string | null;
  participants: Set<string>;
  timer: NodeJS.Timeout | null;
  cleanupTimer: NodeJS.Timeout | null;
  lastTickAt: number;
  orbSeq: number;
}

export interface ArenaManagerOptions {
  store: Store;
  hub: WsHub;
  onEnded?: (state: ArenaState) => void;
  onClosed?: (info: { id: string; lobbyId: string | null }) => void;
  onRestarted?: (state: ArenaState) => void;
}

export interface ArenaPlayerSeed {
  profile: Profile;
  isBot: boolean;
}

function emptyInput(): ArenaInput {
  return { up: false, down: false, left: false, right: false, dash: false };
}

function sanitizeInput(raw: unknown): ArenaInput {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    up: Boolean(obj.up),
    down: Boolean(obj.down),
    left: Boolean(obj.left),
    right: Boolean(obj.right),
    dash: Boolean(obj.dash),
  };
}

function spawnPosition(index: number, total: number): { x: number; y: number } {
  const count = Math.max(1, total);
  const angle = -Math.PI / 2 + (2 * Math.PI * index) / count;
  const radius = 240;
  return {
    x: clamp(ARENA_WIDTH / 2 + Math.cos(angle) * radius, PLAYER_MARGIN, ARENA_WIDTH - PLAYER_MARGIN),
    y: clamp(ARENA_HEIGHT / 2 + Math.sin(angle) * radius, PLAYER_MARGIN, ARENA_HEIGHT - PLAYER_MARGIN),
  };
}

export class ArenaManager {
  private readonly store: Store;
  private readonly hub: WsHub;
  private readonly arenas = new Map<string, InternalArena>();
  private readonly onEnded?: (state: ArenaState) => void;
  private readonly onClosed?: (info: { id: string; lobbyId: string | null }) => void;
  private readonly onRestarted?: (state: ArenaState) => void;

  constructor(options: ArenaManagerOptions) {
    this.store = options.store;
    this.hub = options.hub;
    this.onEnded = options.onEnded;
    this.onClosed = options.onClosed;
    this.onRestarted = options.onRestarted;
  }

  private ephemeralArenaBots(count: number): Profile[] {
    const colors = ["#3b82f6", "#ef4444", "#8b5cf6"];
    const emojis = ["🤖", "👾", "⚡"];
    return Array.from({ length: count }, (_, index) => ({
      id: `arena-bot-${index + 1}`,
      name: `Arena Bot ${index + 1}`,
      handle: `arenabot${index + 1}`,
      avatarColor: colors[index % colors.length],
      avatarEmoji: emojis[index % emojis.length],
      bio: "",
      createdAt: nowIso(),
      status: "online" as const,
      currentLobbyId: null,
      isBot: true,
      friendCode: "",
    }));
  }

  createSoloArena(profile: Profile, mashup: Mashup): { arenaId: string; state: ArenaState } {
    const bots = this.store.bots().slice(0, 3);
    const seeds: ArenaPlayerSeed[] = [
      { profile, isBot: false },
      ...bots.map((bot) => ({ profile: bot, isBot: true })),
    ];
    if (bots.length === 0) {
      for (const bot of this.ephemeralArenaBots(3)) seeds.push({ profile: bot, isBot: true });
    }
    return this.createArena({ lobbyId: null, mashupSlug: mashup.slug, seeds });
  }

  createLobbyArena(lobby: Lobby, mashup: Mashup): { arenaId: string; state: ArenaState } {
    const seeds: ArenaPlayerSeed[] = [];
    const seen = new Set<string>();
    for (const player of lobby.players) {
      if (seen.has(player.id)) continue;
      seen.add(player.id);
      const profile = this.store.findProfile(player.id) ?? {
        id: player.id,
        name: player.name,
        handle: player.handle,
        avatarColor: player.avatarColor,
        avatarEmoji: player.avatarEmoji,
        createdAt: player.joinedAt,
        isBot: false,
      };
      seeds.push({ profile, isBot: Boolean(profile.isBot) });
    }
    const humans = seeds.filter((seed) => !seed.isBot);
    if (humans.length === 1 && seeds.length < 3) {
      const needed = Math.min(2, 3 - seeds.length);
      const extraBots = this.store
        .bots()
        .filter((bot) => !seen.has(bot.id))
        .slice(0, needed);
      for (const bot of extraBots) {
        seen.add(bot.id);
        seeds.push({ profile: bot, isBot: true });
      }
      if (extraBots.length < needed) {
        for (const bot of this.ephemeralArenaBots(needed - extraBots.length)) {
          if (seen.has(bot.id)) continue;
          seen.add(bot.id);
          seeds.push({ profile: bot, isBot: true });
        }
      }
    }
    return this.createArena({ lobbyId: lobby.id, mashupSlug: mashup.slug, seeds });
  }

  private createArena(input: {
    lobbyId: string | null;
    mashupSlug: string;
    seeds: ArenaPlayerSeed[];
  }): { arenaId: string; state: ArenaState } {
    const id = crypto.randomUUID();
    const now = Date.now();
    const startsAt = now + ARENA_COUNTDOWN_MS;
    const endsAt = startsAt + ARENA_DURATION_MS;
    const players = input.seeds.map((seed, index) => this.makePlayer(seed, index, input.seeds.length));
    const arena: InternalArena = {
      id,
      lobbyId: input.lobbyId,
      mashupSlug: input.mashupSlug,
      status: "countdown",
      startsAt,
      endsAt,
      tick: 0,
      durationMs: ARENA_DURATION_MS,
      players,
      orbs: [],
      winnerId: null,
      participants: new Set(players.map((player) => player.id)),
      timer: null,
      cleanupTimer: null,
      lastTickAt: now,
      orbSeq: 0,
    };
    arena.orbs = this.generateOrbs(arena, ARENA_ORB_COUNT);
    this.arenas.set(id, arena);
    this.startLoop(arena);
    this.broadcastState(arena);
    return { arenaId: id, state: this.snapshot(arena) };
  }

  private makePlayer(seed: ArenaPlayerSeed, index: number, total: number): InternalPlayer {
    const { profile, isBot } = seed;
    const pos = spawnPosition(index, total);
    return {
      id: profile.id,
      name: profile.name,
      handle: profile.handle,
      avatarColor: profile.avatarColor,
      avatarEmoji: profile.avatarEmoji,
      x: pos.x,
      y: pos.y,
      vx: 0,
      vy: 0,
      score: 0,
      isBot,
      ping: isBot ? 18 + ((index * 7) % 20) : 0,
      dashUntil: 0,
      facing: 0,
      connected: true,
      input: emptyInput(),
      prevDash: false,
      dashReadyAt: 0,
      dashDirX: 1,
      dashDirY: 0,
      speedFactor: isBot ? BOT_SPEED_FACTOR : 1,
      botWanderX: pos.x,
      botWanderY: pos.y,
      botWanderUntil: 0,
    };
  }

  private generateOrbs(arena: InternalArena, count: number): ArenaOrb[] {
    const goldCount = Math.round(count * 0.2);
    const kinds: ("blue" | "gold")[] = [];
    for (let i = 0; i < count; i += 1) kinds.push(i < goldCount ? "gold" : "blue");
    for (let i = kinds.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [kinds[i], kinds[j]] = [kinds[j], kinds[i]];
    }
    const orbs: ArenaOrb[] = [];
    for (let i = 0; i < count; i += 1) {
      const kind = kinds[i];
      const pos = this.randomOrbPosition(arena);
      arena.orbSeq += 1;
      orbs.push({
        id: `orb-${arena.orbSeq}`,
        x: pos.x,
        y: pos.y,
        kind,
        value: kind === "gold" ? 3 : 1,
      });
    }
    return orbs;
  }

  private randomOrbPosition(arena: InternalArena): { x: number; y: number } {
    let best = { x: ARENA_WIDTH / 2, y: ARENA_HEIGHT / 2 };
    let bestDist = -1;
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const x = ORB_MARGIN + Math.random() * (ARENA_WIDTH - ORB_MARGIN * 2);
      const y = ORB_MARGIN + Math.random() * (ARENA_HEIGHT - ORB_MARGIN * 2);
      let minDist = Infinity;
      for (const player of arena.players) {
        const dist = Math.hypot(player.x - x, player.y - y);
        if (dist < minDist) minDist = dist;
      }
      if (minDist > bestDist) {
        bestDist = minDist;
        best = { x, y };
      }
      if (minDist >= 120) break;
    }
    return { x: round(best.x, 2), y: round(best.y, 2) };
  }

  private respawnOrb(arena: InternalArena, orb: ArenaOrb): void {
    const pos = this.randomOrbPosition(arena);
    const kind: "blue" | "gold" = Math.random() < 0.2 ? "gold" : "blue";
    arena.orbSeq += 1;
    orb.id = `orb-${arena.orbSeq}`;
    orb.x = pos.x;
    orb.y = pos.y;
    orb.kind = kind;
    orb.value = kind === "gold" ? 3 : 1;
  }

  // ---- loop ----

  private startLoop(arena: InternalArena): void {
    if (arena.timer) return;
    arena.lastTickAt = Date.now();
    arena.timer = setInterval(() => this.tick(arena), ARENA_TICK_MS);
  }

  private stopLoop(arena: InternalArena): void {
    if (arena.timer) {
      clearInterval(arena.timer);
      arena.timer = null;
    }
  }

  private tick(arena: InternalArena): void {
    const now = Date.now();
    const dt = Math.min(0.1, Math.max(0, (now - arena.lastTickAt) / 1000));
    arena.lastTickAt = now;

    if (arena.status === "countdown" && now >= arena.startsAt) {
      arena.status = "playing";
    }
    if (arena.status === "playing") {
      this.simulate(arena, dt, now);
      if (now >= arena.endsAt) {
        this.finish(arena);
        return;
      }
    }
    arena.tick += 1;
    const every = arena.players.length > 32 ? 2 : 1;
    if (arena.tick % every === 0) this.broadcastState(arena);
  }

  private simulate(arena: InternalArena, dt: number, now: number): void {
    for (const player of arena.players) {
      if (player.isBot) this.computeBotInput(arena, player, now);
      const input = player.input;
      let dx = (input.right ? 1 : 0) - (input.left ? 1 : 0);
      let dy = (input.down ? 1 : 0) - (input.up ? 1 : 0);
      const len = Math.hypot(dx, dy);
      let nx = 0;
      let ny = 0;
      if (len > 0) {
        nx = dx / len;
        ny = dy / len;
        player.facing = Math.atan2(ny, nx);
      }

      if (input.dash && !player.prevDash && now >= player.dashReadyAt) {
        player.dashUntil = now + ARENA_DASH_MS;
        player.dashReadyAt = now + ARENA_DASH_COOLDOWN_MS;
        if (len > 0) {
          player.dashDirX = nx;
          player.dashDirY = ny;
        } else {
          player.dashDirX = Math.cos(player.facing);
          player.dashDirY = Math.sin(player.facing);
        }
      }
      player.prevDash = Boolean(input.dash);

      const dashing = now < player.dashUntil;
      const speed = ARENA_SPEED * (dashing ? ARENA_DASH_MULTIPLIER : 1) * player.speedFactor;
      let vx = 0;
      let vy = 0;
      if (dashing) {
        vx = player.dashDirX * speed;
        vy = player.dashDirY * speed;
      } else if (len > 0) {
        vx = nx * speed;
        vy = ny * speed;
      }
      player.vx = vx;
      player.vy = vy;
      player.x = clamp(player.x + vx * dt, PLAYER_RADIUS, ARENA_WIDTH - PLAYER_RADIUS);
      player.y = clamp(player.y + vy * dt, PLAYER_RADIUS, ARENA_HEIGHT - PLAYER_RADIUS);
    }

    for (const player of arena.players) {
      for (const orb of arena.orbs) {
        const dist = Math.hypot(player.x - orb.x, player.y - orb.y);
        if (dist <= COLLECT_DIST) {
          player.score += orb.value;
          this.respawnOrb(arena, orb);
          break;
        }
      }
    }
  }

  private computeBotInput(arena: InternalArena, bot: InternalPlayer, now: number): void {
    let targetX = bot.botWanderX;
    let targetY = bot.botWanderY;
    let bestDist = Infinity;
    for (const orb of arena.orbs) {
      const dist = Math.hypot(orb.x - bot.x, orb.y - bot.y);
      if (dist < bestDist) {
        bestDist = dist;
        targetX = orb.x;
        targetY = orb.y;
      }
    }
    if (now < bot.botWanderUntil) {
      targetX = bot.botWanderX;
      targetY = bot.botWanderY;
    } else if (Math.random() < 0.03) {
      bot.botWanderX = ORB_MARGIN + Math.random() * (ARENA_WIDTH - ORB_MARGIN * 2);
      bot.botWanderY = ORB_MARGIN + Math.random() * (ARENA_HEIGHT - ORB_MARGIN * 2);
      bot.botWanderUntil = now + 500 + Math.random() * 700;
    }
    const dx = targetX - bot.x;
    const dy = targetY - bot.y;
    const dist = Math.hypot(dx, dy);
    const input = emptyInput();
    if (dist > 6) {
      const nx = dx / dist;
      const ny = dy / dist;
      input.right = nx > 0.25;
      input.left = nx < -0.25;
      input.down = ny > 0.25;
      input.up = ny < -0.25;
      if (dist > 280 && now >= bot.dashReadyAt && Math.random() < 0.03) input.dash = true;
    }
    bot.input = input;
  }

  private finish(arena: InternalArena): void {
    arena.status = "ended";
    arena.tick += 1;
    const board = this.leaderboard(arena);
    arena.winnerId = board.length > 0 ? board[0].id : null;
    this.stopLoop(arena);
    const state = this.snapshot(arena);
    this.hub.sendToProfiles(arena.participants, { type: "arena:ended", state });
    this.onEnded?.(state);
    if (arena.cleanupTimer) clearTimeout(arena.cleanupTimer);
    arena.cleanupTimer = setTimeout(() => {
      arena.cleanupTimer = null;
      this.cleanup(arena.id);
    }, ARENA_CLEANUP_MS);
    arena.cleanupTimer.unref?.();
  }

  private cleanup(arenaId: string): void {
    const arena = this.arenas.get(arenaId);
    if (!arena) return;
    this.stopLoop(arena);
    if (arena.cleanupTimer) {
      clearTimeout(arena.cleanupTimer);
      arena.cleanupTimer = null;
    }
    this.arenas.delete(arenaId);
    this.onClosed?.({ id: arena.id, lobbyId: arena.lobbyId });
  }

  // ---- public API ----

  getState(arenaId: string): ArenaState | null {
    const arena = this.arenas.get(arenaId);
    return arena ? this.snapshot(arena) : null;
  }

  has(arenaId: string): boolean {
    return this.arenas.has(arenaId);
  }

  findActiveByLobby(lobbyId: string): ArenaState | null {
    for (const arena of this.arenas.values()) {
      if (arena.lobbyId === lobbyId && arena.status !== "ended") return this.snapshot(arena);
    }
    return null;
  }

  handleInput(arenaId: string, profileId: string, rawInput: unknown): boolean {
    const arena = this.arenas.get(arenaId);
    if (!arena) return false;
    const player = arena.players.find((p) => p.id === profileId);
    if (!player) return false;
    arena.participants.add(profileId);
    player.input = sanitizeInput(rawInput);
    return true;
  }

  handleDisconnect(profileId: string): void {
    for (const arena of this.arenas.values()) {
      const player = arena.players.find((p) => p.id === profileId);
      if (player) {
        player.input = emptyInput();
      }
    }
  }

  leave(arenaId: string, profileId: string): boolean {
    const arena = this.arenas.get(arenaId);
    if (!arena) return false;
    arena.participants.delete(profileId);
    const index = arena.players.findIndex((p) => p.id === profileId);
    if (index >= 0) arena.players.splice(index, 1);
    const humansLeft = arena.players.some((p) => !p.isBot);
    if (!humansLeft) {
      this.closeArena(arenaId);
      return true;
    }
    this.broadcastState(arena);
    return true;
  }

  restart(arenaId: string): ArenaState | null {
    const arena = this.arenas.get(arenaId);
    if (!arena) return null;
    const now = Date.now();
    arena.startsAt = now + ARENA_COUNTDOWN_MS;
    arena.endsAt = arena.startsAt + arena.durationMs;
    arena.status = "countdown";
    arena.tick = 0;
    arena.winnerId = null;
    arena.lastTickAt = now;
    arena.orbSeq = 0;
    if (arena.cleanupTimer) {
      clearTimeout(arena.cleanupTimer);
      arena.cleanupTimer = null;
    }
    const total = arena.players.length;
    arena.players.forEach((player, index) => {
      const pos = spawnPosition(index, total);
      player.x = pos.x;
      player.y = pos.y;
      player.vx = 0;
      player.vy = 0;
      player.score = 0;
      player.dashUntil = 0;
      player.facing = 0;
      player.input = emptyInput();
      player.prevDash = false;
      player.dashReadyAt = 0;
      player.dashDirX = 1;
      player.dashDirY = 0;
      player.botWanderX = pos.x;
      player.botWanderY = pos.y;
      player.botWanderUntil = 0;
    });
    arena.orbs = this.generateOrbs(arena, ARENA_ORB_COUNT);
    arena.participants = new Set(arena.players.map((player) => player.id));
    this.startLoop(arena);
    const snap = this.snapshot(arena);
    this.broadcastState(arena);
    this.onRestarted?.(snap);
    return snap;
  }

  closeArena(arenaId: string): void {
    const arena = this.arenas.get(arenaId);
    if (!arena) return;
    this.stopLoop(arena);
    if (arena.cleanupTimer) {
      clearTimeout(arena.cleanupTimer);
      arena.cleanupTimer = null;
    }
    this.arenas.delete(arenaId);
    this.onClosed?.({ id: arena.id, lobbyId: arena.lobbyId });
  }

  close(): void {
    for (const arena of this.arenas.values()) {
      this.stopLoop(arena);
      if (arena.cleanupTimer) {
        clearTimeout(arena.cleanupTimer);
        arena.cleanupTimer = null;
      }
    }
    this.arenas.clear();
  }

  // ---- state helpers ----

  private leaderboard(arena: InternalArena): ArenaLeaderboardEntry[] {
    return [...arena.players]
      .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
      .map((player) => ({
        id: player.id,
        name: player.name,
        score: player.score,
        avatarColor: player.avatarColor,
        avatarEmoji: player.avatarEmoji,
        isBot: player.isBot,
      }));
  }

  private snapshot(arena: InternalArena): ArenaState {
    const players: ArenaPlayer[] = arena.players.map((player) => ({
      id: player.id,
      name: player.name,
      handle: player.handle,
      avatarColor: player.avatarColor,
      avatarEmoji: player.avatarEmoji,
      x: round(player.x, 2),
      y: round(player.y, 2),
      vx: round(player.vx, 2),
      vy: round(player.vy, 2),
      score: player.score,
      isBot: player.isBot,
      ping: player.ping,
      dashUntil: player.dashUntil,
      facing: round(player.facing, 3),
      connected: player.connected,
    }));
    return {
      id: arena.id,
      lobbyId: arena.lobbyId,
      mashupSlug: arena.mashupSlug,
      status: arena.status,
      startsAt: arena.startsAt,
      endsAt: arena.endsAt,
      tick: arena.tick,
      players,
      orbs: arena.orbs.map((orb) => ({ ...orb })),
      leaderboard: this.leaderboard(arena),
      winnerId: arena.winnerId,
      durationMs: arena.durationMs,
    };
  }

  private broadcastState(arena: InternalArena): void {
    this.hub.sendToProfiles(arena.participants, { type: "arena:state", state: this.snapshot(arena) });
  }
}
