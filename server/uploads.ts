import crypto from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";
import AdmZip from "adm-zip";
import type {
  Game,
  ModProject,
  Profile,
  UploadCommitInput,
  UploadCommitResult,
  UploadDuplicate,
  UploadEntryPreview,
  UploadInspection,
} from "../shared/types";
import { getAdapterById } from "./adapters";
import { defaultInstallRoot } from "./adapters/generic";
import { normalizeRelativePath, safeJoin } from "./adapters/util";
import { fail, nowIso, slugify } from "./http";
import type { ModManager } from "./mods";
import type { Store } from "./store";
import { assertZipEntrySafe, declaredZipEntrySize, readZipEntrySafe } from "./zip";

export interface UploadManagerOptions {
  store: Store;
  mods: ModManager;
  dataDir: string;
}

interface StagedUpload {
  id: string;
  profileId: string;
  dir: string;
  fileName: string;
  filePath: string | null;
  folderFiles: { path: string; buffer: Buffer }[] | null;
  inspection: UploadInspection;
}

interface ChunkedUploadMeta {
  id: string;
  profileId: string;
  dir: string;
  fileName: string;
  sizeBytes: number;
  chunkSize: number;
  totalChunks: number;
  receivedChunks: number[];
  gameSlug: string | null;
  adapterId: string | null;
  installRoot: string | null;
  projectId: string | null;
  createdAt: string;
}

const DEFAULT_CHUNK_SIZE = 4 * 1024 * 1024;
const MAX_CHUNK_SIZE = 16 * 1024 * 1024;
const MIN_CHUNK_SIZE = 64 * 1024;
const MAX_UPLOAD_BYTES = 200 * 1024 * 1024;
const MAX_ARCHIVE_ENTRIES = 2000;
const MAX_ARCHIVE_UNCOMPRESSED = 100 * 1024 * 1024;
const MAX_FOLDER_FILES = 2000;
const ZIP_LIMITS = { maxTotalBytes: MAX_ARCHIVE_UNCOMPRESSED, maxSingleBytes: MAX_ARCHIVE_UNCOMPRESSED, maxRatio: 500 };

const ZIP_LIKE = new Set([".zip", ".jar", ".mcpack", ".mcaddon", ".mrpack"]);
const UNSUPPORTED_ARCHIVES = new Set([".7z", ".rar", ".tar", ".gz", ".tgz", ".xz", ".bz2", ".tbz", ".tbz2"]);
const EXECUTABLE_EXTENSIONS = new Set([
  ".exe",
  ".dll",
  ".asi",
  ".ps1",
  ".psm1",
  ".py",
  ".lua",
  ".luac",
  ".js",
  ".mjs",
  ".cjs",
  ".bat",
  ".cmd",
  ".cs",
  ".ahk",
  ".sh",
  ".nut",
  ".gsc",
  ".csc",
  ".sqf",
  ".ws",
  ".zs",
]);
const MOD_FILE_EXTENSIONS = new Set([
  ".jar",
  ".exe",
  ".dll",
  ".asi",
  ".pak",
  ".utoc",
  ".ucas",
  ".esp",
  ".esm",
  ".esl",
  ".tmod",
  ".archive",
  ".xl",
  ".reds",
  ".tweak",
  ".ba2",
  ".bsa",
  ".wad",
  ".pk3",
  ".vpk",
  ".package",
  ".ts4script",
  ".mcpack",
  ".mcaddon",
  ".mrpack",
  ".cs",
  ".csproj",
  ".sln",
  ...EXECUTABLE_EXTENSIONS,
]);
const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".avif"]);
const CONFIG_EXTENSIONS = new Set([
  ".json",
  ".cfg",
  ".ini",
  ".toml",
  ".yaml",
  ".yml",
  ".properties",
  ".xml",
  ".txt",
  ".csv",
  ".mcmeta",
  ".conf",
  ".config",
]);
const LOCALIZATION_EXTENSIONS = new Set([".lang", ".po", ".strings"]);

function extensionOf(fileName: string): string {
  return path.extname(fileName).toLowerCase();
}

function isExecutableName(fileName: string): boolean {
  return EXECUTABLE_EXTENSIONS.has(extensionOf(fileName));
}

function commonRoot(entries: string[]): string {
  if (entries.length === 0) return "";
  const first = entries[0].split("/")[0];
  if (!first) return "";
  return entries.every((entry) => entry.split("/")[0] === first) ? first : "";
}

