import fsp from "node:fs/promises";
import path from "node:path";
import type { InstallProgress, InstallRecord, Mashup, Profile, RecipeStep } from "../shared/types";
import { normalizeRelativePath, safeJoin } from "./adapters/util";
import { fail, hashString, nowIso } from "./http";
import type { Store } from "./store";
import type { WsHub } from "./ws";

export interface InstallManagerOptions {
  store: Store;
  hub: WsHub;
  dataDir: string;
}

interface InstallJob {
  key: string;
  slug: string;
  profileId: string;
  cancelled: boolean;
  timers: Set<NodeJS.Timeout>;
  wake: Set<() => void>;
}

export interface InstallResult {
  install: InstallRecord;
  started: boolean;
  status: number;
}

const DEFAULT_STEPS: RecipeStep[] = [
  { id: "check", label: "Checking game files", detail: "Verifying required games are installed", durationMs: 4000 },
  { id: "download", label: "Grabbing files", detail: "Fetching the mashup package", durationMs: 14000 },
  { id: "apply", label: "Applying recipe", detail: "Backing up originals and applying reversible overrides", durationMs: 20000 },
  { id: "verify", label: "Setting things up", detail: "Wiring controls, audio, and MashForge Net session", durationMs: 9000 },
  { id: "launch", label: "Ready to play", detail: "Mashup installed — launch from your Library", durationMs: 3000 },
];

const MAX_STAGED_FILES = 60;

