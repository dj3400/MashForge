import fsp from "node:fs/promises";
import path from "node:path";
import type {
  AdapterCompatibility,
  AdapterInfo,
  Game,
  LaunchResult,
  ModBuildResult,
  ModInstallRecord,
  ModManifest,
  ModProject,
  ModTemplate,
} from "../../shared/types";
import {
  adapterInfo,
  type AdapterContext,
  type AdapterInstallResult,
  type AdapterValidation,
  type GameAdapter,
  type ScaffoldInput,
  type ScaffoldResult,
} from "./types";
import {
  parseIniSections,
  readTextSafe,
  resolveGameDir,
  serializeIniSections,
  steamCommonDirs,
  writeFileEnsured,
  zipDirectory,
} from "./fileBased";
import {
  installDirectory,
  launchGenericGame,
  listFilesRecursive,
  pathExists,
  pathExistsSync,
  removeDir,
  restoreDirectory,
} from "./util";

const ADAPTER_ID = "witcher3-mods";
const GAME_SLUGS = ["the-witcher-3", "witcher-3", "the-witcher-3-wild-hunt"];

const TEMPLATES: ModTemplate[] = [
  {
    id: "witcher3-folder-mod",
    adapterId: ADAPTER_ID,
    name: "Witcher 3 folder mod",
    description: "Creates a folder mod with package/content/ and package/bin/ that installs into Mods/mod<slug>/ with backup/restore and mods.settings load order.",
    modType: "folder-mod",
    creationLevel: "scaffold",
    files: ["package/content/mashforge/<slug>/README.txt", "package/bin/config/r4game/user_config_matrix/pc/mashforge_<slug>.txt"],
    buildRequirements: ["None — MashForge packages package/ into a deterministic zip."],
    installMethod: "Copies package/ into <The Witcher 3>/Mods/mod<slug>/ with backup/restore and writes [mod<slug>] Enabled=1 Priority=<n> to mods.settings.",
    validation: ["package/ must contain at least one file", "Warns when package/ only contains documentation/config text files"],
    limitations: ["Does not compile WitcherScript or author REDkit assets.", "In-game behavior is not verified on this PC."],
    requiresTools: [],
    default: true,
  },
  {
    id: "witcher3-script-mod",
    adapterId: ADAPTER_ID,
    name: "Witcher 3 WitcherScript scaffold",
    description: "Creates a folder mod with a WitcherScript source file under package/content/scripts/local/ plus config files.",
    modType: "script-mod",
    creationLevel: "scaffold",
    files: ["package/content/scripts/local/mashforge_<slug>.ws", "package/content/mashforge/<slug>/README.txt"],
    buildRequirements: ["None — MashForge packages package/ into a deterministic zip; WitcherScript is loaded by the game"],
    installMethod: "Copies package/ into <The Witcher 3>/Mods/mod<slug>/ with backup/restore and writes mods.settings.",
    validation: ["At least one .ws file must exist under package/content/scripts/"],
    limitations: ["Creates a WitcherScript source scaffold; it is not compiled or validated by the game on this PC.", "In-game behavior is not verified on this PC."],
    requiresTools: ["The Witcher 3 (for in-game testing)"],
  },
];

function isScriptMod(project: Pick<ModProject, "templateId" | "modType" | "manifest">): boolean {
  return project.templateId === "witcher3-script-mod" || project.modType === "script-mod" || project.manifest.modType === "script-mod" || project.manifest.loader === "witcherscript";
}

function modFolderName(slug: string): string {
  const cleaned = slug.replace(/[^a-z0-9_-]/gi, "_").toLowerCase() || "mod";
  return cleaned.startsWith("mod") ? cleaned : `mod${cleaned}`;
}

function resolveWitcherGameDir(game: Game): string | null {
  return resolveGameDir(game, steamCommonDirs(["The Witcher 3"]));
}

