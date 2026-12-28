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
import { resolveGameDir, steamCommonDirs, zipDirectory } from "./fileBased";
import {
  disableOverlay,
  enableOverlay,
  installOverlay,
  launchGenericGame,
  listFilesRecursive,
  pathExists,
  pathExistsSync,
  restoreOverlay,
} from "./util";

const ADAPTER_ID = "cyberpunk2077";
const GAME_SLUGS = ["cyberpunk-2077", "cyberpunk"];
const MOD_ROOTS = ["archive/pc/mod", "r6/scripts", "r6/tweaks", "bin/x64/plugins", "mods"];

const TEMPLATES: ModTemplate[] = [
  {
    id: "cyberpunk-root-mod",
    adapterId: ADAPTER_ID,
    name: "Cyberpunk root-relative mod",
    description: "Creates a root-relative mod project with archive/pc/mod and r6/scripts placeholders that install into the game root with per-file backup/restore.",
    modType: "root-mod",
    creationLevel: "scaffold",
    files: ["package/r6/scripts/mashforge_<slug>/README.txt", "package/archive/pc/mod/mashforge_<slug>.README.txt"],
    buildRequirements: ["None — MashForge packages package/ into a deterministic zip."],
    installMethod: "Copies package/ into the Cyberpunk 2077 game root with per-file backup/restore and enable/disable.",
    validation: ["package/ must contain at least one file", "Warns when files are not under a known mod root"],
    limitations: ["Does not author .archive, .reds, or REDmod assets; add real files to package/.", "In-game behavior is not verified on this PC."],
    requiresTools: [],
    default: true,
  },
  {
    id: "cyberpunk-cet-lua",
    adapterId: ADAPTER_ID,
    name: "Cyberpunk CET Lua mod",
    description: "Creates a Cyber Engine Tweaks Lua mod at bin/x64/plugins/cyber_engine_tweaks/mods/<slug>/init.lua with onInit and onDraw event handlers.",
    modType: "cet-lua",
    creationLevel: "native",
    files: ["package/bin/x64/plugins/cyber_engine_tweaks/mods/<slug>/init.lua"],
    buildRequirements: ["None — MashForge packages package/ into a deterministic zip."],
    installMethod: "Copies package/ into the Cyberpunk 2077 game root with per-file backup/restore. Requires Cyber Engine Tweaks.",
    validation: ["init.lua must exist and register at least one CET event handler"],
    limitations: ["Requires Cyber Engine Tweaks installed in the game.", "CET Lua is not executed by MashForge; in-game behavior is not verified on this PC."],
    requiresTools: ["Cyber Engine Tweaks (in-game)"],
  },
  {
    id: "cyberpunk-redscript",
    adapterId: ADAPTER_ID,
    name: "Cyberpunk redscript scaffold",
    description: "Creates a redscript source file under r6/scripts/<slug>/<slug>.reds that installs into the game root with per-file backup/restore.",
    modType: "redscript",
    creationLevel: "scaffold",
    files: ["package/r6/scripts/<slug>/<slug>.reds"],
    buildRequirements: ["None — MashForge packages package/ into a deterministic zip; redscript is compiled by the game's redscript mod"],
    installMethod: "Copies package/ into the Cyberpunk 2077 game root with per-file backup/restore. Requires redscript.",
    validation: ["At least one .reds file must exist under package/r6/scripts/"],
    limitations: ["Creates a redscript source scaffold; it is not compiled by MashForge.", "Requires redscript installed in the game; in-game behavior is not verified on this PC."],
    requiresTools: ["redscript (in-game)"],
  },
];

function isCetLua(project: Pick<ModProject, "templateId" | "modType" | "manifest">): boolean {
  return project.templateId === "cyberpunk-cet-lua" || project.modType === "cet-lua" || project.manifest.modType === "cet-lua" || project.manifest.loader === "cet-lua";
}

