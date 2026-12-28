import crypto from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";
import type {
  AdapterCompatibility,
  AdapterInfo,
  Game,
  LaunchResult,
  ModBuildResult,
  ModInstallRecord,
  ModInstalledFile,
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
import { readTextSafe, resolveGameDir, steamCommonDirs, writeFileEnsured, zipDirectory } from "./fileBased";
import { fail } from "../http";
import {
  fileSha256,
  launchGenericGame,
  listFilesRecursive,
  pathExists,
  pathExistsSync,
  removeDir,
  safeJoin,
} from "./util";

const ADAPTER_ID = "bg3-pak";
const GAME_SLUGS = ["baldurs-gate-3", "bg3"];

const TEMPLATES: ModTemplate[] = [
  {
    id: "bg3-source-mod",
    adapterId: ADAPTER_ID,
    name: "Baldur's Gate 3 mod source project",
    description: "Creates a real BG3 mod source project with info.json, meta.lsx, Mods/<slug>/meta.lsx, and Public/<slug>/ files. Build produces a source zip; pack it into a .pak with LSLib/divine to install.",
    modType: "source-mod",
    creationLevel: "source-project",
    files: ["package/info.json", "package/meta.lsx", "package/Mods/<slug>/meta.lsx", "package/Public/<slug>/README.txt"],
    buildRequirements: ["None for the source zip; packing a .pak requires LSLib/divine or BG3 Mod Manager"],
    installMethod: "Build produces a source zip, not a .pak. Pack the source folder into a .pak with LSLib/divine, place it in package/, then install; MashForge copies .pak files into the BG3 Mods folder and updates modsettings.lsx when info.json/meta.lsx is present.",
    validation: ["info.json must be valid JSON with Mods[].UUID and Folder", "meta.lsx must contain ModuleInfo attributes", "Install requires a .pak in package/"],
    limitations: ["MashForge does not write LSPK .pak files; use LSLib/divine to pack the source project.", "Install requires a .pak in package/; source-only projects cannot be installed until packed.", "In-game behavior is not verified on this PC."],
    requiresTools: ["LSLib/divine or BG3 Mod Manager (to pack .pak)"],
    default: true,
  },
];

interface Bg3Module {
  name: string;
  folder: string;
  uuid: string;
  version64: string;
  md5: string;
}

function resolveBg3GameDir(game: Game): string | null {
  return resolveGameDir(game, steamCommonDirs(["Baldurs Gate 3", "Baldur's Gate 3"]));
}

function resolveBg3ModsDir(game: Game): string | null {
  if (game.modsDir) return game.modsDir;
  const localAppData = process.env.LOCALAPPDATA;
  if (localAppData) return path.join(localAppData, "Larian Studios", "Baldur's Gate 3", "Mods");
  return null;
}

function resolveBg3ModSettings(game: Game): string | null {
  if (game.modsDir) return path.join(path.dirname(game.modsDir), "PlayerProfiles", "Public", "modsettings.lsx");
  const localAppData = process.env.LOCALAPPDATA;
  if (localAppData) return path.join(localAppData, "Larian Studios", "Baldur's Gate 3", "PlayerProfiles", "Public", "modsettings.lsx");
  return null;
}

function attr(xml: string, id: string): string {
  const tag = new RegExp(`<attribute\\b[^>]*\\bid="${id}"[^>]*>`, "i").exec(xml)?.[0];
  if (!tag) return "";
  return /value="([^"]*)"/i.exec(tag)?.[1] ?? "";
}

function parseMetaLsx(xml: string, fallbackFolder: string): Bg3Module | null {
  const name = attr(xml, "Name") || attr(xml, "Folder") || fallbackFolder;
  const folder = attr(xml, "Folder") || fallbackFolder;
  const uuid = attr(xml, "UUID");
  if (!uuid) return null;
  return {
    name,
    folder,
    uuid,
    version64: attr(xml, "Version64") || attr(xml, "Version") || "1",
    md5: attr(xml, "MD5"),
  };
}

