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

function existsSync(target: string): boolean {
  try {
    fs.accessSync(target);
    return true;
  } catch {
    return false;
  }
}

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

function registryEpicLauncher(): string | null {
  if (process.platform !== "win32") return null;
  const queries: [string, string][] = [
    ["HKCU\\Software\\Epic Games\\EpicGamesLauncher", "AppDataPath"],
    ["HKLM\\SOFTWARE\\WOW6432Node\\Epic Games\\EpicGamesLauncher", "AppDataPath"],
  ];
  for (const [key, value] of queries) {
    const result = spawnSync("reg", ["query", key, "/v", value], { encoding: "utf8", timeout: 2500, windowsHide: true });
    if (result.status !== 0 || !result.stdout) continue;
    const match = new RegExp(`${value}\\s+REG_SZ\\s+([^\\r\\n]+)`, "i").exec(result.stdout);
    if (match?.[1]) return normalizePath(match[1]);
  }
  return null;
}

export function detectEpicManifestDirs(env: NodeJS.ProcessEnv = process.env): string[] {
  const dirs: string[] = [];
  const add = (value: string | undefined | null) => {
    if (!value) return;
    const normalized = normalizePath(value);
    if (!normalized) return;
    if (!dirs.some((item) => pathKey(item) === pathKey(normalized))) dirs.push(normalized);
  };
  if (env.EPIC_MANIFESTS) {
    for (const part of env.EPIC_MANIFESTS.split(path.delimiter)) add(part);
  }
  const programData = env.PROGRAMDATA || (process.platform === "win32" ? "C:\\ProgramData" : "");
  if (programData) add(path.join(programData, "Epic", "EpicGamesLauncher", "Data", "Manifests"));
  if (process.platform === "win32") {
    for (const drive of DRIVE_LETTERS) {
      add(`${drive}:\\ProgramData\\Epic\\EpicGamesLauncher\\Data\\Manifests`);
    }
  }
  return dirs;
}

export function detectEpicLauncherExecutable(env: NodeJS.ProcessEnv = process.env): string | null {
  const candidates: string[] = [];
  if (env.EPIC_LAUNCHER_PATH) candidates.push(env.EPIC_LAUNCHER_PATH);
  const appData = registryEpicLauncher();
  if (appData) {
    candidates.push(path.join(appData, "Portal", "Binaries", "Win32", "EpicGamesLauncher.exe"));
    candidates.push(path.join(appData, "EpicGamesLauncher.exe"));
  }
  if (process.platform === "win32") {
    const programFiles = env.ProgramFiles || "C:\\Program Files";
    const programFilesX86 = env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
    const localAppData = env.LOCALAPPDATA;
    if (localAppData) {
      candidates.push(path.join(localAppData, "Epic Games", "Launcher", "EpicGamesLauncher.exe"));
      candidates.push(path.join(localAppData, "Epic Games", "Launcher", "Portal", "Binaries", "Win32", "EpicGamesLauncher.exe"));
    }
    candidates.push(path.join(programFilesX86, "Epic Games", "Launcher", "Portal", "Binaries", "Win32", "EpicGamesLauncher.exe"));
    candidates.push(path.join(programFiles, "Epic Games", "Launcher", "Portal", "Binaries", "Win32", "EpicGamesLauncher.exe"));
    for (const drive of DRIVE_LETTERS) {
      candidates.push(`${drive}:\\Program Files (x86)\\Epic Games\\Launcher\\Portal\\Binaries\\Win32\\EpicGamesLauncher.exe`);
      candidates.push(`${drive}:\\Program Files\\Epic Games\\Launcher\\Portal\\Binaries\\Win32\\EpicGamesLauncher.exe`);
    }
  }
  for (const candidate of candidates) {
    const normalized = normalizePath(candidate);
    if (normalized && existsSync(normalized)) return normalized;
  }
  return null;
}

export interface EpicManifest {
  appName: string;
  displayName: string;
  installLocation: string;
  catalogItemId: string | null;
  namespace: string | null;
  appVersion: string | null;
  installSize: number | null;
  launchExecutable: string | null;
  incomplete: boolean;
  tags: string[];
}

