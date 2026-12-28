import type { LauncherInfo } from "../../shared/types";

export type LauncherId = "steam" | "epic";

export interface LauncherDetectedGame {
  name: string;
  installPath: string;
  source: LauncherId;
  launcher: LauncherId;
  launcherGameId: string;
  steamAppId?: string | null;
  installDir?: string | null;
  libraryPath?: string | null;
  manifestPath?: string | null;
  sizeBytes?: number | null;
  lastUpdatedAt?: string | null;
  installed: boolean;
  executablePath?: string | null;
  metadata?: Record<string, unknown>;
}

export interface LauncherScanOptions {
  env?: NodeJS.ProcessEnv;
  extraLibraries?: string[];
  extraManifests?: string[];
  roots?: string[];
}

export interface LauncherScanResult {
  info: LauncherInfo;
  games: LauncherDetectedGame[];
}

export interface LauncherProvider {
  id: LauncherId;
  name: string;
  scan(options?: LauncherScanOptions): Promise<LauncherScanResult>;
}
