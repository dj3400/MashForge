import crypto from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";
import AdmZip from "adm-zip";
import type {
  AdapterCompatibility,
  AdapterInfo,
  Game,
  LaunchResult,
  Mashup,
  ModBuildResult,
  ModInstallRecord,
  ModManifest,
  ModProject,
  ModProjectEvent,
  ModProjectFile,
  ModProjectReleaseArtifact,
  ModProjectRevision,
  ModValidationResult,
  Profile,
} from "../shared/types";
import { getAdapterById, getAdapterForGame, getAdapterForProject, listAdapters as listAdapterInfos } from "./adapters";
import { defaultInstallRoot } from "./adapters/generic";
import type { AdapterContext, AdapterInstallResult, GameAdapter } from "./adapters/types";
import { buildDraftMashup } from "./create";
import { fail, nowIso, slugify } from "./http";
import { resolveGame } from "./library";
import type { ScanRoots } from "./gameScan";
import type { Store } from "./store";
import { copyDir, listFilesRecursive, normalizeRelativePath, pathExists, removeDir, safeJoin } from "./adapters/util";
import { assertZipEntrySafe, declaredZipEntrySize, readZipEntrySafe } from "./zip";

export interface ModManagerOptions {
  store: Store;
  dataDir: string;
  scanRoots?: ScanRoots;
}

export interface CreateProjectInput {
  name: string;
  description?: string;
  brief?: string;
  gameSlug: string;
  version?: string;
  templateId?: string;
  modType?: string;
}

export interface UpdateProjectInput {
  name?: string;
  description?: string;
  version?: string;
  changelog?: string;
  tags?: string[];
  gameVersion?: string | null;
  loader?: string | null;
  license?: string | null;
  sourceUrl?: string | null;
  compatibility?: string[];
  buildConfig?: { reproducible?: boolean; [key: string]: unknown };
  dependencies?: ModManifest["dependencies"];
}

export interface ImportProjectInput {
  name?: string;
  gameSlug: string;
  archivePath?: string;
  archiveBase64?: string;
  installRoot?: string;
  adapterId?: string;
  sourceHash?: string;
  importedFrom?: string;
  wrapPackageInSlug?: boolean;
}

export interface CreateFileProjectInput {
  name: string;
  gameSlug: string;
  adapterId?: string;
  installRoot?: string;
  fileName: string;
  buffer: Buffer;
  kind: string;
  sourceHash?: string;
  importedFrom?: string;
}

const MAX_IMPORT_ENTRIES = 2000;
const MAX_IMPORT_BYTES = 100 * 1024 * 1024;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const ZIP_LIMITS = { maxTotalBytes: MAX_IMPORT_BYTES, maxSingleBytes: MAX_IMPORT_BYTES, maxRatio: 500 };

function commonRoot(entries: string[]): string {
  if (entries.length === 0) return "";
  const first = entries[0].split("/")[0];
  if (!first) return "";
  return entries.every((entry) => entry.split("/")[0] === first) ? first : "";
}

function manifestFromFile(project: ModProject, raw: unknown): ModManifest | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (obj.schemaVersion !== 1) return null;
  if (typeof obj.id !== "string" || typeof obj.name !== "string" || typeof obj.gameSlug !== "string") return null;
  if (typeof obj.adapterId !== "string" || !Array.isArray(obj.files)) return null;
  const author = obj.author && typeof obj.author === "object" ? (obj.author as Record<string, unknown>) : {};
  return {
    schemaVersion: 1,
    id: obj.id,
    name: obj.name,
    version: typeof obj.version === "string" ? obj.version : project.version,
    gameSlug: obj.gameSlug,
    adapterId: obj.adapterId,
    description: typeof obj.description === "string" ? obj.description : project.description,
    author: {
      id: typeof author.id === "string" ? author.id : project.authorId,
      name: typeof author.name === "string" ? author.name : project.authorName,
      handle: typeof author.handle === "string" ? author.handle : "",
    },
    dependencies: Array.isArray(obj.dependencies)
      ? obj.dependencies
          .filter((d): d is Record<string, unknown> => Boolean(d) && typeof d === "object")
          .map((d) => ({
            id: typeof d.id === "string" ? d.id : "",
            name: typeof d.name === "string" ? d.name : undefined,
            version: typeof d.version === "string" ? d.version : null,
            optional: Boolean(d.optional),
            projectId: typeof d.projectId === "string" ? d.projectId : null,
          }))
          .filter((d) => d.id)
      : [],
    files: obj.files
      .filter((f): f is Record<string, unknown> => Boolean(f) && typeof f === "object")
      .map((f) => ({
        source: typeof f.source === "string" ? f.source : "package",
        target: typeof f.target === "string" ? f.target : ".",
        kind: f.kind === "file" ? "file" : "directory",
        optional: Boolean(f.optional),
      })),
    installRoot: typeof obj.installRoot === "string" ? obj.installRoot : null,
    launch: obj.launch && typeof obj.launch === "object" ? (obj.launch as ModManifest["launch"]) : undefined,
    capabilities: Array.isArray(obj.capabilities) ? obj.capabilities.filter((c): c is string => typeof c === "string") : undefined,
    loader: typeof obj.loader === "string" ? obj.loader : null,
    gameVersion: typeof obj.gameVersion === "string" ? obj.gameVersion : null,
    loadOrder: typeof obj.loadOrder === "number" && Number.isFinite(obj.loadOrder) ? obj.loadOrder : null,
    modType: typeof obj.modType === "string" ? obj.modType : null,
    templateId: typeof obj.templateId === "string" ? obj.templateId : null,
    license: typeof obj.license === "string" ? obj.license : null,
    sourceUrl: typeof obj.sourceUrl === "string" ? obj.sourceUrl : null,
    tags: Array.isArray(obj.tags) ? obj.tags.filter((tag): tag is string => typeof tag === "string") : undefined,
    changelog: typeof obj.changelog === "string" ? obj.changelog : undefined,
    compatibility: Array.isArray(obj.compatibility) ? obj.compatibility.filter((item): item is string => typeof item === "string") : undefined,
    createdAt: typeof obj.createdAt === "string" ? obj.createdAt : project.createdAt,
    updatedAt: typeof obj.updatedAt === "string" ? obj.updatedAt : nowIso(),
  };
}

export class ModManager {
  private readonly store: Store;
  private readonly dataDir: string;
  private readonly scanRoots?: ScanRoots;

