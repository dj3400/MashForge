import type { ArenaLeaderboardEntry, ArenaOrb } from "../../shared/types";

export const WORLD_WIDTH = 1600;
export const WORLD_HEIGHT = 900;
export const PLAYER_RADIUS = 28;
export const ORB_RADIUS = 15;
export const GOLD_ORB_RADIUS = 19;
export const MOVE_SPEED = 260;
export const DASH_MULTIPLIER = 2.2;
export const DASH_DURATION_MS = 180;
export const DASH_COOLDOWN_MS = 1600;
export const INTERP_MS = 80;
export const BRAND_COLOR = "#008cfd";

export interface Viewport {
  width: number;
  height: number;
}

export interface WorldSize {
  width: number;
  height: number;
}

export interface WorldTransform {
  scale: number;
  offsetX: number;
  offsetY: number;
}

export interface ScreenPoint {
  x: number;
  y: number;
  scale: number;
}

export interface OrbPalette {
  core: string;
  bright: string;
  glow: string;
}

export interface InputVector {
  x: number;
  y: number;
  active: boolean;
}

const DEFAULT_WORLD: WorldSize = { width: WORLD_WIDTH, height: WORLD_HEIGHT };
const TAU = Math.PI * 2;

export function clamp(value: number, min: number, max: number): number {
  if (Number.isNaN(value)) return min;
  return Math.min(max, Math.max(min, value));
}

