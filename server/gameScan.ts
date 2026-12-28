import fsp from "node:fs/promises";
import path from "node:path";
import type { Game } from "../shared/types";
import { DEMO_PICKS } from "./fallbackSeed";
import { normalizeName, slugify } from "./http";
import { scanEpic } from "./launchers/epic";
import { scanSteam, parseAppManifestAcf, parseLibraryFoldersVdf, type SteamAppManifest } from "./launchers/steam";
import type { LauncherDetectedGame } from "./launchers/types";

export { parseLibraryFoldersVdf, parseAppManifestAcf };
export type AppManifest = SteamAppManifest;

export type GameSource = "steam" | "epic" | "gog" | "riot" | "xbox";

export interface DetectedGame {
  name: string;
  installPath: string;
  source: GameSource;
  steamAppId?: string | null;
  launcher?: string | null;
  launcherGameId?: string | null;
  installDir?: string | null;
  libraryPath?: string | null;
  manifestPath?: string | null;
  sizeBytes?: number | null;
  lastUpdatedAt?: string | null;
  installed?: boolean;
  executablePath?: string | null;
  metadata?: Record<string, unknown>;
}

export interface ScanRoots {
  steam?: string[];
  epic?: string[];
  gog?: string[];
  riot?: string[];
  xbox?: string[];
}

export interface ScanOptions {
  roots?: ScanRoots;
  env?: NodeJS.ProcessEnv;
  steamExtraLibraries?: string[];
  epicExtraManifests?: string[];
}

const DRIVE_LETTERS = "CDEFGHIJKLMNOPQRSTUVWXYZ".split("");

async function readDirSafe(dir: string) {
  try {
    return await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

async function readTextSafe(file: string): Promise<string | null> {
  try {
    return await fsp.readFile(file, "utf8");
  } catch {
    return null;
  }
}


function defaultGogRoots(): string[] {
  if (process.platform !== "win32") return [];
  const roots: string[] = [];
  for (const drive of DRIVE_LETTERS) {
    roots.push(`${drive}:\\GOG Games`);
    roots.push(`${drive}:\\Program Files (x86)\\GOG.com`);
    roots.push(`${drive}:\\Program Files\\GOG.com`);
    roots.push(`${drive}:\\GOG.com`);
  }
  return roots;
}

async function scanGog(roots: string[]): Promise<DetectedGame[]> {
  const detected: DetectedGame[] = [];
  const seen = new Set<string>();
  for (const root of roots) {
    const entries = await readDirSafe(root);
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const gameDir = path.join(root, entry.name);
      const files = await readDirSafe(gameDir);
      const infoFile = files.find((file) => file.isFile() && /^goggame-\d+\.info$/i.test(file.name));
      if (!infoFile) continue;
      let name = entry.name;
      const text = await readTextSafe(path.join(gameDir, infoFile.name));
      if (text) {
        try {
          const data = JSON.parse(text) as Record<string, unknown>;
          if (typeof data.name === "string" && data.name.trim()) name = data.name.trim();
        } catch {
          // keep folder name
        }
      }
      const key = gameDir.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      detected.push({ name, installPath: gameDir, source: "gog", steamAppId: null });
    }
  }
  return detected;
}

const RIOT_GAMES: Record<string, string> = {
  "league of legends": "League of Legends",
  valorant: "VALORANT",
  "legends of runeterra": "Legends of Runeterra",
  "teamfight tactics": "Teamfight Tactics",
  "2xko": "2XKO",
};

function defaultRiotRoots(): string[] {
  if (process.platform !== "win32") return [];
  return DRIVE_LETTERS.map((drive) => `${drive}:\\Riot Games`);
}

async function scanRiot(roots: string[]): Promise<DetectedGame[]> {
  const detected: DetectedGame[] = [];
  const seen = new Set<string>();
  for (const root of roots) {
    const entries = await readDirSafe(root);
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const name = RIOT_GAMES[entry.name.toLowerCase()];
      if (!name) continue;
      const installPath = path.join(root, entry.name);
      const key = installPath.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      detected.push({ name, installPath, source: "riot", steamAppId: null });
    }
  }
  return detected;
}

function defaultXboxRoots(): string[] {
  if (process.platform !== "win32") return [];
  return DRIVE_LETTERS.map((drive) => `${drive}:\\XboxGames`);
}

async function scanXbox(roots: string[]): Promise<DetectedGame[]> {
  const detected: DetectedGame[] = [];
  const seen = new Set<string>();
  for (const root of roots) {
    const entries = await readDirSafe(root);
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (/^(gamesave|wgs|temp|logs?)$/i.test(entry.name)) continue;
      const installPath = path.join(root, entry.name);
      const key = installPath.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      detected.push({ name: entry.name, installPath, source: "xbox", steamAppId: null });
    }
  }
  return detected;
}

export interface DetailedScanResult {
  detected: DetectedGame[];
  launchers: import("../shared/types").LauncherInfo[];
}

