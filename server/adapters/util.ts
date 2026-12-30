import crypto from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import type { Game, LaunchResult, ModInstallRecord, ModInstalledFile } from "../../shared/types";

export async function fileSha256(file: string): Promise<string | null> {
  try {
    return crypto.createHash("sha256").update(await fsp.readFile(file)).digest("hex");
  } catch {
    return null;
  }
}

export async function pathExists(target: string): Promise<boolean> {
  try {
    await fsp.access(target);
    return true;
  } catch {
    return false;
  }
}

export function pathExistsSync(target: string): boolean {
  try {
    fs.accessSync(target);
    return true;
  } catch {
    return false;
  }
}

export function normalizeRelativePath(input: string): string | null {
  const raw = String(input ?? "").replace(/\\/g, "/").trim();
  if (!raw) return null;
  if (raw.includes("\0")) return null;
  if (/^[a-zA-Z]:/.test(raw)) return null;
  if (raw.startsWith("//") || raw.startsWith("\\\\")) return null;
  const cleaned = raw.replace(/^\/+/, "");
  const parts = cleaned.split("/").filter((part) => part && part !== ".");
  if (parts.length === 0) return null;
  if (parts.some((part) => part === "..")) return null;
  if (parts.some((part) => /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(part))) return null;
  return parts.join("/");
}

function realpathOrNull(target: string): string | null {
  try {
    return fs.realpathSync.native ? fs.realpathSync.native(target) : fs.realpathSync(target);
  } catch {
    return null;
  }
}

function normalizeForCompare(target: string): string {
  return process.platform === "win32" ? target.toLowerCase() : target;
}

function isWithinRealRoot(rootReal: string, candidateReal: string): boolean {
  const rel = path.relative(normalizeForCompare(rootReal), normalizeForCompare(candidateReal));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

export function safeJoin(root: string, relative: string): string {
  if (String(relative).includes("\0")) throw new Error(`Path contains a null byte: ${relative}`);
  const cleaned = relative.replace(/\\/g, "/").replace(/^\/+/, "");
  const resolved = path.resolve(root, cleaned);
  const rootResolved = path.resolve(root);
  const rel = path.relative(normalizeForCompare(rootResolved), normalizeForCompare(resolved));
  if (rel !== "" && (rel.startsWith("..") || path.isAbsolute(rel))) {
    throw new Error(`Path escapes allowed root: ${relative}`);
  }
  const rootReal = realpathOrNull(rootResolved);
  if (rootReal) {
    let probe = resolved;
    while (true) {
      const real = realpathOrNull(probe);
      if (real) {
        if (!isWithinRealRoot(rootReal, real)) {
          throw new Error(`Path escapes allowed root via a link: ${relative}`);
        }
        break;
      }
      const parent = path.dirname(probe);
      if (parent === probe || probe === rootResolved) break;
      probe = parent;
    }
  }
  return resolved;
}

export async function listFilesRecursive(root: string, max = 2000): Promise<string[]> {
  const out: string[] = [];
  async function walk(dir: string, prefix: string): Promise<void> {
    if (out.length >= max) return;
    let entries: fs.Dirent[];
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (out.length >= max) return;
      if (entry.name === ".mashforge" || entry.name === "node_modules" || entry.name === ".git") continue;
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full, rel);
      } else if (entry.isFile()) {
        out.push(rel);
      }
    }
  }
  await walk(root, "");
  return out;
}

export async function copyDir(source: string, target: string): Promise<void> {
  await fsp.mkdir(target, { recursive: true });
  const entries = await fsp.readdir(source, { withFileTypes: true });
  for (const entry of entries) {
    const src = path.join(source, entry.name);
    const dst = path.join(target, entry.name);
    if (entry.isDirectory()) await copyDir(src, dst);
    else if (entry.isFile()) await fsp.copyFile(src, dst);
  }
}

export async function removeDir(target: string): Promise<void> {
  await fsp.rm(target, { recursive: true, force: true });
}