export function clamp01(value: number): number {
  return clamp(value, 0, 1);
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function easeOutCubic(t: number): number {
  const c = clamp01(t);
  return 1 - Math.pow(1 - c, 3);
}

export function easeOutQuad(t: number): number {
  const c = clamp01(t);
  return 1 - (1 - c) * (1 - c);
}

export function hashString(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/**
 * Letterbox transform that fits the 1600x900 world inside a viewport while
 * preserving aspect ratio. The world is centered on both axes.
 */
export function worldTransform(viewport: Viewport, world: WorldSize = DEFAULT_WORLD): WorldTransform {
  const width = Math.max(0, Number.isFinite(viewport.width) ? viewport.width : 0);
  const height = Math.max(0, Number.isFinite(viewport.height) ? viewport.height : 0);
  const worldW = world.width > 0 ? world.width : WORLD_WIDTH;
  const worldH = world.height > 0 ? world.height : WORLD_HEIGHT;
  const scale = Math.min(width / worldW, height / worldH);
  if (!Number.isFinite(scale) || scale <= 0) {
    return { scale: 0, offsetX: 0, offsetY: 0 };
  }
  return {
    scale,
    offsetX: (width - worldW * scale) / 2,
    offsetY: (height - worldH * scale) / 2,
  };
}

export function worldToScreen(
  x: number,
  y: number,
  viewport: Viewport,
  world: WorldSize = DEFAULT_WORLD,
): ScreenPoint {
  const transform = worldTransform(viewport, world);
  return {
    x: transform.offsetX + x * transform.scale,
    y: transform.offsetY + y * transform.scale,
    scale: transform.scale,
  };
}

export function screenToWorld(
  x: number,
  y: number,
  viewport: Viewport,
  world: WorldSize = DEFAULT_WORLD,
): { x: number; y: number } {
  const transform = worldTransform(viewport, world);
  if (transform.scale <= 0) return { x: 0, y: 0 };
  return {
    x: (x - transform.offsetX) / transform.scale,
    y: (y - transform.offsetY) / transform.scale,
  };
}

/**
 * Cover-fit rectangle: scales a source image so it fills the destination and
 * centers the overflow (used for the blurred arena backdrop).
 */
export function coverRect(
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
): { x: number; y: number; width: number; height: number } {
  if (!(srcW > 0) || !(srcH > 0) || !(dstW > 0) || !(dstH > 0)) {
    return { x: 0, y: 0, width: Math.max(0, dstW || 0), height: Math.max(0, dstH || 0) };
  }
  const scale = Math.max(dstW / srcW, dstH / srcH);
  const width = srcW * scale;
  const height = srcH * scale;
  return {
    x: (dstW - width) / 2,
    y: (dstH - height) / 2,
    width,
    height,
  };
}

export const ORB_PALETTES: Record<ArenaOrb["kind"], OrbPalette> = {
  blue: { core: "#38bdf8", bright: "#b6ecff", glow: "rgba(56, 189, 248, 0.55)" },
  gold: { core: "#ffc53d", bright: "#fff1bd", glow: "rgba(255, 197, 61, 0.6)" },
};

export function orbPalette(kind: ArenaOrb["kind"]): OrbPalette {
  return ORB_PALETTES[kind] ?? ORB_PALETTES.blue;
}

export function orbColor(kind: ArenaOrb["kind"]): string {
  return orbPalette(kind).core;
}

export function orbRadius(kind: ArenaOrb["kind"]): number {
  return kind === "gold" ? GOLD_ORB_RADIUS : ORB_RADIUS;
}

/**
 * Formats a millisecond duration as m:ss, rounding up so a countdown reads
 * "3:00" at the start and "0:00" only once the time is fully spent.
 */
export function formatTime(ms: number): string {
  if (!Number.isFinite(ms)) return "0:00";
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

/**
 * Returns a new array sorted by score (desc), then name (asc), then id (asc)
 * so ties are deterministic across clients.
 */
export function rankPlayers<T extends ArenaLeaderboardEntry>(players: readonly T[]): T[] {
  return [...players].sort((a, b) => {
    const scoreDiff = (b.score ?? 0) - (a.score ?? 0);
    if (scoreDiff !== 0) return scoreDiff;
    const nameDiff = (a.name ?? "").localeCompare(b.name ?? "", "en", { sensitivity: "base" });
    if (nameDiff !== 0) return nameDiff;
    return (a.id ?? "").localeCompare(b.id ?? "");
  });
}

export function initials(name: string): string {
  const parts = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export function normalizeHex(color: string | null | undefined, fallback: string = BRAND_COLOR): string {
  if (typeof color !== "string") return fallback;
  const value = color.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(value)) return value.toLowerCase();
  if (/^#[0-9a-fA-F]{3}$/.test(value)) {
    return `#${value[1]}${value[1]}${value[2]}${value[2]}${value[3]}${value[3]}`.toLowerCase();
  }
  return fallback;
}

export function hexToRgb(color: string, fallback: string = BRAND_COLOR): { r: number; g: number; b: number } {
  const hex = normalizeHex(color, fallback);
  return {
    r: parseInt(hex.slice(1, 3), 16),
    g: parseInt(hex.slice(3, 5), 16),
    b: parseInt(hex.slice(5, 7), 16),
  };
}

export function withAlpha(color: string, alpha: number, fallback: string = BRAND_COLOR): string {
  const { r, g, b } = hexToRgb(color, fallback);
  return `rgba(${r}, ${g}, ${b}, ${clamp01(alpha)})`;
}

/**
 * Mixes a hex color toward white (amount > 0) or black (amount < 0).
 * Returns an rgb() string usable anywhere CSS or canvas accepts a color.
 */
export function shade(color: string, amount: number, fallback: string = BRAND_COLOR): string {
  const { r, g, b } = hexToRgb(color, fallback);
  const t = clamp(amount, -1, 1);
  const target = t >= 0 ? 255 : 0;
  const k = Math.abs(t);
  const mix = (channel: number) => Math.round(channel + (target - channel) * k);
  return `rgb(${mix(r)}, ${mix(g)}, ${mix(b)})`;
}

export function avatarGradient(color: string): string {
  const hex = normalizeHex(color);
  return `linear-gradient(145deg, ${hex}, ${shade(hex, -0.38)})`;
}

/**
 * Server facing values are radians (atan2). If a value is clearly outside the
 * radian range we treat it as degrees so the pointer still points sensibly.
 */
export function toRadians(facing: number): number {
  if (!Number.isFinite(facing)) return 0;
  return Math.abs(facing) > Math.PI + 0.01 ? (facing * Math.PI) / 180 : facing;
}

export function shortestAngleDelta(from: number, to: number): number {
  let delta = (to - from) % TAU;
  if (delta > Math.PI) delta -= TAU;
  if (delta < -Math.PI) delta += TAU;
  return delta;
}

export function lerpAngle(from: number, to: number, t: number): number {
  return from + shortestAngleDelta(from, to) * t;
}

export function isDashing(dashUntil: number, now: number): boolean {
  return Number.isFinite(dashUntil) && dashUntil > now;
}

/**
 * How much of the dash cooldown has recovered (0 = just dashed, 1 = ready).
 * The server exposes dashUntil (end of the 180ms burst); the 1.6s cooldown is
 * measured from the start of the dash.
 */
export function dashReadyProgress(dashUntil: number, now: number): number {
  if (!Number.isFinite(dashUntil) || dashUntil <= 0) return 1;
  const recoveryMs = DASH_COOLDOWN_MS - DASH_DURATION_MS;
  const cooldownEnds = dashUntil + recoveryMs;
  if (now >= cooldownEnds) return 1;
  if (now <= dashUntil) return 0;
  return clamp01((now - dashUntil) / recoveryMs);
}

export function inputVector(input: { up: boolean; down: boolean; left: boolean; right: boolean }): InputVector {
  const x = (input.right ? 1 : 0) - (input.left ? 1 : 0);
  const y = (input.down ? 1 : 0) - (input.up ? 1 : 0);
  if (x === 0 && y === 0) return { x: 0, y: 0, active: false };
  const length = Math.hypot(x, y);
  return { x: x / length, y: y / length, active: true };
}