export function parseEpicManifest(text: string): EpicManifest | null {
  let data: Record<string, unknown>;
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    data = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  const displayName = typeof data.DisplayName === "string" ? data.DisplayName.trim() : "";
  const installLocation = typeof data.InstallLocation === "string" ? normalizePath(data.InstallLocation) : "";
  const appName = typeof data.AppName === "string" ? data.AppName.trim() : "";
  if (!displayName || !installLocation) return null;
  const installSizeRaw = data.InstallSize;
  const installSize = typeof installSizeRaw === "number" && Number.isFinite(installSizeRaw) ? installSizeRaw : null;
  const tags = Array.isArray(data.InstallTags) ? data.InstallTags.filter((tag): tag is string => typeof tag === "string") : [];
  return {
    appName: appName || displayName,
    displayName,
    installLocation,
    catalogItemId: typeof data.CatalogItemId === "string" ? data.CatalogItemId : null,
    namespace: typeof data.Namespace === "string" ? data.Namespace : null,
    appVersion: typeof data.AppVersion === "string" ? data.AppVersion : null,
    installSize,
    launchExecutable: typeof data.LaunchExecutable === "string" ? data.LaunchExecutable : null,
    incomplete: data.bIsIncompleteInstall === true,
    tags,
  };
}

export interface EpicEglv2Install {
  installationId: string;
  complete: boolean;
  dir: string;
  namespace: string | null;
  artifactId: string | null;
  itemId: string | null;
  launchExecutable: string | null;
  version: string | null;
}

export function detectEpicEglv2Dirs(env: NodeJS.ProcessEnv = process.env, explicitRoots?: string[]): string[] {
  if (explicitRoots && explicitRoots.length > 0 && !env.EPIC_STATE_DIR) return [];
  const dirs: string[] = [];
  const add = (value: string | undefined | null) => {
    if (!value) return;
    const normalized = normalizePath(value);
    if (!normalized) return;
    if (!dirs.some((item) => pathKey(item) === pathKey(normalized))) dirs.push(normalized);
  };
  if (env.EPIC_STATE_DIR) add(env.EPIC_STATE_DIR);
  const localAppData = env.LOCALAPPDATA;
  if (localAppData) add(path.join(localAppData, "com.epicgames.eglv2"));
  const appData = env.LOCALAPPDATA === undefined ? registryEpicLauncher() : null;
  if (appData) add(appData);
  return dirs;
}

export function parseEpicEglv2Installations(text: string): EpicEglv2Install[] {
  const byId = new Map<string, EpicEglv2Install>();
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let data: Record<string, unknown>;
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
      data = parsed as Record<string, unknown>;
    } catch { continue; }
    const id = typeof data.installationId === "string" ? data.installationId.trim() : "";
    const dir = typeof data.dir === "string" ? normalizePath(data.dir) : "";
    if (!id || !dir) continue;
    byId.set(id, {
      installationId: id,
      complete: data.complete === true,
      dir,
      namespace: typeof data.namespace === "string" ? data.namespace : null,
      artifactId: typeof data.artifactId === "string" ? data.artifactId : null,
      itemId: typeof data.itemId === "string" ? data.itemId : null,
      launchExecutable: typeof data.launchExecutable === "string" ? data.launchExecutable : null,
      version: typeof data.version === "string" ? data.version : null,
    });
  }
  return [...byId.values()];
}