export async function installDirectory(
  sourceDir: string,
  targetDir: string,
  backupDir: string,
  installRoot: string,
): Promise<{ files: ModInstalledFile[]; backupDir: string }> {
  const files: ModInstalledFile[] = [];
  const existed = await pathExists(targetDir);
  if (existed) {
    await removeDir(backupDir);
    await fsp.mkdir(path.dirname(backupDir), { recursive: true });
    await copyDir(targetDir, backupDir);
    await fsp.writeFile(path.join(backupDir, ".mashforge-directory-backup"), "1", "utf8");
    await removeDir(targetDir);
  }
  await copyDir(sourceDir, targetDir);
  const relFiles = await listFilesRecursive(targetDir);
  for (const rel of relFiles) {
    files.push({
      target: path.posix.join(path.basename(targetDir), rel),
      source: rel,
      backupPath: existed ? path.posix.join(path.basename(backupDir), rel) : null,
      existed,
      enabled: true,
      sha256: await fileSha256(safeJoin(targetDir, rel)),
    });
  }
  return { files, backupDir };
}

export async function restoreDirectory(install: ModInstallRecord): Promise<void> {
  await removeDir(install.targetDir);
  const marker = path.join(install.backupDir, ".mashforge-directory-backup");
  if (await pathExists(marker)) {
    await copyDir(install.backupDir, install.targetDir);
    await fsp.rm(path.join(install.targetDir, ".mashforge-directory-backup"), { force: true });
  }
  await removeDir(install.backupDir);
}

export async function installOverlay(
  sourceDir: string,
  installRootDir: string,
  backupDir: string,
): Promise<ModInstalledFile[]> {
  const files: ModInstalledFile[] = [];
  const relFiles = await listFilesRecursive(sourceDir);
  for (const rel of relFiles) {
    const src = safeJoin(sourceDir, rel);
    const dst = safeJoin(installRootDir, rel);
    const existed = await pathExists(dst);
    let backupPath: string | null = null;
    if (existed) {
      const backup = safeJoin(backupDir, rel);
      await fsp.mkdir(path.dirname(backup), { recursive: true });
      await fsp.copyFile(dst, backup);
      backupPath = rel;
    }
    await fsp.mkdir(path.dirname(dst), { recursive: true });
    await fsp.copyFile(src, dst);
    files.push({ target: rel, source: rel, backupPath, existed, enabled: true, sha256: await fileSha256(dst) });
  }
  return files;
}

async function pruneEmptyParents(target: string, root: string): Promise<void> {
  const resolvedRoot = path.resolve(root);
  let dir = path.dirname(path.resolve(target));
  while (dir !== resolvedRoot && dir.startsWith(resolvedRoot + path.sep)) {
    try {
      const entries = await fsp.readdir(dir);
      if (entries.length > 0) break;
      await fsp.rmdir(dir);
    } catch {
      break;
    }
    dir = path.dirname(dir);
  }
}

export async function restoreOverlay(install: ModInstallRecord): Promise<void> {
  const root = path.resolve(install.targetDir);
  const disabled = install.status === "disabled";
  for (const file of install.files) {
    const target = safeJoin(root, file.target);
    if (disabled) continue;
    if (file.sha256 && (await pathExists(target))) {
      const current = await fileSha256(target);
      if (current && current !== file.sha256) continue;
    }
    if (file.existed && file.backupPath) {
      const backup = safeJoin(install.backupDir, file.backupPath);
      if (await pathExists(backup)) {
        await fsp.mkdir(path.dirname(target), { recursive: true });
        await fsp.copyFile(backup, target);
        continue;
      }
    }
    await fsp.rm(target, { force: true }).catch(() => undefined);
    await pruneEmptyParents(target, root);
  }
  await removeDir(install.backupDir);
}

