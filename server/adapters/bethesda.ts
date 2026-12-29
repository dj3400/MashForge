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
  listFilesWithExtensions,
  readTextSafe,
  resolveGameDir,
  steamCommonDirs,
  writeFileEnsured,
  zipDirectory,
} from "./fileBased";
import {
  installOverlay,
  launchGenericGame,
  listFilesRecursive,
  pathExists,
  pathExistsSync,
  restoreOverlay,
  safeJoin,
} from "./util";

const ADAPTER_ID = "bethesda-data";
const GAME_SLUGS = ["skyrim-se", "skyrim", "skyrim-special-edition", "fallout-4"];
const PLUGIN_EXTENSIONS = [".esp", ".esm", ".esl"];

const TEMPLATES: ModTemplate[] = [
  {
    id: "bethesda-loose-files",
    adapterId: ADAPTER_ID,
    name: "Bethesda loose-file mod",
    description: "Creates a loose-file mod with package/Data/ (SKSE plugin INI and translation file) that installs into the game's Data folder with per-file backup/restore.",
    modType: "loose-files",
    creationLevel: "scaffold",
    files: ["package/Data/SKSE/Plugins/<slug>.ini", "package/Data/Interface/Translations/<slug>_english.txt"],
    buildRequirements: ["None — MashForge packages package/Data into a deterministic zip."],
    installMethod: "Copies package/Data into the game's Data folder with per-file backup/restore. Any .esp/.esm/.esl files are added to plugins.txt.",
    validation: ["package/Data must contain at least one file", "Warns when no .esp/.esm/.esl plugin is present"],
    limitations: ["Does not author binary ESP/ESM/ESL plugin records; use Creation Kit or xEdit for plugin records.", "Real game launch and in-game behavior are not verified on this PC."],
    requiresTools: [],
    default: true,
  },
  {
    id: "bethesda-plugin-data",
    adapterId: ADAPTER_ID,
    name: "Bethesda plugin + data project",
    description: "Creates a plugin-ready data project with package/Data loose files plus a plugin/ record plan (plugin.json) and README. Add a Creation Kit/xEdit-built .esp/.esm/.esl to package/Data to install and manage it in plugins.txt.",
    modType: "plugin-data",
    creationLevel: "scaffold",
    files: ["package/Data/...", "plugin/plugin.json", "plugin/README.md"],
    buildRequirements: ["None for the data project zip; binary plugin records require Creation Kit or xEdit"],
    installMethod: "Copies package/Data into Data with per-file backup/restore; any .esp/.esm/.esl in package/Data is added to plugins.txt with load-order management.",
    validation: ["plugin/plugin.json must be valid JSON with pluginName, masters, and records", "package/Data must contain at least one file"],
    limitations: ["Creates a plugin-ready data project and record plan; it does not generate binary ESP/ESM/ESL records.", "Place an existing or Creation Kit/xEdit-built plugin in package/Data/ to install and manage it.", "In-game behavior is not verified on this PC."],
    requiresTools: ["Creation Kit or xEdit for binary plugin records (optional)"],
  },
];

function isPluginData(project: Pick<ModProject, "templateId" | "modType" | "manifest">): boolean {
  return project.templateId === "bethesda-plugin-data" || project.modType === "plugin-data" || project.manifest.modType === "plugin-data" || project.manifest.loader === "plugin-data";
}

function isSkyrim(gameSlug: string): boolean {
  return gameSlug.startsWith("skyrim");
}

function resolveBethesdaGameDir(game: Game): string | null {
  const folder = isSkyrim(game.slug) ? "Skyrim Special Edition" : "Fallout 4";
  return resolveGameDir(game, steamCommonDirs([folder]));
}

function resolveDataDir(game: Game): string | null {
  if (game.modsDir) return game.modsDir;
  const gameDir = resolveBethesdaGameDir(game);
  return gameDir ? path.join(gameDir, "Data") : null;
}

function resolveLoadOrderFile(game: Game): string | null {
  if (game.modsDir) return path.join(path.dirname(game.modsDir), "plugins.txt");
  const gameDir = resolveBethesdaGameDir(game);
  if (!gameDir) return null;
  const localAppData = process.env.LOCALAPPDATA;
  if (localAppData) {
    const folder = isSkyrim(game.slug) ? "Skyrim Special Edition" : "Fallout4";
    const candidate = path.join(localAppData, folder, "plugins.txt");
    if (pathExistsSync(path.dirname(candidate))) return candidate;
  }
  return path.join(gameDir, "plugins.txt");
}

