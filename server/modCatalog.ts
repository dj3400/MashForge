import crypto from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";
import AdmZip from "adm-zip";
import type {
  ModCatalogQuery,
  ModCatalogResponse,
  ModCatalogVerifyResult,
  ModDownloadRecord,
  ModListing,
  ModListingFile,
  ModListingVersion,
  ModProject,
  Profile,
} from "../shared/types";
import { getAdapterForProject } from "./adapters";
import { normalizeRelativePath, safeJoin } from "./adapters/util";
import { fail, nowIso, slugify } from "./http";
import { resolveGame } from "./library";
import type { ModManager } from "./mods";
import type { Store } from "./store";
import type { UploadManager } from "./uploads";
import type { WsHub } from "./ws";
import { readZipEntrySafe } from "./zip";

export interface ModCatalogOptions {
  store: Store;
  mods: ModManager;
  uploads: UploadManager;
  dataDir: string;
  hub?: WsHub;
}

export interface PublishListingInput {
  projectId: string;
  listingId?: string;
  name?: string;
  description?: string;
  changelog?: string;
  gameVersion?: string | null;
  modVersion?: string;
  loader?: string | null;
  tags?: string[];
  categories?: string[];
  screenshots?: string[];
  previewImage?: string | null;
  installInstructions?: string;
  compatibility?: string[];
  sourceUrl?: string;
  license?: string;
  releaseNotes?: string;
  visibility?: "public" | "unlisted" | "private";
}

const MAX_ARCHIVE_ENTRIES = 2000;
const MAX_ARCHIVE_BYTES = 100 * 1024 * 1024;
const ZIP_LIMITS = { maxTotalBytes: MAX_ARCHIVE_BYTES, maxSingleBytes: MAX_ARCHIVE_BYTES, maxRatio: 500 };
const EXECUTABLE_EXTENSIONS = [".exe", ".bat", ".cmd", ".ps1", ".msi", ".dll", ".so", ".dylib", ".scr", ".vbs", ".js", ".jar", ".sh", ".com"];

