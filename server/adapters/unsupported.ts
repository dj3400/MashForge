import type {
  AdapterCompatibility,
  AdapterInfo,
  Game,
  LaunchResult,
  ModBuildResult,
  ModInstallRecord,
  ModProject,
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

const ADAPTER_ID = "unsupported-content-restricted";
const GAME_SLUGS = ["counter-strike-2", "counter-strike"];

export const unsupportedAdapter: GameAdapter = {
  id: ADAPTER_ID,
  name: "Unsupported (content-restricted game)",
  description:
    "Counter-Strike 2 and Counter-Strike use official/Workshop content and VAC-protected multiplayer. MashForge does not install arbitrary third-party mods into these games.",
  gameSlugs: GAME_SLUGS,
  capabilities: {
    create: false,
    build: false,
    install: false,
    launch: false,
    import: false,
    enableDisable: false,
    loadOrder: false,
    dependencies: false,
    conflictDetection: false,
  },
  requirements: ["No mod installation support"],
  supportLevel: "unsupported",
  supportNotes: [
    "Counter-Strike 2 content is restricted to official/Workshop content; MashForge does not install arbitrary mods.",
    "No adapter operations are performed for this game.",
  ],
  info(): AdapterInfo {
    return adapterInfo(this);
  },

  async scaffold(_input: ScaffoldInput): Promise<ScaffoldResult> {
    throw new Error("Counter-Strike 2 does not support arbitrary mod projects in MashForge.");
  },

  async validate(_ctx: AdapterContext): Promise<AdapterValidation> {
    return { ok: false, errors: ["Counter-Strike 2 does not support arbitrary mod projects in MashForge."], warnings: [] };
  },

  async build(_ctx: AdapterContext): Promise<ModBuildResult> {
    return { ok: false, log: "Unsupported game: no build step.", artifacts: [] };
  },

  async install(_ctx: AdapterContext, _installId: string): Promise<AdapterInstallResult> {
    throw new Error("Counter-Strike 2 does not support arbitrary mod installation in MashForge.");
  },

  async uninstall(_ctx: AdapterContext, _install: ModInstallRecord): Promise<void> {
    // no-op
  },

  async enable(_ctx: AdapterContext, _install: ModInstallRecord): Promise<void> {
    throw new Error("Unsupported game");
  },

  async disable(_ctx: AdapterContext, _install: ModInstallRecord): Promise<void> {
    throw new Error("Unsupported game");
  },

  async launch(_ctx: AdapterContext, _install: ModInstallRecord | null): Promise<LaunchResult> {
    return { ok: false, method: "none", message: "Counter-Strike 2 launch is not managed by MashForge.", launchedAt: new Date().toISOString() };
  },

  compatibility(game: Game, _project?: ModProject | null): AdapterCompatibility {
    return {
      adapterId: ADAPTER_ID,
      gameSlug: game.slug,
      supported: false,
      gameDetected: Boolean(game.installPath && game.installPath !== "Demo library"),
      gamePath: game.installPath && game.installPath !== "Demo library" ? game.installPath : null,
      canCreate: false,
      canBuild: false,
      canInstall: false,
      canLaunch: false,
      issues: ["Counter-Strike 2 content is restricted to official/Workshop content; MashForge does not install arbitrary mods."],
      warnings: ["No mod installation or creation is supported for this game."],
      notes: ["Detection-only entry in the capability matrix."],
      supportLevel: "unsupported",
      supportNotes: [
        "Counter-Strike 2 content is restricted to official/Workshop content; MashForge does not install arbitrary mods.",
      ],
    };
  },
};