  constructor(options: ModManagerOptions) {
    this.store = options.store;
    this.dataDir = options.dataDir;
    this.scanRoots = options.scanRoots;
  }

  projectDir(profileId: string, projectId: string): string {
    return path.join(this.dataDir, "projects", profileId, projectId);
  }

  private hydrate(project: ModProject): ModProject {
    project.dir = this.projectDir(project.profileId, project.id);
    return project;
  }

  private async refresh(project: ModProject): Promise<ModProject> {
    this.hydrate(project);
    const dir = project.dir;
    const files: ModProjectFile[] = [];
    const relFiles = await listFilesRecursive(dir, 1000);
    for (const rel of relFiles) {
      const full = safeJoin(dir, rel);
      try {
        const stat = await fsp.stat(full);
        files.push({ path: rel, sizeBytes: stat.size, kind: "file", updatedAt: stat.mtime.toISOString() });
      } catch {
        // ignore vanished files
      }
    }
    project.files = files;
    const manifestPath = safeJoin(dir, "mashforge.mod.json");
    if (await pathExists(manifestPath)) {
      try {
        const parsed = JSON.parse(await fsp.readFile(manifestPath, "utf8")) as unknown;
        const manifest = manifestFromFile(project, parsed);
        if (manifest) project.manifest = manifest;
      } catch {
        // keep previous manifest; validation reports the parse error
      }
    }
    return project;
  }

  private async uniqueProjectSlug(profileId: string, base: string): Promise<string> {
    const used = new Set(this.store.getModProjects(profileId).map((p) => p.slug));
    let slug = slugify(base);
    let counter = 2;
    while (used.has(slug)) {
      slug = `${slugify(base)}-${counter}`;
      counter += 1;
    }
    return slug;
  }

  private async gameFor(profile: Profile, gameSlug: string): Promise<Game> {
    return resolveGame(this.store, profile, gameSlug, this.scanRoots);
  }

  async getGame(profile: Profile, gameSlug: string): Promise<Game> {
    return this.gameFor(profile, gameSlug);
  }

  private context(profile: Profile, project: ModProject, game: Game): AdapterContext {
    return {
      dataDir: this.dataDir,
      profile,
      game,
      project,
      projectDir: this.projectDir(profile.id, project.id),
    };
  }

  listAdapters(): AdapterInfo[] {
    return listAdapterInfos();
  }

  async compatibility(profile: Profile, gameSlug: string, projectId?: string): Promise<AdapterCompatibility> {
    const game = await this.gameFor(profile, gameSlug);
    if (projectId) {
      const project = this.getProject(profile, projectId);
      return getAdapterForProject(project).compatibility(game, project);
    }
    return getAdapterForGame(gameSlug).compatibility(game, null);
  }