async function dataSourceDir(projectDir: string): Promise<string | null> {
  const nested = path.join(projectDir, "package", "Data");
  if (await pathExists(nested)) return nested;
  const pkg = path.join(projectDir, "package");
  if (await pathExists(pkg)) return pkg;
  return null;
}

function pluginNamesFromFiles(files: { source: string; target: string }[]): string[] {
  const names: string[] = [];
  for (const file of files) {
    const candidate = path.posix.basename((file.source || file.target).replace(/\\/g, "/"));
    if (PLUGIN_EXTENSIONS.some((ext) => candidate.toLowerCase().endsWith(ext))) {
      if (!names.some((name) => name.toLowerCase() === candidate.toLowerCase())) names.push(candidate);
    }
  }
  return names;
}

async function readPluginLines(file: string): Promise<string[]> {
  const text = await readTextSafe(file);
  return text ? text.split(/\r?\n/) : [];
}

async function writePluginLines(file: string, lines: string[]): Promise<void> {
  await writeFileEnsured(file, `${lines.join("\n").trimEnd()}\n`);
}

async function setPlugins(file: string, plugins: string[], enabled: boolean): Promise<void> {
  const lines = await readPluginLines(file);
  const lower = new Set(plugins.map((plugin) => plugin.toLowerCase()));
  const filtered = lines.filter((line) => {
    const trimmed = line.trim().replace(/^\*/, "");
    return !lower.has(trimmed.toLowerCase());
  });
  for (const plugin of plugins) filtered.push(enabled ? `*${plugin}` : plugin);
  await writePluginLines(file, filtered);
}

async function removePlugins(file: string, plugins: string[]): Promise<void> {
  const lines = await readPluginLines(file);
  const lower = new Set(plugins.map((plugin) => plugin.toLowerCase()));
  const filtered = lines.filter((line) => {
    const trimmed = line.trim().replace(/^\*/, "");
    return !lower.has(trimmed.toLowerCase());
  });
  await writePluginLines(file, filtered);
}

async function setManagedOrder(file: string, managedPlugins: string[], orderedPlugins: string[]): Promise<void> {
  const lines = await readPluginLines(file);
  const lower = new Set(managedPlugins.map((plugin) => plugin.toLowerCase()));
  const filtered = lines.filter((line) => {
    const trimmed = line.trim().replace(/^\*/, "");
    return !lower.has(trimmed.toLowerCase());
  });
  for (const plugin of orderedPlugins) filtered.push(`*${plugin}`);
  await writePluginLines(file, filtered);
}

function buildManifest(input: ScaffoldInput): ModManifest {
  const now = new Date().toISOString();
  const pluginData = input.templateId === "bethesda-plugin-data" || input.modType === "plugin-data";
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
    files: [{ source: "package/Data", target: ".", kind: "directory" }],
    installRoot: "Data",
    launch: { method: "auto" },
    capabilities: pluginData ? ["loose-files", "plugins", "plugin-data", "load-order"] : ["loose-files", "plugins", "load-order"],
    loader: pluginData ? "plugin-data" : "loose-files",
    modType: pluginData ? "plugin-data" : "loose-files",
    templateId: pluginData ? "bethesda-plugin-data" : "bethesda-loose-files",
    createdAt: now,
    updatedAt: now,
  };
}