async function readJsonSafe(file: string): Promise<Record<string, unknown> | null> {
  try {
    const parsed = JSON.parse(await fsp.readFile(file, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch { return null; }
}

export async function scanEpic(options: LauncherScanOptions = {}): Promise<LauncherScanResult> {
  const env = options.env ?? process.env;
  const errors: string[] = [];
  const notes: string[] = ["Epic discovery reads local manifests (legacy .item and the new launcher installations.jsonl) and never contacts Epic online services or modifies game files."];
  const manifestDirs = options.roots ?? detectEpicManifestDirs(env).filter((dir) => existsSync(dir));
  const launcherExe = detectEpicLauncherExecutable(env);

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

  for (const dir of manifestDirs) addLibrary(dir, "auto");
  for (const extra of options.extraManifests ?? []) {
    const normalized = normalizePath(extra);
    if (!normalized) continue;
    if (!existsSync(normalized)) errors.push(`Epic manifest folder not found: ${normalized}`);
    addLibrary(normalized, "manual");
  }

  const games: LauncherDetectedGame[] = [];
  const seen = new Set<string>();
  for (const library of libraryMap.values()) {
    if (!library.exists) continue;
    const entries = await readDirSafe(library.path);
    let appCount = 0;
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".item")) continue;
      const manifestPath = path.join(library.path, entry.name);
      const text = await readTextSafe(manifestPath);
      if (!text) continue;
      const manifest = parseEpicManifest(text);
      if (!manifest) continue;
      const key = manifest.appName.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      appCount += 1;
      const installed = existsSync(manifest.installLocation) && !manifest.incomplete;
      const appNameValid = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(manifest.appName) && !manifest.appName.includes("..");
      if (!appNameValid) errors.push(`Epic manifest has an invalid AppName and cannot be launched via Epic: ${manifestPath}`);
      const executablePath = manifest.launchExecutable
        ? path.join(manifest.installLocation, manifest.launchExecutable.replace(/\//g, "\\"))
        : null;
      games.push({
        name: manifest.displayName,
        installPath: manifest.installLocation,
        source: "epic",
        launcher: "epic",
        launcherGameId: manifest.appName,
        steamAppId: null,
        installDir: path.basename(manifest.installLocation),
        libraryPath: library.path,
        manifestPath,
        sizeBytes: manifest.installSize,
        lastUpdatedAt: null,
        installed,
        executablePath: executablePath && existsSync(executablePath) ? executablePath : null,
        metadata: {
          catalogItemId: manifest.catalogItemId,
          namespace: manifest.namespace,
          appNameValid,
          appVersion: manifest.appVersion,
          launchExecutable: manifest.launchExecutable,
          incomplete: manifest.incomplete,
          tags: manifest.tags,
        },
      });
    }
    library.appCount = appCount;
  }

  // New Epic launcher (eglv2) stores installs in installations.jsonl instead
  // of ProgramData .item manifests. Merge both sources; legacy wins on dupe.
  const eglv2Dirs = detectEpicEglv2Dirs(env, options.roots);
  for (const stateDir of eglv2Dirs) {
    const file = path.join(stateDir, "installations.jsonl");
    if (!existsSync(file)) continue;
    const text = await readTextSafe(file);
    if (!text) continue;
    const seenDirs = new Set(games.map((g) => pathKey(g.installPath)));
    for (const inst of parseEpicEglv2Installations(text)) {
      if (seenDirs.has(pathKey(inst.dir))) continue;
      seenDirs.add(pathKey(inst.dir));
      const installed = existsSync(inst.dir) && inst.complete;
      const summary = await readJsonSafe(path.join(stateDir, "cache", "manifest-summaries", `${inst.installationId}.json`));
      const installSize = summary && typeof summary.installSize === "number" && Number.isFinite(summary.installSize) ? summary.installSize : null;
      const executablePath = inst.launchExecutable
        ? path.join(inst.dir, inst.launchExecutable.replace(/\//g, "\\"))
        : null;
      const appNameValid = inst.artifactId ? /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(inst.artifactId) && !inst.artifactId.includes("..") : false;
      games.push({
        name: inst.artifactId || path.basename(inst.dir),
        installPath: inst.dir,
        source: "epic",
        launcher: "epic",
        launcherGameId: inst.artifactId || inst.installationId,
        steamAppId: null,
        installDir: path.basename(inst.dir),
        libraryPath: stateDir,
        manifestPath: file,
        sizeBytes: installSize,
        lastUpdatedAt: null,
        installed,
        executablePath: executablePath && existsSync(executablePath) ? executablePath : null,
        metadata: {
          catalogItemId: inst.itemId,
          namespace: inst.namespace,
          artifactId: inst.artifactId,
          installationId: inst.installationId,
          appNameValid,
          appVersion: inst.version,
          launchExecutable: inst.launchExecutable,
          incomplete: !inst.complete,
          source: "eglv2",
        },
      });
    }
    notes.push("Epic new launcher (eglv2) installs were also read from installations.jsonl.");
  }

  const libraries = [...libraryMap.values()].sort((a, b) => Number(b.exists) - Number(a.exists) || a.path.localeCompare(b.path));
  const installedGames = games.filter((game) => game.installed);
  const missingGames = games.filter((game) => !game.installed);
  if (missingGames.length > 0) {
    notes.push(`${missingGames.length} Epic manifest${missingGames.length === 1 ? "" : "s"} point to a missing or incomplete install; they are shown as missing and are not counted as installed.`);
  }
  const root = launcherExe ? path.dirname(launcherExe) : libraries.find((library) => library.exists)?.path ?? null;
  if (!root) notes.push("Epic Games Launcher was not found automatically. Add a manifest folder manually or set EPIC_MANIFESTS.");
  const info: LauncherInfo = {
    id: "epic",
    name: "Epic Games Launcher",
    installed: Boolean(launcherExe) || libraries.some((library) => library.exists),
    root,
    libraries,
    gameCount: installedGames.length,
    missingCount: missingGames.length,
    errors,
    notes,
  };
  return { info, games };
}
