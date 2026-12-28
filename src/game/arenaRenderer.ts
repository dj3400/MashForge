import type { ArenaInput, ArenaOrb, ArenaState } from "../../shared/types";
import {
  BRAND_COLOR,
  DASH_MULTIPLIER,
  INTERP_MS,
  MOVE_SPEED,
  PLAYER_RADIUS,
  WORLD_HEIGHT,
  WORLD_WIDTH,
  clamp,
  clamp01,
  coverRect,
  dashReadyProgress,
  easeOutCubic,
  hashString,
  initials,
  inputVector,
  isDashing,
  lerp,
  lerpAngle,
  normalizeHex,
  orbPalette,
  orbRadius,
  shade,
  shortestAngleDelta,
  toRadians,
  withAlpha,
  worldTransform,
} from "./arenaMath";

const TAU = Math.PI * 2;
const DISPLAY_FONT = `"Nunito Variable", "Nunito", "Inter Variable", "Inter", "Segoe UI", sans-serif`;
const BODY_FONT = `"Inter Variable", "Inter", "Segoe UI", sans-serif`;
const EMOJI_FONT = `"Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", sans-serif`;
const ARENA_RADIUS = 44;
const MAX_PARTICLES = 560;
const MAX_CONFETTI = 260;
const TRAIL_LIFE_MS = 240;
const LEAD_SECONDS = 0.055;
const JUMP_SNAP_DISTANCE = 340;

export interface ArenaRendererOptions {
  canvas: HTMLCanvasElement;
  coverUrl?: string;
  accentColor?: string;
  profileId?: string;
}

interface TrailPoint {
  x: number;
  y: number;
  at: number;
}

interface PlayerVisual {
  id: string;
  name: string;
  emoji: string;
  color: string;
  isBot: boolean;
  connected: boolean;
  ping: number;
  vx: number;
  vy: number;
  dashUntil: number;
  prevDashUntil: number;
  score: number;
  scoreBumpAt: number;
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  x: number;
  y: number;
  rx: number;
  ry: number;
  facingFrom: number;
  facingTo: number;
  facing: number;
  receivedAt: number;
  trail: TrailPoint[];
  leadX: number;
  leadY: number;
}

interface OrbVisual {
  id: string;
  x: number;
  y: number;
  kind: ArenaOrb["kind"];
  value: number;
  phase: number;
  spawnAt: number;
}

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  size: number;
  sizeEnd: number;
  color: string;
  gravity: number;
  drag: number;
  kind: "dot" | "ring";
}

interface FloatText {
  x: number;
  y: number;
  text: string;
  color: string;
  life: number;
  maxLife: number;
}

interface ConfettiPiece {
  x: number;
  y: number;
  vx: number;
  vy: number;
  rot: number;
  vr: number;
  w: number;
  h: number;
  color: string;
  sway: number;
  swayPhase: number;
  life: number;
  maxLife: number;
}

/**
 * Canvas engine for the MashForge Arena. Owns all per-frame drawing, smooth
 * interpolation between server snapshots, local input lead, particles and
 * confetti. React only feeds it state/input and renders the HTML HUD.
 */