async function readBg3Modules(projectDir: string): Promise<Bg3Module[]> {
  const packageDir = path.join(projectDir, "package");
  const modules: Bg3Module[] = [];
  const infoText = await readTextSafe(path.join(packageDir, "info.json"));
  if (infoText) {
    try {
      const parsed = JSON.parse(infoText) as Record<string, unknown>;
      const list = Array.isArray(parsed.Mods) ? parsed.Mods : Array.isArray(parsed.mods) ? parsed.mods : [];
      for (const raw of list) {
        if (!raw || typeof raw !== "object") continue;
        const item = raw as Record<string, unknown>;
        const uuid = typeof item.UUID === "string" ? item.UUID : typeof item.uuid === "string" ? item.uuid : "";
        if (!uuid) continue;
        const folder = typeof item.Folder === "string" ? item.Folder : typeof item.folder === "string" ? item.folder : "";
        const name = typeof item.Name === "string" ? item.Name : typeof item.name === "string" ? item.name : folder;
        const version = item.Version64 ?? item.Version ?? item.version ?? 1;
        modules.push({
          name: name || folder || "Mod",
          folder: folder || name || "Mod",
          uuid,
          version64: String(version),
          md5: typeof item.MD5 === "string" ? item.MD5 : "",
        });
      }
    } catch {
      // ignore malformed info.json; meta.lsx may still work
    }
  }
  if (modules.length === 0) {
    const files = await listFilesRecursive(packageDir, 2000);
    for (const rel of files.filter((file) => file.toLowerCase().endsWith("meta.lsx"))) {
      const xml = await readTextSafe(safeJoin(packageDir, rel));
      if (!xml) continue;
      const fallbackFolder = path.posix.basename(path.posix.dirname(rel));
      const module = parseMetaLsx(xml, fallbackFolder);
      if (module) modules.push(module);
    }
  }
  return modules;
}

function moduleNodeXml(module: Bg3Module): string {
  return [
    '            <node id="ModuleShortDesc">',
    `              <attribute id="Folder" type="LSString" value="${escapeXml(module.folder)}" />`,
    `              <attribute id="MD5" type="LSString" value="${escapeXml(module.md5)}" />`,
    `              <attribute id="Name" type="LSString" value="${escapeXml(module.name)}" />`,
    `              <attribute id="UUID" type="FixedString" value="${escapeXml(module.uuid)}" />`,
    `              <attribute id="Version64" type="int64" value="${escapeXml(module.version64)}" />`,
    "            </node>",
  ].join("\n");
}

function escapeXml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function defaultModSettings(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<save>
  <region id="ModuleSettings">
    <node id="root">
      <children>
        <node id="Mods">
          <children>
          </children>
        </node>
      </children>
    </node>
  </region>
</save>
`;
}

function removeManagedModules(xml: string, managed: Bg3Module[]): string {
  if (managed.length === 0) return xml;
  const uuids = new Set(managed.map((module) => module.uuid.toLowerCase()));
  const folders = new Set(managed.map((module) => module.folder.toLowerCase()));
  return xml.replace(/<node id="ModuleShortDesc">[\s\S]*?<\/node>/g, (block) => {
    const uuid = attr(block, "UUID").toLowerCase();
    const folder = attr(block, "Folder").toLowerCase();
    return uuids.has(uuid) || folders.has(folder) ? "" : block;
  });
}

function insertModules(xml: string, modules: Bg3Module[]): string {
  if (modules.length === 0) return xml;
  const modsIndex = xml.indexOf('<node id="Mods">');
  if (modsIndex < 0) throw new Error("modsettings.lsx does not contain a Mods node");
  const closeIndex = xml.indexOf("</children>", modsIndex);
  if (closeIndex < 0) throw new Error("modsettings.lsx Mods node has no children element");
  const insertion = `\n${modules.map(moduleNodeXml).join("\n")}\n          `;
  return `${xml.slice(0, closeIndex)}${insertion}${xml.slice(closeIndex)}`;
}

async function writeModSettings(file: string, managed: Bg3Module[], ordered: Bg3Module[]): Promise<void> {
  const existing = (await readTextSafe(file)) || defaultModSettings();
  const cleaned = removeManagedModules(existing, managed);
  const updated = insertModules(cleaned, ordered);
  await writeFileEnsured(file, updated);
}

function buildManifest(input: ScaffoldInput): ModManifest {
  const now = new Date().toISOString();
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
    installRoot: "Mods",
    launch: { method: "auto" },
    capabilities: ["source-project", "pak-import", "modsettings-load-order"],
    loader: "bg3-source",
    modType: "source-mod",
    templateId: "bg3-source-mod",
    createdAt: now,
    updatedAt: now,
  };
}

function moduleInfoXml(input: ScaffoldInput, uuid: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<save>
  <version major="4" minor="0" revision="9" build="300" />
  <region id="Config">
    <node id="root">
      <children>
        <node id="ModuleInfo">
          <attribute id="Author" type="LSString" value="${escapeXml(input.profile.name)}" />
          <attribute id="Description" type="LSString" value="${escapeXml(input.description || "A MashForge BG3 mod source project.")}" />
          <attribute id="Folder" type="LSString" value="${escapeXml(input.slug)}" />
          <attribute id="MD5" type="LSString" value="" />
          <attribute id="Name" type="LSString" value="${escapeXml(input.name)}" />
          <attribute id="UUID" type="FixedString" value="${escapeXml(uuid)}" />
          <attribute id="Version64" type="int64" value="1" />
        </node>
      </children>
    </node>
  </region>
</save>
`;
}