function resolveModsDir(game: Game): string | null {
  if (game.modsDir) return game.modsDir;
  const gameDir = resolveWitcherGameDir(game);
  return gameDir ? path.join(gameDir, "Mods") : null;
}

export function resolveWitcherSettingsFile(game: Game): string | null {
  if (game.modsDir) return path.join(path.dirname(game.modsDir), "mods.settings");
  const override = process.env.MASHFORGE_WITCHER3_SETTINGS?.trim();
  if (override) return override;
  const home = process.env.USERPROFILE || process.env.HOME;
  if (home) {
    const oneDriveRoots = [process.env.OneDrive, process.env.OneDriveConsumer, process.env.OneDriveCommercial]
      .filter((value): value is string => Boolean(value && value.trim()))
      .map((value) => path.resolve(value.trim()));
    const candidates = [
      ...oneDriveRoots.map((root) => path.join(root, "Documents", "The Witcher 3", "mods.settings")),
      path.join(home, "OneDrive", "Documents", "The Witcher 3", "mods.settings"),
      path.join(home, "Documents", "The Witcher 3", "mods.settings"),
    ];
    for (const candidate of candidates) {
      if (pathExistsSync(path.dirname(candidate))) return candidate;
    }
  }
  const gameDir = resolveWitcherGameDir(game);
  return gameDir ? path.join(gameDir, "mods.settings") : null;
}

function resolveSettingsFile(game: Game): string | null {
  return resolveWitcherSettingsFile(game);
}

async function updateSettings(file: string, entries: { name: string; enabled: boolean; priority: number }[]): Promise<void> {
  const text = (await readTextSafe(file)) || "; MashForge managed Witcher 3 mod settings\n";
  const parsed = parseIniSections(text);
  for (const entry of entries) {
    if (!parsed.sections.has(entry.name)) {
      parsed.order.push(entry.name);
    } else {
      parsed.order = parsed.order.filter((name) => name !== entry.name);
      parsed.order.push(entry.name);
    }
    parsed.sections.set(entry.name, {
      ...(parsed.sections.get(entry.name) || {}),
      Enabled: entry.enabled ? "true" : "false",
      Priority: String(entry.priority),
    });
  }
  await writeFileEnsured(file, serializeIniSections(parsed));
}

async function removeSettingsSections(file: string, names: string[]): Promise<void> {
  const text = await readTextSafe(file);
  if (!text) return;
  const parsed = parseIniSections(text);
  const lower = new Set(names.map((name) => name.toLowerCase()));
  parsed.order = parsed.order.filter((name) => !lower.has(name.toLowerCase()));
  for (const name of names) parsed.sections.delete(name);
  await writeFileEnsured(file, serializeIniSections(parsed));
}

function buildManifest(input: ScaffoldInput): ModManifest {
  const now = new Date().toISOString();
  const scriptMod = input.templateId === "witcher3-script-mod" || input.modType === "script-mod";
  return {
    schemaVersion: 1,
    id: input.projectId,
    name: input.name,
    version: input.version,
    gameSlug: input.game.slug,
    adapterId: ADAPTER_ID,
    description: input.description,
    author: { id: input.profile.id, name: input.profile.name, handle: input.profile.handle },
    dependencies: [],
    files: [{ source: "package", target: modFolderName(input.slug), kind: "directory" }],
    installRoot: "Mods",
    launch: { method: "auto" },
    capabilities: scriptMod ? ["folder-mod", "witcherscript", "load-order", "mods-settings"] : ["folder-mod", "load-order", "mods-settings"],
    loader: scriptMod ? "witcherscript" : "witcher3-folder-mod",
    modType: scriptMod ? "script-mod" : "folder-mod",
    templateId: scriptMod ? "witcher3-script-mod" : "witcher3-folder-mod",
    createdAt: now,
    updatedAt: now,
  };
}