function jobSleep(job: InstallJob, ms: number): Promise<void> {
  return new Promise((resolve) => {
    if (job.cancelled) {
      resolve();
      return;
    }
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      job.timers.delete(timer);
      job.wake.delete(finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    job.timers.add(timer);
    job.wake.add(finish);
  });
}

export class InstallManager {
  private readonly store: Store;
  private readonly hub: WsHub;
  private readonly dataDir: string;
  private readonly jobs = new Map<string, InstallJob>();

  constructor(options: InstallManagerOptions) {
    this.store = options.store;
    this.hub = options.hub;
    this.dataDir = options.dataDir;
  }

  stagingDir(profileId: string, slug: string): string {
    return path.join(this.dataDir, "installs", profileId, slug);
  }

  private emitProgress(profileId: string, progress: InstallProgress): void {
    this.hub.sendToProfile(profileId, { type: "install:progress", progress });
  }

  reconcile(profileId: string): InstallRecord[] {
    const installs = this.store.getInstalls(profileId);
    let changed = false;
    for (const record of installs) {
      if (record.status !== "installed") continue;
      const mashup = this.store.findLiveMashup(record.slug);
      if (mashup && mashup.version !== record.version) {
        record.status = "update_available";
        record.updatedAt = nowIso();
        changed = true;
      }
    }
    if (changed) this.store.scheduleSave();
    return installs;
  }

  install(profile: Profile, slug: string): InstallResult {
    const mashup = this.store.findLiveMashup(slug);
    if (!mashup) fail(404, "MASHUP_NOT_FOUND", "Mashup not found");
    const existing = this.store.getInstall(profile.id, slug);
    if (existing) {
      if (existing.status === "installing") return { install: existing, started: false, status: 200 };
      if (existing.status === "installed") {
        if (existing.version === mashup.version) return { install: existing, started: false, status: 200 };
        existing.status = "update_available";
        existing.updatedAt = nowIso();
        this.store.scheduleSave();
        return { install: existing, started: false, status: 200 };
      }
      if (existing.status === "update_available") return { install: existing, started: false, status: 200 };
    }
    const record = this.createInstallingRecord(profile.id, mashup);
    this.store.upsertInstall(profile.id, record);
    this.startJob(profile, mashup, record);
    return { install: record, started: true, status: 202 };
  }

  update(profile: Profile, slug: string): InstallResult {
    const mashup = this.store.findLiveMashup(slug);
    if (!mashup) fail(404, "MASHUP_NOT_FOUND", "Mashup not found");
    const existing = this.store.getInstall(profile.id, slug);
    if (!existing) fail(404, "INSTALL_NOT_FOUND", "This mashup is not installed");
    if (existing.status === "installing") return { install: existing, started: false, status: 200 };
    const record = this.createInstallingRecord(profile.id, mashup);
    this.store.upsertInstall(profile.id, record);
    this.startJob(profile, mashup, record);
    return { install: record, started: true, status: 202 };
  }

  async uninstall(profile: Profile, slug: string): Promise<void> {
    const existing = this.store.getInstall(profile.id, slug);
    if (!existing) fail(404, "INSTALL_NOT_FOUND", "This mashup is not installed");
    this.cancelJob(`${profile.id}:${slug}`);
    this.store.removeInstall(profile.id, slug);
    await fsp.rm(this.stagingDir(profile.id, slug), { recursive: true, force: true }).catch(() => undefined);
  }

  cancelAll(): void {
    for (const key of [...this.jobs.keys()]) this.cancelJob(key);
  }

  private cancelJob(key: string): void {
    const job = this.jobs.get(key);
    if (!job) return;
    job.cancelled = true;
    this.jobs.delete(key);
    for (const wake of [...job.wake]) wake();
    for (const timer of job.timers) clearTimeout(timer);
    job.timers.clear();
    job.wake.clear();
  }

  private createInstallingRecord(profileId: string, mashup: Mashup): InstallRecord {
    const now = nowIso();
    return {
      slug: mashup.slug,
      version: mashup.version,
      status: "installing",
      installedAt: now,
      updatedAt: now,
      sizeBytes: mashup.recipe.sizeBytes,
      path: this.stagingDir(profileId, mashup.slug),
      manifest: [],
      progress: 0,
      step: "Checking game files",
    };
  }

  private startJob(profile: Profile, mashup: Mashup, record: InstallRecord): void {
    const key = `${profile.id}:${mashup.slug}`;
    this.cancelJob(key);
    const job: InstallJob = {
      key,
      slug: mashup.slug,
      profileId: profile.id,
      cancelled: false,
      timers: new Set(),
      wake: new Set(),
    };
    this.jobs.set(key, job);
    void this.runJob(job, profile, mashup, record).catch((err) => {
      if (job.cancelled) return;
      this.failJob(job, record, err instanceof Error ? err.message : "Install failed");
    });
  }

  private failJob(job: InstallJob, record: InstallRecord, message: string): void {
    this.jobs.delete(job.key);
    const current = this.store.getInstall(job.profileId, job.slug);
    if (!current) return;
    current.status = "failed";
    current.progress = 0;
    current.step = "Install failed";
    current.updatedAt = nowIso();
    this.store.upsertInstall(job.profileId, current);
    this.emitProgress(job.profileId, {
      slug: job.slug,
      status: "failed",
      progress: 0,
      step: "Install failed",
      error: message,
    });
  }

  private async runJob(job: InstallJob, profile: Profile, mashup: Mashup, record: InstallRecord): Promise<void> {
    const stagingDir = this.stagingDir(profile.id, mashup.slug);
    const filesDir = path.join(stagingDir, "files");
    const steps = mashup.recipe.steps.length > 0 ? mashup.recipe.steps : DEFAULT_STEPS;
    const totalRecipeMs = steps.reduce((sum, step) => sum + Math.max(100, step.durationMs), 0);
    const targetTotal = 2600 + (hashString(mashup.slug) % 1200);
    const scale = totalRecipeMs > 0 ? targetTotal / totalRecipeMs : 1;
    const durations = steps.map((step) => Math.max(140, Math.round(Math.max(100, step.durationMs) * scale)));

    this.emitProgress(profile.id, {
      slug: mashup.slug,
      status: "installing",
      progress: 0,
      step: steps[0]?.label ?? "Checking game files",
      detail: "Preparing staging folder",
    });

    await fsp.rm(stagingDir, { recursive: true, force: true });
    await fsp.mkdir(filesDir, { recursive: true });
    if (job.cancelled) return;

    const startedAt = nowIso();
    const recipeDoc = {
      mashup: {
        slug: mashup.slug,
        title: mashup.title,
        version: mashup.version,
        games: mashup.games.map((game) => ({ slug: game.slug, name: game.name })),
      },
      recipe: mashup.recipe,
      profileId: profile.id,
      installedAt: startedAt,
    };
    await fsp.writeFile(path.join(stagingDir, "recipe.json"), JSON.stringify(recipeDoc, null, 2), "utf8");
    const manifestEntries: { path: string; sizeBytes: number }[] = [
      { path: "recipe.json", sizeBytes: Buffer.byteLength(JSON.stringify(recipeDoc, null, 2)) },
    ];

    const staged = await this.writeStagedFiles(filesDir, mashup);
    manifestEntries.push(...staged);
    if (job.cancelled) return;

    const stepCount = steps.length;
    for (let i = 0; i < stepCount; i += 1) {
      if (job.cancelled) return;
      const step = steps[i];
      const stepStart = (i / stepCount) * 100;
      const stepEnd = ((i + 1) / stepCount) * 100;
      const duration = durations[i];
      this.emitProgress(profile.id, {
        slug: mashup.slug,
        status: "installing",
        progress: Math.min(99, Math.round(stepStart)),
        step: step.label,
        detail: step.detail,
      });
      let elapsed = 0;
      const chunk = 100;
      while (elapsed < duration) {
        if (job.cancelled) return;
        const slice = Math.min(chunk, duration - elapsed);
        await jobSleep(job, slice);
        if (job.cancelled) return;
        elapsed += slice;
        const fraction = duration > 0 ? elapsed / duration : 1;
        const progress = Math.min(99, Math.round(stepStart + (stepEnd - stepStart) * fraction));
        this.emitProgress(profile.id, {
          slug: mashup.slug,
          status: "installing",
          progress,
          step: step.label,
          detail: step.detail,
        });
      }
    }
    if (job.cancelled) return;

    const installedAt = nowIso();
    const readme = this.buildReadme(profile, mashup, installedAt);
    const manifestDoc = {
      slug: mashup.slug,
      title: mashup.title,
      version: mashup.version,
      profileId: profile.id,
      installedAt,
      files: [
        ...manifestEntries,
        { path: "manifest.json", sizeBytes: 0 },
        { path: "README.txt", sizeBytes: Buffer.byteLength(readme) },
      ],
    };
    const manifestText = JSON.stringify(manifestDoc, null, 2);
    await fsp.writeFile(path.join(stagingDir, "manifest.json"), manifestText, "utf8");
    await fsp.writeFile(path.join(stagingDir, "README.txt"), readme, "utf8");
    if (job.cancelled) return;

    const manifestList = ["recipe.json", ...staged.map((entry) => entry.path), "manifest.json", "README.txt"];
    const current = this.store.getInstall(profile.id, mashup.slug);
    const finalRecord: InstallRecord = {
      ...(current ?? record),
      slug: mashup.slug,
      version: mashup.version,
      status: "installed",
      installedAt,
      updatedAt: installedAt,
      sizeBytes: mashup.recipe.sizeBytes,
      path: stagingDir,
      manifest: manifestList,
      progress: 100,
      step: "Ready to play",
    };
    this.jobs.delete(job.key);
    if (job.cancelled) return;
    this.store.upsertInstall(profile.id, finalRecord);
    this.emitProgress(profile.id, {
      slug: mashup.slug,
      status: "installed",
      progress: 100,
      step: "Ready to play",
      detail: "Mashup installed",
    });
    this.hub.sendToProfile(profile.id, { type: "install:done", install: finalRecord });
    const notification = this.store.addNotification(profile.id, {
      type: "install",
      title: "Ready to play",
      body: `${mashup.title} is installed and ready to launch.`,
      link: `/m/${mashup.slug}`,
    });
    this.hub.sendToProfile(profile.id, { type: "notification", notification });
  }

  private async writeStagedFiles(
    filesDir: string,
    mashup: Mashup,
  ): Promise<{ path: string; sizeBytes: number }[]> {
    const entries: { path: string; sizeBytes: number }[] = [];
    const recipeFiles = mashup.recipe.files.slice(0, MAX_STAGED_FILES);
    const writeOne = async (rel: string, sizeBytes: number) => {
      let resolved: string;
      try {
        resolved = safeJoin(filesDir, rel);
      } catch {
        return;
      }
      await fsp.mkdir(path.dirname(resolved), { recursive: true });
      const content = `MashForge staged file\nmashup: ${mashup.slug}\nversion: ${mashup.version}\npath: ${rel}\n`;
      await fsp.writeFile(resolved, content, "utf8");
      entries.push({ path: `files/${rel}`, sizeBytes });
    };
    for (const file of recipeFiles) {
      const rel = normalizeRelativePath(file.path);
      if (!rel) continue;
      await writeOne(rel, file.sizeBytes);
    }
    if (entries.length === 0) {
      await writeOne("overrides.json", 0);
    }
    return entries;
  }

  private buildReadme(profile: Profile, mashup: Mashup, installedAt: string): string {
    const games = mashup.games
      .map((game) => ` - ${game.name} (${game.slug})${game.installPath ? ` — ${game.installPath}` : ""}`)
      .join("\n");
    return [
      `${mashup.title} v${mashup.version}`,
      mashup.tagline,
      "",
      `Installed for ${profile.name} (@${profile.handle}) at ${installedAt}`,
      "",
      "Games:",
      games || " - (none listed)",
      "",
      "Files in this folder:",
      " - recipe.json   — the mashup recipe used for install and repair",
      " - manifest.json — list of staged files and sizes",
      " - README.txt    — this file",
      " - files/        — staged overrides applied by the recipe",
      "",
      "This folder is a staging area managed by MashForge.",
      "Uninstalling the mashup removes it and restores the original game state.",
      "",
    ].join("\n");
  }
}
