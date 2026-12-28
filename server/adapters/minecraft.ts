import fs from "node:fs";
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
import { zipDirectory } from "./fileBased";
import { makeGemTexture, makePackIcon } from "../png";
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
  defaultMinecraftDir,
  defaultMinecraftLauncher,
  findExecutable,
  installDirectory,
  listFilesRecursive,
  pathExists,
  pathExistsSync,
  removeDir,
  restoreDirectory,
  safeJoin,
  spawnDetached,
} from "./util";

const ADAPTER_ID = "minecraft-resourcepack";
const GAME_SLUGS = ["minecraft-java", "minecraft"];

const TEMPLATES: ModTemplate[] = [
  {
    id: "minecraft-resource-pack",
    adapterId: ADAPTER_ID,
    name: "Minecraft resource pack",
    description: "Creates a real resource pack with pack.mcmeta, pack.png, language overrides, and a generated item texture.",
    modType: "resource-pack",
    creationLevel: "native",
    files: ["package/pack.mcmeta", "package/pack.png", "package/assets/minecraft/lang/en_us.json", "package/assets/minecraft/textures/item/diamond.png"],
    buildRequirements: ["None — MashForge packages package/ into a deterministic zip."],
    installMethod: "Copies package/ into .minecraft/resourcepacks/<slug>/ with backup/restore. Enable the pack in Minecraft under Options → Resource Packs.",
    validation: ["pack.mcmeta must be valid JSON with pack.pack_format", "en_us.json must be a JSON object", "diamond.png must be a valid PNG"],
    limitations: ["Does not generate models, shaders, or sounds; add them under package/assets/minecraft/.", "In-game appearance requires enabling the pack in Minecraft and is not verified on this PC."],
    requiresTools: [],
    default: true,
  },
  {
    id: "minecraft-data-pack",
    adapterId: ADAPTER_ID,
    name: "Minecraft data pack",
    description: "Creates a real data pack with pack.mcmeta, a load function tag, and mcfunction files.",
    modType: "data-pack",
    creationLevel: "native",
    files: ["package/pack.mcmeta", "package/data/minecraft/tags/function/load.json", "package/data/<namespace>/function/load.mcfunction", "package/data/<namespace>/function/hello.mcfunction"],
    buildRequirements: ["None — MashForge packages package/ into a deterministic zip."],
    installMethod: "Copies package/ into a world's datapacks/<slug>/ folder. Set modsDir to the world's datapacks folder, or have a single world under .minecraft/saves/.",
    validation: ["pack.mcmeta must be valid JSON with pack.pack_format", "package/data must contain at least one file", "JSON files under package/data must be valid JSON", "At least one .mcfunction file is expected"],
    limitations: ["pack_format is set to 48 (Minecraft 1.21); adjust pack.mcmeta for other versions.", "In-game behavior requires /reload or a world reload and is not verified on this PC."],
    requiresTools: [],
  },
];

function isDataPackProject(project: Pick<ModProject, "templateId" | "modType" | "manifest">): boolean {
  return project.templateId === "minecraft-data-pack" || project.modType === "data-pack" || project.manifest.modType === "data-pack" || project.manifest.loader === "data-pack";
}

