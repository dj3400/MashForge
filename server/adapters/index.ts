import type { AdapterCompatibility, AdapterInfo, Game, ModProject } from "../../shared/types";
import { bepinexAdapter } from "./bepinex";
import { bethesdaAdapter } from "./bethesda";
import { bg3Adapter } from "./bg3";
import { cyberpunkAdapter } from "./cyberpunk";
import { genericAdapter } from "./generic";
import { gmodAdapter } from "./gmod";
import { gta5Adapter } from "./gta5";
import { minecraftAdapter } from "./minecraft";
import { stardewAdapter } from "./stardew";
import { terrariaAdapter } from "./terraria";
import { unsupportedAdapter } from "./unsupported";
import { witcher3Adapter } from "./witcher3";
import type { GameAdapter } from "./types";

export const ADAPTERS: GameAdapter[] = [
  minecraftAdapter,
  stardewAdapter,
  bethesdaAdapter,
  witcher3Adapter,
  cyberpunkAdapter,
  bg3Adapter,
  bepinexAdapter,
  gmodAdapter,
  gta5Adapter,
  terrariaAdapter,
  unsupportedAdapter,
  genericAdapter,
];

export function listAdapters(): AdapterInfo[] {
  return ADAPTERS.map((adapter) => adapter.info());
}

export function getAdapterById(id: string): GameAdapter | undefined {
  return ADAPTERS.find((adapter) => adapter.id === id);
}

export function getAdapterForGame(gameSlug: string): GameAdapter {
  const specific = ADAPTERS.find((adapter) => adapter.id !== genericAdapter.id && adapter.gameSlugs.includes(gameSlug));
  return specific ?? genericAdapter;
}

export function getAdapterForProject(project: Pick<ModProject, "adapterId" | "gameSlug">): GameAdapter {
  return getAdapterById(project.adapterId) ?? getAdapterForGame(project.gameSlug);
}

export function compatibilityFor(game: Game, project?: ModProject | null): AdapterCompatibility {
  const adapter = project ? getAdapterForProject(project) : getAdapterForGame(game.slug);
  return adapter.compatibility(game, project ?? null);
}

export function adapterSupportsCreate(gameSlug: string): boolean {
  return getAdapterForGame(gameSlug).capabilities.create;
}

export function supportedFormatsFor(adapterId: string): string[] {
  switch (adapterId) {
    case "minecraft-resourcepack":
      return [".zip resource pack", ".zip data pack", "pack.mcmeta", "assets/minecraft/lang/*.json", "data/<namespace>/function/*.mcfunction", "textures/*.png", "pack.png"];
    case "stardew-smapi":
      return [".zip SMAPI mod", ".zip Content Patcher pack", "manifest.json", "content.json", "C# project (.csproj)", "MashForgeMod.dll"];
    case "bethesda-data":
      return [".zip loose files", "Data/ folder", ".esp/.esm/.esl plugins", "SKSE/Plugins/*.ini", "Interface/Translations/*.txt"];
    case "witcher3-mods":
      return [".zip folder mod", "content/ folder", "bin/ folder", "mods.settings"];
    case "cyberpunk2077":
      return [".zip root mod", "archive/pc/mod/*.archive", "r6/scripts/*.reds", "r6/tweaks/*.yaml", "bin/x64/plugins/cyber_engine_tweaks/mods/*/init.lua"];
    case "bg3-pak":
      return [".pak", "source project (info.json, meta.lsx, Public/)", "modsettings.lsx"];
    case "bepinex-plugins":
      return [".zip BepInEx/Thunderstore package", "manifest.json", "plugins/*.dll", "BepInEx/plugins/*.dll"];
    case "gmod-addon":
      return [".zip folder addon", "addon.json", "lua/autorun/*.lua", "lua/**/*.lua"];
    case "gta5-scripts":
      return [".zip script/ASI package", "scripts/*.dll", "scripts/*.lua", "*.asi", "mods/ folder"];
    case "terraria-tmodloader":
      return [".tmod", ".zip containing .tmod"];
    case "unsupported-content-restricted":
      return [];
    case "generic-overlay":
      return [".zip mod archive", ".jar", ".pak", ".esp/.esm/.esl", ".png/.jpg textures", ".json/.ini/.cfg config", ".lang/.json localization"];
    default:
      return [];
  }
}
