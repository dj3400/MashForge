import { spawnSync } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import type { LauncherInfo, LauncherLibraryInfo } from "../../shared/types";
import type { LauncherDetectedGame, LauncherScanOptions, LauncherScanResult } from "./types";

const DRIVE_LETTERS = "CDEFGHIJKLMNOPQRSTUVWXYZ".split("");

function normalizePath(raw: string): string {
  const trimmed = raw.trim().replace(/^"|"$/g, "");
  if (!trimmed) return "";
  return path.normalize(trimmed.replace(/\//g, "\\"));
}

function pathKey(value: string): string {
  return normalizePath(value).toLowerCase();
}

function unescapeVdf(value: string): string {
  return value.replace(/\\\\/g, "\\").replace(/\\"/g, '"');
}

async function exists(target: string): Promise<boolean> {
  try {
    await fsp.access(target);
    return true;
  } catch {
    return false;
  }
}

function existsSync(target: string): boolean {
  try {
    fs.accessSync(target);
    return true;
  } catch {
    return false;
  }
}

async function readTextSafe(file: string): Promise<string | null> {
  try {
    return await fsp.readFile(file, "utf8");
  } catch {
    return null;
  }
}

async function readDirSafe(dir: string) {
  try {
    return await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

function registrySteamPath(): string | null {
  if (process.platform !== "win32") return null;
  const queries: [string, string][] = [
    ["HKCU\\Software\\Valve\\Steam", "SteamPath"],
    ["HKLM\\SOFTWARE\\WOW6432Node\\Valve\\Steam", "InstallPath"],
    ["HKLM\\SOFTWARE\\Valve\\Steam", "InstallPath"],
  ];
  for (const [key, value] of queries) {
    const result = spawnSync("reg", ["query", key, "/v", value], { encoding: "utf8", timeout: 2500, windowsHide: true });
    if (result.status !== 0 || !result.stdout) continue;
    const match = new RegExp(`${value}\\s+REG_SZ\\s+([^\\r\\n]+)`, "i").exec(result.stdout);
    if (match?.[1]) {
      const candidate = normalizePath(match[1]);
      if (candidate) return candidate;
    }
  }
  return null;
}

export function detectSteamRoots(env: NodeJS.ProcessEnv = process.env): string[] {
  const roots: string[] = [];
  const add = (value: string | undefined | null) => {
    if (!value) return;
    const normalized = normalizePath(value);
    if (!normalized) return;
    if (!roots.some((item) => pathKey(item) === pathKey(normalized))) roots.push(normalized);
  };
  add(env.STEAM_PATH);
  add(env.STEAM_DIR);
  add(registrySteamPath());
  if (process.platform === "win32") {
    const programFiles = env.ProgramFiles || "C:\\Program Files";
    const programFilesX86 = env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
    add(path.join(programFilesX86, "Steam"));
    add(path.join(programFiles, "Steam"));
    for (const drive of DRIVE_LETTERS) {
      add(`${drive}:\\Program Files (x86)\\Steam`);
      add(`${drive}:\\Program Files\\Steam`);
      add(`${drive}:\\Steam`);
      add(`${drive}:\\SteamLibrary`);
      add(`${drive}:\\Games\\Steam`);
    }
  } else {
    const home = env.HOME || "";
    if (home) {
      add(path.join(home, ".steam", "steam"));
      add(path.join(home, ".local", "share", "Steam"));
    }
  }
  return roots;
}

export function parseLibraryFoldersVdf(text: string): string[] {
  const paths: string[] = [];
  const seen = new Set<string>();
  const add = (raw: string) => {
    const value = normalizePath(unescapeVdf(raw));
    if (!value) return;
    const key = pathKey(value);
    if (seen.has(key)) return;
    seen.add(key);
    paths.push(value);
  };
  const pathRegex = /"path"\s+"([^"]+)"/gi;
  let match: RegExpExecArray | null;
  while ((match = pathRegex.exec(text)) !== null) add(match[1]);
  const legacyRegex = /^\s*"\d+"\s+"([^"]+)"/gm;
  while ((match = legacyRegex.exec(text)) !== null) {
    const value = match[1];
    if (/[\\/]/.test(value) || /^[A-Za-z]:/.test(value)) add(value);
  }
  return paths;
}

export interface SteamAppManifest {
  appId: string;
  name: string;
  installDir: string;
  sizeBytes: number | null;
  lastUpdatedAt: string | null;
  stateFlags: number | null;
}

function parseNumber(value: string | undefined): number | null {
  if (!value) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function parseSteamAppManifest(text: string): SteamAppManifest | null {
  const values = new Map<string, string>();
  const regex = /"([^"]+)"\s+"([^"]*)"/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    const key = match[1].toLowerCase();
    if (!values.has(key)) values.set(key, unescapeVdf(match[2]));
  }
  const appId = values.get("appid") ?? "";
  const name = values.get("name") ?? "";
  const installDir = values.get("installdir") ?? "";
  if (!appId && !name) return null;
  const lastUpdatedSeconds = parseNumber(values.get("lastupdated"));
  return {
    appId,
    name,
    installDir,
    sizeBytes: parseNumber(values.get("sizeondisk")) ?? parseNumber(values.get("bytesondisk")),
    lastUpdatedAt: lastUpdatedSeconds ? new Date(lastUpdatedSeconds * 1000).toISOString() : null,
    stateFlags: parseNumber(values.get("stateflags")),
  };
}

export function parseAppManifestAcf(text: string): { appId: string; name: string; installDir: string } | null {
  const manifest = parseSteamAppManifest(text);
  if (!manifest) return null;
  return { appId: manifest.appId, name: manifest.name, installDir: manifest.installDir };
}

export async function scanSteam(options: LauncherScanOptions = {}): Promise<LauncherScanResult> {
  const env = options.env ?? process.env;
  const errors: string[] = [];
  const notes: string[] = ["Steam discovery is read-only: MashForge reads libraryfolders.vdf and appmanifest_*.acf files and never modifies Steam game files."];
  const roots = options.roots ?? detectSteamRoots(env);
  const existingRoots: string[] = [];
  for (const root of roots) {
    if (await exists(root)) existingRoots.push(root);
  }
  const root = existingRoots.find((candidate) => existsSync(path.join(candidate, "steamapps")) || existsSync(path.join(candidate, "steam.exe"))) ?? existingRoots[0] ?? null;

  const libraryMap = new Map<string, LauncherLibraryInfo>();
  const addLibrary = (raw: string, source: LauncherLibraryInfo["source"]) => {
    const normalized = normalizePath(raw);
    if (!normalized) return;
    const key = pathKey(normalized);
    const existing = libraryMap.get(key);
    if (existing) {
      if (existing.source !== "manual" && source === "manual") existing.source = "manual";
      return;
    }
    libraryMap.set(key, { path: normalized, exists: existsSync(normalized), source, appCount: 0 });
  };

  for (const candidate of existingRoots) addLibrary(candidate, "auto");
  for (const extra of options.extraLibraries ?? []) {
    const normalized = normalizePath(extra);
    if (!normalized) continue;
    if (!existsSync(normalized)) {
      errors.push(`Steam library folder not found: ${normalized}`);
    } else if (!existsSync(path.join(normalized, "steamapps")) && !existsSync(path.join(normalized, "libraryfolders.vdf"))) {
      errors.push(`Not a Steam library folder (missing steamapps): ${normalized}`);
    }
    addLibrary(normalized, "manual");
  }

  for (const candidate of [...libraryMap.values()]) {
    if (!candidate.exists) continue;
    const vdf = await readTextSafe(path.join(candidate.path, "steamapps", "libraryfolders.vdf"));
    if (!vdf) continue;
    for (const libPath of parseLibraryFoldersVdf(vdf)) {
      if (!existsSync(libPath)) {
        errors.push(`Steam library listed in libraryfolders.vdf is unavailable: ${libPath}`);
        addLibrary(libPath, "config");
      } else {
        addLibrary(libPath, "config");
      }
    }
  }

  const games: LauncherDetectedGame[] = [];
  const seenApps = new Set<string>();
  for (const library of libraryMap.values()) {
    if (!library.exists) continue;
    const steamApps = path.join(library.path, "steamapps");
    const entries = await readDirSafe(steamApps);
    let appCount = 0;
    for (const entry of entries) {
      if (!entry.isFile() || !/^appmanifest_\d+\.acf$/i.test(entry.name)) continue;
      const manifestPath = path.join(steamApps, entry.name);
      const text = await readTextSafe(manifestPath);
      if (!text) continue;
      const manifest = parseSteamAppManifest(text);
      if (!manifest) continue;
      const appId = manifest.appId || entry.name.replace(/\D+/g, "");
      if (!appId || seenApps.has(appId)) continue;
      seenApps.add(appId);
      appCount += 1;
      const installPath = manifest.installDir
        ? path.join(steamApps, "common", manifest.installDir)
        : path.join(steamApps, "common");
      const installed = existsSync(installPath);
      games.push({
        name: manifest.name || `Steam App ${appId}`,
        installPath,
        source: "steam",
        launcher: "steam",
        launcherGameId: appId,
        steamAppId: appId,
        installDir: manifest.installDir || null,
        libraryPath: library.path,
        manifestPath,
        sizeBytes: manifest.sizeBytes,
        lastUpdatedAt: manifest.lastUpdatedAt,
        installed,
        metadata: { stateFlags: manifest.stateFlags },
      });
    }
    library.appCount = appCount;
  }

  const libraries = [...libraryMap.values()].sort((a, b) => Number(b.exists) - Number(a.exists) || a.path.localeCompare(b.path));
  const installedGames = games.filter((game) => game.installed);
  const missingGames = games.filter((game) => !game.installed);
  if (missingGames.length > 0) {
    notes.push(`${missingGames.length} Steam manifest${missingGames.length === 1 ? "" : "s"} point to a missing install folder; they are shown as missing and are not counted as installed.`);
  }
  if (!root) {
    notes.push("Steam was not found automatically. Add a Steam library folder manually or set STEAM_PATH.");
  }
  const info: LauncherInfo = {
    id: "steam",
    name: "Steam",
    installed: Boolean(root),
    root,
    libraries,
    gameCount: installedGames.length,
    missingCount: missingGames.length,
    errors,
    notes,
  };
  return { info, games };
}