function resolveDataPackDir(game: Game): string | null {
  if (game.modsDir && pathExistsSync(game.modsDir)) return game.modsDir;
  const mcDir = resolveMinecraftDir(game);
  if (!mcDir) return null;
  const savesDir = path.join(mcDir, "saves");
  if (!pathExistsSync(savesDir)) return null;
  try {
    const worlds = fs.readdirSync(savesDir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
    if (worlds.length === 1) return path.join(savesDir, worlds[0], "datapacks");
  } catch {
    return null;
  }
  return null;
}

function resolveMinecraftDir(game: Game): string | null {
  const installPath = game.installPath && game.installPath !== "Demo library" ? game.installPath : null;
  if (installPath && pathExistsSync(installPath)) {
    const base = path.basename(installPath).toLowerCase();
    if (base === ".minecraft" || pathExistsSync(path.join(installPath, "resourcepacks")) || pathExistsSync(path.join(installPath, "options.txt"))) {
      return installPath;
    }
    const nested = path.join(installPath, ".minecraft");
    if (pathExistsSync(nested)) return nested;
  }
  return defaultMinecraftDir();
}

function resolveLauncher(game: Game): string | null {
  if (game.executablePath && pathExistsSync(game.executablePath)) return game.executablePath;
  return defaultMinecraftLauncher();
}

function resourcePackDir(game: Game): string | null {
  const dir = resolveMinecraftDir(game);
  return dir ? path.join(dir, "resourcepacks") : null;
}

function disabledDir(game: Game): string | null {
  const dir = resourcePackDir(game);
  return dir ? path.join(dir, ".mashforge-disabled") : null;
}

function disabledDataPackDir(game: Game): string | null {
  const dir = resolveDataPackDir(game);
  return dir ? path.join(dir, ".mashforge-disabled") : null;
}

function buildManifest(input: ScaffoldInput): ModManifest {
  const now = new Date().toISOString();
  const dataPack = input.templateId === "minecraft-data-pack" || input.modType === "data-pack";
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
    files: [{ source: "package", target: input.slug, kind: "directory" }],
    installRoot: dataPack ? "datapacks" : "resourcepacks",
    launch: { method: "launcher" },
    capabilities: dataPack ? ["data-pack", "mcfunction", "function-tag"] : ["resource-pack", "lang-override", "texture-override"],
    loader: dataPack ? "data-pack" : null,
    modType: dataPack ? "data-pack" : "resource-pack",
    templateId: dataPack ? "minecraft-data-pack" : "minecraft-resource-pack",
    createdAt: now,
    updatedAt: now,
  };
}

function packFormatFor(version: string): number {
  const major = Number(version.split(".")[0]);
  if (major >= 1) return 15;
  return 15;
}

