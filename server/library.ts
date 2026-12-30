import type { Game, LauncherInfo, Profile } from "../shared/types";
import { mergeLibrary, scanGamesDetailed, type DetectedGame, type ScanRoots } from "./gameScan";
import { fail, nowIso } from "./http";
import type { Store } from "./store";

export interface EnsureLibraryOptions {
  force?: boolean;
  maxAgeMs?: number;
}

export async function scanLibrary(
  store: Store,
  profile: Profile,
  scanRoots?: ScanRoots,
  env?: NodeJS.ProcessEnv,
): Promise<{ detected: DetectedGame[]; launchers: LauncherInfo[] }> {
  const lib = store.getLibrary(profile.id);
  const result = await scanGamesDetailed({
    env,
    roots: scanRoots,
    steamExtraLibraries: lib.steamExtraLibraries ?? [],
    epicExtraManifests: lib.epicExtraManifests ?? [],
  });
  lib.detected = result.detected;
  lib.launchers = result.launchers;
  lib.scannedAt = nowIso();
  store.scheduleSave();
  return { detected: result.detected, launchers: result.launchers };
}

export async function ensureLibrary(
  store: Store,
  profile: Profile,
  scanRoots?: ScanRoots,
  options: EnsureLibraryOptions = {},
  env?: NodeJS.ProcessEnv,
): Promise<Game[]> {
  const lib = store.getLibrary(profile.id);
  const maxAge = options.maxAgeMs ?? 30_000;
  const stale = !lib.scannedAt || Date.now() - Date.parse(lib.scannedAt) > maxAge;
  if (options.force || stale) {
    await scanLibrary(store, profile, scanRoots, env);
  }
  return mergeLibrary({
    catalogGames: store.db.seedGames,
    detected: lib.detected,
    manual: lib.manual,
    removed: lib.removed,
    demoLibrary: store.getSettings(profile.id).demoLibrary,
  });
}

export async function resolveGames(store: Store, profile: Profile, rawSlugs: unknown, scanRoots?: ScanRoots): Promise<Game[]> {
  if (!Array.isArray(rawSlugs) || rawSlugs.length === 0) {
    fail(400, "INVALID_INPUT", "gameSlugs must be a non-empty array");
  }
  const slugs: string[] = [];
  for (const item of rawSlugs) {
    if (typeof item !== "string" || !item.trim()) fail(400, "INVALID_INPUT", "gameSlugs must contain game slugs");
    const slug = item.trim();
    if (!slugs.includes(slug)) slugs.push(slug);
  }
  const library = await ensureLibrary(store, profile, scanRoots);
  const games: Game[] = [];
  for (const slug of slugs) {
    const game = library.find((g) => g.slug === slug) ?? store.db.seedGames.find((g) => g.slug === slug);
    if (!game) fail(404, "GAME_NOT_FOUND", `Unknown game: ${slug}`);
    games.push(game);
  }
  return games;
}

export async function resolveGame(store: Store, profile: Profile, slug: string, scanRoots?: ScanRoots): Promise<Game> {
  const [game] = await resolveGames(store, profile, [slug], scanRoots);
  return game;
}
