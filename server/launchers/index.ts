import type { LauncherInfo } from "../../shared/types";
import { scanEpic } from "./epic";
import { scanSteam } from "./steam";
import type { LauncherDetectedGame, LauncherScanOptions } from "./types";

export interface LauncherScanBundle {
  steam: LauncherInfo;
  epic: LauncherInfo;
  launchers: LauncherInfo[];
  games: LauncherDetectedGame[];
}

export async function scanLaunchers(options: LauncherScanOptions = {}): Promise<LauncherScanBundle> {
  const [steam, epic] = await Promise.all([
    scanSteam({
      env: options.env,
      extraLibraries: options.extraLibraries,
      roots: options.roots,
    }),
    scanEpic({
      env: options.env,
      extraManifests: options.extraManifests,
      roots: options.roots,
    }),
  ]);
  return {
    steam: steam.info,
    epic: epic.info,
    launchers: [steam.info, epic.info],
    games: [...steam.games, ...epic.games],
  };
}

export { scanSteam, scanEpic };
export type { LauncherDetectedGame, LauncherScanOptions };