export const minecraftAdapter: GameAdapter = {
  id: ADAPTER_ID,
  name: "Minecraft Java Resource Pack",
  description:
    "Creates a real Minecraft Java resource pack with pack.mcmeta, language overrides, and generated item textures. Installs into .minecraft/resourcepacks with backup and restore.",
  gameSlugs: GAME_SLUGS,
  capabilities: { create: true, build: true, install: true, launch: true, import: true, enableDisable: true, dependencies: true, conflictDetection: true },
  requirements: ["Minecraft Java Edition", ".minecraft folder", "Minecraft Launcher (for launch)"],
  supportLevel: "full",
  templates: TEMPLATES,
  creationLevel: "native",
  creationNotes: [
    "Resource packs are created, validated, zipped, installed, enabled/disabled, and uninstalled with backups.",
    "Data packs are created, validated, zipped, and installed into a world's datapacks folder when one is available; in-game behavior is not verified on this PC.",
  ],
  supportNotes: [
    "Creates real resource packs (pack.mcmeta, language overrides, generated PNG textures) and data packs (pack.mcmeta, function tag, mcfunction), builds deterministic zips, installs with backup/restore, and launches the configured Minecraft launcher.",
    "Verified end-to-end with a temporary .minecraft folder and fake launcher; a real Minecraft installation is not present on this PC.",
  ],
  info(): AdapterInfo {
    return adapterInfo(this);
  },

  async scaffold(input: ScaffoldInput): Promise<ScaffoldResult> {
    const manifest = buildManifest(input);
    const dataPack = input.templateId === "minecraft-data-pack" || input.modType === "data-pack";
    if (dataPack) {
      const safeSlug = input.slug.replace(/[^a-z0-9_]/gi, "_").toLowerCase() || "pack";
      const namespace = `mashforge_${safeSlug}`;
      const packMeta = {
        pack: {
          pack_format: 48,
          description: `MashForge: ${input.name}`,
        },
      };
      const readme = [
        `# ${input.name}`,
        "",
        input.description || "A MashForge data pack.",
        "",
        "## What this pack does",
        "- Adds a load function tag and two mcfunction files under `data/`.",
        "- `load.mcfunction` prints a load message; `hello.mcfunction` sends a message to all players.",
        "",
        "## Version note",
        "pack.mcmeta uses pack_format 48 (Minecraft 1.21). Adjust pack_format and the function tag folder (tags/function vs tags/functions) for other Minecraft versions.",
        "",
        "## Install",
        "MashForge copies this pack into a world's `datapacks/<slug>/` folder with a backup. Set the game's modsDir to the world's datapacks folder, or keep a single world under `.minecraft/saves/`.",
        "Run `/reload` in the world or reload it to load the data pack.",
        "",
      ].join("\n");
      return {
        manifest,
        files: {
          "mashforge.mod.json": JSON.stringify(manifest, null, 2),
          "README.md": readme,
          "package/pack.mcmeta": JSON.stringify(packMeta, null, 2),
          "package/data/minecraft/tags/function/load.json": JSON.stringify({ values: [`${namespace}:load`] }, null, 2),
          [`package/data/${namespace}/function/load.mcfunction`]: `say ${input.name} loaded by MashForge\n`,
          [`package/data/${namespace}/function/hello.mcfunction`]: `tellraw @a {"text":"Hello from ${input.name}","color":"aqua"}\n`,
        },
      };
    }
    const colorSeed = `${input.slug}:${input.name}`;
    const packFormat = packFormatFor(input.version);
    const packMeta = {
      pack: {
        pack_format: packFormat,
        description: `MashForge: ${input.name}`,
      },
    };
    const lang = {
      "item.minecraft.diamond": `${input.name} Crystal`,
      "item.minecraft.emerald": `${input.name} Shard`,
      "block.minecraft.diamond_block": `${input.name} Block`,
      "item.minecraft.diamond_sword": `${input.name} Blade`,
    };
    const readme = [
      `# ${input.name}`,
      "",
      input.description || "A MashForge resource pack.",
      "",
      "## What this pack changes",
      "- Renames diamond, emerald, diamond block, and diamond sword in English (US).",
      "- Replaces the diamond item texture with a generated MashForge gem.",
      "- Adds a pack icon.",
      "",
      "## Install",
      "MashForge installs this pack into `.minecraft/resourcepacks/<slug>/` with a backup of any existing folder.",
      "Enable it in Minecraft under Options → Resource Packs. Disable or uninstall it from MashForge at any time.",
      "",
      "## Build",
      "Run `npm run build`? No — use MashForge's Build button to produce `dist/<slug>.zip` for sharing.",
      "",
    ].join("\n");
    return {
      manifest,
      files: {
        "mashforge.mod.json": JSON.stringify(manifest, null, 2),
        "README.md": readme,
        "package/pack.mcmeta": JSON.stringify(packMeta, null, 2),
        "package/pack.png": makePackIcon(colorSeed, 64),
        "package/assets/minecraft/lang/en_us.json": JSON.stringify(lang, null, 2),
        "package/assets/minecraft/textures/item/diamond.png": makeGemTexture(colorSeed, 16),
      },
    };
  },

  async validate(ctx: AdapterContext): Promise<AdapterValidation> {
    const errors: string[] = [];
    const warnings: string[] = [];
    const packageDir = path.join(ctx.projectDir, "package");
    if (isDataPackProject(ctx.project)) {
      const packMetaPath = path.join(packageDir, "pack.mcmeta");
      if (!(await pathExists(packMetaPath))) {
        errors.push("package/pack.mcmeta is missing");
      } else {
        try {
          const parsed = JSON.parse(await fsp.readFile(packMetaPath, "utf8")) as { pack?: { pack_format?: number; description?: string } };
          if (!parsed.pack || typeof parsed.pack.pack_format !== "number") errors.push("pack.mcmeta must contain pack.pack_format");
        } catch {
          errors.push("pack.mcmeta is not valid JSON");
        }
      }
      const dataDir = path.join(packageDir, "data");
      if (!(await pathExists(dataDir))) {
        errors.push("package/data folder is missing");
      } else {
        const files = await listFilesRecursive(dataDir, 5000);
        if (files.length === 0) errors.push("package/data has no files");
        for (const rel of files.filter((file) => file.toLowerCase().endsWith(".json"))) {
          try {
            JSON.parse(await fsp.readFile(path.join(dataDir, rel), "utf8"));
          } catch {
            errors.push(`package/data/${rel} is not valid JSON`);
          }
        }
        if (!files.some((file) => file.toLowerCase().endsWith(".mcfunction"))) warnings.push("No .mcfunction file found under package/data; the data pack may not do anything.");
        if (!files.some((file) => file.toLowerCase().includes("tags/function") || file.toLowerCase().includes("tags/functions"))) {
          warnings.push("No function tag found under package/data/minecraft/tags/function; the load function may not run automatically.");
        }
      }
      const compat = this.compatibility(ctx.game, ctx.project);
      if (!compat.gameDetected) warnings.push("Minecraft folder not found yet. Set the game path in Settings → Library & games before installing.");
      else if (!resolveDataPackDir(ctx.game)) warnings.push("No world datapacks folder found. Create a world or set modsDir to a world's datapacks folder before installing.");
      return { ok: errors.length === 0, errors, warnings };
    }
    const packMetaPath = path.join(packageDir, "pack.mcmeta");
    if (!(await pathExists(packMetaPath))) {
      errors.push("package/pack.mcmeta is missing");
    } else {
      try {
        const parsed = JSON.parse(await fsp.readFile(packMetaPath, "utf8")) as { pack?: { pack_format?: number; description?: string } };
        if (!parsed.pack || typeof parsed.pack.pack_format !== "number") {
          errors.push("pack.mcmeta must contain pack.pack_format");
        }
      } catch {
        errors.push("pack.mcmeta is not valid JSON");
      }
    }
    const langPath = path.join(packageDir, "assets", "minecraft", "lang", "en_us.json");
    if (!(await pathExists(langPath))) {
      errors.push("package/assets/minecraft/lang/en_us.json is missing");
    } else {
      try {
        const parsed = JSON.parse(await fsp.readFile(langPath, "utf8")) as Record<string, unknown>;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          errors.push("en_us.json must be a JSON object");
        }
      } catch {
        errors.push("en_us.json is not valid JSON");
      }
    }
    const texturePath = path.join(packageDir, "assets", "minecraft", "textures", "item", "diamond.png");
    if (!(await pathExists(texturePath))) {
      warnings.push("diamond.png texture is missing; the pack will only rename items");
    } else {
      const header = (await fsp.readFile(texturePath)).subarray(0, 8);
      if (!header.equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
        errors.push("diamond.png is not a valid PNG file");
      }
    }
    const compat = this.compatibility(ctx.game, ctx.project);
    if (!compat.gameDetected) {
      warnings.push("Minecraft folder not found yet. Set the game path in Settings → Library & games before installing.");
    }
    return { ok: errors.length === 0, errors, warnings };
  },

  async build(ctx: AdapterContext): Promise<ModBuildResult> {
    const packageDir = path.join(ctx.projectDir, "package");
    if (!(await pathExists(packageDir))) {
      return { ok: false, log: "package/ folder is missing", artifacts: [] };
    }
    const distDir = path.join(ctx.projectDir, "dist");
    await fsp.mkdir(distDir, { recursive: true });
    const zipPath = path.join(distDir, `${ctx.project.slug}.zip`);
    const result = await zipDirectory(packageDir, zipPath);
    return {
      ok: true,
      log: `Built ${path.basename(zipPath)} (${result.sizeBytes} bytes, ${result.fileCount} files) from package/. Deterministic zip.`,
      artifacts: [`dist/${ctx.project.slug}.zip`],
    };
  },

  async install(ctx: AdapterContext, installId: string): Promise<AdapterInstallResult> {
    const dataPack = isDataPackProject(ctx.project);
    const packDir = dataPack ? resolveDataPackDir(ctx.game) : resourcePackDir(ctx.game);
    if (!packDir) {
      throw new Error(
        dataPack
          ? "No Minecraft world datapacks folder found. Create a world or set modsDir to a world's datapacks folder."
          : "Minecraft folder not found. Set the game path in Settings → Library & games to your .minecraft folder.",
      );
    }
    const sourceDir = path.join(ctx.projectDir, "package");
    if (!(await pathExists(sourceDir))) throw new Error("package/ folder is missing");
    const targetDir = path.join(packDir, ctx.project.slug);
    const backupDir = path.join(ctx.dataDir, "mod-backups", ctx.profile.id, installId, ctx.project.slug);
    const { files } = await installDirectory(sourceDir, targetDir, backupDir, dataPack ? "datapacks" : "resourcepacks");
    return {
      ok: true,
      targetDir,
      backupDir,
      installRoot: dataPack ? "datapacks" : "resourcepacks",
      files,
      message: `Installed ${dataPack ? "data pack" : "resource pack"} to ${targetDir}`,
    };
  },

  async uninstall(ctx: AdapterContext, install: ModInstallRecord): Promise<void> {
    await restoreDirectory(install);
    const disabled = isDataPackProject(ctx.project) ? disabledDataPackDir(ctx.game) : disabledDir(ctx.game);
    if (disabled) {
      await removeDir(path.join(disabled, ctx.project.slug));
    }
  },

  async enable(ctx: AdapterContext, install: ModInstallRecord): Promise<void> {
    const dataPack = isDataPackProject(ctx.project);
    const packDir = dataPack ? resolveDataPackDir(ctx.game) : resourcePackDir(ctx.game);
    const disabled = dataPack ? disabledDataPackDir(ctx.game) : disabledDir(ctx.game);
    if (!packDir || !disabled) throw new Error(dataPack ? "Minecraft world datapacks folder not found" : "Minecraft folder not found");
    const disabledPath = path.join(disabled, ctx.project.slug);
    if (await pathExists(disabledPath)) {
      await removeDir(install.targetDir);
      await fsp.mkdir(path.dirname(install.targetDir), { recursive: true });
      await fsp.rename(disabledPath, install.targetDir);
    }
  },

  async disable(ctx: AdapterContext, install: ModInstallRecord): Promise<void> {
    const dataPack = isDataPackProject(ctx.project);
    const disabled = dataPack ? disabledDataPackDir(ctx.game) : disabledDir(ctx.game);
    if (!disabled) throw new Error(dataPack ? "Minecraft world datapacks folder not found" : "Minecraft folder not found");
    if (!(await pathExists(install.targetDir))) return;
    const disabledPath = path.join(disabled, ctx.project.slug);
    await fsp.mkdir(disabled, { recursive: true });
    await removeDir(disabledPath);
    await fsp.rename(install.targetDir, disabledPath);
  },

  async launch(ctx: AdapterContext, _install: ModInstallRecord | null): Promise<LaunchResult> {
    const launcher = resolveLauncher(ctx.game);
    if (!launcher) {
      return {
        ok: false,
        method: "none",
        message: "Minecraft Launcher not found. Set an executable path in Settings → Library & games.",
        launchedAt: new Date().toISOString(),
      };
    }
    const result = spawnDetached(launcher, [], path.dirname(launcher));
    return { ...result, method: "launcher", message: result.ok ? `Launched Minecraft via ${path.basename(launcher)}` : result.message };
  },

  compatibility(game: Game, project?: ModProject | null): AdapterCompatibility {
    const dir = resolveMinecraftDir(game);
    const launcher = resolveLauncher(game);
    const dataPack = project ? isDataPackProject(project) : false;
    const dataPackDir = dataPack ? resolveDataPackDir(game) : null;
    const issues: string[] = [];
    const warnings: string[] = [];
    const notes: string[] = [];
    if (!dir) {
      issues.push("Minecraft Java folder (.minecraft) was not found. Set the game path in Settings → Library & games.");
    } else {
      notes.push(`Minecraft folder: ${dir}`);
    }
    if (!launcher) {
      warnings.push("Minecraft Launcher was not found; installs work but Launch needs an executable path.");
    } else {
      notes.push(`Launcher: ${launcher}`);
    }
    if (dataPack) {
      if (dataPackDir) notes.push(`Data pack folder: ${dataPackDir}`);
      else warnings.push("No world datapacks folder found. Create a world or set modsDir to a world's datapacks folder before installing.");
      notes.push("Data pack changes load after /reload or a world reload.");
    } else {
      notes.push("Resource pack changes are visible in Minecraft after enabling the pack in Options → Resource Packs.");
    }
    return {
      adapterId: ADAPTER_ID,
      gameSlug: game.slug,
      supported: true,
      gameDetected: Boolean(dir),
      gamePath: dir,
      canCreate: true,
      canBuild: true,
      canInstall: dataPack ? Boolean(dataPackDir) : Boolean(dir),
      canLaunch: Boolean(launcher),
      issues,
      warnings,
      notes,
      supportLevel: dataPack ? "partial" : "full",
      supportNotes: dataPack
        ? [
            "Data pack creation, validation, deterministic zip build, install/backup/restore, and enable/disable are implemented.",
            "In-game data pack behavior requires /reload or a world reload and is not verified on this PC.",
          ]
        : [
            "Resource pack creation, validation, deterministic zip build, install/backup/restore, enable/disable, and launcher integration are implemented.",
            "Real Minecraft launch is unverified on this PC; tests use a temporary .minecraft folder and fake launcher.",
          ],
    };
  },
};
