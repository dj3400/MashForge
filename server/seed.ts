import fsp from "node:fs/promises";
import path from "node:path";
import type { Creator, Game, Mashup, MultiplayerInfo, Recipe, RecipeFile, RecipeStep } from "../shared/types";
import { FALLBACK_GAMES, FALLBACK_MASHUPS } from "./fallbackSeed";
import { clamp, isHexColor, normalizeName, nowIso, slugify } from "./http";

export interface SeedResult {
  catalog: Mashup[];
  games: Game[];
  source: "files" | "fallback";
}

type Raw = Record<string, unknown>;

function isRecord(value: unknown): value is Raw {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function str(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function num(value: unknown, fallback = 0): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return fallback;
}

function bool(value: unknown, fallback = false): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function arr(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function extractArray(parsed: unknown, keys: string[]): unknown[] | null {
  if (Array.isArray(parsed)) return parsed;
  if (isRecord(parsed)) {
    for (const key of keys) {
      if (Array.isArray(parsed[key])) return parsed[key] as unknown[];
    }
  }
  return null;
}

async function readJson(file: string): Promise<unknown | null> {
  try {
    const text = await fsp.readFile(file, "utf8");
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

export function normalizeGame(raw: unknown, index = 0): Game {
  if (typeof raw === "string") {
    const slug = slugify(raw) || `game-${index + 1}`;
    return {
      slug,
      name: raw,
      shortName: raw,
      steamAppId: null,
      cover: `/media/games/${slug}.jpg`,
      storeUrl: null,
      installed: false,
      installPath: null,
      source: "catalog",
      owned: false,
    };
  }
  const obj: Raw = isRecord(raw) ? raw : {};
  const name = str(obj.name) || str(obj.title) || `Game ${index + 1}`;
  const slug = slugify(str(obj.slug) || name) || `game-${index + 1}`;
  const steamRaw = obj.steamAppId ?? obj.steam_appid ?? obj.appId ?? obj.appid;
  const steamAppId =
    typeof steamRaw === "number" && Number.isFinite(steamRaw)
      ? String(Math.round(steamRaw))
      : typeof steamRaw === "string" && steamRaw.trim()
        ? steamRaw.trim()
        : null;
  return {
    slug,
    name,
    shortName: str(obj.shortName) || str(obj.short) || name,
    steamAppId,
    cover: str(obj.cover) || `/media/games/${slug}.jpg`,
    storeUrl: str(obj.storeUrl) || str(obj.store_url) || null,
    installed: false,
    installPath: null,
    source: "catalog",
    owned: false,
  };
}

function normalizeCreator(raw: unknown, fallbackName = "MashForge Labs"): Creator {
  const obj: Raw = isRecord(raw) ? raw : {};
  const name = str(obj.name) || fallbackName;
  const handle = str(obj.handle) || slugify(name).replace(/-/g, "");
  return {
    id: str(obj.id) || `creator-${slugify(name)}`,
    name,
    handle,
    avatarColor: isHexColor(obj.avatarColor) ? obj.avatarColor : "#008cfd",
    avatarEmoji: str(obj.avatarEmoji) || "🎮",
  };
}

function normalizeMultiplayer(raw: unknown): MultiplayerInfo | null {
  if (!isRecord(raw)) return null;
  return {
    maxPlayers: clamp(Math.round(num(raw.maxPlayers, 8)), 2, 256),
    connects: bool(raw.connects, true),
    publicRooms: bool(raw.publicRooms, true),
  };
}

function defaultSteps(games: Game[]): RecipeStep[] {
  const names = games.map((g) => g.shortName || g.name).join(" + ") || "your games";
  return [
    {
      id: "check",
      label: "Checking game files",
      detail: `Verifying ${names} are installed`,
      durationMs: 4000,
    },
    {
      id: "download",
      label: "Grabbing files",
      detail: "Fetching the mashup package",
      durationMs: 14000,
    },
    {
      id: "apply",
      label: "Applying recipe",
      detail: "Backing up originals and applying reversible overrides",
      durationMs: 20000,
    },
    {
      id: "verify",
      label: "Setting things up",
      detail: "Wiring controls, audio, and MashForge Net session",
      durationMs: 9000,
    },
    {
      id: "launch",
      label: "Ready to play",
      detail: "Mashup installed — launch from your Library",
      durationMs: 3000,
    },
  ];
}

function normalizeRecipe(raw: unknown, games: Game[]): Recipe {
  const obj: Raw = isRecord(raw) ? raw : {};
  const steps: RecipeStep[] = arr(obj.steps)
    .filter(isRecord)
    .map((step, index) => ({
      id: str(step.id) || `step-${index + 1}`,
      label: str(step.label) || `Step ${index + 1}`,
      detail: str(step.detail) || "",
      durationMs: Math.max(100, Math.round(num(step.durationMs, 5000))),
    }));
  const files: RecipeFile[] = arr(obj.files)
    .filter(isRecord)
    .map((file, index) => ({
      path: str(file.path) || `files/file-${index + 1}.bin`,
      sizeBytes: Math.max(0, Math.round(num(file.sizeBytes, 0))),
    }));
  const filesTotal = files.reduce((sum, file) => sum + file.sizeBytes, 0);
  const needs = arr(obj.needs)
    .map((need) => {
      if (typeof need === "string") return { slug: need, version: null };
      if (!isRecord(need)) return null;
      const slug = str(need.slug);
      if (!slug) return null;
      return { slug, version: str(need.version) || null };
    })
    .filter((need): need is { slug: string; version: string | null } => Boolean(need));
  return {
    steps: steps.length > 0 ? steps : defaultSteps(games),
    files,
    sizeBytes: Math.max(0, Math.round(num(obj.sizeBytes, filesTotal))),
    firstLaunch: str(obj.firstLaunch) || null,
    needs: needs.length > 0 ? needs : games.map((g) => ({ slug: g.slug, version: null })),
    mode: str(obj.mode) || (games.length > 1 ? "mash" : "mod"),
  };
}

export function normalizeMashup(raw: unknown, gamesBySlug: Map<string, Game>, index = 0): Mashup | null {
  if (!isRecord(raw)) return null;
  const title = str(raw.title) || str(raw.name) || `Mashup ${index + 1}`;
  const slug = slugify(str(raw.slug) || title) || `mashup-${index + 1}`;
  const tagline = str(raw.tagline) || str(raw.subtitle) || "";
  const description = str(raw.description) || tagline;
  const games: Game[] = arr(raw.games)
    .map((entry, gameIndex) => {
      if (typeof entry === "string") {
        const known = gamesBySlug.get(entry);
        return known ? { ...known } : normalizeGame({ slug: entry, name: entry }, gameIndex);
      }
      const normalized = normalizeGame(entry, gameIndex);
      const known = gamesBySlug.get(normalized.slug);
      return known ? { ...known, ...normalized, cover: normalized.cover || known.cover } : normalized;
    })
    .filter((game, gameIndex, list) => list.findIndex((g) => g.slug === game.slug) === gameIndex);
  const publishedAt = str(raw.publishedAt) || nowIso();
  const gallery = arr(raw.gallery).filter((item): item is string => typeof item === "string");
  const genres = arr(raw.genres)
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.toLowerCase());
  const previewRaw = raw.previewVideo;
  const previewVideo =
    previewRaw === null ? null : str(previewRaw) || `/media/previews/${slug}.mp4`;
  return {
    id: str(raw.id) || `mashup-${slug}`,
    slug,
    title,
    tagline,
    description,
    creator: normalizeCreator(raw.creator),
    games,
    cover: str(raw.cover) || `/media/covers/${slug}.jpg`,
    previewVideo,
    gallery,
    version: str(raw.version) || "1.0.0",
    stars: clamp(num(raw.stars, 4.5), 0, 5),
    installs: Math.max(0, Math.round(num(raw.installs, 0))),
    publishedAt,
    updatedAt: str(raw.updatedAt) || publishedAt,
    multiplayer: normalizeMultiplayer(raw.multiplayer),
    genres,
    featured: bool(raw.featured, false),
    launchPick: bool(raw.launchPick, false),
    recipe: normalizeRecipe(raw.recipe, games),
    source: "catalog",
    status: "live",
    remixOf: str(raw.remixOf) || null,
    userCreated: false,
  };
}

export function normalizeGameList(rawList: unknown[]): Game[] {
  const games: Game[] = [];
  const seen = new Set<string>();
  rawList.forEach((raw, index) => {
    const game = normalizeGame(raw, index);
    if (seen.has(game.slug)) return;
    seen.add(game.slug);
    games.push(game);
  });
  return games;
}

export function normalizeCatalog(rawList: unknown[], games: Game[]): Mashup[] {
  const bySlug = new Map(games.map((game) => [game.slug, game]));
  const mashups: Mashup[] = [];
  const seen = new Set<string>();
  rawList.forEach((raw, index) => {
    const mashup = normalizeMashup(raw, bySlug, index);
    if (!mashup || seen.has(mashup.slug)) return;
    seen.add(mashup.slug);
    mashups.push(mashup);
  });
  return mashups;
}

export async function loadSeed(seedDir: string): Promise<SeedResult> {
  const catalogRaw = await readJson(path.join(seedDir, "catalog.json"));
  const gamesRaw = await readJson(path.join(seedDir, "games.json"));
  const catalogList = catalogRaw === null ? null : extractArray(catalogRaw, ["mashups", "catalog", "items"]);
  const gamesList = gamesRaw === null ? null : extractArray(gamesRaw, ["games", "items"]);

  if (catalogList && catalogList.length > 0) {
    let games = gamesList && gamesList.length > 0 ? normalizeGameList(gamesList) : [];
    if (games.length === 0) {
      const derived = new Map<string, Game>();
      for (const raw of catalogList) {
        if (!isRecord(raw)) continue;
        for (const entry of arr(raw.games)) {
          const game = normalizeGame(entry, derived.size);
          if (!derived.has(game.slug)) derived.set(game.slug, game);
        }
      }
      games = [...derived.values()];
    }
    if (games.length === 0) games = FALLBACK_GAMES.map((game) => ({ ...game }));
    const catalog = normalizeCatalog(catalogList, games);
    if (catalog.length > 0) {
      return { catalog, games, source: "files" };
    }
  }

  if (gamesList && gamesList.length > 0) {
    const games = normalizeGameList(gamesList);
    if (games.length > 0) {
      return {
        catalog: FALLBACK_MASHUPS.map((mashup) => ({ ...mashup })),
        games,
        source: "files",
      };
    }
  }

  return {
    catalog: FALLBACK_MASHUPS.map((mashup) => ({ ...mashup })),
    games: FALLBACK_GAMES.map((game) => ({ ...game })),
    source: "fallback",
  };
}

export function gameMatches(a: { slug: string; name: string; shortName?: string }, b: { slug: string; name: string; shortName?: string }): boolean {
  if (a.slug === b.slug) return true;
  const an = normalizeName(a.name);
  const bn = normalizeName(b.name);
  if (an && an === bn) return true;
  const as = normalizeName(a.shortName || "");
  const bs = normalizeName(b.shortName || "");
  return Boolean(as && bs && as === bs);
}