export const bg3Adapter: GameAdapter = {
  id: ADAPTER_ID,
  name: "Baldur's Gate 3 PAK Mod",
  description:
    "Creates BG3 mod source projects (info.json, meta.lsx, Public/ files) and imports/installs existing .pak mods into the Mods folder with backup/restore, enable/disable, and modsettings.lsx load-order management. Does not write LSPK .pak files.",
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
  requirements: ["Baldur's Gate 3", "Existing .pak mod for install", "LSLib/divine or BG3 Mod Manager to pack source projects into .pak"],
  supportLevel: "partial",
  templates: TEMPLATES,
  creationLevel: "source-project",
  creationNotes: [
    "Creates a real BG3 mod source project with info.json and meta.lsx; build produces a source zip.",
    "MashForge does not write LSPK .pak files. Pack the source folder with LSLib/divine, place the .pak in package/, then install.",
  ],
  supportNotes: [
    "Real .pak installation into the Mods folder with backup/restore and modsettings.lsx entries when info.json/meta.lsx metadata is present.",
    "Creates BG3 mod source projects (info.json, meta.lsx, Public/ files) and builds a source zip; it does not write LSPK .pak files. Use LSLib/divine or BG3 Mod Manager to pack the source.",
    "Real game launch is unverified on this PC.",
  ],
  info(): AdapterInfo {
    return adapterInfo(this);
  },

  async scaffold(input: ScaffoldInput): Promise<ScaffoldResult> {
    const manifest = buildManifest(input);
    const uuid = crypto.randomUUID();
    const folder = input.slug;
    const info = {
      Mods: [
        {
          Name: input.name,
          Author: input.profile.name,
          Description: input.description || "A MashForge BG3 mod source project.",
          Version: "1.0.0.0",
          UUID: uuid,
          Folder: folder,
          MD5: "",
          Version64: "1",
        },
      ],
    };
    const meta = moduleInfoXml(input, uuid);
    const readme = [
      `# ${input.name}`,
      "",
      input.description || "A MashForge BG3 mod source project.",
      "",
      "## What this is",
      "- A real BG3 mod source project with `info.json`, `meta.lsx`, `Mods/<slug>/meta.lsx`, and `Public/<slug>/`.",
      "- MashForge does not write LSPK `.pak` files. Build produces a source zip.",
      "",
      "## Pack and install",
      "1. Pack `package/` into a `.pak` with LSLib/divine or BG3 Mod Manager.",
      "2. Place the `.pak` in `package/` (keep `info.json` and `meta.lsx`).",
      "3. Run Build, then Install in MashForge. MashForge copies the `.pak` into the BG3 Mods folder and updates `modsettings.lsx`.",
      "",
      "## Limits",
      "MashForge does not author LSPK .pak archives or validate in-game behavior. Real game launch is unverified on this PC.",
      "",
    ].join("\n");
    return {
      manifest,
      files: {
        "mashforge.mod.json": JSON.stringify(manifest, null, 2),
        "README.md": readme,
        "package/info.json": JSON.stringify(info, null, 2),
        "package/meta.lsx": meta,
        [`package/Mods/${folder}/meta.lsx`]: meta,
        [`package/Public/${folder}/README.txt`]: `${input.name}\nAdd BG3 Public/ assets and data here.\n`,
      },
    };
  },

  async validate(ctx: AdapterContext): Promise<AdapterValidation> {
    const errors: string[] = [];
    const warnings: string[] = [];
    const packageDir = path.join(ctx.projectDir, "package");
    if (!(await pathExists(packageDir))) {
      errors.push("package/ folder is missing");
    } else {
      const files = await listFilesRecursive(packageDir, 5000);
      const paks = files.filter((file) => file.toLowerCase().endsWith(".pak"));
      const modules = await readBg3Modules(ctx.projectDir);
      if (paks.length === 0) {
        if (modules.length === 0) errors.push("No .pak file or BG3 source metadata (info.json/meta.lsx) found in package/");
        else warnings.push("No .pak file found; this is a BG3 source project. Pack package/ into a .pak with LSLib/divine before installing.");
      } else if (modules.length === 0) {
        warnings.push("No info.json or meta.lsx metadata found; .pak files can be copied but modsettings.lsx cannot be updated automatically.");
      }
      if (modules.length > 0) {
        const infoText = await readTextSafe(path.join(packageDir, "info.json"));
        if (infoText) {
          try {
            JSON.parse(infoText);
          } catch {
            errors.push("package/info.json is not valid JSON");
          }
        }
        const metaText = await readTextSafe(path.join(packageDir, "meta.lsx"));
        if (metaText && !metaText.includes("ModuleInfo")) errors.push("package/meta.lsx does not contain ModuleInfo");
      }
    }
    const gameDir = resolveBg3GameDir(ctx.game);
    if (!gameDir) warnings.push("Baldur's Gate 3 folder was not found. Set the game path in Settings → Library & games before installing.");
    const modsDir = resolveBg3ModsDir(ctx.game);
    if (modsDir) warnings.push(`Mods folder: ${modsDir}`);
    return { ok: errors.length === 0, errors, warnings };
  },

  async build(ctx: AdapterContext): Promise<ModBuildResult> {
    const packageDir = path.join(ctx.projectDir, "package");
    if (!(await pathExists(packageDir))) return { ok: false, log: "package/ folder is missing", artifacts: [] };
    const files = await listFilesRecursive(packageDir, 5000);
    const hasPak = files.some((file) => file.toLowerCase().endsWith(".pak"));
    const zipPath = path.join(ctx.projectDir, "dist", `${ctx.project.slug}.zip`);
    const result = await zipDirectory(packageDir, zipPath);
    return {
      ok: true,
      log: hasPak
        ? `Built ${path.basename(zipPath)} (${result.sizeBytes} bytes, ${result.fileCount} files) from package/ including .pak file(s). Deterministic zip.`
        : `Built source zip ${path.basename(zipPath)} (${result.sizeBytes} bytes, ${result.fileCount} files) from package/. This is not a .pak; pack package/ with LSLib/divine before installing.`,
      artifacts: [`dist/${ctx.project.slug}.zip`],
    };
  },

  async install(ctx: AdapterContext, installId: string): Promise<AdapterInstallResult> {
    const modsDir = resolveBg3ModsDir(ctx.game);
    if (!modsDir) fail(400, "GAME_NOT_FOUND", "Baldur's Gate 3 Mods folder could not be resolved. Set the game path in Settings → Library & games.");
    const packageDir = path.join(ctx.projectDir, "package");
    if (!(await pathExists(packageDir))) fail(400, "PACKAGE_MISSING", "package/ folder is missing");
    const paks = (await listFilesRecursive(packageDir, 5000)).filter((file) => file.toLowerCase().endsWith(".pak"));
    if (paks.length === 0) fail(400, "BG3_PAK_REQUIRED", "No .pak file found in package/. BG3 requires a .pak; pack the source project with LSLib/divine first.");
    const backupDir = path.join(ctx.dataDir, "mod-backups", ctx.profile.id, installId, ctx.project.slug);
    await fsp.mkdir(modsDir, { recursive: true });
    const files: ModInstalledFile[] = [];
    for (const rel of paks) {
      const source = safeJoin(packageDir, rel);
      const base = path.posix.basename(rel);
      const target = path.join(modsDir, base);
      const existed = await pathExists(target);
      let backupPath: string | null = null;
      if (existed) {
        const backup = path.join(backupDir, base);
        await fsp.mkdir(path.dirname(backup), { recursive: true });
        await fsp.copyFile(target, backup);
        backupPath = base;
      }
      await fsp.copyFile(source, target);
      files.push({ target: base, source: rel, backupPath, existed, enabled: true, sha256: await fileSha256(target) });
    }
    const settings = resolveBg3ModSettings(ctx.game);
    const modules = await readBg3Modules(ctx.projectDir);
    if (settings) {
      if (await pathExists(settings)) {
        await fsp.mkdir(backupDir, { recursive: true });
        await fsp.copyFile(settings, path.join(backupDir, "modsettings.lsx"));
      }
      if (modules.length > 0) await writeModSettings(settings, modules, modules);
    }
    return {
      ok: true,
      targetDir: modsDir,
      backupDir,
      installRoot: "Mods",
      files,
      metadata: { modules },
      message: `Installed ${files.length} .pak file${files.length === 1 ? "" : "s"} into ${modsDir}${modules.length > 0 ? ` and added ${modules.length} module${modules.length === 1 ? "" : "s"} to modsettings.lsx` : " (no metadata; modsettings.lsx not updated)"}`,
    };
  },

  async uninstall(ctx: AdapterContext, install: ModInstallRecord): Promise<void> {
    const settings = resolveBg3ModSettings(ctx.game);
    if (settings && (await pathExists(settings))) {
      const modules = await readBg3Modules(ctx.projectDir);
      if (modules.length > 0) await writeModSettings(settings, modules, []);
    }
    for (const file of install.files) {
      const target = safeJoin(install.targetDir, file.target);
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
    }
    await removeDir(install.backupDir);
  },

  async enable(ctx: AdapterContext, install: ModInstallRecord): Promise<void> {
    const settings = resolveBg3ModSettings(ctx.game);
    if (!settings) throw new Error("modsettings.lsx location could not be resolved");
    const modules = await readBg3Modules(ctx.projectDir);
    if (modules.length === 0) throw new Error("No info.json or meta.lsx metadata found; cannot enable this mod in modsettings.lsx");
    await writeModSettings(settings, modules, modules);
    for (const file of install.files) file.enabled = true;
  },

  async disable(ctx: AdapterContext, install: ModInstallRecord): Promise<void> {
    const settings = resolveBg3ModSettings(ctx.game);
    if (!settings) throw new Error("modsettings.lsx location could not be resolved");
    const modules = await readBg3Modules(ctx.projectDir);
    if (modules.length === 0) throw new Error("No info.json or meta.lsx metadata found; cannot disable this mod in modsettings.lsx");
    await writeModSettings(settings, modules, []);
    for (const file of install.files) file.enabled = false;
  },

  async launch(ctx: AdapterContext, _install: ModInstallRecord | null): Promise<LaunchResult> {
    return launchGenericGame(ctx.game);
  },

  async applyLoadOrder(ctx: AdapterContext, installs: ModInstallRecord[], order: string[]): Promise<{ ok: boolean; message: string; path?: string | null }> {
    const settings = resolveBg3ModSettings(ctx.game);
    if (!settings) return { ok: false, message: "modsettings.lsx location could not be resolved." };
    const byProject = new Map(installs.map((install) => [install.projectId, install]));
    const modulesFor = (install: ModInstallRecord): Bg3Module[] => {
      const stored = install.metadata?.modules;
      if (Array.isArray(stored)) return stored as Bg3Module[];
      return [];
    };
    const allModules: Bg3Module[] = [];
    const ordered: Bg3Module[] = [];
    for (const install of installs) allModules.push(...modulesFor(install));
    for (const projectId of order) {
      const install = byProject.get(projectId);
      if (!install || install.status !== "installed") continue;
      ordered.push(...modulesFor(install));
    }
    await writeModSettings(settings, allModules, ordered);
    return { ok: true, message: `Wrote ${ordered.length} managed module${ordered.length === 1 ? "" : "s"} to ${settings}`, path: settings };
  },

  compatibility(game: Game, _project?: ModProject | null): AdapterCompatibility {
    const dir = resolveBg3GameDir(game);
    const modsDir = resolveBg3ModsDir(game);
    const settings = resolveBg3ModSettings(game);
    const issues: string[] = [];
    const warnings: string[] = [];
    const notes: string[] = [];
    if (!dir) issues.push("Baldur's Gate 3 folder was not found. Set the game path in Settings → Library & games.");
    else notes.push(`Game folder: ${dir}`);
    if (modsDir) notes.push(`Mods folder: ${modsDir}`);
    if (settings) notes.push(`modsettings.lsx: ${settings}`);
    warnings.push("BG3 source projects can be created and zipped; .pak authoring is not supported. Pack source with LSLib/divine before installing.");
    const canLaunch = Boolean(game.executablePath && pathExistsSync(game.executablePath)) || Boolean(game.steamAppId) || Boolean(dir);
    return {
      adapterId: ADAPTER_ID,
      gameSlug: game.slug,
      supported: true,
      gameDetected: Boolean(dir),
      gamePath: dir,
      canCreate: true,
      canBuild: true,
      canInstall: Boolean(modsDir),
      canLaunch,
      issues,
      warnings,
      notes,
      supportLevel: "partial",
      supportNotes: [
        "Real .pak install, backup/restore, enable/disable, and modsettings.lsx load order when metadata is present.",
        "Creates BG3 mod source projects (info.json, meta.lsx, Public/ files) and builds a source zip; no LSPK .pak authoring.",
        "Real game launch unverified on this PC.",
      ],
    };
  },
};