function isRedscript(project: Pick<ModProject, "templateId" | "modType" | "manifest">): boolean {
  return project.templateId === "cyberpunk-redscript" || project.modType === "redscript" || project.manifest.modType === "redscript" || project.manifest.loader === "redscript";
}

function resolveCyberpunkDir(game: Game): string | null {
  return resolveGameDir(game, steamCommonDirs(["Cyberpunk 2077"]));
}

function detectLoaders(gameDir: string): string[] {
  const loaders: string[] = [];
  if (pathExistsSync(path.join(gameDir, "bin", "x64", "plugins", "cyber_engine_tweaks"))) loaders.push("Cyber Engine Tweaks");
  if (pathExistsSync(path.join(gameDir, "r6", "scripts"))) loaders.push("redscript");
  if (pathExistsSync(path.join(gameDir, "r6", "tweaks"))) loaders.push("RED4ext/TweakXL");
  if (pathExistsSync(path.join(gameDir, "mods"))) loaders.push("REDmod");
  if (pathExistsSync(path.join(gameDir, "tools", "redmod"))) loaders.push("REDmod tools");
  if (pathExistsSync(path.join(gameDir, "archive", "pc", "mod"))) loaders.push("legacy archive loader");
  return loaders;
}

function buildManifest(input: ScaffoldInput): ModManifest {
  const now = new Date().toISOString();
  const cetLua = input.templateId === "cyberpunk-cet-lua" || input.modType === "cet-lua";
  const redscript = input.templateId === "cyberpunk-redscript" || input.modType === "redscript";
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
    files: [{ source: "package", target: ".", kind: "directory" }],
    installRoot: ".",
    launch: { method: "auto" },
    capabilities: cetLua
      ? ["root-relative-files", "cet-lua", "cyber-engine-tweaks"]
      : redscript
        ? ["root-relative-files", "redscript"]
        : ["root-relative-files", "archive-pc-mod", "redscript", "red4ext-tweaks"],
    loader: cetLua ? "cet-lua" : redscript ? "redscript" : "legacy-archive",
    modType: cetLua ? "cet-lua" : redscript ? "redscript" : "root-mod",
    templateId: cetLua ? "cyberpunk-cet-lua" : redscript ? "cyberpunk-redscript" : "cyberpunk-root-mod",
    createdAt: now,
    updatedAt: now,
  };
}

