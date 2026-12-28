import crypto from "node:crypto";
import path from "node:path";
import type {
  AdapterCompatibility,
  Game,
  ModConflict,
  ModConflictParticipant,
  ModDependencyGraphEdge,
  ModDependencyGraphNode,
  ModDependencyStatus,
  ModInstallRecord,
  ModLoadOrderState,
  ModManagerState,
  ModProject,
  ModStatus,
  ModStatusEntry,
  Profile,
} from "../shared/types";
import { getAdapterForGame, getAdapterForProject } from "./adapters";
import type { AdapterContext } from "./adapters/types";
import { fail, nowIso } from "./http";
import { resolveGame } from "./library";
import type { ModManager } from "./mods";
import type { Store } from "./store";

export interface ModStatusManagerOptions {
  store: Store;
  mods: ModManager;
  dataDir: string;
}

export interface ResolveConflictInput {
  gameSlug: string;
  conflictId: string;
  action: "disable-loser" | "keep-winner";
}

const STATUS_LABELS: Record<ModStatus, string> = {
  ready: "Ready",
  installed: "Installed",
  disabled: "Disabled",
  "missing-dependency": "Missing dependency",
  "version-incompatible": "Version incompatible",
  "conflict-detected": "Conflict detected",
  "build-failed": "Build failed",
  "installation-failed": "Installation failed",
  unsupported: "Unsupported",
};

const STATUS_ORDER: ModStatus[] = [
  "ready",
  "installed",
  "disabled",
  "missing-dependency",
  "version-incompatible",
  "conflict-detected",
  "build-failed",
  "installation-failed",
  "unsupported",
];