export class ArenaRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private raf = 0;
  private running = false;
  private destroyed = false;
  private lastPerf = 0;
  private cssW = 0;
  private cssH = 0;
  private dpr = 1;

  private state: ArenaState | null = null;
  private profileId = "";
  private accent = BRAND_COLOR;
  private input: ArenaInput = { up: false, down: false, left: false, right: false, dash: false };

  private coverUrl = "";
  private cover: HTMLImageElement | null = null;
  private coverReady = false;
  private bgLayer: HTMLCanvasElement | null = null;
  private bgGrad: CanvasGradient | null = null;
  private vignetteGrad: CanvasGradient | null = null;
  private glowA: CanvasGradient | null = null;
  private glowB: CanvasGradient | null = null;

  private players = new Map<string, PlayerVisual>();
  private orbs = new Map<string, OrbVisual>();
  private particles: Particle[] = [];
  private floatTexts: FloatText[] = [];
  private confetti: ConfettiPiece[] = [];

  private prevStatus: ArenaState["status"] | null = null;
  private prevTick = -1;
  private confettiUntil = 0;
  private reducedMotion = false;

  constructor(options: ArenaRendererOptions) {
    this.canvas = options.canvas;
    const ctx = this.canvas.getContext("2d", { alpha: false });
    if (!ctx) throw new Error("2D canvas context is not available");
    this.ctx = ctx;
    this.profileId = options.profileId ?? "";
    this.accent = normalizeHex(options.accentColor, BRAND_COLOR);
    if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
      this.reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    }
    if (options.coverUrl) this.setCover(options.coverUrl);
  }

  start(): void {
    if (this.running || this.destroyed) return;
    this.running = true;
    this.lastPerf = performance.now();
    this.raf = requestAnimationFrame(this.frame);
  }

  stop(): void {
    this.running = false;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  destroy(): void {
    this.destroyed = true;
    this.stop();
    if (this.cover) {
      this.cover.onload = null;
      this.cover.onerror = null;
    }
    this.cover = null;
    this.bgLayer = null;
    this.players.clear();
    this.orbs.clear();
    this.particles = [];
    this.floatTexts = [];
    this.confetti = [];
  }

  setProfileId(profileId: string): void {
    this.profileId = profileId ?? "";
  }

  setAccent(color: string | null | undefined): void {
    const next = normalizeHex(color, BRAND_COLOR);
    if (next === this.accent) return;
    this.accent = next;
    this.rebuildGradients();
  }

  setInput(input: ArenaInput): void {
    this.input = {
      up: Boolean(input?.up),
      down: Boolean(input?.down),
      left: Boolean(input?.left),
      right: Boolean(input?.right),
      dash: Boolean(input?.dash),
    };
  }

  setCover(url: string | null | undefined): void {
    const next = url ?? "";
    if (next === this.coverUrl) return;
    this.coverUrl = next;
    if (this.cover) {
      this.cover.onload = null;
      this.cover.onerror = null;
    }
    this.cover = null;
    this.coverReady = false;
    if (!next) {
      this.rebuildBackground();
      return;
    }
    const img = new Image();
    img.decoding = "async";
    img.onload = () => {
      if (this.destroyed || this.coverUrl !== next) return;
      this.cover = img;
      this.coverReady = true;
      this.rebuildBackground();
    };
    img.onerror = () => {
      if (this.coverUrl !== next) return;
      this.cover = null;
      this.coverReady = false;
      this.rebuildBackground();
    };
    img.src = next;
  }

  resize(cssWidth: number, cssHeight: number, dpr: number): void {
    const width = Math.max(1, Math.round(cssWidth || 0));
    const height = Math.max(1, Math.round(cssHeight || 0));
    const nextDpr = clamp(Number.isFinite(dpr) ? dpr : 1, 1, 2);
    if (width === this.cssW && height === this.cssH && nextDpr === this.dpr) return;
    this.cssW = width;
    this.cssH = height;
    this.dpr = nextDpr;
    this.canvas.width = Math.round(width * nextDpr);
    this.canvas.height = Math.round(height * nextDpr);
    this.rebuildBackground();
    this.rebuildGradients();
  }

  setState(state: ArenaState | null): void {
    if (state === this.state) return;
    const nowMs = Date.now();
    const nowPerf = performance.now();
    const prev = this.state;
    this.state = state;

    if (!state) {
      this.players.clear();
      this.orbs.clear();
      this.particles = [];
      this.floatTexts = [];
      this.confetti = [];
      this.prevStatus = null;
      this.prevTick = -1;
      return;
    }

    const prevStatus = this.prevStatus;
    const restarted =
      prev !== null &&
      (prev.id !== state.id ||
        state.tick < this.prevTick ||
        (prevStatus === "ended" && state.status !== "ended") ||
        (state.status === "countdown" && prevStatus === "playing"));

    if (restarted) {
      this.particles = [];
      this.floatTexts = [];
      this.confetti = [];
      this.confettiUntil = 0;
    }

    const players = state.players ?? [];
    const seen = new Set<string>();
    for (const player of players) {
      seen.add(player.id);
      const facing = toRadians(player.facing);
      const color = normalizeHex(player.avatarColor, BRAND_COLOR);
      let visual = this.players.get(player.id);
      if (!visual) {
        visual = {
          id: player.id,
          name: player.name || "Player",
          emoji: player.avatarEmoji || "",
          color,
          isBot: Boolean(player.isBot),
          connected: player.connected !== false,
          ping: Number.isFinite(player.ping) ? player.ping : 0,
          vx: player.vx || 0,
          vy: player.vy || 0,
          dashUntil: player.dashUntil || 0,
          prevDashUntil: player.dashUntil || 0,
          score: player.score || 0,
          scoreBumpAt: 0,
          fromX: player.x,
          fromY: player.y,
          toX: player.x,
          toY: player.y,
          x: player.x,
          y: player.y,
          rx: player.x,
          ry: player.y,
          facingFrom: facing,
          facingTo: facing,
          facing,
          receivedAt: nowPerf,
          trail: [],
          leadX: 0,
          leadY: 0,
        };
        this.players.set(player.id, visual);
        continue;
      }

      visual.name = player.name || "Player";
      visual.emoji = player.avatarEmoji || "";
      visual.color = color;
      visual.isBot = Boolean(player.isBot);
      visual.connected = player.connected !== false;
      visual.ping = Number.isFinite(player.ping) ? player.ping : 0;
      visual.vx = player.vx || 0;
      visual.vy = player.vy || 0;

      const jump = Math.hypot(player.x - visual.x, player.y - visual.y) > JUMP_SNAP_DISTANCE;
      if (restarted || jump) {
        visual.fromX = visual.toX = visual.x = player.x;
        visual.fromY = visual.toY = visual.y = player.y;
        visual.facingFrom = visual.facingTo = visual.facing = facing;
        visual.trail.length = 0;
        visual.leadX = 0;
        visual.leadY = 0;
      } else {
        visual.fromX = visual.x;
        visual.fromY = visual.y;
        visual.toX = player.x;
        visual.toY = player.y;
        visual.facingFrom = visual.facing;
        visual.facingTo = facing;
      }
      visual.receivedAt = nowPerf;

      const score = player.score || 0;
      if (score > visual.score && !restarted) {
        const delta = score - visual.score;
        visual.scoreBumpAt = nowMs;
        this.floatTexts.push({
          x: visual.x,
          y: visual.y - PLAYER_RADIUS - 50,
          text: `+${delta}`,
          color: delta >= 3 ? "#ffd76a" : "#ffffff",
          life: 0.95,
          maxLife: 0.95,
        });
        this.spawnRing(visual.x, visual.y, visual.color, 26, 72, 0.45);
      }
      visual.score = score;

      const dashUntil = player.dashUntil || 0;
      if (dashUntil !== visual.prevDashUntil) {
        if (dashUntil > nowMs && !restarted) {
          this.spawnDashBurst(visual.x, visual.y, visual.color, Math.atan2(visual.vy, visual.vx));
        }
        visual.prevDashUntil = dashUntil;
      }
      visual.dashUntil = dashUntil;
    }
    for (const id of [...this.players.keys()]) {
      if (!seen.has(id)) this.players.delete(id);
    }

    const nextOrbs = new Map<string, OrbVisual>();
    for (const orb of state.orbs ?? []) {
      const existing = this.orbs.get(orb.id);
      if (existing) {
        const moved = Math.hypot(existing.x - orb.x, existing.y - orb.y) > 4;
        if (moved && prev !== null && !restarted) {
          const pal = orbPalette(existing.kind);
          this.spawnCollectBurst(
            existing.x,
            existing.y,
            pal.core,
            pal.bright,
            existing.kind === "gold" ? 22 : 13,
            existing.kind === "gold" ? 1.35 : 1,
          );
          existing.spawnAt = nowMs;
          this.spawnRing(orb.x, orb.y, pal.core, 8, orbRadius(orb.kind) * 2.4, 0.4);
        }
        existing.x = orb.x;
        existing.y = orb.y;
        existing.kind = orb.kind;
        existing.value = orb.value;
        nextOrbs.set(orb.id, existing);
      } else {
        const phase = ((hashString(orb.id) % 1000) / 1000) * TAU;
        nextOrbs.set(orb.id, {
          id: orb.id,
          x: orb.x,
          y: orb.y,
          kind: orb.kind,
          value: orb.value,
          phase,
          spawnAt: nowMs,
        });
        if (prev !== null && !restarted) {
          this.spawnRing(orb.x, orb.y, orbPalette(orb.kind).core, 8, orbRadius(orb.kind) * 2.4, 0.4);
        }
      }
    }
    if (prev !== null && !restarted) {
      for (const old of this.orbs.values()) {
        if (nextOrbs.has(old.id)) continue;
        const pal = orbPalette(old.kind);
        this.spawnCollectBurst(
          old.x,
          old.y,
          pal.core,
          pal.bright,
          old.kind === "gold" ? 22 : 13,
          old.kind === "gold" ? 1.35 : 1,
        );
      }
    }
    this.orbs = nextOrbs;

    if (state.status === "ended" && prevStatus !== "ended") {
      this.confettiUntil = nowMs + 2200;
      if (!this.reducedMotion) this.spawnConfetti(150);
    }
    if (state.status !== "ended") {
      this.confetti = [];
      this.confettiUntil = 0;
    }

    this.prevStatus = state.status;
    this.prevTick = state.tick;
  }

  private frame = (): void => {
    if (!this.running) return;
    this.raf = requestAnimationFrame(this.frame);
    const nowPerf = performance.now();
    const nowMs = Date.now();
    const dt = clamp((nowPerf - this.lastPerf) / 1000, 0.001, 0.05);
    this.lastPerf = nowPerf;
    this.update(nowMs, nowPerf, dt);
    this.draw(nowMs, nowPerf);
  };

  private update(nowMs: number, nowPerf: number, dt: number): void {
    const playing = this.state?.status === "playing";

    for (const visual of this.players.values()) {
      const t = clamp01((nowPerf - visual.receivedAt) / INTERP_MS);
      visual.x = lerp(visual.fromX, visual.toX, t);
      visual.y = lerp(visual.fromY, visual.toY, t);
      visual.facing = lerpAngle(visual.facingFrom, visual.facingTo, t);
    }

    const local = this.players.get(this.profileId);
    if (local) {
      const vector = inputVector(this.input);
      const active = playing && vector.active;
      const dashing = isDashing(local.dashUntil, nowMs);
      const maxLead = MOVE_SPEED * (dashing ? DASH_MULTIPLIER : 1) * LEAD_SECONDS;
      const targetLeadX = active ? vector.x * maxLead : 0;
      const targetLeadY = active ? vector.y * maxLead : 0;
      const k = 1 - Math.exp(-dt / 0.035);
      local.leadX += (targetLeadX - local.leadX) * k;
      local.leadY += (targetLeadY - local.leadY) * k;
      if (active) {
        const targetFacing = Math.atan2(vector.y, vector.x);
        local.facing += shortestAngleDelta(local.facing, targetFacing) * (1 - Math.exp(-dt / 0.03));
      }
    }

    for (const visual of this.players.values()) {
      const isLocal = visual.id === this.profileId;
      visual.rx = clamp(visual.x + (isLocal ? visual.leadX : 0), PLAYER_RADIUS, WORLD_WIDTH - PLAYER_RADIUS);
      visual.ry = clamp(visual.y + (isLocal ? visual.leadY : 0), PLAYER_RADIUS, WORLD_HEIGHT - PLAYER_RADIUS);

      if (playing && isDashing(visual.dashUntil, nowMs)) {
        const last = visual.trail[visual.trail.length - 1];
        if (!last || Math.hypot(visual.rx - last.x, visual.ry - last.y) > 3) {
          visual.trail.push({ x: visual.rx, y: visual.ry, at: nowPerf });
        }
        if (visual.trail.length > 18) visual.trail.shift();
      }
      while (visual.trail.length && nowPerf - visual.trail[0].at > TRAIL_LIFE_MS) {
        visual.trail.shift();
      }
    }

    for (let i = this.particles.length - 1; i >= 0; i -= 1) {
      const particle = this.particles[i];
      particle.life -= dt;
      if (particle.life <= 0) {
        this.particles.splice(i, 1);
        continue;
      }
      if (particle.kind !== "ring") {
        particle.x += particle.vx * dt;
        particle.y += particle.vy * dt;
        particle.vy += particle.gravity * dt;
        const drag = Math.pow(particle.drag, dt * 60);
        particle.vx *= drag;
        particle.vy *= drag;
      }
    }

    for (let i = this.floatTexts.length - 1; i >= 0; i -= 1) {
      const text = this.floatTexts[i];
      text.life -= dt;
      text.y -= 36 * dt;
      if (text.life <= 0) this.floatTexts.splice(i, 1);
    }

    if (
      this.state?.status === "ended" &&
      nowMs < this.confettiUntil &&
      !this.reducedMotion &&
      this.confetti.length < MAX_CONFETTI
    ) {
      this.spawnConfetti(3);
    }

    const t = nowPerf / 1000;
    for (let i = this.confetti.length - 1; i >= 0; i -= 1) {
      const piece = this.confetti[i];
      piece.life -= dt;
      piece.vy = Math.min(560, piece.vy + 240 * dt);
      piece.x += (piece.vx + Math.sin(t * 2.2 + piece.swayPhase) * piece.sway) * dt;
      piece.y += piece.vy * dt;
      piece.rot += piece.vr * dt;
      if (piece.life <= 0 || piece.y > this.cssH + 40) this.confetti.splice(i, 1);
    }
  }

  private draw(nowMs: number, nowPerf: number): void {
    const ctx = this.ctx;
    const w = this.cssW;
    const h = this.cssH;
    if (w <= 0 || h <= 0) return;
    const t = nowPerf / 1000;

    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";

    ctx.fillStyle = "#080a0f";
    ctx.fillRect(0, 0, w, h);
    if (this.bgLayer) {
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(this.bgLayer, 0, 0, w, h);
    }
    if (this.bgGrad) {
      ctx.fillStyle = this.bgGrad;
      ctx.fillRect(0, 0, w, h);
    }
    if (this.glowA) {
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      ctx.globalAlpha = 0.55 + 0.2 * Math.sin(t * 0.6);
      ctx.fillStyle = this.glowA;
      ctx.fillRect(0, 0, w, h);
      ctx.restore();
    }
    if (this.glowB) {
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      ctx.globalAlpha = 0.5 + 0.2 * Math.sin(t * 0.5 + 1.7);
      ctx.fillStyle = this.glowB;
      ctx.fillRect(0, 0, w, h);
      ctx.restore();
    }

    const transform = worldTransform({ width: w, height: h });
    ctx.save();
    ctx.translate(transform.offsetX, transform.offsetY);
    ctx.scale(transform.scale, transform.scale);
    this.drawArenaFloor(ctx, t);
    this.drawOrbs(ctx, t, nowMs);
    this.drawParticles(ctx);
    this.drawTrails(ctx, nowPerf);
    this.drawPlayers(ctx, t, nowMs);
    this.drawFloatTexts(ctx);
    this.drawStatusOverlays(ctx, t, nowMs);
    ctx.restore();

    if (this.vignetteGrad) {
      ctx.fillStyle = this.vignetteGrad;
      ctx.fillRect(0, 0, w, h);
    }
    this.drawTimerBar(ctx, nowMs, t);
    this.drawConfetti(ctx);
  }

  private drawArenaFloor(ctx: CanvasRenderingContext2D, t: number): void {
    const W = WORLD_WIDTH;
    const H = WORLD_HEIGHT;
    ctx.save();
    this.roundRectPath(ctx, 0, 0, W, H, ARENA_RADIUS);
    ctx.clip();

    ctx.fillStyle = "rgba(7, 9, 14, 0.36)";
    ctx.fillRect(0, 0, W, H);

    const topGlow = ctx.createLinearGradient(0, 0, 0, 280);
    topGlow.addColorStop(0, withAlpha(BRAND_COLOR, 0.1));
    topGlow.addColorStop(1, withAlpha(BRAND_COLOR, 0));
    ctx.fillStyle = topGlow;
    ctx.fillRect(0, 0, W, 280);

    const step = 80;
    ctx.lineWidth = 1.5;
    for (let x = step; x < W; x += step) {
      const wave = 0.5 + 0.5 * Math.sin(t * 0.8 + x * 0.006);
      const major = x % (step * 4) === 0;
      ctx.strokeStyle = `rgba(150, 200, 255, ${(major ? 0.085 : 0.04) + wave * 0.035})`;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, H);
      ctx.stroke();
    }
    for (let y = step; y < H; y += step) {
      const wave = 0.5 + 0.5 * Math.sin(t * 0.8 + y * 0.006 + 1.3);
      const major = y % (step * 4) === 0;
      ctx.strokeStyle = `rgba(150, 200, 255, ${(major ? 0.085 : 0.04) + wave * 0.035})`;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(W, y);
      ctx.stroke();
    }

    ctx.strokeStyle = "rgba(160, 205, 255, 0.1)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(W / 2, H / 2, 130, 0, TAU);
    ctx.stroke();
    ctx.fillStyle = "rgba(160, 205, 255, 0.16)";
    ctx.beginPath();
    ctx.arc(W / 2, H / 2, 6, 0, TAU);
    ctx.fill();

    const sweepX = ((t * 90) % (W + 600)) - 300;
    const sweep = ctx.createLinearGradient(sweepX - 180, 0, sweepX + 180, H * 0.5);
    sweep.addColorStop(0, "rgba(120, 190, 255, 0)");
    sweep.addColorStop(0.5, "rgba(120, 190, 255, 0.045)");
    sweep.addColorStop(1, "rgba(120, 190, 255, 0)");
    ctx.fillStyle = sweep;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();

    ctx.save();
    this.roundRectPath(ctx, 1.5, 1.5, W - 3, H - 3, ARENA_RADIUS);
    const border = ctx.createLinearGradient(0, 0, W, H);
    border.addColorStop(0, withAlpha(BRAND_COLOR, 0.85));
    border.addColorStop(0.5, "rgba(255, 255, 255, 0.16)");
    border.addColorStop(1, withAlpha(this.accent, 0.8));
    ctx.strokeStyle = border;
    ctx.lineWidth = 3;
    ctx.shadowColor = BRAND_COLOR;
    ctx.shadowBlur = 26;
    ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = "rgba(255, 255, 255, 0.22)";
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();

    const inset = 26;
    const arm = 40;
    ctx.save();
    ctx.strokeStyle = withAlpha(this.accent, 0.85);
    ctx.lineWidth = 4;
    ctx.lineCap = "round";
    const corners: Array<[number, number, number, number]> = [
      [inset, inset, 1, 1],
      [W - inset, inset, -1, 1],
      [inset, H - inset, 1, -1],
      [W - inset, H - inset, -1, -1],
    ];
    for (const [cx, cy, sx, sy] of corners) {
      ctx.beginPath();
      ctx.moveTo(cx + sx * arm, cy);
      ctx.lineTo(cx, cy);
      ctx.lineTo(cx, cy + sy * arm);
      ctx.stroke();
    }
    ctx.restore();
  }

  private drawOrbs(ctx: CanvasRenderingContext2D, t: number, nowMs: number): void {
    for (const orb of this.orbs.values()) {
      const pal = orbPalette(orb.kind);
      const baseR = orbRadius(orb.kind);
      const pulse = 0.5 + 0.5 * Math.sin(t * 3.1 + orb.phase);
      const spawn = clamp01((nowMs - orb.spawnAt) / 320);
      const spawnScale = 0.4 + 0.6 * easeOutCubic(spawn);
      const r = baseR * (1 + 0.1 * pulse) * spawnScale;
      const x = orb.x;
      const y = orb.y;

      const haloR = baseR * (3.3 + 0.35 * pulse);
      const halo = ctx.createRadialGradient(x, y, 0, x, y, haloR);
      halo.addColorStop(0, withAlpha(pal.core, 0.5 + 0.14 * pulse));
      halo.addColorStop(0.4, withAlpha(pal.core, 0.2));
      halo.addColorStop(1, withAlpha(pal.core, 0));
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(x, y, haloR, 0, TAU);
      ctx.fill();

      const ringT = (t * 0.5 + orb.phase * 0.37) % 1;
      ctx.strokeStyle = withAlpha(pal.bright, (1 - ringT) * 0.45 * spawn);
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(x, y, baseR * (1.25 + ringT * 1.7), 0, TAU);
      ctx.stroke();

      const core = ctx.createRadialGradient(x - r * 0.32, y - r * 0.36, r * 0.08, x, y, r * 1.05);
      core.addColorStop(0, "#ffffff");
      core.addColorStop(0.32, pal.bright);
      core.addColorStop(0.75, pal.core);
      core.addColorStop(1, shade(pal.core, -0.25));
      ctx.save();
      ctx.shadowColor = pal.core;
      ctx.shadowBlur = 20 + 8 * pulse;
      ctx.fillStyle = core;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, TAU);
      ctx.fill();
      ctx.restore();

      ctx.strokeStyle = "rgba(255, 255, 255, 0.6)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, TAU);
      ctx.stroke();

      ctx.fillStyle = "rgba(255, 255, 255, 0.85)";
      ctx.beginPath();
      ctx.ellipse(x - r * 0.32, y - r * 0.38, r * 0.22, r * 0.14, -0.6, 0, TAU);
      ctx.fill();

      if (orb.kind === "gold") {
        const rot = t * 1.4 + orb.phase;
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(rot);
        ctx.fillStyle = "rgba(255, 255, 255, 0.9)";
        this.starPath(ctx, 0, 0, 4, r * 0.62, r * 0.2);
        ctx.fill();
        ctx.restore();

        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(-rot * 0.6);
        ctx.strokeStyle = withAlpha(pal.bright, 0.34);
        ctx.lineWidth = 1.6;
        ctx.strokeRect(-r * 1.38, -r * 1.38, r * 2.76, r * 2.76);
        ctx.restore();
      }
    }
  }

  private drawParticles(ctx: CanvasRenderingContext2D): void {
    for (const particle of this.particles) {
      const k = clamp01(particle.life / particle.maxLife);
      if (particle.kind === "ring") {
        const progress = 1 - k;
        const radius = lerp(particle.size, particle.sizeEnd, easeOutCubic(progress));
        ctx.strokeStyle = withAlpha(particle.color, k * 0.85);
        ctx.lineWidth = 1.5 + 3.5 * k;
        ctx.beginPath();
        ctx.arc(particle.x, particle.y, Math.max(0.5, radius), 0, TAU);
        ctx.stroke();
      } else {
        ctx.fillStyle = withAlpha(particle.color, k);
        ctx.beginPath();
        ctx.arc(particle.x, particle.y, Math.max(0.4, particle.size * (0.4 + 0.6 * k)), 0, TAU);
        ctx.fill();
      }
    }
  }

  private drawTrails(ctx: CanvasRenderingContext2D, nowPerf: number): void {
    for (const visual of this.players.values()) {
      if (!visual.trail.length) continue;
      const count = visual.trail.length;
      for (let i = 0; i < count; i += 1) {
        const point = visual.trail[i];
        const age = clamp01((nowPerf - point.at) / TRAIL_LIFE_MS);
        const alpha = (1 - age) * 0.34 * ((i + 1) / count);
        const radius = PLAYER_RADIUS * (0.92 - 0.42 * age);
        ctx.fillStyle = withAlpha(visual.color, alpha);
        ctx.beginPath();
        ctx.arc(point.x, point.y, radius, 0, TAU);
        ctx.fill();
      }
    }
  }

  private drawPlayers(ctx: CanvasRenderingContext2D, t: number, nowMs: number): void {
    const list = [...this.players.values()];
    list.sort((a, b) => {
      const aLocal = a.id === this.profileId ? 1 : 0;
      const bLocal = b.id === this.profileId ? 1 : 0;
      return aLocal - bLocal || a.ry - b.ry;
    });
    const playing = this.state?.status === "playing";

    for (const visual of list) {
      const x = visual.rx;
      const y = visual.ry;
      const R = PLAYER_RADIUS;
      const isLocal = visual.id === this.profileId;
      const dashing = playing && isDashing(visual.dashUntil, nowMs);
      const alpha = visual.connected ? 1 : 0.4;

      ctx.save();
      ctx.globalAlpha = alpha;

      ctx.fillStyle = "rgba(0, 0, 0, 0.38)";
      ctx.beginPath();
      ctx.ellipse(x, y + R * 0.86, R * 0.86, R * 0.3, 0, 0, TAU);
      ctx.fill();

      const glowR = R * (dashing ? 3.1 : 2.45);
      const glow = ctx.createRadialGradient(x, y, R * 0.4, x, y, glowR);
      glow.addColorStop(0, withAlpha(visual.color, dashing ? 0.55 : 0.36));
      glow.addColorStop(0.55, withAlpha(visual.color, 0.14));
      glow.addColorStop(1, withAlpha(visual.color, 0));
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(x, y, glowR, 0, TAU);
      ctx.fill();

      if (dashing) {
        const dashRadius = R + 9 + 3 * Math.sin(t * 26);
        ctx.strokeStyle = withAlpha(visual.color, 0.8);
        ctx.lineWidth = 3.5;
        ctx.beginPath();
        ctx.arc(x, y, dashRadius, 0, TAU);
        ctx.stroke();
      }

      const body = ctx.createRadialGradient(x - R * 0.36, y - R * 0.42, R * 0.12, x, y, R * 1.08);
      body.addColorStop(0, shade(visual.color, 0.42));
      body.addColorStop(0.5, visual.color);
      body.addColorStop(1, shade(visual.color, -0.42));
      ctx.save();
      ctx.shadowColor = visual.color;
      ctx.shadowBlur = dashing ? 34 : 18;
      ctx.fillStyle = body;
      ctx.beginPath();
      ctx.arc(x, y, R, 0, TAU);
      ctx.fill();
      ctx.restore();

      ctx.strokeStyle = "rgba(255, 255, 255, 0.34)";
      ctx.lineWidth = 3;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.arc(x, y, R - 5, Math.PI * 1.08, Math.PI * 1.62);
      ctx.stroke();
      ctx.lineCap = "butt";

      ctx.strokeStyle = visual.connected ? "rgba(255, 255, 255, 0.55)" : "rgba(255, 255, 255, 0.25)";
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(x, y, R, 0, TAU);
      ctx.stroke();

      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      if (visual.emoji) {
        ctx.font = `${Math.round(R * 1.02)}px ${EMOJI_FONT}`;
        ctx.fillStyle = "#ffffff";
        ctx.fillText(visual.emoji, x, y + 2);
      } else {
        ctx.font = `800 ${Math.round(R * 0.78)}px ${DISPLAY_FONT}`;
        ctx.fillStyle = "#ffffff";
        ctx.fillText(initials(visual.name), x, y + 1);
      }

      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(visual.facing);
      ctx.fillStyle = "#ffffff";
      ctx.shadowColor = visual.color;
      ctx.shadowBlur = 12;
      ctx.beginPath();
      ctx.moveTo(R + 17, 0);
      ctx.lineTo(R + 4, -8.5);
      ctx.lineTo(R + 4, 8.5);
      ctx.closePath();
      ctx.fill();
      ctx.restore();

      ctx.fillStyle = "rgba(255, 255, 255, 0.9)";
      ctx.beginPath();
      ctx.arc(x + Math.cos(visual.facing) * (R - 2), y + Math.sin(visual.facing) * (R - 2), 3.2, 0, TAU);
      ctx.fill();

      if (isLocal) {
        const ringR = R + 8;
        ctx.strokeStyle = withAlpha(BRAND_COLOR, 0.3);
        ctx.lineWidth = 4.5;
        ctx.beginPath();
        ctx.arc(x, y, ringR, 0, TAU);
        ctx.stroke();
        const progress = dashReadyProgress(visual.dashUntil, nowMs);
        if (progress > 0) {
          ctx.strokeStyle = progress >= 1 ? "#5ab8ff" : BRAND_COLOR;
          ctx.lineWidth = 4.5;
          ctx.lineCap = "round";
          ctx.shadowColor = BRAND_COLOR;
          ctx.shadowBlur = progress >= 1 ? 12 : 4;
          ctx.beginPath();
          ctx.arc(x, y, ringR, -Math.PI / 2, -Math.PI / 2 + TAU * progress);
          ctx.stroke();
          ctx.shadowBlur = 0;
          ctx.lineCap = "butt";
        }
      }
      ctx.restore();

      this.drawNameTag(ctx, visual, x, y - R - 26, isLocal, alpha);
      this.drawScoreBadge(ctx, visual, x + R * 0.82, y - R * 0.82, nowMs, alpha);
    }
  }

  private drawNameTag(
    ctx: CanvasRenderingContext2D,
    visual: PlayerVisual,
    x: number,
    y: number,
    isLocal: boolean,
    alpha: number,
  ): void {
    const label = visual.name.length > 16 ? `${visual.name.slice(0, 15)}…` : visual.name;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.font = `700 15px ${BODY_FONT}`;
    const textWidth = ctx.measureText(label).width;
    const dotWidth = isLocal ? 12 : 0;
    const padX = 11;
    const width = textWidth + padX * 2 + dotWidth;
    const height = 26;
    const rx = x - width / 2;
    const ry = y - height / 2;
    this.roundRectPath(ctx, rx, ry, width, height, 13);
    ctx.fillStyle = "rgba(9, 11, 17, 0.82)";
    ctx.fill();
    ctx.strokeStyle = isLocal ? withAlpha(BRAND_COLOR, 0.85) : withAlpha(visual.color, 0.55);
    ctx.lineWidth = isLocal ? 2 : 1.5;
    ctx.stroke();
    if (isLocal) {
      ctx.fillStyle = BRAND_COLOR;
      ctx.beginPath();
      ctx.arc(rx + padX + 3, y, 3.5, 0, TAU);
      ctx.fill();
    }
    ctx.fillStyle = visual.connected ? "#ffffff" : "#b9b9c2";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(label, rx + padX + dotWidth, y + 1);
    ctx.restore();
  }

  private drawScoreBadge(
    ctx: CanvasRenderingContext2D,
    visual: PlayerVisual,
    x: number,
    y: number,
    nowMs: number,
    alpha: number,
  ): void {
    const bump = clamp01(1 - (nowMs - visual.scoreBumpAt) / 320);
    const digits = String(visual.score).length;
    const baseR = digits > 2 ? 18 : 15;
    const radius = baseR * (1 + 0.3 * bump);
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, TAU);
    ctx.fillStyle = "rgba(9, 11, 17, 0.92)";
    ctx.fill();
    ctx.strokeStyle = bump > 0 ? "#ffd76a" : withAlpha(visual.color, 0.9);
    ctx.lineWidth = 2.5;
    ctx.stroke();
    ctx.fillStyle = bump > 0 ? "#ffe08a" : "#ffffff";
    ctx.font = `800 ${Math.round(15 * (1 + 0.2 * bump))}px ${DISPLAY_FONT}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(String(visual.score), x, y + 1);
    ctx.restore();
  }

  private drawFloatTexts(ctx: CanvasRenderingContext2D): void {
    for (const text of this.floatTexts) {
      const k = clamp01(text.life / text.maxLife);
      ctx.save();
      ctx.globalAlpha = k;
      ctx.font = `900 26px ${DISPLAY_FONT}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.lineWidth = 5;
      ctx.strokeStyle = "rgba(6, 8, 12, 0.75)";
      ctx.strokeText(text.text, text.x, text.y);
      ctx.fillStyle = text.color;
      ctx.fillText(text.text, text.x, text.y);
      ctx.restore();
    }
  }

  private drawStatusOverlays(ctx: CanvasRenderingContext2D, t: number, nowMs: number): void {
    const W = WORLD_WIDTH;
    const H = WORLD_HEIGHT;
    const state = this.state;

    if (!state) {
      for (let i = 0; i < 3; i += 1) {
        const ringT = (t * 0.55 + i / 3) % 1;
        ctx.strokeStyle = withAlpha(BRAND_COLOR, (1 - ringT) * 0.5);
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(W / 2, H / 2, 40 + ringT * 150, 0, TAU);
        ctx.stroke();
      }
      ctx.fillStyle = withAlpha(BRAND_COLOR, 0.9);
      ctx.beginPath();
      ctx.arc(W / 2, H / 2, 10, 0, TAU);
      ctx.fill();
      return;
    }

    if (state.status === "countdown") {
      ctx.save();
      this.roundRectPath(ctx, 0, 0, W, H, ARENA_RADIUS);
      ctx.fillStyle = "rgba(5, 7, 11, 0.42)";
      ctx.fill();
      ctx.restore();

      const remaining = state.startsAt - nowMs;
      if (remaining > 0) {
        const seconds = Math.max(1, Math.ceil(remaining / 1000));
        const elapsed = seconds * 1000 - remaining;
        const p = clamp01(elapsed / 1000);
        const scale = 1 + 0.42 * (1 - easeOutCubic(clamp01(p / 0.32)));
        const alpha = p < 0.1 ? p / 0.1 : p > 0.82 ? clamp01((1 - p) / 0.18) : 1;
        const cx = W / 2;
        const cy = H / 2 - 6;

        ctx.save();
        ctx.globalAlpha = 0.9;
        ctx.strokeStyle = "rgba(255, 255, 255, 0.1)";
        ctx.lineWidth = 6;
        ctx.beginPath();
        ctx.arc(cx, cy, 168, 0, TAU);
        ctx.stroke();
        ctx.strokeStyle = BRAND_COLOR;
        ctx.lineWidth = 6;
        ctx.lineCap = "round";
        ctx.shadowColor = BRAND_COLOR;
        ctx.shadowBlur = 18;
        ctx.beginPath();
        ctx.arc(cx, cy, 168, -Math.PI / 2, -Math.PI / 2 + TAU * (1 - p));
        ctx.stroke();
        ctx.restore();

        this.drawBigText(ctx, String(Math.min(seconds, 9)), cx, cy, 210 * scale, alpha, BRAND_COLOR);
      } else {
        this.drawGo(ctx, t, 1, 1);
      }
      return;
    }

    if (state.status === "playing") {
      const sinceStart = nowMs - state.startsAt;
      if (sinceStart >= 0 && sinceStart < 900) {
        const p = clamp01(sinceStart / 900);
        this.drawGo(ctx, t, 1 - p, 1 + 0.35 * easeOutCubic(p));
      }

      const remaining = state.endsAt - nowMs;
      if (remaining > 0 && remaining <= 10000) {
        const seconds = Math.ceil(remaining / 1000);
        const beat = clamp01(1 - (seconds * 1000 - remaining) / 1000);
        const pulse = 1 + 0.08 * Math.sin(t * 9);
        ctx.save();
        ctx.globalAlpha = 0.55 + 0.45 * beat;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.font = `800 15px ${BODY_FONT}`;
        ctx.fillStyle = "rgba(255, 122, 122, 0.9)";
        ctx.fillText("F I N A L   S E C O N D S", W / 2, 104);
        ctx.font = `900 ${Math.round(64 * pulse)}px ${DISPLAY_FONT}`;
        ctx.lineWidth = 8;
        ctx.strokeStyle = "rgba(6, 8, 12, 0.7)";
        ctx.strokeText(String(seconds), W / 2, 154);
        ctx.fillStyle = "#ff7a7a";
        ctx.shadowColor = "rgba(255, 90, 90, 0.8)";
        ctx.shadowBlur = 24;
        ctx.fillText(String(seconds), W / 2, 154);
        ctx.restore();
      }
      return;
    }

    if (state.status === "ended") {
      ctx.save();
      this.roundRectPath(ctx, 0, 0, W, H, ARENA_RADIUS);
      ctx.fillStyle = "rgba(5, 7, 11, 0.58)";
      ctx.fill();
      ctx.restore();
    }
  }

  private drawBigText(
    ctx: CanvasRenderingContext2D,
    text: string,
    x: number,
    y: number,
    size: number,
    alpha: number,
    glow: string,
  ): void {
    ctx.save();
    ctx.globalAlpha = clamp01(alpha);
    ctx.font = `900 ${Math.round(size)}px ${DISPLAY_FONT}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineWidth = Math.max(6, size * 0.055);
    ctx.strokeStyle = "rgba(6, 8, 12, 0.72)";
    ctx.strokeText(text, x, y);
    const gradient = ctx.createLinearGradient(0, y - size * 0.45, 0, y + size * 0.45);
    gradient.addColorStop(0, "#ffffff");
    gradient.addColorStop(0.55, "#dff1ff");
    gradient.addColorStop(1, glow);
    ctx.fillStyle = gradient;
    ctx.shadowColor = glow;
    ctx.shadowBlur = size * 0.22;
    ctx.fillText(text, x, y);
    ctx.restore();
  }

  private drawGo(ctx: CanvasRenderingContext2D, t: number, alpha: number, scale: number): void {
    const cx = WORLD_WIDTH / 2;
    const cy = WORLD_HEIGHT / 2 - 6;
    this.drawBigText(ctx, "GO!", cx, cy, 190 * scale, alpha, "#5ab8ff");
    const ringT = (t * 1.6) % 1;
    ctx.save();
    ctx.globalAlpha = clamp01(alpha) * (1 - ringT) * 0.7;
    ctx.strokeStyle = "#5ab8ff";
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.arc(cx, cy, 150 + ringT * 160, 0, TAU);
    ctx.stroke();
    ctx.restore();
  }

  private drawTimerBar(ctx: CanvasRenderingContext2D, nowMs: number, t: number): void {
    const state = this.state;
    if (!state) return;
    const w = this.cssW;
    const h = this.cssH;
    let fraction = 0;
    let color = BRAND_COLOR;
    let low = false;
    if (state.status === "playing") {
      const remaining = clamp(state.endsAt - nowMs, 0, state.durationMs || 1);
      fraction = state.durationMs > 0 ? remaining / state.durationMs : 0;
      low = remaining <= 10000;
      color = low ? "#ff6a6a" : remaining <= 30000 ? "#ffc53d" : BRAND_COLOR;
    } else if (state.status === "countdown") {
      fraction = 1;
    }
    const barH = 4;
    ctx.save();
    ctx.fillStyle = "rgba(255, 255, 255, 0.07)";
    ctx.fillRect(0, h - barH, w, barH);
    if (fraction > 0) {
      const gradient = ctx.createLinearGradient(0, 0, w, 0);
      gradient.addColorStop(0, withAlpha(color, 0.65));
      gradient.addColorStop(1, color);
      ctx.fillStyle = gradient;
      if (low) {
        ctx.shadowColor = color;
        ctx.shadowBlur = 14 + 6 * Math.sin(t * 8);
      }
      ctx.fillRect(0, h - barH, w * fraction, barH);
      ctx.shadowBlur = 0;
      ctx.fillStyle = "rgba(255, 255, 255, 0.85)";
      ctx.fillRect(Math.max(0, w * fraction - 2), h - barH, 2, barH);
    }
    ctx.restore();
  }

  private drawConfetti(ctx: CanvasRenderingContext2D): void {
    if (!this.confetti.length) return;
    for (const piece of this.confetti) {
      const alpha = clamp01(piece.life / 0.8);
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.translate(piece.x, piece.y);
      ctx.rotate(piece.rot);
      ctx.fillStyle = piece.color;
      const flip = 0.55 + 0.45 * Math.abs(Math.sin(piece.rot * 1.3 + piece.swayPhase));
      ctx.fillRect(-piece.w / 2, -piece.h / 2, piece.w, piece.h * flip);
      ctx.restore();
    }
  }

  private rebuildBackground(): void {
    if (this.cssW <= 0 || this.cssH <= 0) return;
    const w = Math.max(2, Math.round(this.cssW * 0.5));
    const h = Math.max(2, Math.round(this.cssH * 0.5));
    const layer = document.createElement("canvas");
    layer.width = w;
    layer.height = h;
    const g = layer.getContext("2d");
    if (!g) {
      this.bgLayer = null;
      return;
    }
    g.fillStyle = "#080a0f";
    g.fillRect(0, 0, w, h);
    if (this.cover && this.coverReady) {
      const rect = coverRect(this.cover.naturalWidth || 16, this.cover.naturalHeight || 9, w, h);
      const pad = Math.max(8, w * 0.035);
      g.save();
      try {
        g.filter = `blur(${Math.max(5, Math.round(w * 0.016))}px) saturate(1.35) brightness(0.66)`;
      } catch {
        /* filter is optional */
      }
      g.drawImage(this.cover, rect.x - pad, rect.y - pad, rect.width + pad * 2, rect.height + pad * 2);
      g.restore();
    }
    this.bgLayer = layer;
  }

  private rebuildGradients(): void {
    const ctx = this.ctx;
    const w = this.cssW;
    const h = this.cssH;
    if (w <= 0 || h <= 0) return;

    const bg = ctx.createLinearGradient(0, 0, 0, h);
    bg.addColorStop(0, "rgba(8, 10, 15, 0.5)");
    bg.addColorStop(0.5, "rgba(8, 10, 15, 0.64)");
    bg.addColorStop(1, "rgba(6, 7, 11, 0.86)");
    this.bgGrad = bg;

    const vignette = ctx.createRadialGradient(
      w / 2,
      h / 2,
      Math.min(w, h) * 0.28,
      w / 2,
      h / 2,
      Math.max(w, h) * 0.78,
    );
    vignette.addColorStop(0, "rgba(0, 0, 0, 0)");
    vignette.addColorStop(0.65, "rgba(0, 0, 0, 0.22)");
    vignette.addColorStop(1, "rgba(0, 0, 0, 0.68)");
    this.vignetteGrad = vignette;

    const radius = Math.max(w, h) * 0.55;
    const glowA = ctx.createRadialGradient(w * 0.16, h * 0.12, 0, w * 0.16, h * 0.12, radius);
    glowA.addColorStop(0, withAlpha(BRAND_COLOR, 0.34));
    glowA.addColorStop(0.5, withAlpha(BRAND_COLOR, 0.1));
    glowA.addColorStop(1, withAlpha(BRAND_COLOR, 0));
    this.glowA = glowA;

    const glowB = ctx.createRadialGradient(w * 0.86, h * 0.88, 0, w * 0.86, h * 0.88, radius);
    glowB.addColorStop(0, withAlpha(this.accent, 0.32));
    glowB.addColorStop(0.5, withAlpha(this.accent, 0.1));
    glowB.addColorStop(1, withAlpha(this.accent, 0));
    this.glowB = glowB;
  }

  private spawnCollectBurst(
    x: number,
    y: number,
    core: string,
    bright: string,
    count: number,
    power: number,
  ): void {
    if (this.reducedMotion) {
      this.spawnRing(x, y, core, 10, 46 * power, 0.35);
      return;
    }
    for (let i = 0; i < count; i += 1) {
      const angle = (TAU * i) / count + Math.random() * 0.6;
      const speed = (90 + Math.random() * 190) * power;
      const life = 0.45 + Math.random() * 0.35;
      this.particles.push({
        x,
        y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        life,
        maxLife: life,
        size: 2.5 + Math.random() * 3.5 * power,
        sizeEnd: 0,
        color: Math.random() < 0.35 ? bright : core,
        gravity: 40,
        drag: 0.9,
        kind: "dot",
      });
    }
    this.spawnRing(x, y, core, 12, 58 * power, 0.42);
    this.spawnRing(x, y, bright, 6, 34 * power, 0.3);
    if (this.particles.length > MAX_PARTICLES) {
      this.particles.splice(0, this.particles.length - MAX_PARTICLES);
    }
  }

  private spawnDashBurst(x: number, y: number, color: string, angle: number): void {
    if (this.reducedMotion) return;
    for (let i = 0; i < 10; i += 1) {
      const a = angle + Math.PI + (Math.random() - 0.5) * 1.6;
      const speed = 80 + Math.random() * 160;
      const life = 0.3 + Math.random() * 0.2;
      this.particles.push({
        x,
        y,
        vx: Math.cos(a) * speed,
        vy: Math.sin(a) * speed,
        life,
        maxLife: life,
        size: 2 + Math.random() * 3,
        sizeEnd: 0,
        color,
        gravity: 0,
        drag: 0.88,
        kind: "dot",
      });
    }
    this.spawnRing(x, y, color, PLAYER_RADIUS * 0.9, PLAYER_RADIUS * 2.1, 0.32);
    if (this.particles.length > MAX_PARTICLES) {
      this.particles.splice(0, this.particles.length - MAX_PARTICLES);
    }
  }

  private spawnRing(x: number, y: number, color: string, startRadius: number, endRadius: number, life: number): void {
    this.particles.push({
      x,
      y,
      vx: 0,
      vy: 0,
      life,
      maxLife: life,
      size: startRadius,
      sizeEnd: endRadius,
      color,
      gravity: 0,
      drag: 0,
      kind: "ring",
    });
  }

  private spawnConfetti(count: number): void {
    const w = this.cssW;
    const h = this.cssH;
    if (w <= 0 || h <= 0) return;
    const colors = [BRAND_COLOR, "#4db4ff", "#ffc53d", "#ff7ab8", "#3ddc97", "#ffffff", this.accent];
    for (let i = 0; i < count; i += 1) {
      if (this.confetti.length >= MAX_CONFETTI) break;
      const life = 3.2 + Math.random() * 1.6;
      this.confetti.push({
        x: Math.random() * w,
        y: -20 - Math.random() * h * 0.35,
        vx: (Math.random() - 0.5) * 120,
        vy: 120 + Math.random() * 220,
        rot: Math.random() * TAU,
        vr: (Math.random() - 0.5) * 10,
        w: 6 + Math.random() * 6,
        h: 10 + Math.random() * 8,
        color: colors[i % colors.length],
        sway: 20 + Math.random() * 40,
        swayPhase: Math.random() * TAU,
        life,
        maxLife: life,
      });
    }
  }

  private roundRectPath(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    radius: number,
  ): void {
    const r = Math.min(radius, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  private starPath(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    points: number,
    outer: number,
    inner: number,
  ): void {
    ctx.beginPath();
    const total = points * 2;
    for (let i = 0; i < total; i += 1) {
      const radius = i % 2 === 0 ? outer : inner;
      const angle = (i * Math.PI) / points - Math.PI / 2;
      const px = cx + Math.cos(angle) * radius;
      const py = cy + Math.sin(angle) * radius;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
  }
}