export async function disableOverlay(install: ModInstallRecord, sourceDir?: string | null): Promise<void> {
  const root = path.resolve(install.targetDir);
  const disabledRoot = path.join(install.backupDir, "disabled");
  for (const file of install.files) {
    const target = safeJoin(root, file.target);
    const disabled = safeJoin(disabledRoot, file.target);
    const source = sourceDir ? safeJoin(sourceDir, file.source || file.target) : null;
    if (source && (await pathExists(source))) {
      await fsp.mkdir(path.dirname(disabled), { recursive: true });
      await fsp.copyFile(source, disabled);
    } else if (await pathExists(target)) {
      await fsp.mkdir(path.dirname(disabled), { recursive: true });
      await fsp.copyFile(target, disabled);
    } else {
      continue;
    }
    if (file.existed && file.backupPath) {
      const backup = safeJoin(install.backupDir, file.backupPath);
      if (await pathExists(backup)) {
        await fsp.mkdir(path.dirname(target), { recursive: true });
        await fsp.copyFile(backup, target);
        file.enabled = false;
        continue;
      }
    }
    await fsp.rm(target, { force: true });
    file.enabled = false;
  }
}

export async function enableOverlay(install: ModInstallRecord): Promise<void> {
  const root = path.resolve(install.targetDir);
  const disabledRoot = path.join(install.backupDir, "disabled");
  for (const file of install.files) {
    const disabled = safeJoin(disabledRoot, file.target);
    if (!(await pathExists(disabled))) continue;
    const target = safeJoin(root, file.target);
    await fsp.mkdir(path.dirname(target), { recursive: true });
    await fsp.copyFile(disabled, target);
    await fsp.rm(disabled, { force: true });
    file.enabled = true;
  }
}

export function findExecutable(dir: string | null | undefined, names: string[]): string | null {
  if (!dir) return null;
  for (const name of names) {
    const candidate = path.join(dir, name);
    if (pathExistsSync(candidate)) return candidate;
  }
  return null;
}

export function findExecutableRecursive(dir: string | null | undefined, names: string[], depth = 2): string | null {
  if (!dir) return null;
  const direct = findExecutable(dir, names);
  if (direct) return direct;
  if (depth <= 0) return null;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const found = findExecutableRecursive(path.join(dir, entry.name), names, depth - 1);
    if (found) return found;
  }
  return null;
}

export function spawnDetached(executable: string, args: string[] = [], cwd?: string): LaunchResult {
  const isScript = /\.(cmd|bat)$/i.test(executable);
  try {
    let child;
    if (isScript && process.platform === "win32") {
      if (/["%\r\n]/.test(executable)) {
        return {
          ok: false,
          method: "none",
          command: executable,
          args,
          pid: null,
          message: "Launcher path contains unsupported characters.",
          launchedAt: new Date().toISOString(),
        };
      }
      for (const arg of args) {
        if (/["\r\n]/.test(arg) || /%[^%\r\n]+%/.test(arg)) {
          return {
            ok: false,
            method: "none",
            command: executable,
            args,
            pid: null,
            message: "Launcher arguments contain unsupported characters.",
            launchedAt: new Date().toISOString(),
          };
        }
      }
      const line = `""${executable}" ${args.map((arg) => `"${arg}"`).join(" ")}"`;
      child = spawn(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", line], {
        cwd,
        detached: true,
        stdio: "ignore",
        windowsHide: false,
        windowsVerbatimArguments: true,
      });
    } else {
      child = spawn(executable, args, {
        cwd,
        detached: true,
        stdio: "ignore",
        windowsHide: false,
      });
    }
    child.unref();
    return {
      ok: true,
      method: "direct",
      command: executable,
      args,
      pid: child.pid ?? null,
      message: `Launched ${path.basename(executable)}`,
      launchedAt: new Date().toISOString(),
    };
  } catch (err) {
    return {
      ok: false,
      method: "none",
      command: executable,
      args,
      pid: null,
      message: err instanceof Error ? err.message : String(err),
      launchedAt: new Date().toISOString(),
    };
  }
}

export function launchViaSteam(steamAppId: string): LaunchResult {
  const appId = String(steamAppId ?? "").trim();
  if (!/^\d{1,12}$/.test(appId)) {
    return {
      ok: false,
      method: "none",
      command: `steam://rungameid/${appId}`,
      message: "Steam App ID must be numeric.",
      launchedAt: new Date().toISOString(),
    };
  }
  if (process.platform === "win32") {
    try {
      const child = spawn("cmd.exe", ["/d", "/s", "/c", `start "" "steam://rungameid/${appId}"`], {
        detached: true,
        stdio: "ignore",
        windowsHide: true,
        windowsVerbatimArguments: true,
      });
      child.unref();
      return {
        ok: true,
        method: "steam",
        command: `steam://rungameid/${appId}`,
        pid: child.pid ?? null,
        message: `Asked Steam to launch app ${appId}`,
        launchedAt: new Date().toISOString(),
      };
    } catch (err) {
      return {
        ok: false,
        method: "none",
        command: `steam://rungameid/${appId}`,
        message: err instanceof Error ? err.message : String(err),
        launchedAt: new Date().toISOString(),
      };
    }
  }
  const opener = process.platform === "darwin" ? "open" : "xdg-open";
  return spawnDetached(opener, [`steam://rungameid/${appId}`]);
}

export function epicLaunchUri(appName: string): string | null {
  const id = String(appName ?? "").trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id) || /\.\./.test(id)) return null;
  return `com.epicgames.launcher://apps/${encodeURIComponent(id)}?action=launch&silent=true`;
}