function normalizeName(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function parseVersion(value: string): number[] {
  return value
    .trim()
    .replace(/^v/i, "")
    .split(/[.\-+]/)
    .map((part) => Number.parseInt(part.replace(/\D+/g, ""), 10))
    .map((part) => (Number.isFinite(part) ? part : 0));
}

function compareVersions(a: string, b: string): number {
  const left = parseVersion(a);
  const right = parseVersion(b);
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i += 1) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

export function satisfiesVersion(actual: string, expected: string | null | undefined): boolean {
  if (!expected || !expected.trim() || expected.trim() === "*") return true;
  const spec = expected.trim();
  if (spec.startsWith(">=")) return compareVersions(actual, spec.slice(2)) >= 0;
  if (spec.startsWith("<=")) return compareVersions(actual, spec.slice(2)) <= 0;
  if (spec.startsWith(">")) return compareVersions(actual, spec.slice(1)) > 0;
  if (spec.startsWith("<")) return compareVersions(actual, spec.slice(1)) < 0;
  if (spec.startsWith("^")) {
    const base = parseVersion(spec.slice(1));
    const current = parseVersion(actual);
    return compareVersions(actual, spec.slice(1)) >= 0 && current[0] === base[0];
  }
  if (spec.startsWith("~")) {
    const base = parseVersion(spec.slice(1));
    const current = parseVersion(actual);
    return compareVersions(actual, spec.slice(1)) >= 0 && current[0] === base[0] && (current[1] ?? 0) === (base[1] ?? 0);
  }
  return compareVersions(actual, spec) === 0;
}

function installedTargets(install: ModInstallRecord): string[] {
  const folderAdapters = new Set(["minecraft-resourcepack", "stardew-smapi", "witcher3-mods", "bepinex-plugins", "gmod-addon"]);
  return install.files
    .filter((file) => file.enabled !== false)
    .map((file) => {
      const rel = folderAdapters.has(install.adapterId) ? file.source || file.target : file.target || file.source;
      return path.resolve(install.targetDir, rel);
    });
}

function conflictId(gameSlug: string, target: string): string {
  return crypto.createHash("sha1").update(`${gameSlug}:${target.toLowerCase()}`).digest("hex").slice(0, 16);
}

export class ModStatusManager {
  private readonly store: Store;
  private readonly mods: ModManager;
  private readonly dataDir: string;

  constructor(options: ModStatusManagerOptions) {
    this.store = options.store;
    this.mods = options.mods;
    this.dataDir = options.dataDir;
  }

  private projectsFor(profile: Profile, gameSlug?: string): ModProject[] {
    return this.store
      .getModProjects(profile.id)
      .filter((project) => !gameSlug || project.gameSlug === gameSlug)
      .map((project) => this.mods.getProject(profile, project.id));
  }

  private installsFor(profile: Profile, gameSlug?: string): ModInstallRecord[] {
    return this.store
      .getModInstalls(profile.id)
      .filter((install) => install.status !== "restored" && (!gameSlug || install.gameSlug === gameSlug));
  }

  private defaultOrder(installs: ModInstallRecord[]): string[] {
    return [...installs]
      .sort((a, b) => a.installedAt.localeCompare(b.installedAt) || a.updatedAt.localeCompare(b.updatedAt))
      .map((install) => install.projectId);
  }

  private orderFor(profile: Profile, gameSlug: string, installs: ModInstallRecord[]): string[] {
    const stored = this.store.getModLoadOrder(profile.id, gameSlug);
    const valid = new Set(installs.map((install) => install.projectId));
    const order = stored.filter((id) => valid.has(id));
    for (const id of this.defaultOrder(installs)) {
      if (!order.includes(id)) order.push(id);
    }
    return order;
  }

  private async compatibilityFor(profile: Profile, project: ModProject): Promise<AdapterCompatibility> {
    return this.mods.compatibility(profile, project.gameSlug, project.id);
  }

  private dependencyStatuses(profile: Profile, project: ModProject, allProjects: ModProject[], installs: ModInstallRecord[]): ModDependencyStatus[] {
    const installedByProject = new Map(installs.map((install) => [install.projectId, install]));
    return project.manifest.dependencies.map((dep) => {
      const match = allProjects.find(
        (candidate) =>
          candidate.id === dep.projectId ||
          candidate.id === dep.id ||
          candidate.slug === dep.id ||
          normalizeName(candidate.name) === normalizeName(dep.name || dep.id) ||
          normalizeName(candidate.slug) === normalizeName(dep.id),
      );
      const install = match ? installedByProject.get(match.id) : undefined;
      const installed = Boolean(install && (install.status === "installed" || install.status === "disabled"));
      const actualVersion = match?.version ?? null;
      const expectedVersion = dep.version ?? null;
      const required = !dep.optional;
      if (!match || !installed) {
        return {
          id: dep.id,
          name: dep.name || match?.name || dep.id,
          required,
          installed: false,
          projectId: match?.id ?? dep.projectId ?? null,
          actualVersion,
          expectedVersion,
          status: required ? "missing" : "optional-missing",
          message: required
            ? `Required dependency ${dep.name || dep.id}${expectedVersion ? ` (${expectedVersion})` : ""} is not installed.`
            : `Optional dependency ${dep.name || dep.id} is not installed.`,
        };
      }
      if (!satisfiesVersion(actualVersion || "0.0.0", expectedVersion)) {
        return {
          id: dep.id,
          name: dep.name || match.name,
          required,
          installed: true,
          projectId: match.id,
          actualVersion,
          expectedVersion,
          status: "version-mismatch",
          message: `${match.name} is v${actualVersion}, but this mod expects ${expectedVersion}.`,
        };
      }
      return {
        id: dep.id,
        name: dep.name || match.name,
        required,
        installed: true,
        projectId: match.id,
        actualVersion,
        expectedVersion,
        status: "ok",
        message: `${match.name} v${actualVersion} satisfies the dependency.`,
      };
    });
  }

  private conflictsFor(profile: Profile, gameSlug: string, projects: ModProject[], installs: ModInstallRecord[]): ModConflict[] {
    const active = installs.filter((install) => install.status === "installed");
    if (active.length < 2) return [];
    const projectForGame = projects.find((project) => project.gameSlug === gameSlug);
    const adapter = projectForGame ? getAdapterForProject(projectForGame) : getAdapterForGame(gameSlug);
    const order = this.orderFor(profile, gameSlug, active);
    const orderIndex = new Map(order.map((id, index) => [id, index]));
    const byTarget = new Map<string, ModConflictParticipant[]>();
    for (const install of active) {
      const project = projects.find((item) => item.id === install.projectId);
      const priority = orderIndex.get(install.projectId) ?? 0;
      for (const target of installedTargets(install)) {
        const key = target.toLowerCase();
        const list = byTarget.get(key) ?? [];
        list.push({
          projectId: install.projectId,
          projectName: project?.name || install.projectId,
          installId: install.id,
          target,
          enabled: true,
          priority,
          updatedAt: install.updatedAt,
        });
        byTarget.set(key, list);
      }
    }
    const conflicts: ModConflict[] = [];
    for (const [key, participants] of byTarget) {
      const uniqueProjects = [...new Map(participants.map((item) => [item.projectId, item])).values()];
      if (uniqueProjects.length < 2) continue;
      const supportsLoadOrder = Boolean(adapter.capabilities.loadOrder);
      const winner = supportsLoadOrder
        ? [...uniqueProjects].sort((a, b) => b.priority - a.priority)[0]
        : [...uniqueProjects].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
      const losers = uniqueProjects.filter((item) => item.projectId !== winner.projectId);
      conflicts.push({
        id: conflictId(gameSlug, key),
        gameSlug,
        path: participants[0].target,
        mods: uniqueProjects,
        winnerProjectId: winner.projectId,
        winnerName: winner.projectName,
        consequences: `${winner.projectName} currently wins ${participants[0].target}. ${losers.map((item) => item.projectName).join(", ")} also target this file, so their version is overwritten or shadowed.`,
        resolution: supportsLoadOrder
          ? "Reorder the load order so the intended mod loads last, or disable the losing mod. MashForge backs up files before changing anything."
          : "Disable the losing mod or keep the winner and reinstall it. MashForge backs up files before changing anything.",
        canAutoResolve: true,
        backupRequired: true,
      });
    }
    return conflicts.sort((a, b) => a.path.localeCompare(b.path));
  }

  private duplicatesFor(projects: ModProject[]): ModManagerState["duplicates"] {
    const duplicates: ModManagerState["duplicates"] = [];
    const byName = new Map<string, ModProject[]>();
    const byHash = new Map<string, ModProject[]>();
    for (const project of projects) {
      const nameKey = normalizeName(project.name);
      if (nameKey) byName.set(nameKey, [...(byName.get(nameKey) || []), project]);
      if (project.sourceHash) byHash.set(project.sourceHash, [...(byHash.get(project.sourceHash) || []), project]);
    }
    for (const group of byName.values()) {
      if (group.length > 1) {
        duplicates.push({
          projectIds: group.map((project) => project.id),
          names: group.map((project) => project.name),
          reason: "name",
          message: `${group.length} projects share the name "${group[0].name}".`,
        });
      }
    }
    for (const group of byHash.values()) {
      if (group.length > 1) {
        duplicates.push({
          projectIds: group.map((project) => project.id),
          names: group.map((project) => project.name),
          reason: "hash",
          message: `${group.length} projects have the same source SHA-256.`,
        });
      }
    }
    return duplicates;
  }

  private async loadOrderState(profile: Profile, gameSlug: string, installs: ModInstallRecord[], projects: ModProject[]): Promise<ModLoadOrderState> {
    const game = await resolveGame(this.store, profile, gameSlug);
    const projectForGame = projects.find((project) => project.gameSlug === gameSlug);
    const adapter = projectForGame ? getAdapterForProject(projectForGame) : getAdapterForGame(gameSlug);
    const supportsLoadOrder = Boolean(adapter.capabilities.loadOrder);
    const order = this.orderFor(profile, gameSlug, installs);
    const byProject = new Map(installs.map((install) => [install.projectId, install]));
    return {
      gameSlug,
      adapterId: adapter.id,
      adapterName: adapter.name,
      supportsLoadOrder,
      order,
      entries: order.map((projectId, index) => {
        const install = byProject.get(projectId);
        const project = projects.find((item) => item.id === projectId);
        return {
          projectId,
          projectName: project?.name || projectId,
          priority: index + 1,
          enabled: install?.status === "installed",
        };
      }),
      note: supportsLoadOrder
        ? `${adapter.name} supports load order; later entries load later and win file/plugin conflicts.`
        : `${adapter.name} does not support load order; conflicts are resolved by install time or by disabling a mod.`,
    };
  }

  async state(profile: Profile, gameSlug?: string): Promise<ModManagerState> {
    const projects = this.projectsFor(profile, gameSlug);
    const installs = this.installsFor(profile, gameSlug);
    const installByProject = new Map(installs.map((install) => [install.projectId, install]));
    const games = [...new Set(projects.map((project) => project.gameSlug))];
    const conflictsByGame = new Map<string, ModConflict[]>();
    for (const slug of games) {
      conflictsByGame.set(slug, this.conflictsFor(profile, slug, projects, installs.filter((install) => install.gameSlug === slug)));
    }
    const allConflicts = [...conflictsByGame.values()].flat();
    const loadOrders: ModLoadOrderState[] = [];
    for (const slug of games) {
      loadOrders.push(await this.loadOrderState(profile, slug, installs.filter((install) => install.gameSlug === slug), projects));
    }
    const entries: ModStatusEntry[] = [];
    for (const project of projects) {
      const adapter = getAdapterForProject(project);
      const install = installByProject.get(project.id);
      const compatibility = await this.compatibilityFor(profile, project);
      const dependencies = this.dependencyStatuses(profile, project, projects, installs);
      const conflicts = (conflictsByGame.get(project.gameSlug) || []).filter((conflict) => conflict.mods.some((mod) => mod.projectId === project.id));
      const reasons: string[] = [];
      const suggestions: string[] = [];
      let status: ModStatus = "ready";
      if (adapter.supportLevel === "unsupported" || adapter.supportLevel === "detection-only") {
        status = "unsupported";
        reasons.push(...compatibility.issues);
        suggestions.push("Choose a game with a supported adapter.");
      } else if (project.lastBuild && !project.lastBuild.ok) {
        status = "build-failed";
        reasons.push(project.lastBuild.log.slice(0, 300) || "The last build failed.");
        suggestions.push("Open the project workspace, fix the build error, and run Build again.");
      } else if (install?.status === "failed") {
        status = "installation-failed";
        reasons.push(install.error || "The last installation failed.");
        suggestions.push("Check the game path and permissions, then reinstall from the project workspace.");
      } else if (dependencies.some((dep) => dep.status === "missing")) {
        status = "missing-dependency";
        for (const dep of dependencies.filter((item) => item.status === "missing")) reasons.push(dep.message);
        suggestions.push("Install the missing dependency or mark it optional in mashforge.mod.json.");
      } else if (dependencies.some((dep) => dep.status === "version-mismatch")) {
        status = "version-incompatible";
        for (const dep of dependencies.filter((item) => item.status === "version-mismatch")) reasons.push(dep.message);
        suggestions.push("Update the dependency or adjust the expected version range.");
      } else if (conflicts.length > 0) {
        status = "conflict-detected";
        for (const conflict of conflicts) reasons.push(conflict.consequences);
        suggestions.push("Open Mod Manager to reorder load order or disable the losing mod; files are backed up first.");
      } else if (install?.status === "disabled") {
        status = "disabled";
        reasons.push("Installed but disabled; its files are moved aside and it is not loaded by the game.");
        suggestions.push("Enable it from Mod Manager or the project workspace.");
      } else if (install?.status === "installed") {
        status = "installed";
        reasons.push(`Installed to ${install.targetDir}.`);
      } else if (project.lastValidation && !project.lastValidation.ok) {
        status = "build-failed";
        reasons.push(...project.lastValidation.errors.slice(0, 5));
        suggestions.push("Fix the validation errors in the project workspace.");
      } else {
        status = "ready";
        reasons.push(project.lastValidation?.ok ? "Validated and ready to install." : "Project is ready; run Validate and Install.");
      }
      if (install?.status === "disabled" && status === "installed") status = "disabled";
      const loadOrder = loadOrders.find((item) => item.gameSlug === project.gameSlug)?.order.indexOf(project.id) ?? -1;
      entries.push({
        projectId: project.id,
        projectName: project.name,
        gameSlug: project.gameSlug,
        adapterId: adapter.id,
        adapterName: adapter.name,
        status,
        statusLabel: STATUS_LABELS[status],
        reasons,
        suggestions,
        dependencies,
        conflicts,
        installed: Boolean(install && install.status !== "restored"),
        enabled: install?.status === "installed",
        loadOrder: loadOrder >= 0 ? loadOrder + 1 : null,
        updatedAt: project.updatedAt,
      });
    }
    const nodes: ModDependencyGraphNode[] = entries.map((entry) => ({
      id: entry.projectId,
      name: entry.projectName,
      gameSlug: entry.gameSlug,
      status: entry.status,
      installed: entry.installed,
      version: projects.find((project) => project.id === entry.projectId)?.version || "0.0.0",
    }));
    const edges: ModDependencyGraphEdge[] = [];
    for (const entry of entries) {
      for (const dep of entry.dependencies) {
        if (!dep.projectId) continue;
        edges.push({
          from: entry.projectId,
          to: dep.projectId,
          required: dep.required,
          satisfied: dep.status === "ok",
          expectedVersion: dep.expectedVersion,
        });
      }
    }
    const summary = Object.fromEntries(STATUS_ORDER.map((status) => [status, entries.filter((entry) => entry.status === status).length])) as Record<ModStatus, number>;
    return {
      entries,
      conflicts: allConflicts,
      duplicates: this.duplicatesFor(projects),
      dependencyGraph: { nodes, edges },
      loadOrder: loadOrders,
      summary,
    };
  }

  async loadOrder(profile: Profile, gameSlug: string): Promise<ModLoadOrderState> {
    const projects = this.projectsFor(profile, gameSlug);
    const installs = this.installsFor(profile, gameSlug);
    return this.loadOrderState(profile, gameSlug, installs, projects);
  }

  async setLoadOrder(profile: Profile, gameSlug: string, order: string[]): Promise<ModLoadOrderState> {
    const projects = this.projectsFor(profile, gameSlug);
    const installs = this.installsFor(profile, gameSlug);
    const adapter = projects[0] ? getAdapterForProject(projects[0]) : getAdapterForGame(gameSlug);
    if (!adapter.capabilities.loadOrder) {
      fail(400, "LOAD_ORDER_UNSUPPORTED", `${adapter.name} does not support load order management.`);
    }
    const valid = new Set(installs.map((install) => install.projectId));
    const normalized: string[] = [];
    for (const id of order) {
      if (valid.has(id) && !normalized.includes(id)) normalized.push(id);
    }
    for (const id of this.defaultOrder(installs)) {
      if (!normalized.includes(id)) normalized.push(id);
    }
    this.store.setModLoadOrder(profile.id, gameSlug, normalized);
    if (projects.length > 0) {
      const game = await resolveGame(this.store, profile, gameSlug);
      const firstProject = this.mods.getProject(profile, projects[0].id);
      const ctx: AdapterContext = {
        dataDir: this.dataDir,
        profile,
        game,
        project: firstProject,
        projectDir: firstProject.dir,
      };
      if (adapter.applyLoadOrder) {
        const result = await adapter.applyLoadOrder(ctx, installs, normalized);
        if (!result.ok) fail(400, "LOAD_ORDER_APPLY_FAILED", result.message);
      }
    }
    return this.loadOrderState(profile, gameSlug, installs, projects);
  }

  async resolveConflict(profile: Profile, input: ResolveConflictInput): Promise<{ state: ModManagerState; conflict: ModConflict }> {
    const state = await this.state(profile, input.gameSlug);
    const conflict = state.conflicts.find((item) => item.id === input.conflictId);
    if (!conflict) fail(404, "CONFLICT_NOT_FOUND", "Conflict not found. Refresh Mod Manager and try again.");
    const losers = conflict.mods.filter((mod) => mod.projectId !== conflict.winnerProjectId);
    for (const loser of losers) {
      const install = this.store.findModInstall(profile.id, loser.projectId);
      if (install && install.status === "installed") {
        await this.mods.setEnabled(profile, loser.projectId, false);
      }
    }
    await this.mods.installProject(profile, conflict.winnerProjectId);
    const next = await this.state(profile, input.gameSlug);
    return { state: next, conflict };
  }
}