export const cyberpunkAdapter: GameAdapter = {
  id: ADAPTER_ID,
  name: "Cyberpunk 2077 Root Mod",
  description:
    "Creates and installs root-relative Cyberpunk 2077 mods (archive/pc/mod, r6/scripts, r6/tweaks, bin/x64/plugins, mods) with per-file backup/restore and enable/disable. Detects common loaders.",
  gameSlugs: GAME_SLUGS,
  capabilities: {
    create: true,
    build: true,
    install: true,
    launch: true,
    import: true,
    enableDisable: true,
    loadOrder: false,
    dependencies: true,
    conflictDetection: true,
  },
  requirements: ["Cyberpunk 2077", "Game install folder", "Optional loaders (REDmod, CET, redscript, RED4ext/TweakXL) for the mod type you add"],
  supportLevel: "partial",
  templates: TEMPLATES,
  creationLevel: "scaffold",
  creationNotes: [
    "Root-relative, CET Lua, and redscript source projects are created, validated, zipped, and installed with per-file backup/restore.",
    "CET Lua is a real CET mod scaffold; redscript is a source scaffold and is not compiled by MashForge. .archive and REDmod authoring are not implemented.",
  ],
  supportNotes: [
    "Real root-relative file installation with per-file backup/restore, enable/disable, and loader detection.",
    "Scaffolds root-relative, CET Lua, and redscript source projects; it does not generate .archive files or REDmod assets, and redscript is not compiled by MashForge.",
    "REDmod deployment/load order is not managed; legacy archive load order is not managed.",
  ],
  info(): AdapterInfo {
    return adapterInfo(this);
  },

  async scaffold(input: ScaffoldInput): Promise<ScaffoldResult> {
    const manifest = buildManifest(input);
    const readme = [
      `# ${input.name}`,
      "",
      input.description || `A MashForge root-relative mod for ${input.game.name}.`,
      "",
      "## Where files go",
      "- `.archive` / `.xl` → `package/archive/pc/mod/`",
      "- `.reds` → `package/r6/scripts/`",
      "- `.tweak` / `.yaml` → `package/r6/tweaks/`",
      "- CET Lua → `package/bin/x64/plugins/cyber_engine_tweaks/mods/<name>/`",
      "- REDmod → `package/mods/<name>/` (requires REDmod)",
      "",
      "MashForge copies `package/` into the game root with per-file backup/restore.",
      "",
    ].join("\n");
    const files: Record<string, string | Buffer> = {
      "mashforge.mod.json": JSON.stringify(manifest, null, 2),
      "README.md": readme,
      [`package/r6/scripts/mashforge_${input.slug}/README.txt`]: `${input.name}\nAdd .reds files here for redscript.\n`,
      [`package/archive/pc/mod/mashforge_${input.slug}.README.txt`]: `${input.name}\nAdd .archive/.xl files here for the legacy archive loader.\n`,
    };
    if (input.templateId === "cyberpunk-cet-lua" || input.modType === "cet-lua") {
      const safeSlug = input.slug.replace(/[^a-z0-9_]/gi, "_").toLowerCase() || "mod";
      const safeName = input.name.replace(/"/g, '\\"');
      files[`package/bin/x64/plugins/cyber_engine_tweaks/mods/${safeSlug}/init.lua`] = [
        `-- ${safeName} — MashForge Cyber Engine Tweaks mod`,
        "local enabled = true",
        "",
        'registerForEvent("onInit", function()',
        `    print("[MashForge] ${safeName} initialized")`,
        "end)",
        "",
        'registerForEvent("onDraw", function()',
        "    if not enabled then return end",
        "    -- Add ImGui UI here with ImGui.Begin(...) / ImGui.End().",
        "end)",
        "",
      ].join("\n");
    }
    if (input.templateId === "cyberpunk-redscript" || input.modType === "redscript") {
      const safeSlug = input.slug.replace(/[^a-z0-9_]/gi, "_").toLowerCase() || "mod";
      files[`package/r6/scripts/${safeSlug}/${safeSlug}.reds`] = [
        `// ${input.name} — MashForge redscript scaffold`,
        "// MashForge does not compile redscript; test the script in-game with redscript installed.",
        `module MashForge_${safeSlug} {`,
        "    public func MashForgeLoaded() -> Void {",
        "        // Add redscript logic here.",
        "    }",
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
      if (files.length === 0) errors.push("package/ has no files to install");
      const meaningful = files.filter((file) => !file.toLowerCase().endsWith("readme.txt"));
      if (files.length > 0 && meaningful.length === 0) warnings.push("package/ only contains README files; add real .archive/.reds/.tweak/.lua files.");
      const known = files.some((file) => MOD_ROOTS.some((root) => file.toLowerCase().startsWith(`${root.toLowerCase()}/`)));
      if (files.length > 0 && !known) warnings.push("No files are under archive/pc/mod, r6/scripts, r6/tweaks, bin/x64/plugins, or mods; the game may ignore them.");
    }
    if (isCetLua(ctx.project)) {
      const safeSlug = ctx.project.slug.replace(/[^a-z0-9_]/gi, "_").toLowerCase() || "mod";
      const initPath = path.join(ctx.projectDir, "package", "bin", "x64", "plugins", "cyber_engine_tweaks", "mods", safeSlug, "init.lua");
      if (!(await pathExists(initPath))) errors.push("package/bin/x64/plugins/cyber_engine_tweaks/mods/<slug>/init.lua is missing");
      else {
        const text = await fsp.readFile(initPath, "utf8");
        if (!/registerForEvent\s*\(/.test(text)) warnings.push("init.lua does not register any CET event handler; the mod may not initialize.");
      }
    }
    if (isRedscript(ctx.project)) {
      const scriptsDir = path.join(ctx.projectDir, "package", "r6", "scripts");
      const scripts = (await pathExists(scriptsDir)) ? await listFilesRecursive(scriptsDir, 2000) : [];
      if (!scripts.some((file) => file.toLowerCase().endsWith(".reds"))) errors.push("No .reds file found under package/r6/scripts/");
      warnings.push("redscript is not compiled by MashForge; test the script in-game with redscript installed.");
    }
    const gameDir = resolveCyberpunkDir(ctx.game);
    if (!gameDir) warnings.push("Cyberpunk 2077 folder was not found. Set the game path in Settings → Library & games before installing.");
    else if (isCetLua(ctx.project) && !detectLoaders(gameDir).includes("Cyber Engine Tweaks")) warnings.push("Cyber Engine Tweaks was not detected in the game folder. Install CET before using this mod.");
    else if (isRedscript(ctx.project) && !detectLoaders(gameDir).includes("redscript")) warnings.push("redscript was not detected in the game folder. Install redscript before using this mod.");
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
    const gameDir = resolveCyberpunkDir(ctx.game);
    if (!gameDir) throw new Error("Cyberpunk 2077 folder was not found. Set the game path in Settings → Library & games.");
    const packageDir = path.join(ctx.projectDir, "package");
    if (!(await pathExists(packageDir))) throw new Error("package/ folder is missing");
    const backupDir = path.join(ctx.dataDir, "mod-backups", ctx.profile.id, installId, ctx.project.slug);
    const files = await installOverlay(packageDir, gameDir, backupDir);
    return {
      ok: true,
      targetDir: gameDir,
      backupDir,
      installRoot: ".",
      files,
      message: `Installed ${files.length} file${files.length === 1 ? "" : "s"} into ${gameDir}`,
    };
  },

  async uninstall(_ctx: AdapterContext, install: ModInstallRecord): Promise<void> {
    await restoreOverlay(install);
  },

  async enable(_ctx: AdapterContext, install: ModInstallRecord): Promise<void> {
    await enableOverlay(install);
  },

  async disable(ctx: AdapterContext, install: ModInstallRecord): Promise<void> {
    await disableOverlay(install, path.join(ctx.projectDir, "package"));
  },

  async launch(ctx: AdapterContext, _install: ModInstallRecord | null): Promise<LaunchResult> {
    return launchGenericGame(ctx.game);
  },

  compatibility(game: Game, _project?: ModProject | null): AdapterCompatibility {
    const dir = resolveCyberpunkDir(game);
    const issues: string[] = [];
    const warnings: string[] = [];
    const notes: string[] = [];
    if (!dir) issues.push("Cyberpunk 2077 folder was not found. Set the game path in Settings → Library & games.");
    else {
      notes.push(`Game folder: ${dir}`);
      const loaders = detectLoaders(dir);
      notes.push(loaders.length ? `Detected loaders: ${loaders.join(", ")}` : "No common mod loaders detected yet (REDmod, CET, redscript, RED4ext/TweakXL).");
    }
    warnings.push("Root-relative installs are supported; .archive/.reds/REDmod asset authoring and REDmod deployment are not.");
    const canLaunch = Boolean(game.executablePath && pathExistsSync(game.executablePath)) || Boolean(game.steamAppId) || Boolean(dir);
    return {
      adapterId: ADAPTER_ID,
      gameSlug: game.slug,
      supported: true,
      gameDetected: Boolean(dir),
      gamePath: dir,
      canCreate: true,
      canBuild: true,
      canInstall: Boolean(dir),
      canLaunch,
      issues,
      warnings,
      notes,
      supportLevel: "partial",
      supportNotes: [
        "Real root-relative file install, backup/restore, enable/disable, and loader detection.",
        "CET Lua and redscript source scaffolds are created; .archive/REDmod authoring and REDmod deployment are not implemented; real game launch unverified on this PC.",
      ],
    };
  },
};