function sanitizeFileName(raw: string): string {
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    // keep raw
  }
  const base = path.basename(decoded.replace(/\\/g, "/")).replace(/[\u0000-\u001f<>:"|?*]/g, "_").trim();
  return (base || "upload.bin").slice(0, 180);
}

function sha256(buffer: Buffer): string {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

function isLocalizationFile(fileName: string, content?: Buffer): boolean {
  const ext = extensionOf(fileName);
  const lower = fileName.toLowerCase();
  if (LOCALIZATION_EXTENSIONS.has(ext)) return true;
  if (ext === ".json" && /(?:^|[._-])(lang|locale|localization|en_us|en-us|strings?)(?:[._-]|$)/i.test(lower)) return true;
  if (content && ext === ".json") {
    const text = content.subarray(0, 4096).toString("utf8");
    if (/"(?:item|block|entity|gui|menu|item\.minecraft|block\.minecraft)\./i.test(text)) return true;
  }
  return false;
}

function classifySingleFile(fileName: string, content?: Buffer): UploadInspection["kind"] {
  const ext = extensionOf(fileName);
  if (IMAGE_EXTENSIONS.has(ext)) return "texture";
  if (isLocalizationFile(fileName, content)) return "localization";
  if (CONFIG_EXTENSIONS.has(ext)) return "config";
  if (MOD_FILE_EXTENSIONS.has(ext)) return "mod-file";
  return "unsupported";
}

function adapterForGameSlug(gameSlug: string | null): string | null {
  switch (gameSlug) {
    case "minecraft-java":
    case "minecraft":
      return "minecraft-resourcepack";
    case "stardew-valley":
      return "stardew-smapi";
    case "skyrim-se":
    case "skyrim":
    case "skyrim-special-edition":
    case "fallout-4":
      return "bethesda-data";
    case "the-witcher-3":
    case "witcher-3":
    case "the-witcher-3-wild-hunt":
      return "witcher3-mods";
    case "cyberpunk-2077":
    case "cyberpunk":
      return "cyberpunk2077";
    case "baldurs-gate-3":
    case "bg3":
      return "bg3-pak";
    case "valheim":
    case "risk-of-rain-2":
    case "lethal-company":
      return "bepinex-plugins";
    case "garrys-mod":
    case "gmod":
      return "gmod-addon";
    case "gta-v":
    case "grand-theft-auto-v":
    case "gta5":
      return "gta5-scripts";
    case "terraria":
      return "terraria-tmodloader";
    case "counter-strike-2":
    case "counter-strike":
      return "unsupported-content-restricted";
    default:
      return null;
  }
}

function adapterForDetected(detected: string | null, gameSlug: string | null): string {
  if (detected && getAdapterById(detected)) return detected;
  return adapterForGameSlug(gameSlug) || "generic-overlay";
}

function suggestedInstallRoot(adapterId: string, gameSlug: string | null, manifestRoot?: string | null): string {
  if (manifestRoot) return manifestRoot;
  switch (adapterId) {
    case "minecraft-resourcepack":
      return "resourcepacks";
    case "stardew-smapi":
      return "Mods";
    case "bethesda-data":
      return "Data";
    case "witcher3-mods":
      return "Mods";
    case "cyberpunk2077":
      return ".";
    case "bg3-pak":
      return "Mods";
    case "bepinex-plugins":
      return "BepInEx/plugins";
    case "gmod-addon":
      return "garrysmod/addons";
    case "gta5-scripts":
      return ".";
    case "terraria-tmodloader":
      return "Mods";
    case "unsupported-content-restricted":
      return "";
    default:
      return defaultInstallRoot(gameSlug || "");
  }
}

interface DetectedContent {
  adapterId: string;
  gameSlug: string | null;
  installRoot: string;
  name?: string;
  warning: string;
}

function parseJsonObject(text: string | null): Record<string, unknown> | null {
  if (!text) return null;
  try {
    const parsed = JSON.parse(text) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function detectContentAdapter(
  stripped: string[],
  requestedGame: string | null,
  readText: (rel: string) => string | null,
): DetectedContent | null {
  const normalized = stripped.map((name) => name.replace(/^package\//i, "").toLowerCase());
  const has = (rel: string) => normalized.includes(rel.toLowerCase());
  const hasPrefix = (prefix: string) => normalized.some((name) => name.startsWith(prefix.toLowerCase()));
  const hasExt = (ext: string) => normalized.some((name) => name.endsWith(ext.toLowerCase()));
  const requestedAdapter = adapterForGameSlug(requestedGame);
  const gameFor = (adapterId: string, fallback: string | null = null): string | null =>
    requestedAdapter === adapterId ? requestedGame : fallback;

  if (has("addon.json") || hasPrefix("lua/autorun/")) {
    const addon = parseJsonObject(readText("addon.json"));
    return {
      adapterId: "gmod-addon",
      gameSlug: gameFor("gmod-addon", "garrys-mod"),
      installRoot: "garrysmod/addons",
      name: typeof addon?.title === "string" ? addon.title : undefined,
      warning: "Detected a Garry's Mod addon (addon.json / lua/autorun).",
    };
  }

  const info = parseJsonObject(readText("info.json"));
  const hasBg3Info = Boolean(info && (Array.isArray(info.Mods) || Array.isArray(info.mods)));
  const hasMetaLsx = normalized.some((name) => name === "meta.lsx" || name.endsWith("/meta.lsx"));
  if (hasBg3Info || hasMetaLsx || (hasExt(".pak") && (requestedAdapter === "bg3-pak" || has("info.json")))) {
    return {
      adapterId: "bg3-pak",
      gameSlug: gameFor("bg3-pak", "baldurs-gate-3"),
      installRoot: "Mods",
      warning: "Detected a Baldur's Gate 3 .pak mod. MashForge installs existing .pak files and updates modsettings.lsx when info.json/meta.lsx metadata is present.",
    };
  }

  const manifest = parseJsonObject(readText("manifest.json"));
  const thunderstore = Boolean(manifest && typeof manifest.version_number === "string");
  if (thunderstore || hasPrefix("bepinex/plugins/") || (hasPrefix("plugins/") && hasExt(".dll"))) {
    return {
      adapterId: "bepinex-plugins",
      gameSlug: gameFor("bepinex-plugins"),
      installRoot: "BepInEx/plugins",
      name: typeof manifest?.name === "string" ? manifest.name : undefined,
      warning: "Detected a BepInEx/Thunderstore plugin package. Choose the BepInEx game (Valheim, Risk of Rain 2, or Lethal Company) before importing.",
    };
  }

  if (hasPrefix("data/") || hasExt(".esp") || hasExt(".esm") || hasExt(".esl")) {
    return {
      adapterId: "bethesda-data",
      gameSlug: gameFor("bethesda-data"),
      installRoot: "Data",
      warning: "Detected Bethesda Data/plugin files. Choose Skyrim Special Edition or Fallout 4 before importing.",
    };
  }

  if (has("mods.settings") || (requestedAdapter === "witcher3-mods" && (hasPrefix("content/") || hasPrefix("bin/")))) {
    return {
      adapterId: "witcher3-mods",
      gameSlug: gameFor("witcher3-mods"),
      installRoot: "Mods",
      warning: "Detected a The Witcher 3 folder mod. MashForge installs it as Mods/mod<slug> and updates mods.settings.",
    };
  }

  if (hasPrefix("archive/pc/mod/") || hasPrefix("r6/scripts/") || hasPrefix("r6/tweaks/") || hasPrefix("bin/x64/plugins/") || (requestedAdapter === "cyberpunk2077" && hasPrefix("mods/"))) {
    return {
      adapterId: "cyberpunk2077",
      gameSlug: gameFor("cyberpunk2077"),
      installRoot: ".",
      warning: "Detected a Cyberpunk 2077 root-relative mod. MashForge copies files into the game root with backup/restore.",
    };
  }

  if (hasExt(".asi") || (hasPrefix("scripts/") && (hasExt(".dll") || hasExt(".lua") || hasExt(".cs"))) || (requestedAdapter === "gta5-scripts" && hasPrefix("mods/"))) {
    return {
      adapterId: "gta5-scripts",
      gameSlug: gameFor("gta5-scripts"),
      installRoot: ".",
      warning: "Detected a GTA V script/ASI package. Never use mods in GTA Online; ScriptHookV must match the game version.",
    };
  }

  if (hasExt(".tmod")) {
    return {
      adapterId: "terraria-tmodloader",
      gameSlug: gameFor("terraria-tmodloader", "terraria"),
      installRoot: "Mods",
      warning: "Detected a tModLoader .tmod file. MashForge installs existing .tmod files and does not compile C# mods.",
    };
  }

  return null;
}

function readManifestFromZip(zip: AdmZip, stripped: string[]): Record<string, unknown> | null {
  const index = stripped.findIndex((name) => name === "mashforge.mod.json" || name === "package/mashforge.mod.json");
  if (index < 0) return null;
  try {
    const entry = zip.getEntries().filter((item) => !item.isDirectory)[index];
    const parsed = JSON.parse(readZipEntrySafe(entry, ZIP_LIMITS).toString("utf8")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function readSmapiManifestFromZip(zip: AdmZip, stripped: string[]): Record<string, unknown> | null {
  const index = stripped.findIndex((name) => name === "manifest.json" || name === "package/manifest.json");
  if (index < 0) return null;
  try {
    const entry = zip.getEntries().filter((item) => !item.isDirectory)[index];
    const parsed = JSON.parse(readZipEntrySafe(entry, ZIP_LIMITS).toString("utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const obj = parsed as Record<string, unknown>;
    if (typeof obj.UniqueID === "string" || typeof obj.EntryDll === "string") return obj;
    return null;
  } catch {
    return null;
  }
}

export class UploadManager {
  private readonly store: Store;
  private readonly mods: ModManager;
  private readonly dataDir: string;
  private readonly staged = new Map<string, StagedUpload>();
  private readonly chunked = new Map<string, ChunkedUploadMeta>();

  constructor(options: UploadManagerOptions) {
    this.store = options.store;
    this.mods = options.mods;
    this.dataDir = options.dataDir;
  }

  private uploadDir(profileId: string, uploadId: string): string {
    return path.join(this.dataDir, "uploads", profileId, uploadId);
  }

  private chunkedDir(profileId: string, uploadId: string): string {
    return path.join(this.dataDir, "uploads", profileId, `chunked-${uploadId}`);
  }

  private async persistStagedMeta(staged: StagedUpload): Promise<void> {
    try {
      const meta = {
        id: staged.id,
        profileId: staged.profileId,
        fileName: staged.fileName,
        isFolder: Boolean(staged.folderFiles),
        folderFilePaths: staged.folderFiles ? staged.folderFiles.map((f) => f.path) : null,
        inspection: staged.inspection,
      };
      await fsp.writeFile(path.join(staged.dir, ".inspection.json"), JSON.stringify(meta, null, 2), "utf8");
    } catch {
      // non-fatal; in-memory map still holds it
    }
  }

  private async tryLoadStagedFromDisk(profileId: string, id: string): Promise<StagedUpload | null> {
    if (!/^[a-zA-Z0-9_-]{8,80}$/.test(id)) return null;
    const dir = this.uploadDir(profileId, id);
    try {
      const raw = await fsp.readFile(path.join(dir, ".inspection.json"), "utf8");
      const meta = JSON.parse(raw) as {
        id: string;
        profileId: string;
        fileName: string;
        isFolder?: boolean;
        folderFilePaths?: string[] | null;
        inspection: UploadInspection;
      };
      if (!meta || meta.id !== id || meta.profileId !== profileId || !meta.inspection) return null;
      let filePath: string | null = null;
      let folderFiles: { path: string; buffer: Buffer }[] | null = null;
      if (meta.isFolder && Array.isArray(meta.folderFilePaths)) {
        folderFiles = [];
        for (const rel of meta.folderFilePaths) {
          const safe = normalizeRelativePath(rel);
          if (!safe) continue;
          const target = safeJoin(dir, safe);
          const buffer = await fsp.readFile(target);
          folderFiles.push({ path: safe, buffer });
        }
      } else {
        const candidate = safeJoin(dir, sanitizeFileName(meta.fileName));
        await fsp.access(candidate);
        filePath = candidate;
      }
      const restored: StagedUpload = {
        id,
        profileId,
        dir,
        fileName: sanitizeFileName(meta.fileName),
        filePath,
        folderFiles,
        inspection: meta.inspection,
      };
      this.staged.set(id, restored);
      return restored;
    } catch {
      return null;
    }
  }

  async initChunkedUpload(
    profile: Profile,
    input: {
      fileName: string;
      sizeBytes: number;
      chunkSize?: number;
      gameSlug?: string | null;
      adapterId?: string | null;
      installRoot?: string | null;
      projectId?: string | null;
    },
  ): Promise<{ uploadId: string; chunkSize: number; totalChunks: number }> {
    const sizeBytes = Number(input.sizeBytes);
    if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) fail(400, "EMPTY_UPLOAD", "The uploaded file is empty");
    if (sizeBytes > MAX_UPLOAD_BYTES) fail(413, "UPLOAD_TOO_LARGE", "Uploads are limited to 200 MB");
    const requestedChunk = Number(input.chunkSize ?? DEFAULT_CHUNK_SIZE);
    const chunkSize = Number.isFinite(requestedChunk)
      ? Math.max(MIN_CHUNK_SIZE, Math.min(MAX_CHUNK_SIZE, Math.floor(requestedChunk)))
      : DEFAULT_CHUNK_SIZE;
    const totalChunks = Math.ceil(sizeBytes / chunkSize);
    const uploadId = crypto.randomUUID();
    const dir = this.chunkedDir(profile.id, uploadId);
    await fsp.mkdir(dir, { recursive: true });
    const meta: ChunkedUploadMeta = {
      id: uploadId,
      profileId: profile.id,
      dir,
      fileName: sanitizeFileName(input.fileName),
      sizeBytes,
      chunkSize,
      totalChunks,
      receivedChunks: [],
      gameSlug: input.gameSlug?.trim() || null,
      adapterId: input.adapterId?.trim() || null,
      installRoot: input.installRoot?.trim() || null,
      projectId: input.projectId?.trim() || null,
      createdAt: nowIso(),
    };
    await fsp.writeFile(path.join(dir, ".meta.json"), JSON.stringify(meta, null, 2), "utf8");
    this.chunked.set(uploadId, meta);
    return { uploadId, chunkSize, totalChunks };
  }

  private async getChunkedMeta(profile: Profile, uploadId: string): Promise<ChunkedUploadMeta> {
    const cached = this.chunked.get(uploadId);
    if (cached && cached.profileId === profile.id) return cached;
    if (/^[a-zA-Z0-9_-]{8,80}$/.test(uploadId)) {
      const dir = this.chunkedDir(profile.id, uploadId);
      try {
        const meta = JSON.parse(await fsp.readFile(path.join(dir, ".meta.json"), "utf8")) as ChunkedUploadMeta;
        if (meta && meta.id === uploadId && meta.profileId === profile.id) {
          this.chunked.set(uploadId, meta);
          return meta;
        }
      } catch {
        // fall through
      }
    }
    fail(404, "UPLOAD_NOT_FOUND", "Upload session not found or expired");
  }

  async writeChunk(
    profile: Profile,
    uploadId: string,
    index: number,
    buffer: Buffer,
  ): Promise<{ ok: true; index: number; receivedChunks: number; totalChunks: number }> {
    const meta = await this.getChunkedMeta(profile, uploadId);
    if (!Number.isInteger(index) || index < 0 || index >= meta.totalChunks) {
      fail(400, "INVALID_CHUNK_INDEX", `Chunk index must be between 0 and ${meta.totalChunks - 1}`);
    }
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) fail(400, "EMPTY_CHUNK", "Uploaded chunk is empty");
    if (buffer.length > meta.chunkSize + 1024) fail(413, "CHUNK_TOO_LARGE", "Chunk exceeds the configured chunk size");
    const chunkPath = path.join(meta.dir, `part-${String(index).padStart(6, "0")}.bin`);
    await fsp.writeFile(chunkPath, buffer);
    if (!meta.receivedChunks.includes(index)) {
      meta.receivedChunks.push(index);
      meta.receivedChunks.sort((a, b) => a - b);
      await fsp.writeFile(path.join(meta.dir, ".meta.json"), JSON.stringify(meta, null, 2), "utf8");
    }
    return { ok: true, index, receivedChunks: meta.receivedChunks.length, totalChunks: meta.totalChunks };
  }

  async completeChunkedUpload(profile: Profile, uploadId: string): Promise<UploadInspection> {
    const meta = await this.getChunkedMeta(profile, uploadId);
    const parts: Buffer[] = [];
    let total = 0;
    for (let i = 0; i < meta.totalChunks; i += 1) {
      const chunkPath = path.join(meta.dir, `part-${String(i).padStart(6, "0")}.bin`);
      let part: Buffer;
      try {
        part = await fsp.readFile(chunkPath);
      } catch {
        fail(400, "MISSING_CHUNK", `Upload is incomplete: missing chunk ${i + 1} of ${meta.totalChunks}`);
      }
      total += part.length;
      if (total > MAX_UPLOAD_BYTES) {
        await this.abortChunkedUpload(profile, uploadId).catch(() => undefined);
        fail(413, "UPLOAD_TOO_LARGE", "Uploads are limited to 200 MB");
      }
      parts.push(part);
    }
    const assembled = Buffer.concat(parts, total);
    const inspection = await this.inspectBuffer(profile, {
      fileName: meta.fileName,
      buffer: assembled,
      gameSlug: meta.gameSlug,
      adapterId: meta.adapterId,
      installRoot: meta.installRoot,
      projectId: meta.projectId,
    });
    await this.abortChunkedUpload(profile, uploadId).catch(() => undefined);
    return inspection;
  }

  async abortChunkedUpload(profile: Profile, uploadId: string): Promise<void> {
    const meta = this.chunked.get(uploadId);
    if (meta && meta.profileId !== profile.id) fail(404, "UPLOAD_NOT_FOUND", "Upload session not found");
    this.chunked.delete(uploadId);
    if (/^[a-zA-Z0-9_-]{8,80}$/.test(uploadId)) {
      await fsp.rm(this.chunkedDir(profile.id, uploadId), { recursive: true, force: true }).catch(() => undefined);
    }
  }

  private duplicatesFor(profile: Profile, sha: string, name: string): UploadDuplicate[] {
    const out: UploadDuplicate[] = [];
    const normalized = name.trim().toLowerCase();
    for (const project of this.store.getModProjects(profile.id)) {
      if (project.sourceHash && project.sourceHash === sha) {
        out.push({ projectId: project.id, name: project.name, slug: project.slug, reason: "hash" });
      } else if (normalized && (project.name.trim().toLowerCase() === normalized || project.slug === slugify(name))) {
        out.push({ projectId: project.id, name: project.name, slug: project.slug, reason: "name" });
      }
    }
    return out;
  }

  private baseInspection(
    profile: Profile,
    input: {
      id: string;
      fileName: string;
      sizeBytes: number;
      sha: string;
      kind: UploadInspection["kind"];
      supported: boolean;
      executable: boolean;
      archive: UploadInspection["archive"];
      detectedAdapterId: string | null;
      suggestedGameSlug: string | null;
      suggestedName: string;
      suggestedInstallRoot: string | null;
      warnings: string[];
      errors: string[];
      safeFallback: string | null;
    },
  ): UploadInspection {
    const duplicates = this.duplicatesFor(profile, input.sha, input.suggestedName);
    const warnings = [...input.warnings];
    if (duplicates.length > 0) {
      warnings.push(`Possible duplicate of ${duplicates.map((d) => d.name).join(", ")}.`);
    }
    return {
      id: input.id,
      fileName: input.fileName,
      sizeBytes: input.sizeBytes,
      sha256: input.sha,
      kind: input.kind,
      supported: input.supported,
      executable: input.executable,
      archive: input.archive,
      detectedAdapterId: input.detectedAdapterId,
      suggestedGameSlug: input.suggestedGameSlug,
      suggestedName: input.suggestedName,
      suggestedInstallRoot: input.suggestedInstallRoot,
      duplicates,
      warnings,
      errors: input.errors,
      canImport: input.supported && input.errors.length === 0,
      safeFallback: input.safeFallback,
      createdAt: nowIso(),
    };
  }

  async inspectBuffer(
    profile: Profile,
    input: {
      fileName: string;
      buffer: Buffer;
      gameSlug?: string | null;
      adapterId?: string | null;
      installRoot?: string | null;
      projectId?: string | null;
    },
  ): Promise<UploadInspection> {
    if (!Buffer.isBuffer(input.buffer) || input.buffer.length === 0) fail(400, "EMPTY_UPLOAD", "The uploaded file is empty");
    if (input.buffer.length > MAX_UPLOAD_BYTES) fail(413, "UPLOAD_TOO_LARGE", "Uploads are limited to 200 MB");
    const fileName = sanitizeFileName(input.fileName);
    const ext = extensionOf(fileName);
    const sha = sha256(input.buffer);
    const id = crypto.randomUUID();
    const dir = this.uploadDir(profile.id, id);
    await fsp.mkdir(dir, { recursive: true });
    const filePath = path.join(dir, fileName);
    await fsp.writeFile(filePath, input.buffer);

    let projectGameSlug: string | null = null;
    if (input.projectId) {
      const project = this.store.findModProject(profile.id, input.projectId);
      if (project) projectGameSlug = project.gameSlug;
    }
    const requestedGame = input.gameSlug?.trim() || projectGameSlug || null;
    const warnings: string[] = [];
    const errors: string[] = [];
    let kind: UploadInspection["kind"] = "unsupported";
    let supported = false;
    let executable = isExecutableName(fileName);
    let archive: UploadInspection["archive"] = null;
    let detectedAdapterId: string | null = null;
    let suggestedName = path.basename(fileName, ext) || "Imported Mod";
    let suggestedGameSlug = requestedGame;
    let suggestedRoot = input.installRoot?.trim() || null;
    let safeFallback: string | null = null;

    if (UNSUPPORTED_ARCHIVES.has(ext)) {
      kind = "unsupported";
      supported = false;
      safeFallback = "This archive format cannot be inspected locally. Extract it and upload the folder or a .zip archive.";
      errors.push(safeFallback);
    } else if (ZIP_LIKE.has(ext)) {
      let zip: AdmZip | null = null;
      try {
        zip = new AdmZip(input.buffer);
      } catch {
        errors.push("The file is not a valid ZIP archive.");
      }
      if (zip) {
        const allEntries = zip.getEntries();
        const entries = allEntries.filter((entry) => !entry.isDirectory);
        if (entries.length === 0) errors.push("The archive has no files.");
        if (entries.length > MAX_ARCHIVE_ENTRIES) errors.push(`The archive has more than ${MAX_ARCHIVE_ENTRIES} files.`);
        let total = 0;
        const names: string[] = [];
        const validEntries: (typeof entries)[number][] = [];
        const preview: UploadEntryPreview[] = [];
        for (const entry of entries) {
          const rel = normalizeRelativePath(entry.entryName);
          if (!rel) {
            errors.push(`Archive contains an unsafe path: ${entry.entryName}`);
            continue;
          }
          try {
            assertZipEntrySafe(entry, ZIP_LIMITS);
          } catch (err) {
            errors.push(err instanceof Error ? err.message : `Archive entry is too large: ${entry.entryName}`);
            continue;
          }
          const declaredSize = declaredZipEntrySize(entry);
          total += declaredSize;
          names.push(rel);
          validEntries.push(entry);
          if (preview.length < 200) {
            preview.push({ path: rel, sizeBytes: declaredSize, kind: "file", executable: isExecutableName(rel) });
          }
        }
        if (total > MAX_ARCHIVE_UNCOMPRESSED) errors.push("The archive expands to more than 100 MB.");
        const root = commonRoot(names);
        const stripped = names.map((name) => (root && name.startsWith(`${root}/`) ? name.slice(root.length + 1) : name));
        const entryByStripped = new Map<string, (typeof entries)[number]>();
        for (let i = 0; i < stripped.length; i += 1) {
          if (!entryByStripped.has(stripped[i])) entryByStripped.set(stripped[i], validEntries[i]);
        }
        const readZipText = (rel: string): string | null => {
          const lowerRel = rel.toLowerCase();
          const key = [...entryByStripped.keys()].find((name) => name.toLowerCase() === lowerRel || name.toLowerCase() === `package/${lowerRel}` || name.toLowerCase().endsWith(`/${lowerRel}`));
          const entry = key ? entryByStripped.get(key) : undefined;
          if (!entry) return null;
          try {
            return readZipEntrySafe(entry, ZIP_LIMITS).toString("utf8");
          } catch {
            return null;
          }
        };
        const manifest = readManifestFromZip(zip, stripped);
        const smapi = readSmapiManifestFromZip(zip, stripped);
        const hasMinecraftPack = stripped.some((name) => name === "pack.mcmeta" || name === "package/pack.mcmeta");
        const hasCsproj = stripped.some((name) => name.endsWith(".csproj"));
        const manifestAdapter = typeof manifest?.adapterId === "string" ? manifest.adapterId : null;
        if (manifest) {
          kind = "project-archive";
          detectedAdapterId = manifestAdapter && getAdapterById(manifestAdapter) ? manifestAdapter : "generic-overlay";
          if (typeof manifest.name === "string" && manifest.name.trim()) suggestedName = manifest.name.trim().slice(0, 80);
          if (typeof manifest.installRoot === "string" && manifest.installRoot.trim()) suggestedRoot = manifest.installRoot.trim();
          if (typeof manifest.gameSlug === "string" && manifest.gameSlug.trim()) suggestedGameSlug = requestedGame || manifest.gameSlug.trim();
        } else if (hasMinecraftPack) {
          kind = "archive";
          detectedAdapterId = "minecraft-resourcepack";
          suggestedGameSlug = requestedGame || "minecraft-java";
          suggestedRoot = suggestedRoot || "resourcepacks";
          warnings.push("Detected a Minecraft Java resource pack (pack.mcmeta). It will be imported as a Minecraft project.");
        } else if (smapi) {
          kind = "archive";
          if (hasCsproj) {
            detectedAdapterId = "stardew-smapi";
            suggestedGameSlug = requestedGame || "stardew-valley";
            suggestedRoot = suggestedRoot || "Mods";
            warnings.push("Detected a Stardew Valley SMAPI C# project.");
          } else {
            detectedAdapterId = "generic-overlay";
            suggestedGameSlug = requestedGame || "stardew-valley";
            suggestedRoot = suggestedRoot || "Mods";
            warnings.push("Detected a prebuilt SMAPI mod (manifest.json + DLL). It will be imported as a generic overlay into Mods/<slug>/.");
          }
          if (typeof smapi.Name === "string" && smapi.Name.trim()) suggestedName = smapi.Name.trim().slice(0, 80);
        } else {
          const detected = detectContentAdapter(stripped, requestedGame, readZipText);
          if (detected) {
            kind = "archive";
            detectedAdapterId = detected.adapterId;
            suggestedGameSlug = requestedGame || detected.gameSlug;
            suggestedRoot = suggestedRoot || detected.installRoot;
            if (detected.name && detected.name.trim()) suggestedName = detected.name.trim().slice(0, 80);
            warnings.push(detected.warning);
          } else {
            kind = ext === ".zip" ? "archive" : "mod-file";
            detectedAdapterId = "generic-overlay";
            warnings.push("No MashForge or game-specific manifest was found. The archive will be imported as a generic overlay project.");
          }
        }
        if (adapterForGameSlug(requestedGame) === "unsupported-content-restricted") {
          detectedAdapterId = "unsupported-content-restricted";
          errors.push("Counter-Strike 2 and Counter-Strike use official/Workshop content; MashForge does not import arbitrary mods for this game.");
        }
        if (preview.some((entry) => entry.executable)) {
          warnings.push("The archive contains executable or script files. They are stored as project files and are never executed automatically.");
        }
        if (root) warnings.push(`The archive has a single top-level folder "${root}"; it will be stripped on import.`);
        archive = {
          format: "zip",
          entryCount: entries.length,
          totalBytes: total,
          root,
          entries: preview,
          hasManifest: Boolean(manifest),
          hasMinecraftPack,
          hasSmapiManifest: Boolean(smapi),
        };
        supported = errors.length === 0;
      }
    } else {
      kind = classifySingleFile(fileName, input.buffer);
      if (kind === "unsupported") {
        supported = false;
        safeFallback = "This file type is not recognized as a mod, archive, texture, configuration, or localization file. It was kept local and was not imported.";
        errors.push(safeFallback);
      } else {
        supported = true;
        const extLower = extensionOf(fileName);
        detectedAdapterId = adapterForDetected(input.adapterId || null, suggestedGameSlug);
        if (kind === "texture" && (suggestedGameSlug === "minecraft-java" || suggestedGameSlug === "minecraft")) {
          detectedAdapterId = "minecraft-resourcepack";
        }
        if (kind === "localization" && (suggestedGameSlug === "minecraft-java" || suggestedGameSlug === "minecraft")) {
          detectedAdapterId = "minecraft-resourcepack";
        }
        if (extLower === ".tmod") {
          suggestedGameSlug = suggestedGameSlug || "terraria";
          detectedAdapterId = "terraria-tmodloader";
        } else if (extLower === ".pak" && (!suggestedGameSlug || suggestedGameSlug === "baldurs-gate-3" || suggestedGameSlug === "bg3")) {
          suggestedGameSlug = suggestedGameSlug || "baldurs-gate-3";
          detectedAdapterId = "bg3-pak";
        } else if ([".esp", ".esm", ".esl"].includes(extLower)) {
          detectedAdapterId = "bethesda-data";
        } else if ([".reds", ".archive", ".xl", ".tweak"].includes(extLower)) {
          detectedAdapterId = "cyberpunk2077";
        } else if (extLower === ".asi") {
          detectedAdapterId = "gta5-scripts";
        }
        if (detectedAdapterId === "unsupported-content-restricted") {
          supported = false;
          errors.push("Counter-Strike 2 and Counter-Strike use official/Workshop content; MashForge does not import arbitrary mods for this game.");
        }
        if (executable) warnings.push("This is an executable or script file. It is stored as a project file and is never executed automatically.");
        if (!suggestedGameSlug) warnings.push("Choose the game this file belongs to before importing.");
        archive = {
          format: "single",
          entryCount: 1,
          totalBytes: input.buffer.length,
          root: "",
          entries: [{ path: fileName, sizeBytes: input.buffer.length, kind: "file", executable }],
          hasManifest: false,
          hasMinecraftPack: fileName.toLowerCase() === "pack.mcmeta",
          hasSmapiManifest: false,
        };
      }
    }

    if (detectedAdapterId && !suggestedRoot) suggestedRoot = suggestedInstallRoot(detectedAdapterId, suggestedGameSlug);
    if (detectedAdapterId === "generic-overlay") {
      warnings.push("Generic overlay only works if the game loads files from the selected install folder. No game-specific loader is assumed.");
    }
    if (input.adapterId && getAdapterById(input.adapterId) && detectedAdapterId !== input.adapterId) {
      detectedAdapterId = input.adapterId;
      suggestedRoot = suggestedInstallRoot(detectedAdapterId, suggestedGameSlug, suggestedRoot);
    }
    if (detectedAdapterId === "unsupported-content-restricted") {
      supported = false;
      if (!errors.some((message) => message.includes("Counter-Strike"))) {
        errors.push("Counter-Strike 2 and Counter-Strike use official/Workshop content; MashForge does not import arbitrary mods for this game.");
      }
    }

    const inspection = this.baseInspection(profile, {
      id,
      fileName,
      sizeBytes: input.buffer.length,
      sha,
      kind,
      supported,
      executable,
      archive,
      detectedAdapterId,
      suggestedGameSlug,
      suggestedName,
      suggestedInstallRoot: suggestedRoot,
      warnings,
      errors,
      safeFallback,
    });
    const staged: StagedUpload = { id, profileId: profile.id, dir, fileName, filePath, folderFiles: null, inspection };
    this.staged.set(id, staged);
    await this.persistStagedMeta(staged);
    return inspection;
  }

  async inspectFolder(
    profile: Profile,
    input: { name: string; files: { path: string; base64: string }[]; gameSlug?: string | null; adapterId?: string | null; installRoot?: string | null; projectId?: string | null },
  ): Promise<UploadInspection> {
    if (!Array.isArray(input.files) || input.files.length === 0) fail(400, "EMPTY_UPLOAD", "The folder is empty");
    if (input.files.length > MAX_FOLDER_FILES) fail(413, "UPLOAD_TOO_LARGE", `Folders are limited to ${MAX_FOLDER_FILES} files`);
    const id = crypto.randomUUID();
    const dir = this.uploadDir(profile.id, id);
    await fsp.mkdir(dir, { recursive: true });
    const folderFiles: { path: string; buffer: Buffer }[] = [];
    let total = 0;
    const errors: string[] = [];
    const warnings: string[] = [];
    const preview: UploadEntryPreview[] = [];
    for (const file of input.files) {
      const rel = normalizeRelativePath(file.path);
      if (!rel) {
        errors.push(`Unsafe path in folder: ${file.path}`);
        continue;
      }
      const buffer = Buffer.from(file.base64 || "", "base64");
      total += buffer.length;
      if (total > MAX_ARCHIVE_UNCOMPRESSED) {
        errors.push("The folder expands to more than 100 MB.");
        break;
      }
      const target = safeJoin(dir, rel);
      await fsp.mkdir(path.dirname(target), { recursive: true });
      await fsp.writeFile(target, buffer);
      folderFiles.push({ path: rel, buffer });
      if (preview.length < 200) preview.push({ path: rel, sizeBytes: buffer.length, kind: "file", executable: isExecutableName(rel) });
    }
    if (folderFiles.length === 0) errors.push("The folder has no readable files.");
    const names = folderFiles.map((file) => file.path);
    const root = commonRoot(names);
    const stripped = names.map((name) => (root && name.startsWith(`${root}/`) ? name.slice(root.length + 1) : name));
    const folderByStripped = new Map<string, Buffer>();
    for (let i = 0; i < stripped.length; i += 1) {
      if (!folderByStripped.has(stripped[i])) folderByStripped.set(stripped[i], folderFiles[i].buffer);
    }
    const readFolderText = (rel: string): string | null => {
      const lowerRel = rel.toLowerCase();
      const key = [...folderByStripped.keys()].find((name) => name.toLowerCase() === lowerRel || name.toLowerCase() === `package/${lowerRel}` || name.toLowerCase().endsWith(`/${lowerRel}`));
      const buffer = key ? folderByStripped.get(key) : undefined;
      return buffer ? buffer.toString("utf8") : null;
    };
    const hasMinecraftPack = stripped.some((name) => name === "pack.mcmeta" || name === "package/pack.mcmeta");
    const hasManifest = stripped.some((name) => name === "mashforge.mod.json" || name === "package/mashforge.mod.json");
    const manifestFile = folderFiles.find((file) => {
      const rel = root && file.path.startsWith(`${root}/`) ? file.path.slice(root.length + 1) : file.path;
      return rel === "mashforge.mod.json" || rel === "package/mashforge.mod.json";
    });
    let manifest: Record<string, unknown> | null = null;
    if (manifestFile) {
      try {
        const parsed = JSON.parse(manifestFile.buffer.toString("utf8")) as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) manifest = parsed as Record<string, unknown>;
      } catch {
        // ignore malformed manifest
      }
    }
    const smapiFile = folderFiles.find((file) => {
      const rel = root && file.path.startsWith(`${root}/`) ? file.path.slice(root.length + 1) : file.path;
      return rel === "manifest.json" || rel === "package/manifest.json";
    });
    let smapi: Record<string, unknown> | null = null;
    if (smapiFile) {
      try {
        const parsed = JSON.parse(smapiFile.buffer.toString("utf8")) as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          const obj = parsed as Record<string, unknown>;
          if (typeof obj.UniqueID === "string" || typeof obj.EntryDll === "string") smapi = obj;
        }
      } catch {
        // ignore
      }
    }
    const hasCsproj = stripped.some((name) => name.endsWith(".csproj"));
    let projectGameSlug: string | null = null;
    if (input.projectId) {
      const project = this.store.findModProject(profile.id, input.projectId);
      if (project) projectGameSlug = project.gameSlug;
    }
    let detectedAdapterId = "generic-overlay";
    let suggestedGameSlug = input.gameSlug?.trim() || projectGameSlug || null;
    let suggestedName = input.name.trim().slice(0, 80) || "Imported Folder";
    let suggestedRoot = input.installRoot?.trim() || null;
    if (manifest) {
      const manifestAdapter = typeof manifest.adapterId === "string" ? manifest.adapterId : null;
      if (manifestAdapter && getAdapterById(manifestAdapter)) detectedAdapterId = manifestAdapter;
      if (typeof manifest.name === "string" && manifest.name.trim()) suggestedName = manifest.name.trim().slice(0, 80);
      if (typeof manifest.installRoot === "string" && manifest.installRoot.trim()) suggestedRoot = manifest.installRoot.trim();
      if (typeof manifest.gameSlug === "string" && manifest.gameSlug.trim()) suggestedGameSlug = suggestedGameSlug || manifest.gameSlug.trim();
    } else if (hasMinecraftPack) {
      detectedAdapterId = "minecraft-resourcepack";
      suggestedGameSlug = suggestedGameSlug || "minecraft-java";
      suggestedRoot = suggestedRoot || "resourcepacks";
      warnings.push("Detected a Minecraft Java resource pack (pack.mcmeta).");
    } else if (smapi) {
      if (hasCsproj) {
        detectedAdapterId = "stardew-smapi";
        suggestedGameSlug = suggestedGameSlug || "stardew-valley";
        suggestedRoot = suggestedRoot || "Mods";
      } else {
        detectedAdapterId = "generic-overlay";
        suggestedGameSlug = suggestedGameSlug || "stardew-valley";
        suggestedRoot = suggestedRoot || "Mods";
        warnings.push("Detected a prebuilt SMAPI mod; it will be imported as a generic overlay into Mods/<slug>/.");
      }
      if (typeof smapi.Name === "string" && smapi.Name.trim()) suggestedName = smapi.Name.trim().slice(0, 80);
    } else {
      const detected = detectContentAdapter(stripped, suggestedGameSlug, readFolderText);
      if (detected) {
        detectedAdapterId = detected.adapterId;
        suggestedGameSlug = suggestedGameSlug || detected.gameSlug;
        suggestedRoot = suggestedRoot || detected.installRoot;
        if (detected.name && detected.name.trim()) suggestedName = detected.name.trim().slice(0, 80);
        warnings.push(detected.warning);
      } else {
        warnings.push("No MashForge or game-specific manifest was found. The folder will be imported as a generic overlay project.");
      }
    }
    if (preview.some((entry) => entry.executable)) warnings.push("The folder contains executable or script files. They are stored as project files and are never executed automatically.");
    if (root) warnings.push(`The folder has a single top-level folder "${root}"; it will be stripped on import.`);
    if (detectedAdapterId === "generic-overlay") warnings.push("Generic overlay only works if the game loads files from the selected install folder.");
    if (!suggestedRoot) suggestedRoot = suggestedInstallRoot(detectedAdapterId, suggestedGameSlug);
    if (input.adapterId && getAdapterById(input.adapterId)) {
      detectedAdapterId = input.adapterId;
      suggestedRoot = suggestedInstallRoot(detectedAdapterId, suggestedGameSlug, suggestedRoot);
    }
    if (adapterForGameSlug(suggestedGameSlug) === "unsupported-content-restricted" || detectedAdapterId === "unsupported-content-restricted") {
      detectedAdapterId = "unsupported-content-restricted";
      if (!errors.some((message) => message.includes("Counter-Strike"))) {
        errors.push("Counter-Strike 2 and Counter-Strike use official/Workshop content; MashForge does not import arbitrary mods for this game.");
      }
    }
    const zip = new AdmZip();
    for (const file of folderFiles) zip.addFile(file.path, file.buffer);
    const zipBuffer = zip.toBuffer();
    const sha = sha256(zipBuffer);
    const inspection = this.baseInspection(profile, {
      id,
      fileName: `${sanitizeFileName(input.name || "folder")}.zip`,
      sizeBytes: total,
      sha,
      kind: hasManifest ? "project-archive" : "folder",
      supported: errors.length === 0,
      executable: preview.some((entry) => entry.executable),
      archive: {
        format: "folder",
        entryCount: folderFiles.length,
        totalBytes: total,
        root,
        entries: preview,
        hasManifest,
        hasMinecraftPack,
        hasSmapiManifest: Boolean(smapi),
      },
      detectedAdapterId,
      suggestedGameSlug,
      suggestedName,
      suggestedInstallRoot: suggestedRoot,
      warnings,
      errors,
      safeFallback: null,
    });
    const staged: StagedUpload = { id, profileId: profile.id, dir, fileName: `${sanitizeFileName(input.name || "folder")}.zip`, filePath: null, folderFiles, inspection };
    this.staged.set(id, staged);
    await this.persistStagedMeta(staged);
    return inspection;
  }

  getStaged(profile: Profile, id: string): StagedUpload {
    const staged = this.staged.get(id);
    if (!staged || staged.profileId !== profile.id) fail(404, "UPLOAD_NOT_FOUND", "Upload preview not found or expired");
    return staged;
  }

  async getStagedAsync(profile: Profile, id: string): Promise<StagedUpload> {
    const staged = this.staged.get(id);
    if (staged && staged.profileId === profile.id) return staged;
    const restored = await this.tryLoadStagedFromDisk(profile.id, id);
    if (!restored) fail(404, "UPLOAD_NOT_FOUND", "Upload preview not found or expired");
    return restored;
  }

  async commit(profile: Profile, id: string, input: UploadCommitInput): Promise<UploadCommitResult> {
    const staged = await this.getStagedAsync(profile, id);
    const inspection = staged.inspection;
    if (!inspection.canImport) fail(400, "UPLOAD_NOT_IMPORTABLE", inspection.errors.join(" ") || "This upload cannot be imported");
    const gameSlug = input.gameSlug?.trim();
    if (!gameSlug) fail(400, "INVALID_INPUT", "gameSlug is required");
    const adapterId = input.adapterId && getAdapterById(input.adapterId) ? input.adapterId : inspection.detectedAdapterId || "generic-overlay";
    const name = (input.name || inspection.suggestedName || "Imported Mod").trim().slice(0, 80);
    const installRoot = input.installRoot?.trim() || inspection.suggestedInstallRoot || undefined;
    const mode = input.mode || (input.projectId ? "add-to-project" : "new-project");

    if (mode === "add-to-project") {
      if (!input.projectId) fail(400, "INVALID_INPUT", "projectId is required to add files to a project");
      const files = await this.filesForStaged(staged);
      const result = await this.mods.addFilesToProject(profile, input.projectId, files, {
        sourceHash: inspection.sha256,
        importedFrom: staged.fileName,
        adapterId,
        installRoot,
      });
      await this.store.flushNow();
      await this.cleanup(staged);
      return { project: result.project, addedFiles: result.addedFiles, mode: "add-to-project" };
    }

    let project: ModProject;
    if (staged.folderFiles) {
      const zip = new AdmZip();
      for (const file of staged.folderFiles) zip.addFile(file.path, file.buffer);
      const buffer = zip.toBuffer();
      project = await this.mods.importProject(profile, {
        name,
        gameSlug,
        archiveBase64: buffer.toString("base64"),
        adapterId,
        installRoot,
        sourceHash: inspection.sha256,
        importedFrom: staged.fileName,
        wrapPackageInSlug: adapterId === "generic-overlay" && inspection.archive?.hasSmapiManifest && !inspection.archive?.entries.some((entry) => entry.path.endsWith(".csproj")),
      });
    } else if (inspection.archive?.format === "single" && staged.filePath) {
      const buffer = await fsp.readFile(staged.filePath);
      project = await this.mods.createFileProject(profile, {
        name,
        gameSlug,
        adapterId,
        installRoot,
        fileName: staged.fileName,
        buffer,
        kind: inspection.kind,
        sourceHash: inspection.sha256,
        importedFrom: staged.fileName,
      });
    } else if (staged.filePath) {
      project = await this.mods.importProject(profile, {
        name,
        gameSlug,
        archivePath: staged.filePath,
        adapterId,
        installRoot,
        sourceHash: inspection.sha256,
        importedFrom: staged.fileName,
        wrapPackageInSlug: adapterId === "generic-overlay" && inspection.archive?.hasSmapiManifest && !inspection.archive?.entries.some((entry) => entry.path.endsWith(".csproj")),
      });
    } else {
      fail(400, "UPLOAD_NOT_IMPORTABLE", "The staged upload has no file data");
    }
    await this.store.flushNow();
    await this.cleanup(staged);
    return { project, mode: "new-project" };
  }

  private async filesForStaged(staged: StagedUpload): Promise<{ path: string; buffer: Buffer }[]> {
    if (staged.folderFiles) {
      const root = staged.inspection.archive?.root || "";
      return staged.folderFiles.map((file) => ({
        path: root && file.path.startsWith(`${root}/`) ? file.path.slice(root.length + 1) : file.path,
        buffer: file.buffer,
      }));
    }
    if (!staged.filePath) return [];
    const buffer = await fsp.readFile(staged.filePath);
    const ext = extensionOf(staged.fileName);
    if (ZIP_LIKE.has(ext)) {
      try {
        const zip = new AdmZip(buffer);
        const entries = zip.getEntries().filter((entry) => !entry.isDirectory);
        const pairs = entries
          .map((entry) => ({ entry, rel: normalizeRelativePath(entry.entryName) }))
          .filter((pair): pair is { entry: (typeof entries)[number]; rel: string } => Boolean(pair.rel));
        const names = pairs.map((pair) => pair.rel);
        const root = commonRoot(names);
        return pairs.map(({ entry, rel }) => ({
          path: root && rel.startsWith(`${root}/`) ? rel.slice(root.length + 1) : rel,
          buffer: readZipEntrySafe(entry, ZIP_LIMITS),
        }));
      } catch {
        // fall through to single file
      }
    }
    return [{ path: staged.fileName, buffer }];
  }

  private async cleanup(staged: StagedUpload): Promise<void> {
    this.staged.delete(staged.id);
    await fsp.rm(staged.dir, { recursive: true, force: true }).catch(() => undefined);
  }

  async discard(profile: Profile, id: string): Promise<void> {
    const staged = await this.getStagedAsync(profile, id);
    await this.cleanup(staged);
  }
}