export function launchViaEpic(appName: string): LaunchResult {
  const uri = epicLaunchUri(appName);
  if (!uri) {
    return {
      ok: false,
      method: "none",
      command: "com.epicgames.launcher://apps/",
      message: `Invalid Epic AppName "${appName}". Rescan the Epic library or set the game executable in Settings.`,
      launchedAt: new Date().toISOString(),
    };
  }
  if (process.platform === "win32") {
    try {
      const child = spawn("cmd.exe", ["/d", "/s", "/c", `start "" "${uri}"`], {
        detached: true,
        stdio: "ignore",
        windowsHide: true,
        windowsVerbatimArguments: true,
      });
      child.unref();
      return {
        ok: true,
        method: "launcher",
        command: uri,
        pid: child.pid ?? null,
        message: `Asked Epic Games Launcher to launch ${appName}`,
        launchedAt: new Date().toISOString(),
      };
    } catch (err) {
      return {
        ok: false,
        method: "none",
        command: uri,
        message: err instanceof Error ? err.message : String(err),
        launchedAt: new Date().toISOString(),
      };
    }
  }
  const opener = process.platform === "darwin" ? "open" : "xdg-open";
  const result = spawnDetached(opener, [uri]);
  if (result.ok) result.method = "launcher";
  return result;
}

export function launchGenericGame(game: Game): LaunchResult {
  if (game.executablePath && pathExistsSync(game.executablePath)) {
    return spawnDetached(game.executablePath, [], path.dirname(game.executablePath));
  }
  if (game.installPath && game.installPath !== "Demo library" && pathExistsSync(game.installPath)) {
    const exe = findExecutableRecursive(game.installPath, [
      `${game.shortName || game.name}.exe`,
      `${game.name}.exe`,
      "Game.exe",
      "game.exe",
    ]);
    if (exe) return spawnDetached(exe, [], path.dirname(exe));
  }
  const isEpic = game.source === "epic" || game.launcher === "epic";
  if (isEpic && game.launcherGameId) {
    const viaEpic = launchViaEpic(game.launcherGameId);
    if (viaEpic.ok) return viaEpic;
  }
  if (game.steamAppId) return launchViaSteam(game.steamAppId);
  return {
    ok: false,
    method: "none",
    message: isEpic ? `No launch target for ${game.name}. Rescan the Epic library, install/start Epic Games Launcher, or set the game executable in Settings — Library & games.` : `No launch target for ${game.name}. Set an executable path in Settings — Library & games or add a Steam App ID.`,
    launchedAt: new Date().toISOString(),
  };
}