export async function scanGamesDetailed(options: ScanOptions = {}): Promise<DetailedScanResult> {
  const env = options.env ?? process.env;
  const roots = options.roots;
  const [steamResult, epicResult, gogResult, riotResult, xboxResult] = await Promise.allSettled([
    scanSteam({
      env,
      roots: roots?.steam,
      extraLibraries: options.steamExtraLibraries,
    }),
    scanEpic({
      env,
      roots: roots?.epic,
      extraManifests: options.epicExtraManifests,
    }),
    scanGog(roots?.gog ?? defaultGogRoots()),
    scanRiot(roots?.riot ?? defaultRiotRoots()),
    scanXbox(roots?.xbox ?? defaultXboxRoots()),
  ]);
  const detected: DetectedGame[] = [];
  const launchers: import("../shared/types").LauncherInfo[] = [];
  if (steamResult.status === "fulfilled") {
    detected.push(...(steamResult.value.games as DetectedGame[]));
    launchers.push(steamResult.value.info);
  }
  if (epicResult.status === "fulfilled") {
    detected.push(...(epicResult.value.games as DetectedGame[]));
    launchers.push(epicResult.value.info);
  }
  if (gogResult.status === "fulfilled") detected.push(...gogResult.value);
  if (riotResult.status === "fulfilled") detected.push(...riotResult.value);
  if (xboxResult.status === "fulfilled") detected.push(...xboxResult.value);
  return { detected, launchers };
}

export async function scanGames(options: ScanOptions = {}): Promise<DetectedGame[]> {
  return (await scanGamesDetailed(options)).detected;
}

export interface MergeLibraryInput {
  catalogGames: Game[];
  detected: DetectedGame[];
  manual: Game[];
  removed: string[];
  demoLibrary: boolean;
}

function gameKeys(game: { slug: string; name: string; shortName?: string }): string[] {
  const keys = [`slug:${game.slug}`];
  const name = normalizeName(game.name);
  if (name) keys.push(`name:${name}`);
  const short = normalizeName(game.shortName || "");
  if (short) keys.push(`short:${short}`);
  return keys;
}

function uniqueSlug(base: string, used: Set<string>): string {
  let slug = base || "game";
  let counter = 2;
  while (used.has(slug)) {
    slug = `${base}-${counter}`;
    counter += 1;
  }
  used.add(slug);
  return slug;
}