export const bethesdaAdapter: GameAdapter = {
  id: ADAPTER_ID,
  name: "Bethesda Data / Plugin Mod (Skyrim SE, Fallout 4)",
  description:
    "Creates and installs loose-file and plugin mods into the game's Data folder with per-file backup/restore, enable/disable, and plugins.txt load-order management. Does not author binary ESP/ESM/ESL plugins.",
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
  requirements: ["Skyrim Special Edition or Fallout 4", "Game install folder", "Data folder and plugins.txt access"],
  supportLevel: "partial",
  templates: TEMPLATES,
  creationLevel: "scaffold",
  creationNotes: [
    "Loose-file and plugin-data projects are created, validated, zipped, installed into Data with per-file backup/restore, and managed in plugins.txt.",
    "Binary ESP/ESM/ESL record authoring is not implemented; use Creation Kit or xEdit and place the plugin in package/Data/.",
  ],
  supportNotes: [
    "Real loose-file and plugin installation into Data with per-file backup/restore, enable/disable, and plugins.txt load order.",
    "Creates loose-file and plugin-ready data scaffolds; binary ESP/ESM/ESL plugin authoring is not implemented.",
    "Real game launch is unverified on this PC; launch uses the configured executable or Steam App ID.",
  ],
  info(): AdapterInfo {
    return adapterInfo(this);
  },

  async scaffold(input: ScaffoldInput): Promise<ScaffoldResult> {
    const manifest = buildManifest(input);
    const safeSlug = input.slug.replace(/[^a-z0-9_-]/gi, "_").toLowerCase();
    const readme = [
      `# ${input.name}`,
      "",
      input.description || `A MashForge loose-file mod for ${input.game.name}.`,
      "",
      "## Structure",
      "- `package/Data/` is copied into the game's `Data` folder.",
      "- Add loose files (meshes, textures, interface, SKSE plugins) or `.esp`/`.esm`/`.esl` plugins under `package/Data/`.",
      "- Plugin files are added to `plugins.txt` with a leading `*` when installed.",
      "",
      "## Load order",
      "MashForge writes managed plugins to `plugins.txt` and supports reordering from Mod Manager.",
      "",
      "## Limits",
      "This adapter does not create binary ESP/ESM/ESL plugin files. Use the Creation Kit or xEdit for plugin records.",
      "",
    ].join("\n");
    const ini = [
      "[MashForge]",
      `Name=${input.name}`,
      `Version=${input.version}`,
      "Enabled=1",
      "",
    ].join("\n");
    const translation = `$MASHFORGE_${safeSlug.toUpperCase()}_NAME\t${input.name}\n`;
    const pluginData = input.templateId === "bethesda-plugin-data" || input.modType === "plugin-data";
    const files: Record<string, string | Buffer> = {
      "mashforge.mod.json": JSON.stringify(manifest, null, 2),
      "README.md": readme,
      [`package/Data/SKSE/Plugins/${safeSlug}.ini`]: ini,
      [`package/Data/Interface/Translations/${safeSlug}_english.txt`]: translation,
    };
    if (pluginData) {
      const pluginName = `${safeSlug}.esp`;
      const pluginPlan = {
        schemaVersion: 1,
        gameSlug: input.game.slug,
        pluginName,
        masters: isSkyrim(input.game.slug) ? ["Skyrim.esm"] : ["Fallout4.esm"],
        records: [],
        notes: "MashForge does not generate binary ESP/ESM/ESL records. Build the plugin with the Creation Kit or xEdit, then place it in package/Data/ so MashForge installs it and manages plugins.txt.",
      };
      files["plugin/plugin.json"] = JSON.stringify(pluginPlan, null, 2);
      files["plugin/README.md"] = [
        `# ${input.name} — plugin plan`,
        "",
        `Planned plugin file: ${pluginName}`,
        `Master files: ${pluginPlan.masters.join(", ")}`,
        "",
        "MashForge creates the data project and plugin plan, but it does not write binary ESP/ESM/ESL records.",
        "Use the Creation Kit or xEdit to create the plugin, then place the .esp/.esm/.esl in `package/Data/`.",
        "When installed, MashForge copies the plugin into Data and adds it to plugins.txt with load-order management.",
        "",
      ].join("\n");
    }
    return { manifest, files };
  },

  async validate(ctx: AdapterContext): Promise<AdapterValidation> {
    const errors: string[] = [];
    const warnings: string[] = [];
    const source = await dataSourceDir(ctx.projectDir);
    if (!source) {
      errors.push("package/Data folder is missing");
    } else {
      const files = await listFilesRecursive(source, 5000);
      if (files.length === 0) errors.push("package/Data has no files to install");
      const plugins = await listFilesWithExtensions(source, PLUGIN_EXTENSIONS);
      if (plugins.length === 0) warnings.push("No .esp/.esm/.esl plugin found; this is a loose-file mod.");
    }
    if (isPluginData(ctx.project)) {
      const planPath = path.join(ctx.projectDir, "plugin", "plugin.json");
      if (!(await pathExists(planPath))) {
        errors.push("plugin/plugin.json is missing");
      } else {
        try {
          const parsed = JSON.parse(await fsp.readFile(planPath, "utf8")) as Record<string, unknown>;
          if (typeof parsed.pluginName !== "string" || !parsed.pluginName.trim()) errors.push("plugin/plugin.json is missing pluginName");
          if (!Array.isArray(parsed.masters)) errors.push("plugin/plugin.json is missing masters array");
          if (!Array.isArray(parsed.records)) errors.push("plugin/plugin.json is missing records array");
        } catch {
          errors.push("plugin/plugin.json is not valid JSON");
        }
      }
      warnings.push("Plugin-data project: MashForge does not generate binary ESP/ESM/ESL records. Use Creation Kit or xEdit and place the plugin in package/Data/.");
    }
    const gameDir = resolveBethesdaGameDir(ctx.game);
    if (!gameDir) warnings.push(`Game folder for ${ctx.game.name} was not found. Set the game path in Settings → Library & games before installing.`);
    const loadOrderFile = resolveLoadOrderFile(ctx.game);
    if (loadOrderFile) warnings.push(`Managed plugin load order is written to ${loadOrderFile}.`);
    return { ok: errors.length === 0, errors, warnings };
  },

  async build(ctx: AdapterContext): Promise<ModBuildResult> {
    const source = await dataSourceDir(ctx.projectDir);
    if (!source) return { ok: false, log: "package/Data folder is missing", artifacts: [] };
    const zipPath = path.join(ctx.projectDir, "dist", `${ctx.project.slug}.zip`);
    if (isPluginData(ctx.project)) {
      const packageDir = path.join(ctx.projectDir, "package");
      const result = await zipDirectory(packageDir, zipPath);
      return {
        ok: true,
        log: `Built ${path.basename(zipPath)} (${result.sizeBytes} bytes, ${result.fileCount} files) from package/ (Data/ + plugin/). Plugin-data project; binary plugin records are not generated. Deterministic zip.`,
        artifacts: [`dist/${ctx.project.slug}.zip`],
      };
    }
    const rootPrefix = path.basename(source).toLowerCase() === "data" ? "Data" : "";
    const result = await zipDirectory(source, zipPath, rootPrefix);
    return {
      ok: true,
      log: `Built ${path.basename(zipPath)} (${result.sizeBytes} bytes, ${result.fileCount} files) from ${rootPrefix || "package"}/. Deterministic zip.`,
      artifacts: [`dist/${ctx.project.slug}.zip`],
    };
  },

  async install(ctx: AdapterContext, installId: string): Promise<AdapterInstallResult> {
    const gameDir = resolveBethesdaGameDir(ctx.game);
    const dataDir = resolveDataDir(ctx.game);
    if (!gameDir || !dataDir) throw new Error(`Game folder for ${ctx.game.name} was not found. Set the game path in Settings → Library & games.`);
    const source = await dataSourceDir(ctx.projectDir);
    if (!source) throw new Error("package/Data folder is missing");
    const backupDir = path.join(ctx.dataDir, "mod-backups", ctx.profile.id, installId, ctx.project.slug);
    const loadOrderFile = resolveLoadOrderFile(ctx.game);
    if (loadOrderFile && (await pathExists(loadOrderFile))) {
      await fsp.mkdir(backupDir, { recursive: true });
      await fsp.copyFile(loadOrderFile, path.join(backupDir, "plugins.txt"));
    }
    const files = await installOverlay(source, dataDir, backupDir);
    const plugins = pluginNamesFromFiles(files);
    if (loadOrderFile && plugins.length > 0) await setPlugins(loadOrderFile, plugins, true);
    return {
      ok: true,
      targetDir: dataDir,
      backupDir,
      installRoot: "Data",
      files,
      message: `Installed ${files.length} file${files.length === 1 ? "" : "s"} into ${dataDir}${plugins.length ? ` and enabled ${plugins.length} plugin${plugins.length === 1 ? "" : "s"}` : ""}`,
    };
  },

  async uninstall(ctx: AdapterContext, install: ModInstallRecord): Promise<void> {
    const loadOrderFile = resolveLoadOrderFile(ctx.game);
    const plugins = pluginNamesFromFiles(install.files);
    if (loadOrderFile && plugins.length > 0) {
      const backup = path.join(install.backupDir, "plugins.txt");
      await removePlugins(loadOrderFile, plugins);
      if (await pathExists(backup)) {
        const original = await readPluginLines(backup);
        const current = await readPluginLines(loadOrderFile);
        const managed = new Set(plugins.map((plugin) => plugin.toLowerCase()));
        const present = new Set(current.map((line) => line.trim().replace(/^\*/, "").toLowerCase()));
        const restore = original.filter((line) => {
          const name = line.trim().replace(/^\*/, "").toLowerCase();
          return managed.has(name) && !present.has(name);
        });
        if (restore.length > 0) await writePluginLines(loadOrderFile, [...current.filter((line) => line.trim()), ...restore]);
      }
    }
    await restoreOverlay(install);
  },

  async enable(ctx: AdapterContext, install: ModInstallRecord): Promise<void> {
    const backupDisabled = path.join(install.backupDir, "disabled");
    const source = await dataSourceDir(ctx.projectDir);
    if (source && (await pathExists(backupDisabled))) {
      const files = await listFilesRecursive(backupDisabled, 5000);
      for (const rel of files) {
        const src = safeJoin(backupDisabled, rel);
        const dst = safeJoin(install.targetDir, rel);
        await fsp.mkdir(path.dirname(dst), { recursive: true });
        await fsp.copyFile(src, dst);
        await fsp.rm(src, { force: true });
      }
      for (const file of install.files) file.enabled = true;
    }
    const loadOrderFile = resolveLoadOrderFile(ctx.game);
    const plugins = pluginNamesFromFiles(install.files);
    if (loadOrderFile && plugins.length > 0) await setPlugins(loadOrderFile, plugins, true);
  },

  async disable(ctx: AdapterContext, install: ModInstallRecord): Promise<void> {
    const disabledRoot = path.join(install.backupDir, "disabled");
    const source = await dataSourceDir(ctx.projectDir);
    for (const file of install.files) {
      const target = safeJoin(install.targetDir, file.target);
      const disabled = safeJoin(disabledRoot, file.target);
      const src = source ? safeJoin(source, file.source || file.target) : null;
      if (src && (await pathExists(src))) {
        await fsp.mkdir(path.dirname(disabled), { recursive: true });
        await fsp.copyFile(src, disabled);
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
    const loadOrderFile = resolveLoadOrderFile(ctx.game);
    const plugins = pluginNamesFromFiles(install.files);
    if (loadOrderFile && plugins.length > 0) await setPlugins(loadOrderFile, plugins, false);
  },

  async launch(ctx: AdapterContext, _install: ModInstallRecord | null): Promise<LaunchResult> {
    return launchGenericGame(ctx.game);
  },

  async applyLoadOrder(ctx: AdapterContext, installs: ModInstallRecord[], order: string[]): Promise<{ ok: boolean; message: string; path?: string | null }> {
    const loadOrderFile = resolveLoadOrderFile(ctx.game);
    if (!loadOrderFile) return { ok: false, message: "No plugins.txt location could be resolved for this game." };
    const byProject = new Map(installs.map((install) => [install.projectId, install]));
    const managed = installs.flatMap((install) => pluginNamesFromFiles(install.files));
    const ordered: string[] = [];
    for (const projectId of order) {
      const install = byProject.get(projectId);
      if (!install || install.status !== "installed") continue;
      for (const plugin of pluginNamesFromFiles(install.files)) {
        if (!ordered.some((name) => name.toLowerCase() === plugin.toLowerCase())) ordered.push(plugin);
      }
    }
    await setManagedOrder(loadOrderFile, managed, ordered);
    return { ok: true, message: `Wrote ${ordered.length} managed plugin${ordered.length === 1 ? "" : "s"} to ${loadOrderFile}`, path: loadOrderFile };
  },

  compatibility(game: Game, _project?: ModProject | null): AdapterCompatibility {
    const dir = resolveBethesdaGameDir(game);
    const dataDir = resolveDataDir(game);
    const loadOrderFile = resolveLoadOrderFile(game);
    const issues: string[] = [];
    const warnings: string[] = [];
    const notes: string[] = [];
    if (!dir) issues.push(`Game folder for ${game.name} was not found. Set the game path in Settings → Library & games.`);
    else notes.push(`Game folder: ${dir}`);
    if (dataDir) notes.push(`Data folder: ${dataDir}`);
    if (loadOrderFile) notes.push(`Load order file: ${loadOrderFile}`);
    warnings.push("Loose-file/plugin installs are supported; binary ESP/ESM/ESL authoring is not.");
    const canLaunch = Boolean(game.executablePath && pathExistsSync(game.executablePath)) || Boolean(game.steamAppId) || Boolean(dir);
    return {
      adapterId: ADAPTER_ID,
      gameSlug: game.slug,
      supported: true,
      gameDetected: Boolean(dir),
      gamePath: dir,
      canCreate: true,
      canBuild: true,
      canInstall: Boolean(dir && dataDir),
      canLaunch,
      issues,
      warnings,
      notes,
      supportLevel: "partial",
      supportNotes: [
        "Real loose-file/plugin install, backup/restore, enable/disable, and plugins.txt load order.",
        "No binary ESP/ESM/ESL authoring; real game launch unverified on this PC.",
      ],
    };
  },
};
