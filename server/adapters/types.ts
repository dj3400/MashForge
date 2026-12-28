import type {
  AdapterCapabilities,
  AdapterCompatibility,
  AdapterInfo,
  AdapterSupportLevel,
  Game,
  LaunchResult,
  ModBuildResult,
  ModInstallRecord,
  ModInstalledFile,
  ModManifest,
  ModProject,
  ModTemplate,
  Profile,
} from "../../shared/types";

export interface AdapterContext {
  dataDir: string;
  profile: Profile;
  game: Game;
  project: ModProject;
  projectDir: string;
}

export interface ScaffoldInput {
  projectId: string;
  slug: string;
  name: string;
  description: string;
  brief: string;
  version: string;
  game: Game;
  profile: Profile;
  templateId?: string | null;
  modType?: string | null;
}

export interface ScaffoldResult {
  files: Record<string, string | Buffer>;
  manifest: ModManifest;
}

export interface AdapterValidation {
  ok: boolean;
  errors: string[];
  warnings: string[];
}

export interface AdapterInstallResult {
  ok: boolean;
  targetDir: string;
  backupDir: string;
  installRoot: string;
  files: ModInstalledFile[];
  message: string;
  metadata?: Record<string, unknown>;
}

export interface GameAdapter {
  id: string;
  name: string;
  description: string;
  gameSlugs: string[];
  capabilities: AdapterCapabilities;
  requirements: string[];
  supportLevel: AdapterSupportLevel;
  supportNotes: string[];
  templates?: ModTemplate[];
  creationLevel?: string;
  creationNotes?: string[];
  info(): AdapterInfo;
  scaffold(input: ScaffoldInput): Promise<ScaffoldResult>;
  validate(ctx: AdapterContext): Promise<AdapterValidation>;
  build(ctx: AdapterContext): Promise<ModBuildResult>;
  install(ctx: AdapterContext, installId: string): Promise<AdapterInstallResult>;
  uninstall(ctx: AdapterContext, install: ModInstallRecord): Promise<void>;
  enable(ctx: AdapterContext, install: ModInstallRecord): Promise<void>;
  disable(ctx: AdapterContext, install: ModInstallRecord): Promise<void>;
  launch(ctx: AdapterContext, install: ModInstallRecord | null): Promise<LaunchResult>;
  compatibility(game: Game, project?: ModProject | null): AdapterCompatibility;
  applyLoadOrder?(ctx: AdapterContext, installs: ModInstallRecord[], order: string[]): Promise<{ ok: boolean; message: string; path?: string | null }>;
}

export function adapterInfo(adapter: GameAdapter): AdapterInfo {
  return {
    id: adapter.id,
    name: adapter.name,
    description: adapter.description,
    gameSlugs: adapter.gameSlugs,
    capabilities: adapter.capabilities,
    requirements: adapter.requirements,
    supported: adapter.supportLevel !== "unsupported" && adapter.supportLevel !== "detection-only",
    supportLevel: adapter.supportLevel,
    supportNotes: adapter.supportNotes,
    templates: adapter.templates,
    creationLevel: adapter.creationLevel,
    creationNotes: adapter.creationNotes,
  };
}