export function mergeLibrary(input: MergeLibraryInput): Game[] {
  const games: Game[] = input.catalogGames.map((game) => ({
    ...game,
    installed: false,
    installPath: null,
    source: "catalog",
    owned: false,
    launcher: null,
    launcherGameId: null,
    installStatus: "not-installed",
    libraryPath: null,
  }));
  const catalogSlugs = new Set(games.map((game) => game.slug));
  const usedSlugs = new Set(games.map((game) => game.slug));
  const index = new Map<string, Game>();
  const reindex = () => {
    index.clear();
    for (const game of games) {
      for (const key of gameKeys(game)) {
        if (!index.has(key)) index.set(key, game);
      }
      if (game.steamAppId) index.set(`steam:${game.steamAppId}`, game);
      if (game.launcherGameId) index.set(`launcher:${game.launcherGameId.toLowerCase()}`, game);
    }
  };
  reindex();

  const findMatch = (candidate: {
    slug?: string;
    name?: string;
    shortName?: string;
    steamAppId?: string | null;
    launcherGameId?: string | null;
  }): Game | undefined => {
    if (candidate.steamAppId) {
      const bySteam = index.get(`steam:${candidate.steamAppId}`);
      if (bySteam) return bySteam;
    }
    if (candidate.launcherGameId) {
      const byLauncher = index.get(`launcher:${candidate.launcherGameId.toLowerCase()}`);
      if (byLauncher) return byLauncher;
    }
    if (candidate.slug) {
      const bySlug = index.get(`slug:${candidate.slug}`);
      if (bySlug) return bySlug;
    }
    if (candidate.name) {
      const byName = index.get(`name:${normalizeName(candidate.name)}`);
      if (byName) return byName;
    }
    if (candidate.shortName) {
      const byShort = index.get(`short:${normalizeName(candidate.shortName)}`);
      if (byShort) return byShort;
    }
    return undefined;
  };

  const applyDetected = (game: Game, item: DetectedGame, installed: boolean) => {
    game.installed = installed;
    game.installStatus = installed ? "installed" : "missing";
    game.installPath = item.installPath;
    game.source = item.source;
    game.owned = true;
    game.launcher = item.launcher ?? item.source;
    game.launcherGameId = item.launcherGameId ?? item.steamAppId ?? game.launcherGameId ?? null;
    if (item.steamAppId && !game.steamAppId) game.steamAppId = item.steamAppId;
    if (item.sizeBytes !== undefined) game.installSizeBytes = item.sizeBytes;
    if (item.lastUpdatedAt !== undefined) game.lastUpdatedAt = item.lastUpdatedAt;
    if (item.libraryPath !== undefined) game.libraryPath = item.libraryPath;
    if (item.executablePath && !game.executablePath) game.executablePath = item.executablePath;
  };

  const realInstalled = new Set<string>();
  for (const item of input.detected) {
    const installed = item.installed !== false;
    const match = findMatch({
      name: item.name,
      steamAppId: item.steamAppId ?? null,
      launcherGameId: item.launcherGameId ?? null,
    });
    if (match) {
      if (realInstalled.has(match.slug)) continue;
      if (installed) {
        realInstalled.add(match.slug);
        applyDetected(match, item, true);
      } else if (!match.installed) {
        applyDetected(match, item, false);
      }
    } else {
      const slug = uniqueSlug(slugify(item.name), usedSlugs);
      const game: Game = {
        slug,
        name: item.name,
        shortName: item.name,
        steamAppId: item.steamAppId ?? null,
        cover: `/media/games/${slug}.jpg`,
        storeUrl: null,
        installed,
        installPath: item.installPath,
        source: item.source,
        owned: true,
        launcher: item.launcher ?? item.source,
        launcherGameId: item.launcherGameId ?? item.steamAppId ?? null,
        installSizeBytes: item.sizeBytes ?? null,
        lastUpdatedAt: item.lastUpdatedAt ?? null,
        installStatus: installed ? "installed" : "missing",
        libraryPath: item.libraryPath ?? null,
        executablePath: item.executablePath ?? null,
      };
      games.push(game);
      if (installed) realInstalled.add(slug);
      reindex();
    }
  }

  for (const manual of input.manual) {
    const match = findMatch(manual);
    if (match) {
      match.installed = true;
      match.installStatus = "installed";
      match.installPath = manual.installPath || "Manual library";
      if (manual.executablePath !== undefined) match.executablePath = manual.executablePath;
      if (manual.modsDir !== undefined) match.modsDir = manual.modsDir;
      if (manual.steamAppId !== undefined) match.steamAppId = manual.steamAppId;
      if (manual.launcher !== undefined) match.launcher = manual.launcher;
      if (manual.launcherGameId !== undefined) match.launcherGameId = manual.launcherGameId;
      if (manual.installSizeBytes !== undefined) match.installSizeBytes = manual.installSizeBytes;
      if (manual.lastUpdatedAt !== undefined) match.lastUpdatedAt = manual.lastUpdatedAt;
      if (manual.libraryPath !== undefined) match.libraryPath = manual.libraryPath;
      match.source = "manual";
      match.owned = true;
    } else {
      const slug = uniqueSlug(manual.slug || slugify(manual.name), usedSlugs);
      games.push({
        ...manual,
        slug,
        cover: manual.cover || `/media/games/${slug}.jpg`,
        installed: true,
        installStatus: "installed",
        installPath: manual.installPath || "Manual library",
        source: "manual",
        owned: true,
        launcher: manual.launcher ?? "manual",
      });
      reindex();
    }
  }

  if (input.demoLibrary) {
    const picks: string[] = [];
    const picked = new Set<string>();
    for (const pick of DEMO_PICKS) {
      if (picks.length >= 8) break;
      const normalized = normalizeName(pick);
      const match = games.find(
        (game) =>
          !picked.has(game.slug) &&
          (game.slug === pick ||
            normalizeName(game.name) === normalized ||
            normalizeName(game.shortName || "") === normalized),
      );
      if (match) {
        picks.push(match.slug);
        picked.add(match.slug);
      }
    }
    if (picks.length < 8) {
      for (const game of games) {
        if (picks.length >= 8) break;
        if (picked.has(game.slug)) continue;
        picks.push(game.slug);
        picked.add(game.slug);
      }
    }
    for (const slug of picks) {
      const game = games.find((g) => g.slug === slug);
      if (!game) continue;
      if (!game.installed) {
        game.installed = true;
        game.installStatus = "installed";
        game.installPath = "Demo library";
        game.source = "demo";
        game.owned = true;
        game.launcher = game.launcher ?? "demo";
      }
    }
  }

  const removed = new Set(input.removed);
  if (removed.size > 0) {
    for (let i = games.length - 1; i >= 0; i -= 1) {
      const game = games[i];
      if (!removed.has(game.slug)) continue;
      if (!catalogSlugs.has(game.slug)) {
        games.splice(i, 1);
        continue;
      }
      game.installed = false;
      game.installStatus = "not-installed";
      game.installPath = null;
      game.source = "catalog";
      game.owned = false;
      game.launcher = null;
      game.launcherGameId = null;
      game.libraryPath = null;
    }
  }

  return games;
}

export function countInstalledBySource(games: Game[]): { detected: number; demo: number; installed: number } {
  let detected = 0;
  let demo = 0;
  let installed = 0;
  for (const game of games) {
    if (!game.installed) continue;
    installed += 1;
    if (game.source === "demo") demo += 1;
    else if (game.source === "steam" || game.source === "epic" || game.source === "gog" || game.source === "riot" || game.source === "xbox") {
      detected += 1;
    }
  }
  return { detected, demo, installed };
}