  listProjects(profile: Profile): ModProject[] {
    return this.store
      .getModProjects(profile.id)
      .map((project) => this.hydrate(project))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  getProject(profile: Profile, projectId: string): ModProject {
    const project = this.store.findModProject(profile.id, projectId);
    if (!project) fail(404, "PROJECT_NOT_FOUND", "Mod project not found");
    return this.hydrate(project);
  }

  async getProjectDetail(profile: Profile, projectId: string): Promise<ModProject> {
    const project = this.getProject(profile, projectId);
    return this.refresh(project);
  }

  recordEvent(
    project: ModProject,
    type: ModProjectEvent["type"],
    message: string,
    detail?: string | null,
    actor?: string | null,
  ): ModProjectEvent {
    const event: ModProjectEvent = {
      id: crypto.randomUUID(),
      at: nowIso(),
      type,
      message: message.slice(0, 500),
      detail: detail ? detail.slice(0, 4000) : null,
      actor: actor ?? null,
    };
    if (!Array.isArray(project.history)) project.history = [];
    project.history.push(event);
    if (project.history.length > 120) project.history = project.history.slice(-120);
    project.updatedAt = event.at;
    this.store.scheduleSave();
    return event;
  }

  async createProject(profile: Profile, input: CreateProjectInput): Promise<ModProject> {
    const game = await this.gameFor(profile, input.gameSlug);
    const adapter = getAdapterForGame(game.slug);
    if (!adapter.capabilities.create) {
      const compat = adapter.compatibility(game, null);
      fail(
        400,
        "ADAPTER_UNSUPPORTED",
        `${game.name} does not have a creation adapter yet. ${compat.issues.join(" ") || "Import an existing mod archive instead."}`,
      );
    }
    const templates = adapter.templates ?? [];
    const template = input.templateId
      ? templates.find((item) => item.id === input.templateId)
      : templates.find((item) => item.default) ?? templates[0];
    if (input.templateId && !template) {
      fail(400, "TEMPLATE_NOT_FOUND", `Unknown template "${input.templateId}" for ${adapter.name}. Available: ${templates.map((item) => item.id).join(", ") || "none"}`);
    }
    const templateId = template?.id ?? input.templateId ?? null;
    const modType = input.modType?.trim() || template?.modType || null;
    const id = crypto.randomUUID();
    const slug = await this.uniqueProjectSlug(profile.id, input.name);
    const now = nowIso();
    const project: ModProject = {
      id,
      profileId: profile.id,
      slug,
      name: input.name.trim().slice(0, 80),
      description: (input.description || input.brief || "").trim().slice(0, 2000),
      gameSlug: game.slug,
      adapterId: adapter.id,
      version: input.version?.trim() || "0.1.0",
      authorId: profile.id,
      authorName: profile.name,
      createdAt: now,
      updatedAt: now,
      status: "draft",
      dir: this.projectDir(profile.id, id),
      files: [],
      manifest: {
        schemaVersion: 1,
        id,
        name: input.name.trim().slice(0, 80),
        version: input.version?.trim() || "0.1.0",
        gameSlug: game.slug,
        adapterId: adapter.id,
        description: (input.description || input.brief || "").trim().slice(0, 2000),
        author: { id: profile.id, name: profile.name, handle: profile.handle },
        dependencies: [],
        files: [],
        createdAt: now,
        updatedAt: now,
      },
      revisions: [],
      lastBuild: null,
      lastValidation: null,
      publishedMashupSlug: null,
      source: "scaffold",
      templateId,
      modType,
      creationLevel: template?.creationLevel ?? adapter.creationLevel ?? null,
      changelog: "",
      tags: [],
      gameVersion: null,
      loader: null,
      compatibility: [],
      license: null,
      sourceUrl: null,
      buildConfig: { reproducible: true },
      releaseArtifacts: [],
      history: [],
      lastVerification: null,
      verificationSummary: null,
    };
    const scaffold = await adapter.scaffold({
      projectId: id,
      slug,
      name: project.name,
      description: project.description,
      brief: input.brief || input.description || "",
      version: project.version,
      game,
      profile,
      templateId,
      modType,
    });
    project.manifest = {
      ...scaffold.manifest,
      templateId: templateId ?? scaffold.manifest.templateId ?? null,
      modType: modType ?? scaffold.manifest.modType ?? null,
    };
    project.loader = project.manifest.loader ?? null;
    const dir = project.dir;
    await removeDir(dir);
    await fsp.mkdir(dir, { recursive: true });
    for (const [rel, content] of Object.entries(scaffold.files)) {
      const target = safeJoin(dir, rel);
      await fsp.mkdir(path.dirname(target), { recursive: true });
      await fsp.writeFile(target, content);
    }
    await this.refresh(project);
    this.recordEvent(project, "created", `Project created for ${game.name} using ${adapter.name}`, template ? `Template: ${template.name} (${template.creationLevel})` : null, profile.name);
    if (template) {
      this.recordEvent(project, "template", `Template applied: ${template.name}`, `${template.creationLevel} · ${template.modType}`, profile.name);
    }
    this.store.addModProject(project);
    return project;
  }

  async updateProjectMetadata(profile: Profile, projectId: string, input: UpdateProjectInput): Promise<ModProject> {
    const project = await this.getProjectDetail(profile, projectId);
    const changed: string[] = [];
    if (input.name !== undefined) {
      const name = input.name.trim().slice(0, 80);
      if (name.length < 2) fail(400, "INVALID_INPUT", "name must be at least 2 characters");
      if (name !== project.name) {
        project.name = name;
        project.manifest.name = name;
        changed.push("name");
      }
    }
    if (input.description !== undefined) {
      const description = input.description.trim().slice(0, 2000);
      if (description !== project.description) {
        project.description = description;
        project.manifest.description = description;
        changed.push("description");
      }
    }
    if (input.version !== undefined) {
      const version = input.version.trim().slice(0, 40);
      if (!version) fail(400, "INVALID_INPUT", "version cannot be empty");
      if (version !== project.version) {
        project.version = version;
        project.manifest.version = version;
        changed.push("version");
      }
    }
    if (input.changelog !== undefined) {
      project.changelog = input.changelog.trim().slice(0, 8000);
      project.manifest.changelog = project.changelog;
      changed.push("changelog");
    }
    if (input.tags !== undefined) {
      project.tags = [...new Set(input.tags.map((tag) => String(tag).trim().slice(0, 32)).filter(Boolean))].slice(0, 20);
      project.manifest.tags = project.tags;
      changed.push("tags");
    }
    if (input.gameVersion !== undefined) {
      project.gameVersion = input.gameVersion?.trim() || null;
      project.manifest.gameVersion = project.gameVersion;
      changed.push("gameVersion");
    }
    if (input.loader !== undefined) {
      project.loader = input.loader?.trim() || null;
      project.manifest.loader = project.loader;
      changed.push("loader");
    }
    if (input.license !== undefined) {
      project.license = input.license?.trim() || null;
      project.manifest.license = project.license;
      changed.push("license");
    }
    if (input.sourceUrl !== undefined) {
      project.sourceUrl = input.sourceUrl?.trim() || null;
      project.manifest.sourceUrl = project.sourceUrl;
      changed.push("sourceUrl");
    }
    if (input.compatibility !== undefined) {
      project.compatibility = input.compatibility.map((item) => String(item).trim().slice(0, 200)).filter(Boolean).slice(0, 20);
      project.manifest.compatibility = project.compatibility;
      changed.push("compatibility");
    }
    if (input.buildConfig !== undefined) {
      project.buildConfig = { ...(project.buildConfig || {}), ...input.buildConfig };
      changed.push("buildConfig");
    }
    if (input.dependencies !== undefined) {
      project.manifest.dependencies = input.dependencies.map((dep) => ({
        id: String(dep.id || "").trim(),
        name: dep.name ? String(dep.name).trim() : undefined,
        version: dep.version ? String(dep.version).trim() : null,
        optional: Boolean(dep.optional),
        projectId: dep.projectId ? String(dep.projectId) : null,
        loader: dep.loader ? String(dep.loader) : null,
      })).filter((dep) => dep.id);
      changed.push("dependencies");
    }
    if (changed.length === 0) return project;
    project.manifest.updatedAt = nowIso();
    await fsp.writeFile(safeJoin(project.dir, "mashforge.mod.json"), JSON.stringify(project.manifest, null, 2), "utf8");
    project.updatedAt = nowIso();
    this.recordEvent(project, "updated", `Project metadata updated: ${changed.join(", ")}`, null, profile.name);
    await this.refresh(project);
    this.store.scheduleSave();
    return project;
  }

  async importProject(profile: Profile, input: ImportProjectInput): Promise<ModProject> {
    const game = await this.gameFor(profile, input.gameSlug);
    if (getAdapterForGame(game.slug).supportLevel === "unsupported") {
      fail(400, "ADAPTER_UNSUPPORTED", `${game.name} uses official/Workshop content; MashForge does not import arbitrary mods for this game.`);
    }
    let buffer: Buffer;
    if (input.archivePath) {
      try {
        buffer = await fsp.readFile(input.archivePath);
      } catch (err) {
        fail(400, "IMPORT_READ_FAILED", `Could not read archive: ${err instanceof Error ? err.message : String(err)}`);
      }
    } else if (input.archiveBase64) {
      buffer = Buffer.from(input.archiveBase64, "base64");
    } else {
      fail(400, "INVALID_INPUT", "Provide archivePath or archiveBase64");
    }
    let zip: AdmZip;
    try {
      zip = new AdmZip(buffer);
    } catch {
      fail(400, "INVALID_ARCHIVE", "The file is not a valid zip archive");
    }
    const entries = zip.getEntries().filter((entry) => !entry.isDirectory);
    if (entries.length === 0) fail(400, "EMPTY_ARCHIVE", "The archive has no files");
    if (entries.length > MAX_IMPORT_ENTRIES) fail(400, "ARCHIVE_TOO_LARGE", `Archive has more than ${MAX_IMPORT_ENTRIES} files`);
    let total = 0;
    const names: string[] = [];
    for (const entry of entries) {
      const rel = normalizeRelativePath(entry.entryName);
      if (!rel) fail(400, "INVALID_ARCHIVE", `Archive contains an unsafe path: ${entry.entryName}`);
      assertZipEntrySafe(entry, ZIP_LIMITS);
      total += declaredZipEntrySize(entry);
      if (total > MAX_IMPORT_BYTES) fail(400, "ARCHIVE_TOO_LARGE", "Archive expands to more than 100 MB");
      names.push(rel);
    }
    const root = commonRoot(names);
    const stripped = names.map((name) => (root && name.startsWith(`${root}/`) ? name.slice(root.length + 1) : name));
    const manifestEntryIndex = stripped.findIndex((name) => name === "mashforge.mod.json" || name === "package/mashforge.mod.json");
    const hasManifest = manifestEntryIndex >= 0;
    const id = crypto.randomUUID();
    const slug = await this.uniqueProjectSlug(profile.id, input.name || path.basename(input.archivePath || "imported-mod", path.extname(input.archivePath || "")) || "imported-mod");
    const now = nowIso();
    const project: ModProject = {
      id,
      profileId: profile.id,
      slug,
      name: (input.name || path.basename(input.archivePath || "Imported Mod", path.extname(input.archivePath || "")) || "Imported Mod").trim().slice(0, 80),
      description: "",
      gameSlug: game.slug,
      adapterId: input.adapterId || "generic-overlay",
      version: "0.1.0",
      authorId: profile.id,
      authorName: profile.name,
      createdAt: now,
      updatedAt: now,
      status: "draft",
      dir: this.projectDir(profile.id, id),
      files: [],
      manifest: {
        schemaVersion: 1,
        id,
        name: input.name || "Imported Mod",
        version: "0.1.0",
        gameSlug: game.slug,
        adapterId: input.adapterId || "generic-overlay",
        description: "",
        author: { id: profile.id, name: profile.name, handle: profile.handle },
        dependencies: [],
        files: [{ source: "package", target: ".", kind: "directory" }],
        installRoot: input.installRoot || defaultInstallRoot(game.slug),
        launch: { method: "auto" },
        createdAt: now,
        updatedAt: now,
      },
      revisions: [],
      lastBuild: null,
      lastValidation: null,
      publishedMashupSlug: null,
      source: "import",
      sourceHash: input.sourceHash ?? null,
      importedFrom: input.importedFrom ?? null,
    };
    const dir = project.dir;
    await removeDir(dir);
    await fsp.mkdir(dir, { recursive: true });
    let extractedManifest: ModManifest | null = null;
    const packagePrefix = input.wrapPackageInSlug ? `${slug}/` : "";
    for (let i = 0; i < entries.length; i += 1) {
      const rel = stripped[i];
      if (!rel) continue;
      const targetRel = hasManifest ? rel : `package/${packagePrefix}${rel}`;
      const target = safeJoin(dir, targetRel);
      const data = readZipEntrySafe(entries[i], ZIP_LIMITS);
      await fsp.mkdir(path.dirname(target), { recursive: true });
      await fsp.writeFile(target, data);
      if (rel === "mashforge.mod.json" || rel === "package/mashforge.mod.json") {
        try {
          const parsed = JSON.parse(data.toString("utf8")) as unknown;
          extractedManifest = manifestFromFile(project, parsed);
        } catch {
          // ignore malformed manifest; we'll write a normalized one
        }
      }
    }
    if (extractedManifest) {
      project.manifest = {
        ...extractedManifest,
        id,
        gameSlug: game.slug,
        adapterId: getAdapterById(extractedManifest.adapterId) ? extractedManifest.adapterId : input.adapterId || "generic-overlay",
        author: { id: profile.id, name: profile.name, handle: profile.handle },
        updatedAt: now,
      };
      project.adapterId = project.manifest.adapterId;
      project.name = project.manifest.name || project.name;
      project.version = project.manifest.version || project.version;
      project.description = project.manifest.description || project.description;
    } else {
      project.manifest.installRoot = input.installRoot || defaultInstallRoot(game.slug);
    }
    if (input.installRoot && !extractedManifest) project.manifest.installRoot = input.installRoot;
    await fsp.writeFile(safeJoin(dir, "mashforge.mod.json"), JSON.stringify(project.manifest, null, 2), "utf8");
    await this.refresh(project);
    this.recordEvent(project, "import", `Imported ${project.files.length} file(s) as ${project.adapterId}`, project.importedFrom || input.archivePath || null, profile.name);
    this.store.addModProject(project);
    return project;
  }

  private importedTargetPath(adapterId: string, fileName: string, kind: string): string {
    const base = path.posix.basename(fileName.replace(/\\/g, "/"));
    if (adapterId === "minecraft-resourcepack") {
      if (kind === "texture") return `assets/minecraft/textures/imported/${base}`;
      if (kind === "localization") return `assets/minecraft/lang/${base}`;
      if (kind === "config") return `config/${base}`;
      return `imported/${base}`;
    }
    return base;
  }

  async createFileProject(profile: Profile, input: CreateFileProjectInput): Promise<ModProject> {
    const game = await this.gameFor(profile, input.gameSlug);
    if (getAdapterForGame(game.slug).supportLevel === "unsupported") {
      fail(400, "ADAPTER_UNSUPPORTED", `${game.name} uses official/Workshop content; MashForge does not import arbitrary mods for this game.`);
    }
    const adapter = getAdapterById(input.adapterId || "") ?? getAdapterForGame(game.slug);
    if (adapter.capabilities.create) {
      const project = await this.createProject(profile, {
        name: input.name,
        gameSlug: game.slug,
        description: `Imported ${input.kind} file: ${input.fileName}`,
        version: "0.1.0",
      });
      const target = this.importedTargetPath(adapter.id, input.fileName, input.kind);
      const result = await this.addFilesToProject(profile, project.id, [{ path: target, buffer: input.buffer }], {
        sourceHash: input.sourceHash,
        importedFrom: input.importedFrom,
        adapterId: adapter.id,
        installRoot: input.installRoot,
        kind: input.kind,
      });
      const updated = this.getProject(profile, result.project.id);
      updated.source = "import";
      updated.sourceHash = input.sourceHash ?? null;
      updated.importedFrom = input.importedFrom ?? null;
      this.store.scheduleSave();
      return updated;
    }
    const zip = new AdmZip();
    zip.addFile(input.fileName, input.buffer);
    return this.importProject(profile, {
      name: input.name,
      gameSlug: game.slug,
      archiveBase64: zip.toBuffer().toString("base64"),
      adapterId: adapter.id,
      installRoot: input.installRoot,
      sourceHash: input.sourceHash,
      importedFrom: input.importedFrom,
    });
  }

  async addFilesToProject(
    profile: Profile,
    projectId: string,
    files: { path: string; buffer: Buffer }[],
    options: { sourceHash?: string; importedFrom?: string; adapterId?: string; installRoot?: string; kind?: string } = {},
  ): Promise<{ project: ModProject; addedFiles: string[] }> {
    const project = await this.getProjectDetail(profile, projectId);
    if (files.length === 0) fail(400, "EMPTY_UPLOAD", "No files to add");
    await this.snapshotProject(project, `Before adding ${options.importedFrom || "uploaded files"}`);
    const addedFiles: string[] = [];
    const singleKind = files.length === 1 && options.kind ? options.kind : null;
    for (const file of files) {
      const rel = normalizeRelativePath(file.path);
      if (!rel) fail(400, "INVALID_PATH", `Unsafe file path: ${file.path}`);
      if (rel === "mashforge.mod.json" || rel === "package/mashforge.mod.json") continue;
      const cleaned = rel.replace(/^package\//, "");
      const targetRel = singleKind ? this.importedTargetPath(project.adapterId, cleaned, singleKind) : cleaned;
      const target = safeJoin(project.dir, `package/${targetRel}`);
      await fsp.mkdir(path.dirname(target), { recursive: true });
      await fsp.writeFile(target, file.buffer);
      addedFiles.push(`package/${targetRel}`);
    }
    if (!project.manifest.files.some((entry) => entry.source === "package")) {
      project.manifest.files.push({ source: "package", target: ".", kind: "directory" });
    }
    if (options.installRoot && !project.manifest.installRoot) project.manifest.installRoot = options.installRoot;
    if (options.sourceHash) project.sourceHash = options.sourceHash;
    if (options.importedFrom) project.importedFrom = options.importedFrom;
    project.updatedAt = nowIso();
    project.status = "draft";
    await fsp.writeFile(safeJoin(project.dir, "mashforge.mod.json"), JSON.stringify(project.manifest, null, 2), "utf8");
    await this.refresh(project);
    this.recordEvent(project, "import", `Added ${addedFiles.length} file(s) to project`, addedFiles.slice(0, 20).join(", "), profile.name);
    this.store.scheduleSave();
    return { project, addedFiles };
  }

  async readFile(profile: Profile, projectId: string, relPath: string): Promise<{ path: string; content: string; sizeBytes: number }> {
    const project = this.getProject(profile, projectId);
    const rel = normalizeRelativePath(relPath);
    if (!rel) fail(400, "INVALID_PATH", "Invalid file path");
    const full = safeJoin(project.dir, rel);
    if (!(await pathExists(full))) fail(404, "FILE_NOT_FOUND", "File not found");
    const stat = await fsp.stat(full);
    if (stat.isDirectory()) fail(400, "IS_DIRECTORY", "Path is a directory");
    if (stat.size > MAX_FILE_BYTES) fail(413, "FILE_TOO_LARGE", "File is larger than 2 MB");
    const content = await fsp.readFile(full, "utf8");
    return { path: rel, content, sizeBytes: stat.size };
  }

  async writeFile(profile: Profile, projectId: string, relPath: string, content: string): Promise<ModProject> {
    const project = this.getProject(profile, projectId);
    const rel = normalizeRelativePath(relPath);
    if (!rel) fail(400, "INVALID_PATH", "Invalid file path");
    if (Buffer.byteLength(content) > MAX_FILE_BYTES) fail(413, "FILE_TOO_LARGE", "File is larger than 2 MB");
    const full = safeJoin(project.dir, rel);
    await fsp.mkdir(path.dirname(full), { recursive: true });
    await fsp.writeFile(full, content, "utf8");
    project.updatedAt = nowIso();
    project.status = "draft";
    await this.refresh(project);
    this.store.scheduleSave();
    return project;
  }

  async deleteFile(profile: Profile, projectId: string, relPath: string): Promise<ModProject> {
    const project = this.getProject(profile, projectId);
    const rel = normalizeRelativePath(relPath);
    if (!rel) fail(400, "INVALID_PATH", "Invalid file path");
    if (rel === "mashforge.mod.json") fail(400, "INVALID_PATH", "The manifest cannot be deleted");
    const full = safeJoin(project.dir, rel);
    if (!(await pathExists(full))) fail(404, "FILE_NOT_FOUND", "File not found");
    await fsp.rm(full, { recursive: true, force: true });
    project.updatedAt = nowIso();
    await this.refresh(project);
    this.store.scheduleSave();
    return project;
  }

  private plannedTargets(project: ModProject, game: Game, adapter: GameAdapter): string[] {
    const compat = adapter.compatibility(game, project);
    if (!compat.gamePath) return [];
    const installRoot = project.manifest.installRoot || defaultInstallRoot(game.slug);
    if (adapter.id === "generic-overlay") {
      const root = path.join(compat.gamePath, installRoot);
      const packageDir = safeJoin(project.dir, "package");
      return project.files
        .filter((file) => file.path.startsWith("package/"))
        .map((file) => path.join(root, file.path.slice("package/".length)));
    }
    return [path.join(compat.gamePath, installRoot, project.slug)];
  }

  async validateProject(profile: Profile, projectId: string): Promise<ModValidationResult> {
    const project = await this.getProjectDetail(profile, projectId);
    const game = await this.gameFor(profile, project.gameSlug);
    const adapter = getAdapterForProject(project);
    const errors: string[] = [];
    const warnings: string[] = [];
    const manifestPath = safeJoin(project.dir, "mashforge.mod.json");
    if (!(await pathExists(manifestPath))) {
      errors.push("mashforge.mod.json is missing");
    } else {
      try {
        const parsed = JSON.parse(await fsp.readFile(manifestPath, "utf8")) as unknown;
        if (!manifestFromFile(project, parsed)) errors.push("mashforge.mod.json does not match the MashForge manifest schema");
      } catch {
        errors.push("mashforge.mod.json is not valid JSON");
      }
    }
    for (const file of project.manifest.files) {
      const source = normalizeRelativePath(file.source);
      if (!source) {
        errors.push(`Manifest file source is invalid: ${file.source}`);
        continue;
      }
      const sourcePath = safeJoin(project.dir, source);
      if (!(await pathExists(sourcePath))) {
        if (!file.optional) errors.push(`Manifest source is missing: ${file.source}`);
      }
    }
    for (const dep of project.manifest.dependencies) {
      const match = this.store
        .getModProjects(profile.id)
        .find((candidate) => candidate.id === dep.projectId || candidate.id === dep.id || candidate.slug === dep.id || candidate.name === dep.id);
      if (!match) {
        if (!dep.optional) errors.push(`Missing dependency: ${dep.name || dep.id}`);
      } else if (dep.version && match.version !== dep.version) {
        warnings.push(`Dependency ${match.name} is v${match.version}, manifest expects ${dep.version}`);
      }
    }
    const adapterValidation = await adapter.validate(this.context(profile, project, game));
    errors.push(...adapterValidation.errors);
    warnings.push(...adapterValidation.warnings);
    const compatibility = adapter.compatibility(game, project);
    errors.push(...compatibility.issues);
    warnings.push(...compatibility.warnings);
    const planned = this.plannedTargets(project, game, adapter);
    const conflicts: ModValidationResult["conflicts"] = [];
    for (const other of this.store.getModInstalls(profile.id)) {
      if (other.projectId === project.id || other.status === "restored") continue;
      if (other.gameSlug !== project.gameSlug) continue;
      const otherProject = this.store.findModProject(profile.id, other.projectId);
      const otherTargets =
        other.adapterId === "generic-overlay"
          ? other.files.map((file) => path.join(other.targetDir, file.target))
          : [other.targetDir];
      for (const target of planned) {
        const normTarget = process.platform === "win32" ? target.toLowerCase() : target;
        for (const otherTarget of otherTargets) {
          const normOther = process.platform === "win32" ? otherTarget.toLowerCase() : otherTarget;
          if (normTarget === normOther || normTarget.startsWith(normOther + path.sep) || normOther.startsWith(normTarget + path.sep)) {
            conflicts.push({
              path: target,
              withProjectId: other.projectId,
              withProjectName: otherProject?.name || other.projectId,
            });
          }
        }
      }
    }
    if (conflicts.length > 0) {
      warnings.push(`${conflicts.length} target conflict${conflicts.length === 1 ? "" : "s"} with other installed mods`);
    }
    const result: ModValidationResult = { ok: errors.length === 0, errors, warnings, compatibility, conflicts };
    project.lastValidation = { ok: result.ok, at: nowIso(), errors, warnings };
    project.updatedAt = nowIso();
    if (result.ok && project.status === "draft") project.status = "ready";
    this.recordEvent(
      project,
      "validation",
      result.ok ? "Validation passed" : "Validation failed",
      [...errors, ...warnings].slice(0, 20).join("; ") || null,
      profile.name,
    );
    this.store.scheduleSave();
    return result;
  }

  async buildProject(profile: Profile, projectId: string): Promise<ModBuildResult> {
    const project = await this.getProjectDetail(profile, projectId);
    const game = await this.gameFor(profile, project.gameSlug);
    const adapter = getAdapterForProject(project);
    const result = await adapter.build(this.context(profile, project, game));
    project.lastBuild = { ok: result.ok, at: nowIso(), log: result.log, artifacts: result.artifacts };
    project.updatedAt = nowIso();
    project.status = result.ok ? "built" : "error";
    if (result.ok) {
      const artifacts: ModProjectReleaseArtifact[] = [];
      for (const rel of result.artifacts) {
        try {
          const full = safeJoin(project.dir, rel);
          const stat = await fsp.stat(full);
          if (!stat.isFile()) continue;
          const sha256 = crypto.createHash("sha256").update(await fsp.readFile(full)).digest("hex");
          const ext = path.extname(rel).toLowerCase();
          const kind: ModProjectReleaseArtifact["kind"] =
            ext === ".zip" || ext === ".pak" || ext === ".tmod" ? "archive" : ext === ".esp" || ext === ".esm" || ext === ".esl" ? "plugin" : ext === ".dll" || ext === ".exe" ? "binary" : "other";
          const reproducible = project.buildConfig?.reproducible !== false && kind === "archive" && adapter.id !== "stardew-smapi" && adapter.id !== "bepinex-plugins";
          artifacts.push({
            name: path.posix.basename(rel),
            path: rel,
            sizeBytes: stat.size,
            sha256,
            createdAt: nowIso(),
            kind,
            reproducible,
          });
        } catch {
          // artifact vanished or unreadable; keep build result
        }
      }
      project.releaseArtifacts = artifacts;
    }
    this.recordEvent(
      project,
      "build",
      result.ok ? "Build succeeded" : "Build failed",
      result.ok ? result.artifacts.join(", ") || result.log.slice(0, 500) : result.log.slice(0, 2000),
      profile.name,
    );
    this.store.scheduleSave();
    return result;
  }

  async installProject(profile: Profile, projectId: string): Promise<{ install: ModInstallRecord; project: ModProject }> {
    const project = await this.getProjectDetail(profile, projectId);
    const game = await this.gameFor(profile, project.gameSlug);
    const adapter = getAdapterForProject(project);
    const validation = await this.validateProject(profile, projectId);
    if (!validation.ok) {
      fail(400, "VALIDATION_FAILED", validation.errors.join("; "));
    }
    const existing = this.store.findModInstall(profile.id, project.id);
    if (existing) {
      if (existing.status !== "failed" && existing.targetDir) {
        await adapter.uninstall(this.context(profile, project, game), existing);
      }
      existing.status = "restored";
      existing.updatedAt = nowIso();
    }
    const installId = crypto.randomUUID();
    let result: AdapterInstallResult;
    try {
      result = await adapter.install(this.context(profile, project, game), installId);
    } catch (err) {
      const now = nowIso();
      const failed: ModInstallRecord = {
        id: installId,
        projectId: project.id,
        profileId: profile.id,
        gameSlug: project.gameSlug,
        adapterId: adapter.id,
        status: "failed",
        installedAt: now,
        updatedAt: now,
        targetDir: "",
        backupDir: "",
        installRoot: project.manifest.installRoot || "",
        files: [],
        launch: null,
        error: err instanceof Error ? err.message : String(err),
      };
      this.store.upsertModInstall(failed);
      project.status = "error";
      project.updatedAt = now;
      this.store.scheduleSave();
      throw err;
    }
    const now = nowIso();
    const install: ModInstallRecord = {
      id: installId,
      projectId: project.id,
      profileId: profile.id,
      gameSlug: project.gameSlug,
      adapterId: adapter.id,
      status: "installed",
      installedAt: now,
      updatedAt: now,
      targetDir: result.targetDir,
      backupDir: result.backupDir,
      installRoot: result.installRoot,
      files: result.files,
      launch: null,
      error: null,
      metadata: result.metadata,
    };
    this.store.upsertModInstall(install);
    project.status = "installed";
    project.updatedAt = now;
    this.recordEvent(project, "install", `Installed to ${install.targetDir}`, `${install.files.length} file(s) with backup at ${install.backupDir}`, profile.name);
    this.store.scheduleSave();
    return { install, project };
  }

  async uninstallProject(profile: Profile, projectId: string): Promise<{ ok: true }> {
    const project = await this.getProjectDetail(profile, projectId);
    const game = await this.gameFor(profile, project.gameSlug);
    const adapter = getAdapterForProject(project);
    const install = this.store.findModInstall(profile.id, projectId);
    if (!install || install.status === "failed") fail(404, "NOT_INSTALLED", "This mod is not installed");
    await adapter.uninstall(this.context(profile, project, game), install);
    const others = this.store.getModInstalls(profile.id).filter((item) => item.id !== install.id && item.gameSlug === project.gameSlug && item.status !== "restored");
    const activeHashes = new Map<string, Set<string>>();
    for (const other of others.filter((item) => item.status === "installed")) {
      for (const file of other.files) {
        if (!file.sha256) continue;
        const target = safeJoin(other.targetDir, file.target).toLowerCase();
        const set = activeHashes.get(target) ?? new Set<string>();
        set.add(file.sha256);
        activeHashes.set(target, set);
      }
    }
    for (const other of others.filter((item) => item.status === "disabled")) {
      for (const file of other.files) {
        if (!file.sha256) continue;
        const target = safeJoin(other.targetDir, file.target);
        if (activeHashes.get(target.toLowerCase())?.has(file.sha256)) continue;
        try {
          const current = crypto.createHash("sha256").update(await fsp.readFile(target)).digest("hex");
          if (current === file.sha256) await fsp.rm(target, { force: true });
        } catch {
          // target is already absent
        }
      }
    }
    install.status = "restored";
    install.updatedAt = nowIso();
    project.status = project.lastBuild?.ok ? "built" : "draft";
    project.updatedAt = nowIso();
    this.recordEvent(project, "uninstall", "Uninstalled and restored backup", install.targetDir, profile.name);
    this.store.scheduleSave();
    return { ok: true };
  }

  async setEnabled(profile: Profile, projectId: string, enabled: boolean): Promise<{ install: ModInstallRecord; project: ModProject }> {
    const project = await this.getProjectDetail(profile, projectId);
    const game = await this.gameFor(profile, project.gameSlug);
    const adapter = getAdapterForProject(project);
    const install = this.store.findModInstall(profile.id, projectId);
    if (!install || install.status === "failed") fail(404, "NOT_INSTALLED", "This mod is not installed");
    if (enabled) await adapter.enable(this.context(profile, project, game), install);
    else await adapter.disable(this.context(profile, project, game), install);
    install.status = enabled ? "installed" : "disabled";
    install.updatedAt = nowIso();
    for (const file of install.files) file.enabled = enabled;
    project.updatedAt = nowIso();
    this.recordEvent(project, enabled ? "enable" : "disable", enabled ? "Mod enabled" : "Mod disabled", null, profile.name);
    this.store.scheduleSave();
    return { install, project };
  }

  async launchProject(profile: Profile, projectId: string): Promise<LaunchResult> {
    const project = await this.getProjectDetail(profile, projectId);
    const game = await this.gameFor(profile, project.gameSlug);
    const adapter = getAdapterForProject(project);
    const install = this.store.findModInstall(profile.id, projectId) ?? null;
    const result = await adapter.launch(this.context(profile, project, game), install);
    if (install) {
      install.launch = result;
      install.updatedAt = nowIso();
    }
    this.recordEvent(project, "launch", result.ok ? "Game launch requested" : "Game launch failed", result.message, profile.name);
    this.store.scheduleSave();
    return result;
  }

  async publishProject(profile: Profile, projectId: string): Promise<{ mashup: Mashup; project: ModProject }> {
    const project = await this.getProjectDetail(profile, projectId);
    const game = await this.gameFor(profile, project.gameSlug);
    if (!project.lastBuild?.ok) {
      const build = await this.buildProject(profile, projectId);
      if (!build.ok) fail(400, "BUILD_REQUIRED", `Build failed before publishing: ${build.log}`);
    }
    const existing = project.publishedMashupSlug ? this.store.localMashup(project.publishedMashupSlug) : undefined;
    const packageFiles = project.files.filter((file) => file.path.startsWith("package/") || file.path.startsWith("dist/"));
    const recipeFiles = packageFiles.map((file) => ({ path: file.path, sizeBytes: file.sizeBytes }));
    const sizeBytes = recipeFiles.reduce((sum, file) => sum + file.sizeBytes, 0);
    if (existing) {
      existing.title = project.name;
      existing.tagline = project.description || existing.tagline;
      existing.description = project.description || existing.description;
      existing.version = project.version;
      existing.updatedAt = nowIso();
      existing.publishedAt = nowIso();
      existing.status = "live";
      existing.modProjectId = project.id;
      existing.recipe.mode = "real-mod";
      existing.recipe.files = recipeFiles;
      existing.recipe.sizeBytes = sizeBytes;
      existing.recipe.needs = [{ slug: project.gameSlug, version: null }];
      existing.games = [{ ...game }];
      project.status = "published";
      project.updatedAt = nowIso();
      this.recordEvent(project, "publish", `Published as ${existing.title}`, existing.slug, profile.name);
      this.store.scheduleSave();
      return { mashup: existing, project };
    }
    const slug = this.store.uniqueSlug(project.name);
    const mashup = buildDraftMashup({
      profile,
      slug,
      title: project.name,
      tagline: project.description || `A real ${game.name} mod built with MashForge.`,
      brief: project.description || `A real ${game.name} mod built with MashForge.`,
      games: [game],
      remixOf: null,
      cover: null,
      sourceMashup: null,
    });
    mashup.modProjectId = project.id;
    mashup.status = "live";
    mashup.source = "local";
    mashup.userCreated = true;
    mashup.version = project.version;
    mashup.recipe.mode = "real-mod";
    mashup.recipe.files = recipeFiles;
    mashup.recipe.sizeBytes = sizeBytes;
    mashup.recipe.needs = [{ slug: project.gameSlug, version: null }];
    mashup.recipe.firstLaunch = `Launches ${game.name} through the ${getAdapterForProject(project).name} adapter.`;
    mashup.multiplayer = { maxPlayers: 8, connects: true, publicRooms: true };
    this.store.addLocalMashup(mashup);
    project.publishedMashupSlug = mashup.slug;
    project.status = "published";
    project.updatedAt = nowIso();
    this.recordEvent(project, "publish", `Published as ${mashup.title}`, mashup.slug, profile.name);
    this.store.scheduleSave();
    return { mashup, project };
  }

  async exportProject(profile: Profile, projectId: string): Promise<Buffer> {
    const project = await this.getProjectDetail(profile, projectId);
    const zip = new AdmZip();
    const files = await listFilesRecursive(project.dir, 2000);
    for (const rel of files) {
      if (rel === ".mashforge" || rel.startsWith(".mashforge/")) continue;
      const full = safeJoin(project.dir, rel);
      const stat = await fsp.stat(full);
      if (stat.isFile()) zip.addLocalFile(full, path.posix.dirname(rel) === "." ? "" : path.posix.dirname(rel), path.posix.basename(rel));
    }
    return zip.toBuffer();
  }

  async deleteProject(profile: Profile, projectId: string): Promise<{ ok: true }> {
    const project = this.getProject(profile, projectId);
    const install = this.store.findModInstall(profile.id, projectId);
    if (install) {
      try {
        await this.uninstallProject(profile, projectId);
      } catch {
        // best effort cleanup
      }
    }
    if (project.publishedMashupSlug) {
      this.store.removeLocalMashup(project.publishedMashupSlug);
    }
    const collabSession = this.store.findCollabSessionByProject(projectId);
    if (collabSession) {
      this.store.db.collabSessions = this.store.db.collabSessions.filter((s) => s.id !== collabSession.id);
      this.store.db.collabProposals = this.store.db.collabProposals.filter((p) => p.sessionId !== collabSession.id);
    }
    await removeDir(project.dir);
    this.store.removeModProject(profile.id, projectId);
    return { ok: true };
  }

  listInstalls(profile: Profile): ModInstallRecord[] {
    return this.store
      .getModInstalls(profile.id)
      .filter((install) => install.status !== "restored")
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  getInstall(profile: Profile, projectId: string): ModInstallRecord | null {
    return this.store.findModInstall(profile.id, projectId) ?? null;
  }

  async snapshotProject(project: ModProject, label: string, runId?: string | null): Promise<ModProjectRevision> {
    const revisionId = crypto.randomUUID();
    const revisionDir = safeJoin(project.dir, path.posix.join(".mashforge", "history", revisionId));
    await removeDir(revisionDir);
    await fsp.mkdir(revisionDir, { recursive: true });
    const files = await listFilesRecursive(project.dir, 2000);
    for (const rel of files) {
      const src = safeJoin(project.dir, rel);
      const dst = safeJoin(revisionDir, rel);
      await fsp.mkdir(path.dirname(dst), { recursive: true });
      await fsp.copyFile(src, dst);
    }
    const revision: ModProjectRevision = {
      id: revisionId,
      createdAt: nowIso(),
      label,
      files,
      runId: runId ?? null,
    };
    project.revisions.push(revision);
    if (project.revisions.length > 30) project.revisions = project.revisions.slice(-30);
    project.updatedAt = nowIso();
    this.store.scheduleSave();
    return revision;
  }

  async diffProjectAgainstRevision(
    project: ModProject,
    revisionId: string,
  ): Promise<{ changed: string[]; added: string[]; deleted: string[] }> {
    const revisionDir = safeJoin(project.dir, path.posix.join(".mashforge", "history", revisionId));
    if (!(await pathExists(revisionDir))) return { changed: [], added: [], deleted: [] };
    const currentFiles = await listFilesRecursive(project.dir, 2000);
    const previousFiles = await listFilesRecursive(revisionDir, 2000);
    const currentSet = new Set(currentFiles);
    const previousSet = new Set(previousFiles);
    const hashFile = async (file: string) => {
      try {
        return crypto.createHash("sha256").update(await fsp.readFile(file)).digest("hex");
      } catch {
        return "";
      }
    };
    const changed: string[] = [];
    const added: string[] = [];
    const deleted: string[] = [];
    for (const rel of currentFiles) {
      if (!previousSet.has(rel)) {
        added.push(rel);
        continue;
      }
      const before = await hashFile(safeJoin(revisionDir, rel));
      const after = await hashFile(safeJoin(project.dir, rel));
      if (before !== after) changed.push(rel);
    }
    for (const rel of previousFiles) {
      if (!currentSet.has(rel)) deleted.push(rel);
    }
    return { changed, added, deleted };
  }

  async rollbackRevision(profile: Profile, projectId: string, revisionId: string): Promise<ModProject> {
    const project = await this.getProjectDetail(profile, projectId);
    const revision = project.revisions.find((item) => item.id === revisionId);
    if (!revision) fail(404, "REVISION_NOT_FOUND", "Revision not found");
    const revisionDir = safeJoin(project.dir, path.posix.join(".mashforge", "history", revisionId));
    if (!(await pathExists(revisionDir))) fail(404, "REVISION_FILES_MISSING", "Revision snapshot is missing from disk");
    await this.snapshotProject(project, `Before rollback to ${revision.label}`);
    const currentFiles = await listFilesRecursive(project.dir, 2000);
    for (const rel of currentFiles) {
      await fsp.rm(safeJoin(project.dir, rel), { force: true }).catch(() => undefined);
    }
    await copyDir(revisionDir, project.dir);
    project.updatedAt = nowIso();
    project.status = "draft";
    await this.refresh(project);
    this.recordEvent(project, "rollback", `Rolled back to revision: ${revision.label}`, revision.id, profile.name);
    this.store.scheduleSave();
    return project;
  }
}