function sha256(buffer: Buffer): string {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

function isExecutableName(name: string): boolean {
  const lower = name.toLowerCase();
  return EXECUTABLE_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

function sanitizeList(values: string[] | undefined, max = 10): string[] {
  if (!Array.isArray(values)) return [];
  const out: string[] = [];
  for (const raw of values) {
    const value = String(raw).trim().slice(0, 32);
    if (value && !out.some((item) => item.toLowerCase() === value.toLowerCase())) out.push(value);
    if (out.length >= max) break;
  }
  return out;
}

function sanitizeScreenshots(values: string[] | undefined): string[] {
  if (!Array.isArray(values)) return [];
  const out: string[] = [];
  for (const raw of values) {
    const value = String(raw).trim().slice(0, 500);
    if (!value) continue;
    if (/^https?:\/\//i.test(value) || value.startsWith("/media/")) out.push(value);
    if (out.length >= 8) break;
  }
  return out;
}

function inspectArchive(buffer: Buffer): { manifest: ModListing["manifest"]; warnings: string[] } {
  let zip: AdmZip;
  try {
    zip = new AdmZip(buffer);
  } catch {
    fail(400, "INVALID_ARCHIVE", "The exported project is not a valid zip archive");
  }
  const entries = zip.getEntries().filter((entry) => !entry.isDirectory);
  if (entries.length === 0) fail(400, "EMPTY_ARCHIVE", "The exported project archive is empty");
  if (entries.length > MAX_ARCHIVE_ENTRIES) fail(400, "ARCHIVE_TOO_LARGE", `Archive has more than ${MAX_ARCHIVE_ENTRIES} files`);
  let totalBytes = 0;
  const files: ModListingFile[] = [];
  const warnings: string[] = [];
  for (const entry of entries) {
    const rel = normalizeRelativePath(entry.entryName);
    if (!rel) fail(400, "INVALID_ARCHIVE", `Archive contains an unsafe path: ${entry.entryName}`);
    const data = readZipEntrySafe(entry, ZIP_LIMITS);
    totalBytes += data.length;
    if (totalBytes > MAX_ARCHIVE_BYTES) fail(400, "ARCHIVE_TOO_LARGE", "Archive expands to more than 100 MB");
    const executable = isExecutableName(rel);
    if (executable) warnings.push(`Executable/script file included: ${rel}. MashForge will never execute it automatically.`);
    files.push({ path: rel, sizeBytes: data.length, sha256: sha256(data), executable });
  }
  return {
    manifest: {
      files,
      fileCount: files.length,
      totalBytes,
      executableCount: files.filter((file) => file.executable).length,
    },
    warnings,
  };
}

export class ModCatalogManager {
  private readonly store: Store;
  private readonly mods: ModManager;
  private readonly uploads: UploadManager;
  private readonly dataDir: string;
  private readonly hub?: WsHub;

  constructor(options: ModCatalogOptions) {
    this.store = options.store;
    this.mods = options.mods;
    this.uploads = options.uploads;
    this.dataDir = options.dataDir;
    this.hub = options.hub;
  }

  private archivePath(listing: ModListing): string {
    try {
      return safeJoin(this.dataDir, listing.archiveFile);
    } catch {
      fail(400, "INVALID_ARCHIVE_PATH", "Listing archive path is invalid");
    }
  }

  private favoritesCount(listingId: string): number {
    return Object.values(this.store.db.modFavoritesByProfile).filter((ids) => ids.includes(listingId)).length;
  }

  private decorate(listing: ModListing, profile?: Profile): ModListing {
    return {
      ...listing,
      favorites: this.favoritesCount(listing.id),
      isFavorite: profile ? this.store.getModFavorites(profile.id).includes(listing.id) : undefined,
    };
  }

  private canView(listing: ModListing, profile?: Profile): boolean {
    if (profile && listing.authorId === profile.id) return true;
    if (listing.status !== "published") return false;
    return listing.visibility === "public" || listing.visibility === "unlisted";
  }

  private uniqueSlug(base: string, excludeId?: string): string {
    const used = new Set(this.store.getModListings().filter((item) => item.id !== excludeId).map((item) => item.slug));
    let slug = slugify(base) || "mod";
    let counter = 2;
    while (used.has(slug)) {
      slug = `${slugify(base) || "mod"}-${counter}`;
      counter += 1;
    }
    return slug;
  }

  async publish(profile: Profile, input: PublishListingInput): Promise<ModListing> {
    const project = await this.mods.getProjectDetail(profile, input.projectId);
    const adapter = getAdapterForProject(project);
    const validation = await this.mods.validateProject(profile, project.id);
    if (!validation.ok) fail(400, "VALIDATION_FAILED", `Project validation failed: ${validation.errors.join("; ")}`);
    if (adapter.capabilities.build && !project.lastBuild?.ok) {
      const build = await this.mods.buildProject(profile, project.id);
      if (!build.ok) fail(400, "BUILD_REQUIRED", `Build failed before publishing: ${build.log}`);
    }
    const buffer = await this.mods.exportProject(profile, project.id);
    const inspected = inspectArchive(buffer);
    const hash = sha256(buffer);
    const existing = input.listingId
      ? this.store.findModListing(input.listingId)
      : this.store.getModListings().find((item) => item.projectId === project.id);
    if (existing && existing.authorId !== profile.id) fail(403, "FORBIDDEN", "You do not own this listing");
    const id = existing?.id ?? crypto.randomUUID();
    const name = (input.name || project.name).trim().slice(0, 120) || project.name;
    const slug = existing?.slug ?? this.uniqueSlug(name, id);
    const modVersion = (input.modVersion || project.version || "0.1.0").trim().slice(0, 40);
    const now = nowIso();
    const archiveFile = path.posix.join("mod-catalog", id, modVersion.replace(/[^a-zA-Z0-9._-]/g, "_"), `${slug}-${modVersion.replace(/[^a-zA-Z0-9._-]/g, "_")}.zip`);
    const archiveFull = safeJoin(this.dataDir, archiveFile);
    await fsp.mkdir(path.dirname(archiveFull), { recursive: true });
    await fsp.writeFile(archiveFull, buffer);
    let gameName = project.gameSlug;
    try {
      const game = await resolveGame(this.store, profile, project.gameSlug);
      gameName = game.name;
    } catch {
      // keep slug fallback
    }
    const sourceUrl = (input.sourceUrl ?? project.sourceUrl ?? existing?.sourceUrl ?? "").trim().slice(0, 500) || null;
    const license = (input.license ?? project.license ?? existing?.license ?? "").trim().slice(0, 120) || null;
    const releaseNotes = (input.releaseNotes ?? existing?.releaseNotes ?? input.changelog ?? project.changelog ?? "").trim().slice(0, 4000);
    const compatibility = input.compatibility ?? (project.compatibility && project.compatibility.length > 0 ? project.compatibility : existing?.compatibility ?? [adapter.name, ...adapter.supportNotes]);
    const versionEntry: ModListingVersion = {
      version: modVersion,
      changelog: (input.changelog || project.changelog || existing?.changelog || "").trim().slice(0, 4000),
      sha256: hash,
      archiveSize: buffer.length,
      publishedAt: now,
      releaseFile: path.posix.basename(archiveFile),
      manifest: inspected.manifest,
      gameVersion: input.gameVersion ?? project.manifest.gameVersion ?? existing?.gameVersion ?? null,
      loader: input.loader ?? project.manifest.loader ?? adapter.id,
      dependencies: project.manifest.dependencies,
      compatibility,
      sourceUrl,
      license,
      releaseNotes,
    };
    const history = [...(existing?.versionHistory || [])];
    const lastIndex = history.findIndex((item) => item.version === modVersion);
    if (lastIndex >= 0) history[lastIndex] = versionEntry;
    else history.push(versionEntry);
    const listing: ModListing = {
      id,
      slug,
      name,
      description: (input.description ?? project.description ?? existing?.description ?? "").trim().slice(0, 4000),
      authorId: profile.id,
      authorName: profile.name,
      authorHandle: profile.handle,
      gameSlug: project.gameSlug,
      gameName,
      gameVersion: input.gameVersion ?? project.manifest.gameVersion ?? existing?.gameVersion ?? null,
      modVersion,
      loader: input.loader ?? project.manifest.loader ?? adapter.id,
      adapterId: adapter.id,
      dependencies: project.manifest.dependencies,
      compatibility,
      screenshots: input.screenshots !== undefined ? sanitizeScreenshots(input.screenshots) : existing?.screenshots || [],
      previewImage: input.previewImage !== undefined ? (input.previewImage && /^(https?:\/\/|\/media\/)/i.test(input.previewImage) ? input.previewImage : null) : existing?.previewImage ?? null,
      changelog: versionEntry.changelog,
      archiveFile,
      archiveSize: buffer.length,
      sha256: hash,
      manifest: inspected.manifest,
      installInstructions: (input.installInstructions ?? existing?.installInstructions ?? `Import this archive in MashForge and install it with the ${adapter.name} adapter. ${adapter.requirements.join("; ")}`).trim().slice(0, 4000),
      tags: input.tags !== undefined ? sanitizeList(input.tags) : project.tags && project.tags.length > 0 ? sanitizeList(project.tags) : existing?.tags || [adapter.id],
      categories: input.categories !== undefined ? sanitizeList(input.categories) : existing?.categories || [project.gameSlug],
      sourceUrl,
      license,
      releaseNotes,
      verified: false,
      visibility: input.visibility ?? existing?.visibility ?? "public",
      status: "published",
      publishedAt: existing?.publishedAt ?? now,
      updatedAt: now,
      projectId: project.id,
      sourceHash: hash,
      downloads: existing?.downloads ?? 0,
      favorites: 0,
      versionHistory: history.slice(-20),
    };
    this.store.upsertModListing(listing);
    project.catalogListingId = listing.id;
    project.catalogVersion = modVersion;
    this.mods.recordEvent(project, "catalog", `Published catalog listing ${listing.slug} v${modVersion}`, `sha256 ${hash}`, profile.name);
    this.store.scheduleSave();
    this.hub?.broadcast({ type: "mod:update", gameSlug: project.gameSlug });
    return this.decorate(listing, profile);
  }

  async unpublish(profile: Profile, idOrSlug: string): Promise<ModListing> {
    const listing = this.store.findModListing(idOrSlug);
    if (!listing) fail(404, "LISTING_NOT_FOUND", "Mod listing not found");
    if (listing.authorId !== profile.id) fail(403, "FORBIDDEN", "You do not own this listing");
    listing.status = "unpublished";
    listing.updatedAt = nowIso();
    this.store.scheduleSave();
    return this.decorate(listing, profile);
  }

  async remove(profile: Profile, idOrSlug: string): Promise<{ ok: true }> {
    const listing = this.store.findModListing(idOrSlug);
    if (!listing) fail(404, "LISTING_NOT_FOUND", "Mod listing not found");
    if (listing.authorId !== profile.id) fail(403, "FORBIDDEN", "You do not own this listing");
    this.store.removeModListing(listing.id);
    for (const key of Object.keys(this.store.db.modFavoritesByProfile)) {
      this.store.db.modFavoritesByProfile[key] = this.store.db.modFavoritesByProfile[key].filter((id) => id !== listing.id);
    }
    await fsp.rm(path.join(this.dataDir, "mod-catalog", listing.id), { recursive: true, force: true }).catch(() => undefined);
    this.store.scheduleSave();
    return { ok: true };
  }

  list(profile: Profile | undefined, query: ModCatalogQuery = {}): ModCatalogResponse {
    const all = this.store.getModListings();
    const visible = all.filter((listing) => {
      if (profile && listing.authorId === profile.id) return true;
      if (listing.status !== "published") return false;
      if (listing.visibility === "public") return true;
      return false;
    });
    const search = (query.search || "").trim().toLowerCase();
    const filtered = visible.filter((listing) => {
      if (query.game && listing.gameSlug !== query.game) return false;
      if (query.loader && listing.loader !== query.loader) return false;
      if (query.category && !listing.categories.some((item) => item.toLowerCase() === query.category!.toLowerCase())) return false;
      if (query.tag && !listing.tags.some((item) => item.toLowerCase() === query.tag!.toLowerCase())) return false;
      if (query.author) {
        const author = query.author.toLowerCase();
        if (listing.authorId.toLowerCase() !== author && listing.authorHandle.toLowerCase() !== author && listing.authorName.toLowerCase() !== author) return false;
      }
      if (!search) return true;
      const haystack = [listing.name, listing.description, listing.authorName, listing.authorHandle, listing.gameName, listing.gameSlug, listing.loader || "", ...listing.tags, ...listing.categories].join(" ").toLowerCase();
      return haystack.includes(search);
    });
    const sort = query.sort || "trending";
    const sorted = [...filtered].sort((a, b) => {
      if (sort === "recently-updated") return b.updatedAt.localeCompare(a.updatedAt);
      if (sort === "recently-published") return b.publishedAt.localeCompare(a.publishedAt);
      if (sort === "name") return a.name.localeCompare(b.name);
      if (sort === "downloads") return b.downloads - a.downloads || b.updatedAt.localeCompare(a.updatedAt);
      return b.downloads - a.downloads || b.updatedAt.localeCompare(a.updatedAt);
    });
    const countBy = (values: string[]) => {
      const map = new Map<string, number>();
      for (const value of values) map.set(value, (map.get(value) || 0) + 1);
      return map;
    };
    const gameCounts = countBy(visible.map((item) => item.gameSlug));
    const loaderCounts = countBy(visible.map((item) => item.loader || "unknown"));
    const categoryCounts = countBy(visible.flatMap((item) => item.categories));
    const tagCounts = countBy(visible.flatMap((item) => item.tags));
    const gameNames = new Map(visible.map((item) => [item.gameSlug, item.gameName]));
    return {
      listings: sorted.map((listing) => this.decorate(listing, profile)),
      total: sorted.length,
      filters: {
        games: [...gameCounts.entries()].map(([slug, count]) => ({ slug, name: gameNames.get(slug) || slug, count })).sort((a, b) => a.name.localeCompare(b.name)),
        loaders: [...loaderCounts.entries()].map(([id, count]) => ({ id, count })).sort((a, b) => a.id.localeCompare(b.id)),
        categories: [...categoryCounts.entries()].map(([id, count]) => ({ id, count })).sort((a, b) => a.id.localeCompare(b.id)),
        tags: [...tagCounts.entries()].map(([id, count]) => ({ id, count })).sort((a, b) => a.id.localeCompare(b.id)),
      },
    };
  }

  get(profile: Profile | undefined, idOrSlug: string): ModListing {
    const listing = this.store.findModListing(idOrSlug);
    if (!listing || !this.canView(listing, profile)) fail(404, "LISTING_NOT_FOUND", "Mod listing not found");
    return this.decorate(listing, profile);
  }

  async download(profile: Profile | undefined, idOrSlug: string): Promise<{ listing: ModListing; buffer: Buffer; fileName: string; sha256: string }> {
    const listing = this.store.findModListing(idOrSlug);
    if (!listing || !this.canView(listing, profile)) fail(404, "LISTING_NOT_FOUND", "Mod listing not found");
    const file = this.archivePath(listing);
    let buffer: Buffer;
    try {
      buffer = await fsp.readFile(file);
    } catch {
      fail(404, "ARCHIVE_MISSING", "The listing archive is missing from local storage");
    }
    const actual = sha256(buffer);
    if (actual !== listing.sha256) fail(500, "ARCHIVE_HASH_MISMATCH", "The listing archive failed SHA-256 verification");
    listing.verified = true;
    listing.downloads += 1;
    listing.updatedAt = nowIso();
    if (profile) {
      const record: ModDownloadRecord = {
        id: crypto.randomUUID(),
        listingId: listing.id,
        listingSlug: listing.slug,
        listingName: listing.name,
        profileId: profile.id,
        version: listing.modVersion,
        sha256: actual,
        downloadedAt: nowIso(),
      };
      this.store.addModDownload(record);
    }
    this.store.scheduleSave();
    return { listing: this.decorate(listing, profile), buffer, fileName: `${listing.slug}-${listing.modVersion}.zip`, sha256: actual };
  }

  async verify(profile: Profile | undefined, idOrSlug: string): Promise<ModCatalogVerifyResult> {
    const listing = this.store.findModListing(idOrSlug);
    if (!listing || !this.canView(listing, profile)) fail(404, "LISTING_NOT_FOUND", "Mod listing not found");
    const file = this.archivePath(listing);
    let actualSha256: string | null = null;
    let archiveSize: number | null = null;
    let archiveExists = false;
    try {
      const buffer = await fsp.readFile(file);
      archiveExists = true;
      archiveSize = buffer.length;
      actualSha256 = sha256(buffer);
    } catch {
      archiveExists = false;
    }
    const ok = archiveExists && actualSha256 === listing.sha256;
    const warnings: string[] = [];
    if (!archiveExists) warnings.push("The stored archive is missing from local storage.");
    else if (!ok) warnings.push("The stored archive does not match the published SHA-256 hash.");
    if (listing.manifest.executableCount > 0) {
      warnings.push(`This release contains ${listing.manifest.executableCount} executable/script file(s). MashForge never runs them automatically.`);
    }
    listing.verified = ok;
    this.store.scheduleSave();
    return {
      ok,
      listingId: listing.id,
      slug: listing.slug,
      version: listing.modVersion,
      expectedSha256: listing.sha256,
      actualSha256,
      archiveExists,
      archiveSize,
      fileCount: listing.manifest.fileCount,
      executableCount: listing.manifest.executableCount,
      warnings,
      checkedAt: nowIso(),
    };
  }

  async favorite(profile: Profile, idOrSlug: string, favorite?: boolean): Promise<{ listing: ModListing; favorite: boolean }> {
    const listing = this.store.findModListing(idOrSlug);
    if (!listing || !this.canView(listing, profile)) fail(404, "LISTING_NOT_FOUND", "Mod listing not found");
    const current = this.store.getModFavorites(profile.id).includes(listing.id);
    const next = favorite === undefined ? !current : favorite;
    this.store.setModFavorite(profile.id, listing.id, next);
    return { listing: this.decorate(listing, profile), favorite: next };
  }

  history(profile: Profile): ModDownloadRecord[] {
    return this.store
      .getModDownloads(profile.id)
      .sort((a, b) => b.downloadedAt.localeCompare(a.downloadedAt));
  }

  async install(profile: Profile, idOrSlug: string): Promise<{ project: ModProject; listing: ModListing }> {
    const { listing, buffer, fileName } = await this.download(profile, idOrSlug);
    const inspection = await this.uploads.inspectBuffer(profile, {
      fileName,
      buffer,
      gameSlug: listing.gameSlug,
      adapterId: listing.adapterId,
    });
    if (!inspection.canImport) {
      await this.uploads.discard(profile, inspection.id).catch(() => undefined);
      fail(400, "UPLOAD_NOT_IMPORTABLE", inspection.errors.join(" ") || "The downloaded archive cannot be imported");
    }
    const committed = await this.uploads.commit(profile, inspection.id, {
      gameSlug: listing.gameSlug,
      adapterId: listing.adapterId,
      name: listing.name,
      mode: "new-project",
    });
    const project = committed.project;
    project.source = "import";
    project.sourceHash = listing.sha256;
    project.importedFrom = `catalog:${listing.slug}@${listing.modVersion}`;
    project.catalogListingId = listing.id;
    project.catalogVersion = listing.modVersion;
    project.description = project.description || listing.description;
    this.store.scheduleSave();
    return { project, listing };
  }
}