export interface CommandResult {
  ok: boolean;
  exitCode: number | null;
  output: string;
}

export function runCommand(command: string, args: string[], cwd: string, timeoutMs = 120_000): Promise<CommandResult> {
  return new Promise((resolve) => {
    let output = "";
    let settled = false;
    const child = spawn(command, args, { cwd, windowsHide: true, shell: false });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        child.kill();
      } catch {
        // ignore
      }
      resolve({ ok: false, exitCode: null, output: `${output}\n[timed out after ${timeoutMs}ms]`.trim() });
    }, timeoutMs);
    child.stdout?.on("data", (chunk) => {
      output += chunk.toString();
      if (output.length > 40_000) output = output.slice(-40_000);
    });
    child.stderr?.on("data", (chunk) => {
      output += chunk.toString();
      if (output.length > 40_000) output = output.slice(-40_000);
    });
    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok: false, exitCode: null, output: `${output}\n${err.message}`.trim() });
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok: code === 0, exitCode: code, output: output.trim() });
    });
  });
}

export function hasCommand(command: string): boolean {
  const probe = process.platform === "win32" ? "where" : "which";
  const result = spawnSync(probe, [command], { encoding: "utf8", timeout: 2500, windowsHide: true });
  return result.status === 0;
}

export function defaultMinecraftDir(env: NodeJS.ProcessEnv = process.env): string | null {
  const candidates: string[] = [];
  if (process.platform === "win32") {
    if (env.APPDATA) candidates.push(path.join(env.APPDATA, ".minecraft"));
  } else if (process.platform === "darwin") {
    candidates.push(path.join(env.HOME || "", "Library", "Application Support", "minecraft"));
  } else {
    candidates.push(path.join(env.HOME || "", ".minecraft"));
  }
  for (const candidate of candidates) {
    if (candidate && pathExistsSync(candidate)) return candidate;
  }
  return null;
}

export function defaultMinecraftLauncher(env: NodeJS.ProcessEnv = process.env): string | null {
  const candidates: string[] = [];
  if (process.platform === "win32") {
    const programFiles = env["ProgramFiles"] || "C:\\Program Files";
    const programFilesX86 = env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
    const localAppData = env.LOCALAPPDATA || "";
    candidates.push(
      path.join(programFilesX86, "Minecraft Launcher", "MinecraftLauncher.exe"),
      path.join(programFiles, "Minecraft Launcher", "MinecraftLauncher.exe"),
      path.join(localAppData, "Programs", "Minecraft Launcher", "MinecraftLauncher.exe"),
      "C:\\XboxGames\\Minecraft Launcher\\Content\\Minecraft.exe",
    );
  }
  for (const candidate of candidates) {
    if (candidate && pathExistsSync(candidate)) return candidate;
  }
  return null;
}

export function defaultStardewDirs(game: Game, env: NodeJS.ProcessEnv = process.env): string[] {
  const dirs: string[] = [];
  if (game.installPath && game.installPath !== "Demo library") dirs.push(game.installPath);
  if (process.platform === "win32") {
    const programFilesX86 = env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
    dirs.push(
      path.join(programFilesX86, "Steam", "steamapps", "common", "Stardew Valley"),
      "C:\\Program Files (x86)\\Steam\\steamapps\\common\\Stardew Valley",
      "D:\\SteamLibrary\\steamapps\\common\\Stardew Valley",
      "E:\\SteamLibrary\\steamapps\\common\\Stardew Valley",
    );
  }
  return dirs;
}

export function resolveStardewDir(game: Game): string | null {
  for (const dir of defaultStardewDirs(game)) {
    if (dir && pathExistsSync(dir)) return dir;
  }
  return null;
}