export const witcher3Adapter: GameAdapter = {
  id: ADAPTER_ID,
  name: "The Witcher 3 Folder Mod",
  description:
    "Creates and installs folder mods into the game's Mods directory with backup/restore, enable/disable, and mods.settings load-order management.",
  gameSlugs: GAME_SLUGS,
  capabilities: {
    create: true,
    build: true,
    install: true,
    launch: true,
    import: true,
    enableDisable: true,
    loadOrder: true,
    dependencies: true,
    conflictDetection: true,
  },
  requirements: ["The Witcher 3", "Game install folder", "Mods folder and mods.settings access"],
  supportLevel: "partial",
  templates: TEMPLATES,
  creationLevel: "scaffold",
  creationNotes: [
    "Folder mods and WitcherScript source scaffolds are created, validated, zipped, installed into Mods/mod<slug>/ with backup/restore, and managed in mods.settings.",
    "WitcherScript is not compiled by MashForge; REDkit asset authoring is not implemented.",
  ],
  supportNotes: [
    "Real folder-mod installation into Mods with backup/restore, enable/disable, and mods.settings load order.",
    "Scaffolds folder mods with content/ and bin/ and a WitcherScript source scaffold; it does not compile WitcherScript or author REDkit assets.",
    "Real game launch is unverified on this PC; launch uses the configured executable or Steam App ID.",
  ],
  info(): AdapterInfo {
    return adapterInfo(this);
  },

  async scaffold(input: ScaffoldInput): Promise<ScaffoldResult> {
    const manifest = buildManifest(input);
    const readme = [
      `# ${input.name}`,
      "",
      input.description || `A MashForge folder mod for ${input.game.name}.`,
      "",
      "## Structure",
      "- `package/content/` and `package/bin/` are copied into `<The Witcher 3>/Mods/mod<slug>/`.",
      "- Add real Witcher 3 mod files (scripts, textures, configs) under `package/content/` or `package/bin/`.",
      "- MashForge prefixes the folder with `mod` because The Witcher 3 only loads mod folders whose names start with `mod`.",
      "",
      "## Load order",
      "MashForge writes `[mod<slug>] Enabled=1 Priority=<n>` to `mods.settings` and supports reordering from Mod Manager.",
      "",
    ].join("\n");
    const files: Record<string, string | Buffer> = {
      "mashforge.mod.json": JSON.stringify(manifest, null, 2),
      "README.md": readme,
      [`package/content/mashforge/${input.slug}/README.txt`]: `${input.name}\n${input.description || "MashForge folder mod"}\n`,
      [`package/bin/config/r4game/user_config_matrix/pc/mashforge_${input.slug}.txt`]: `${input.name} (MashForge)\n`,
    };
    if (input.templateId === "witcher3-script-mod" || input.modType === "script-mod") {
      const safeSlug = input.slug.replace(/[^a-z0-9_]/gi, "_").toLowerCase() || "mod";
      files[`package/content/scripts/local/mashforge_${safeSlug}.ws`] = [
        `// ${input.name} — MashForge WitcherScript scaffold`,
        "// Add WitcherScript functions and event handlers here.",
        "// MashForge does not compile WitcherScript; test the script in-game.",
        "",
        `function MashForge_${safeSlug}_Loaded()`,
        "{",
        "    // Add WitcherScript logic here.",
        "}",
        "",
      ].join("\n");
    }
    return { manifest, files };
  },

  async validate(ctx: AdapterContext): Promise<AdapterValidation> {
    const errors: string[] = [];
    const warnings: string[] = [];
    const packageDir = path.join(ctx.projectDir, "package");
    if (!(await pathExists(packageDir))) {
      errors.push("package/ folder is missing");
    } else {
      const files = await listFilesRecursive(packageDir, 5000);
      const meaningful = files.filter((file) => !file.toLowerCase().endsWith("readme.txt") && !file.toLowerCase().endsWith(".txt"));
      if (files.length === 0) errors.push("package/ has no files to install");
      else if (meaningful.length === 0) warnings.push("package/ only contains documentation/config text files; add real content/ or bin/ assets.");
    }
    if (isScriptMod(ctx.project)) {
      const scriptsDir = path.join(ctx.projectDir, "package", "content", "scripts");
      const scripts = (await pathExists(scriptsDir)) ? await listFilesRecursive(scriptsDir, 2000) : [];
      if (!scripts.some((file) => file.toLowerCase().endsWith(".ws"))) errors.push("No .ws WitcherScript file found under package/content/scripts/");
      warnings.push("WitcherScript is not compiled or validated by MashForge; test the script in-game.");
    }
    const gameDir = resolveWitcherGameDir(ctx.game);
    if (!gameDir) warnings.push("The Witcher 3 folder was not found. Set the game path in Settings → Library & games before installing.");
    const settings = resolveSettingsFile(ctx.game);
    if (settings) warnings.push(`Managed load order is written to ${settings}.`);
    return { ok: errors.length === 0, errors, warnings };
  },

  async build(ctx: AdapterContext): Promise<ModBuildResult> {
    const packageDir = path.join(ctx.projectDir, "package");
    if (!(await pathExists(packageDir))) return { ok: false, log: "package/ folder is missing", artifacts: [] };
    const zipPath = path.join(ctx.projectDir, "dist", `${ctx.project.slug}.zip`);
    const result = await zipDirectory(packageDir, zipPath);
    return {
      ok: true,
      log: `Built ${path.basename(zipPath)} (${result.sizeBytes} bytes, ${result.fileCount} files) from package/.`,
      artifacts: [`dist/${ctx.project.slug}.zip`],
    };
  },

  async install(ctx: AdapterContext, installId: string): Promise<AdapterInstallResult> {
    const gameDir = resolveWitcherGameDir(ctx.game);
    const modsDir = resolveModsDir(ctx.game);
    if (!gameDir || !modsDir) throw new Error("The Witcher 3 folder was not found. Set the game path in Settings → Library & games.");
    const packageDir = path.join(ctx.projectDir, "package");
    if (!(await pathExists(packageDir))) throw new Error("package/ folder is missing");
    const folderName = modFolderName(ctx.project.slug);
    const targetDir = path.join(modsDir, folderName);
    const backupDir = path.join(ctx.dataDir, "mod-backups", ctx.profile.id, installId, ctx.project.slug);
    const settings = resolveSettingsFile(ctx.game);
    const existingSettingsText = settings && (await pathExists(settings)) ? await readTextSafe(settings) : null;
    const { files } = await installDirectory(packageDir, targetDir, backupDir, "Mods");
    if (existingSettingsText !== null) {
      await writeFileEnsured(path.join(backupDir, "mods.settings"), existingSettingsText);
    }
    if (settings) await updateSettings(settings, [{ name: folderName, enabled: true, priority: 100 }]);
    return {
      ok: true,
      targetDir,
      backupDir,
      installRoot: "Mods",
      files,
      message: `Installed folder mod to ${targetDir}${settings ? ` and enabled it in ${settings}` : ""}`,
    };
  },

  async uninstall(ctx: AdapterContext, install: ModInstallRecord): Promise<void> {
    const settings = resolveSettingsFile(ctx.game);
    const folderName = path.basename(install.targetDir);
    if (settings) {
      await removeSettingsSections(settings, [folderName]);
      const backup = path.join(install.backupDir, "mods.settings");
      if (await pathExists(backup)) {
        const original = parseIniSections((await readTextSafe(backup)) || "");
        const originalSection = original.sections.get(folderName);
        if (originalSection) {
          const enabled = originalSection.Enabled === "1" || originalSection.Enabled?.toLowerCase() === "true";
          const priority = Number.parseInt(originalSection.Priority || "100", 10);
          await updateSettings(settings, [{ name: folderName, enabled, priority: Number.isFinite(priority) ? priority : 100 }]);
        }
      }
    }
    await restoreDirectory(install);
    const modsDir = resolveModsDir(ctx.game);
    if (modsDir) await removeDir(path.join(modsDir, ".mashforge-disabled", folderName));
  },

  async enable(ctx: AdapterContext, install: ModInstallRecord): Promise<void> {
    const settings = resolveSettingsFile(ctx.game);
    if (settings) {
      const folderName = path.basename(install.targetDir);
      const parsed = parseIniSections((await readTextSafe(settings)) || "");
      const existingPriority = Number.parseInt(parsed.sections.get(folderName)?.Priority || "", 10);
      const priority = Number.isFinite(existingPriority) ? existingPriority : install.loadOrder ?? 100;
      await updateSettings(settings, [{ name: folderName, enabled: true, priority }]);
    }
    for (const file of install.files) file.enabled = true;
  },

  async disable(ctx: AdapterContext, install: ModInstallRecord): Promise<void> {
    const settings = resolveSettingsFile(ctx.game);
    if (settings) {
      const folderName = path.basename(install.targetDir);
      const parsed = parseIniSections((await readTextSafe(settings)) || "");
      const existingPriority = Number.parseInt(parsed.sections.get(folderName)?.Priority || "", 10);
      const priority = Number.isFinite(existingPriority) ? existingPriority : install.loadOrder ?? 100;
      await updateSettings(settings, [{ name: folderName, enabled: false, priority }]);
    }
    for (const file of install.files) file.enabled = false;
  },

  async launch(ctx: AdapterContext, _install: ModInstallRecord | null): Promise<LaunchResult> {
    return launchGenericGame(ctx.game);
  },

  async applyLoadOrder(ctx: AdapterContext, installs: ModInstallRecord[], order: string[]): Promise<{ ok: boolean; message: string; path?: string | null }> {
    const settings = resolveSettingsFile(ctx.game);
    if (!settings) return { ok: false, message: "No mods.settings location could be resolved for The Witcher 3." };
    const byProject = new Map(installs.map((install) => [install.projectId, install]));
    const entries: { name: string; enabled: boolean; priority: number }[] = [];
    let priority = 1;
    for (const projectId of order) {
      const install = byProject.get(projectId);
      if (!install) continue;
      entries.push({ name: path.basename(install.targetDir) || projectId, enabled: install.status === "installed", priority });
      priority += 1;
    }
    await updateSettings(settings, entries);
    return { ok: true, message: `Wrote ${entries.length} managed mod${entries.length === 1 ? "" : "s"} to ${settings}`, path: settings };
  },

  compatibility(game: Game, _project?: ModProject | null): AdapterCompatibility {
    const dir = resolveWitcherGameDir(game);
    const modsDir = resolveModsDir(game);
    const settings = resolveSettingsFile(game);
    const issues: string[] = [];
    const warnings: string[] = [];
    const notes: string[] = [];
    if (!dir) issues.push("The Witcher 3 folder was not found. Set the game path in Settings → Library & games.");
    else notes.push(`Game folder: ${dir}`);
    if (modsDir) notes.push(`Mods folder: ${modsDir}`);
    if (settings) notes.push(`Load order file: ${settings}`);
    warnings.push("Folder mods are supported; WitcherScript/REDkit asset authoring is not.");
    const canLaunch = Boolean(game.executablePath && pathExistsSync(game.executablePath)) || Boolean(game.steamAppId) || Boolean(dir);
    return {
      adapterId: ADAPTER_ID,
      gameSlug: game.slug,
      supported: true,
      gameDetected: Boolean(dir),
      gamePath: dir,
      canCreate: true,
      canBuild: true,
      canInstall: Boolean(dir && modsDir),
      canLaunch,
      issues,
      warnings,
      notes,
      supportLevel: "partial",
      supportNotes: [
        "Real folder-mod install, backup/restore, enable/disable, and mods.settings load order.",
        "WitcherScript source scaffold is created but not compiled; REDkit asset authoring is not implemented; real game launch unverified on this PC.",
      ],
    };
  },
};
