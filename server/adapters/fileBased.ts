import fsp from "node:fs/promises";
import path from "node:path";
import AdmZip from "adm-zip";
import type { Game } from "../../shared/types";
import { listFilesRecursive, pathExists, pathExistsSync, safeJoin } from "./util";

export function resolveExistingDir(candidates: (string | null | undefined)[]): string | null {
  for (const candidate of candidates) {
    if (!candidate) continue;
    if (pathExistsSync(candidate)) return candidate;
  }
  return null;
}

export function resolveGameDir(game: Game, defaults: (string | null | undefined)[]): string | null {
  const fromGame = game.installPath && game.installPath !== "Demo library" ? game.installPath : null;
  return resolveExistingDir([fromGame, ...defaults]);
}

export function steamCommonDirs(folderNames: string[], env: NodeJS.ProcessEnv = process.env): string[] {
  const dirs: string[] = [];
  const programFilesX86 = env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
  const programFiles = env.ProgramFiles || "C:\\Program Files";
  const roots = [
    path.join(programFilesX86, "Steam", "steamapps", "common"),
    path.join(programFiles, "Steam", "steamapps", "common"),
    "D:\\SteamLibrary\\steamapps\\common",
    "E:\\SteamLibrary\\steamapps\\common",
    "F:\\SteamLibrary\\steamapps\\common",
  ];
  for (const root of roots) {
    for (const folder of folderNames) dirs.push(path.join(root, folder));
  }
  return dirs;
}

export async function readTextSafe(file: string): Promise<string | null> {
  try {
    return await fsp.readFile(file, "utf8");
  } catch {
    return null;
  }
}

export async function zipDirectory(sourceDir: string, zipPath: string, rootPrefix = ""): Promise<{ sizeBytes: number; fileCount: number }> {
  const zip = new AdmZip();
  const files = (await listFilesRecursive(sourceDir, 5000)).sort((a, b) => a.localeCompare(b));
  const fixedTime = new Date("1980-01-01T00:00:00Z");
  for (const rel of files) {
    const full = safeJoin(sourceDir, rel);
    const target = rootPrefix ? `${rootPrefix.replace(/\/+$/, "")}/${rel}` : rel;
    const entry = zip.addFile(target, await fsp.readFile(full));
    if (entry) entry.header.time = fixedTime;
  }
  await fsp.mkdir(path.dirname(zipPath), { recursive: true });
  zip.writeZip(zipPath);
  const stat = await fsp.stat(zipPath);
  return { sizeBytes: stat.size, fileCount: files.length };
}

export async function listFilesWithExtensions(root: string, extensions: string[], max = 5000): Promise<string[]> {
  const files = await listFilesRecursive(root, max);
  const lowered = extensions.map((ext) => ext.toLowerCase());
  return files.filter((file) => lowered.some((ext) => file.toLowerCase().endsWith(ext)));
}

export function parseIniSections(text: string): { order: string[]; sections: Map<string, Record<string, string>>; preamble: string[] } {
  const order: string[] = [];
  const sections = new Map<string, Record<string, string>>();
  const preamble: string[] = [];
  let current: string | null = null;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    const header = /^\[([^\]]+)\]$/.exec(line);
    if (header) {
      current = header[1].trim();
      if (!sections.has(current)) {
        sections.set(current, {});
        order.push(current);
      }
      continue;
    }
    if (current === null) {
      preamble.push(rawLine);
      continue;
    }
    if (!line || line.startsWith(";") || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim();
    sections.get(current)![key] = value;
  }
  return { order, sections, preamble };
}

export function serializeIniSections(data: { order: string[]; sections: Map<string, Record<string, string>>; preamble: string[] }): string {
  const lines: string[] = [];
  for (const line of data.preamble) lines.push(line);
  if (data.preamble.length > 0 && data.order.length > 0) lines.push("");
  for (const name of data.order) {
    const section = data.sections.get(name);
    if (!section) continue;
    lines.push(`[${name}]`);
    for (const [key, value] of Object.entries(section)) lines.push(`${key}=${value}`);
    lines.push("");
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

export async function writeFileEnsured(file: string, content: string | Buffer): Promise<void> {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(file, content);
}

export async function copyFileEnsured(source: string, target: string): Promise<void> {
  await fsp.mkdir(path.dirname(target), { recursive: true });
  await fsp.copyFile(source, target);
}

export async function pathExistsAsync(target: string): Promise<boolean> {
  return pathExists(target);
}
