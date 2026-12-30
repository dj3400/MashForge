import crypto from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";
import type {
  AIProviderConfig,
  AISettings,
  AgentBridgeImport,
  AgentBridgeTask,
  AgentRun,
  CollabProposal,
  CollabSession,
  ExternalAgentConfig,
  DMMessage,
  FriendRequest,
  Game,
  InstallRecord,
  Lobby,
  Mashup,
  ModDownloadRecord,
  ModInstallRecord,
  ModListing,
  ModProject,
  Notification,
  Orchestration,
  Profile,
  Settings,
  VerificationReport,
} from "../shared/types";
import {
  AVATAR_COLORS,
  AVATAR_EMOJIS,
  BOT_PROFILES,
  DEFAULT_SETTINGS,
  SEED_FRIEND_IDS,
  SEED_REQUEST_FROM_ID,
} from "./fallbackSeed";
import { hashString, nowIso, slugify } from "./http";
import type { DetectedGame } from "./gameScan";
import { loadSeed } from "./seed";

export interface LibraryState {
  detected: DetectedGame[];
  manual: Game[];
  removed: string[];
  scannedAt: string | null;
  steamExtraLibraries?: string[];
  epicExtraManifests?: string[];
  launchers?: import("../shared/types").LauncherInfo[];
}

export interface StoredRequest {
  id: string;
  fromId: string;
  toId: string;
  createdAt: string;
  status: "pending" | "accepted" | "declined";
}

export interface RecentEntry {
  slug: string;
  playedAt: string;
}

export interface ProfileAuth {
  passwordHash: string | null;
  passwordUpdatedAt: string | null;
  failedAttempts: number;
  lockedUntil: string | null;
}

export interface AuthSessionRecord {
  id: string;
  profileId: string;
  tokenHash: string;
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string;
  revokedAt: string | null;
  deviceName?: string | null;
  ip?: string | null;
  userAgent?: string | null;
}

export interface DB {
  version: number;
  seeded: boolean;
  seedSource: "files" | "fallback";
  seedCatalog: Mashup[];
  seedGames: Game[];
  profiles: Profile[];
  authByProfile: Record<string, ProfileAuth>;
  authSessions: AuthSessionRecord[];
  settingsByProfile: Record<string, Settings>;
  installsByProfile: Record<string, InstallRecord[]>;
  favoritesByProfile: Record<string, string[]>;
  recentByProfile: Record<string, RecentEntry[]>;
  friendsByProfile: Record<string, string[]>;
  requests: StoredRequest[];
  dms: DMMessage[];
  notificationsByProfile: Record<string, Notification[]>;
  localMashups: Mashup[];
  lobbies: Lobby[];
  libraryByProfile: Record<string, LibraryState>;
  modProjects: ModProject[];
  modInstalls: ModInstallRecord[];
  aiProvidersByProfile: Record<string, AIProviderConfig[]>;
  aiSettingsByProfile: Record<string, AISettings>;
  agentRuns: AgentRun[];
  externalAgentsByProfile: Record<string, ExternalAgentConfig[]>;
  agentAssignmentsByProfile: Record<string, Record<string, string>>;
  favoriteGamesByProfile: Record<string, string[]>;
  modLoadOrderByProfile: Record<string, Record<string, string[]>>;
  modListings: ModListing[];
  modFavoritesByProfile: Record<string, string[]>;
  modDownloads: ModDownloadRecord[];
  orchestrations: Orchestration[];
  collabSessions: CollabSession[];
  collabProposals: CollabProposal[];
  agentBridgeTasks: AgentBridgeTask[];
  agentBridgeImports: AgentBridgeImport[];
  verificationReports: VerificationReport[];
}

export interface StoreOptions {
  dataDir: string;
  seedDir: string;
}

export interface CreateProfileInput {
  name: string;
  handle: string;
  avatarColor: string;
  avatarEmoji: string;
  bio?: string;
}

export interface NotificationInput {
  type: Notification["type"];
  title: string;
  body: string;
  link?: string;
}

function emptyDb(): DB {
  return {
    version: 1,
    seeded: false,
    seedSource: "fallback",
    seedCatalog: [],
    seedGames: [],
    profiles: [],
    authByProfile: {},
    authSessions: [],
    settingsByProfile: {},
    installsByProfile: {},
    favoritesByProfile: {},
    recentByProfile: {},
    friendsByProfile: {},
    requests: [],
    dms: [],
    notificationsByProfile: {},
    localMashups: [],
    lobbies: [],
    libraryByProfile: {},
    modProjects: [],
    modInstalls: [],
    aiProvidersByProfile: {},
    aiSettingsByProfile: {},
    agentRuns: [],
    externalAgentsByProfile: {},
    agentAssignmentsByProfile: {},
    favoriteGamesByProfile: {},
    modLoadOrderByProfile: {},
    modListings: [],
    modFavoritesByProfile: {},
    modDownloads: [],
    orchestrations: [],
    collabSessions: [],
    collabProposals: [],
    agentBridgeTasks: [],
    agentBridgeImports: [],
    verificationReports: [],
  };
}

function asRecord<T>(value: unknown): Record<string, T> {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, T>;
  return {} as Record<string, T>;
}

function asArray<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

function mergeDb(raw: unknown): DB {
  const base = emptyDb();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return base;
  const obj = raw as Record<string, unknown>;
  return {
    version: typeof obj.version === "number" ? obj.version : base.version,
    seeded: Boolean(obj.seeded),
    seedSource: obj.seedSource === "files" ? "files" : "fallback",
    seedCatalog: asArray<Mashup>(obj.seedCatalog),
    seedGames: asArray<Game>(obj.seedGames),
    profiles: asArray<Profile>(obj.profiles),
    authByProfile: asRecord<ProfileAuth>(obj.authByProfile),
    authSessions: asArray<AuthSessionRecord>(obj.authSessions),
    settingsByProfile: asRecord<Settings>(obj.settingsByProfile),
    installsByProfile: asRecord<InstallRecord[]>(obj.installsByProfile),
    favoritesByProfile: asRecord<string[]>(obj.favoritesByProfile),
    recentByProfile: asRecord<RecentEntry[]>(obj.recentByProfile),
    friendsByProfile: asRecord<string[]>(obj.friendsByProfile),
    requests: asArray<StoredRequest>(obj.requests),
    dms: asArray<DMMessage>(obj.dms),
    notificationsByProfile: asRecord<Notification[]>(obj.notificationsByProfile),
    localMashups: asArray<Mashup>(obj.localMashups),
    lobbies: asArray<Lobby>(obj.lobbies),
    libraryByProfile: asRecord<LibraryState>(obj.libraryByProfile),
    modProjects: asArray<ModProject>(obj.modProjects),
    modInstalls: asArray<ModInstallRecord>(obj.modInstalls),
    aiProvidersByProfile: asRecord<AIProviderConfig[]>(obj.aiProvidersByProfile),
    aiSettingsByProfile: asRecord<AISettings>(obj.aiSettingsByProfile),
    agentRuns: asArray<AgentRun>(obj.agentRuns),
    externalAgentsByProfile: asRecord<ExternalAgentConfig[]>(obj.externalAgentsByProfile),
    agentAssignmentsByProfile: asRecord<Record<string, string>>(obj.agentAssignmentsByProfile),
    favoriteGamesByProfile: asRecord<string[]>(obj.favoriteGamesByProfile),
    modLoadOrderByProfile: asRecord<Record<string, string[]>>(obj.modLoadOrderByProfile),
    modListings: asArray<ModListing>(obj.modListings),
    modFavoritesByProfile: asRecord<string[]>(obj.modFavoritesByProfile),
    modDownloads: asArray<ModDownloadRecord>(obj.modDownloads),
    orchestrations: asArray<Orchestration>(obj.orchestrations),
    collabSessions: asArray<CollabSession>(obj.collabSessions),
    collabProposals: asArray<CollabProposal>(obj.collabProposals),
    agentBridgeTasks: asArray<AgentBridgeTask>(obj.agentBridgeTasks),
    agentBridgeImports: asArray<AgentBridgeImport>(obj.agentBridgeImports),
    verificationReports: asArray<VerificationReport>(obj.verificationReports),
  };
}

function randomCode(length: number, alphabet: string): string {
  const bytes = crypto.randomBytes(length);
  let out = "";
  for (let i = 0; i < length; i += 1) {
    out += alphabet[bytes[i] % alphabet.length];
  }
  return out;
}

export class Store {
  readonly dataDir: string;
  readonly seedDir: string;
  readonly file: string;
  readonly demoBots: boolean;
  db: DB = emptyDb();

  private saveTimer: NodeJS.Timeout | null = null;
  private dirty = false;
  private flushing = false;
  private closing = false;
  private chain: Promise<void> = Promise.resolve();

  constructor(options: StoreOptions) {
    this.dataDir = options.dataDir;
    this.seedDir = options.seedDir;
    this.file = path.join(this.dataDir, "mashforge-db.json");
    this.demoBots = process.env.MASHFORGE_DEMO_BOTS === "1";
  }

  async init(): Promise<void> {
    await fsp.mkdir(this.dataDir, { recursive: true });
    let loaded: DB | null = null;
    const backupFile = `${this.file}.bak`;
    try {
      const text = await fsp.readFile(this.file, "utf8");
      loaded = mergeDb(JSON.parse(text) as unknown);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "ENOENT") {
        const corruptBackup = `${this.file}.corrupt-${Date.now()}`;
        try {
          await fsp.rename(this.file, corruptBackup);
          console.error(`[mashforge] database was unreadable; preserved the original at ${corruptBackup}`);
        } catch {
          try {
            await fsp.copyFile(this.file, corruptBackup);
            console.error(`[mashforge] database was unreadable; copied the original to ${corruptBackup}`);
          } catch {
            console.error("[mashforge] database was unreadable and could not be backed up");
          }
        }
        try {
          const fallbackText = await fsp.readFile(backupFile, "utf8");
          loaded = mergeDb(JSON.parse(fallbackText) as unknown);
          console.error(`[mashforge] recovered database from ${backupFile}`);
        } catch {
          // No valid .bak fallback available
        }
      }
    }
    this.db = loaded ?? emptyDb();

    const seed = await loadSeed(this.seedDir);
    if (seed.source === "files") {
      this.db.seedCatalog = seed.catalog;
      this.db.seedGames = seed.games;
      this.db.seedSource = "files";
      this.db.seeded = true;
    } else if (this.db.seedSource === "files" && this.db.seedCatalog.length > 0) {
      // Seed files are temporarily missing; keep the previously loaded real catalog.
      this.db.seeded = true;
    } else {
      this.db.seedCatalog = seed.catalog;
      this.db.seedGames = seed.games;
      this.db.seedSource = "fallback";
      this.db.seeded = true;
    }

    if (this.demoBots) this.ensureBots();
    else this.removeBots();
    this.resetTransientState();
    this.ensureProfileDefaults();
    this.scheduleSave();
  }

  private ensureBots(): void {
    for (const bot of BOT_PROFILES) {
      const existing = this.db.profiles.find((p) => p.id === bot.id || p.handle === bot.handle);
      if (existing) {
        existing.isBot = true;
        existing.status = "online";
        existing.currentLobbyId = null;
        if (!existing.friendCode) existing.friendCode = bot.friendCode;
        continue;
      }
      this.db.profiles.push({ ...bot, status: "online", currentLobbyId: null });
    }
  }

  private removeBots(): void {
    const bots = this.db.profiles.filter((p) => p.isBot);
    if (bots.length === 0) return;
    const botIds = new Set(bots.map((p) => p.id));
    const botNames = bots.map((p) => p.name);
    this.db.profiles = this.db.profiles.filter((p) => !p.isBot);
    const profileMaps: Record<string, unknown>[] = [
      this.db.authByProfile,
      this.db.settingsByProfile,
      this.db.installsByProfile,
      this.db.favoritesByProfile,
      this.db.recentByProfile,
      this.db.friendsByProfile,
      this.db.notificationsByProfile,
      this.db.libraryByProfile,
      this.db.aiProvidersByProfile,
      this.db.aiSettingsByProfile,
      this.db.externalAgentsByProfile,
      this.db.agentAssignmentsByProfile,
      this.db.favoriteGamesByProfile,
      this.db.modLoadOrderByProfile,
      this.db.modFavoritesByProfile,
    ];
    for (const map of profileMaps) {
      for (const id of botIds) delete map[id];
    }
    for (const profileId of Object.keys(this.db.friendsByProfile)) {
      this.db.friendsByProfile[profileId] = (this.db.friendsByProfile[profileId] || []).filter((id) => !botIds.has(id));
    }
    this.db.requests = this.db.requests.filter((r) => !botIds.has(r.fromId) && !botIds.has(r.toId));
    this.db.dms = this.db.dms.filter((m) => !botIds.has(m.fromId) && !botIds.has(m.toId));
    for (const profileId of Object.keys(this.db.notificationsByProfile)) {
      this.db.notificationsByProfile[profileId] = (this.db.notificationsByProfile[profileId] || []).filter((n) => {
        if (n.type !== "friend" || n.link !== "/friends") return true;
        return !botNames.some((name) => n.title.includes(name));
      });
    }
    this.db.lobbies = this.db.lobbies.filter(
      (l) => !botIds.has(l.hostId) && !(l.players || []).some((p) => botIds.has(p.id)),
    );
    this.db.authSessions = this.db.authSessions.filter((s) => !botIds.has(s.profileId));
    this.db.agentRuns = this.db.agentRuns.filter((r) => !botIds.has(r.profileId));
    this.db.modProjects = this.db.modProjects.filter((p) => !botIds.has(p.profileId) && !botIds.has(p.authorId));
    this.db.modInstalls = this.db.modInstalls.filter((i) => !botIds.has(i.profileId));
    this.db.modListings = this.db.modListings.filter((l) => !botIds.has(l.authorId));
    this.db.modDownloads = this.db.modDownloads.filter((d) => !botIds.has(d.profileId));
    this.db.orchestrations = this.db.orchestrations.filter((o) => !botIds.has(o.profileId));
    this.db.collabSessions = this.db.collabSessions.filter(
      (s) => !botIds.has(s.ownerId) && !s.members.some((m) => botIds.has(m.profileId)),
    );
    this.db.collabProposals = this.db.collabProposals.filter((p) => !botIds.has(p.authorId));
    this.db.agentBridgeTasks = this.db.agentBridgeTasks.filter((t) => !botIds.has(t.profileId));
    this.db.agentBridgeImports = this.db.agentBridgeImports.filter((i) => !botIds.has(i.profileId));
    this.db.verificationReports = this.db.verificationReports.filter((r) => !botIds.has(r.profileId));
  }

  private resetTransientState(): void {
    for (const profile of this.db.profiles) {
      if (profile.isBot) {
        profile.status = "online";
        profile.currentLobbyId = null;
        continue;
      }
      profile.status = "offline";
      profile.currentLobbyId = null;
    }
    for (const profileId of Object.keys(this.db.installsByProfile)) {
      const installs = this.db.installsByProfile[profileId] ?? [];
      for (const record of installs) {
        if (record.status === "installing") {
          record.status = "failed";
          record.step = "Interrupted";
          record.progress = 0;
          record.updatedAt = nowIso();
        }
      }
    }
  }

  private ensureProfileDefaults(): void {
    for (const profile of this.db.profiles) {
      if (!this.db.settingsByProfile[profile.id]) {
        this.db.settingsByProfile[profile.id] = { ...DEFAULT_SETTINGS };
      }
      if (!this.db.installsByProfile[profile.id]) this.db.installsByProfile[profile.id] = [];
      if (!this.db.favoritesByProfile[profile.id]) this.db.favoritesByProfile[profile.id] = [];
      if (!this.db.recentByProfile[profile.id]) this.db.recentByProfile[profile.id] = [];
      if (!this.db.notificationsByProfile[profile.id]) this.db.notificationsByProfile[profile.id] = [];
      if (!this.db.libraryByProfile[profile.id]) {
        this.db.libraryByProfile[profile.id] = { detected: [], manual: [], removed: [], scannedAt: null };
      }
      if (!profile.isBot && !this.db.friendsByProfile[profile.id]) {
        this.seedNewProfileSocial(profile);
      }
      if (!this.db.aiProvidersByProfile[profile.id]) this.db.aiProvidersByProfile[profile.id] = [];
      if (!this.db.aiSettingsByProfile[profile.id]) {
        this.db.aiSettingsByProfile[profile.id] = { defaultProviderId: null, allowCommands: false, maxIterations: 12 };
      }
    }
  }

  private seedNewProfileSocial(profile: Profile): void {
    if (!this.demoBots) {
      this.db.friendsByProfile[profile.id] = [];
      return;
    }
    const friendIds = SEED_FRIEND_IDS.filter((id) => this.findProfile(id));
    this.db.friendsByProfile[profile.id] = friendIds;
    const juno = this.findProfile(SEED_REQUEST_FROM_ID);
    if (juno) {
      const existing = this.db.requests.find(
        (r) => r.fromId === juno.id && r.toId === profile.id && r.status === "pending",
      );
      if (!existing) {
        this.db.requests.push({
          id: crypto.randomUUID(),
          fromId: juno.id,
          toId: profile.id,
          createdAt: nowIso(),
          status: "pending",
        });
        this.addNotification(profile.id, {
          type: "friend",
          title: "Juno sent you a friend request",
          body: "Accept to start playing together.",
          link: "/friends",
        });
      }
    }
  }

  // ---- persistence ----

  scheduleSave(): void {
    this.dirty = true;
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      void this.flush();
    }, 25);
    this.saveTimer.unref?.();
  }

  /**
   * Persist immediately and wait until the snapshot is on disk.
   * Used after durable user actions (profile create, upload commit,
   * project import) so a kill/restart right after a 2xx can never
   * lose the record whose files are already on disk.
   */
  async flushNow(): Promise<void> {
    await this.flush();
    // flush() snapshots at call time; if mutations landed while a
    // previous write was in flight, dirty is set again - loop once.
    if (this.dirty) await this.flush();
  }

  private async writeSnapshot(snapshot: string): Promise<void> {
    await fsp.mkdir(this.dataDir, { recursive: true });
    const tmp = `${this.file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
    const backupFile = `${this.file}.bak`;
    await fsp.writeFile(tmp, snapshot, "utf8");
    try {
      // Preserve last known-good snapshot as .bak before replacing the primary file
      await fsp.copyFile(this.file, backupFile).catch(() => undefined);
      let renamed = false;
      let lastErr: unknown = null;
      for (let attempt = 0; attempt < 5; attempt += 1) {
        try {
          await fsp.rename(tmp, this.file);
          renamed = true;
          break;
        } catch (err) {
          lastErr = err;
          const code = (err as NodeJS.ErrnoException)?.code;
          if (code !== "EPERM" && code !== "EACCES" && code !== "EBUSY") break;
          await new Promise((resolve) => setTimeout(resolve, 25 * (attempt + 1)));
        }
      }
      if (!renamed) {
        try {
          await fsp.copyFile(tmp, this.file);
        } catch {
          throw lastErr;
        }
      }
    } finally {
      await fsp.unlink(tmp).catch(() => undefined);
    }
  }

  async flush(): Promise<void> {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (!this.dirty) {
      await this.chain;
      return;
    }
    this.dirty = false;
    this.flushing = true;
    let snapshot: string;
    try {
      snapshot = JSON.stringify(this.db, null, 2);
    } catch (err) {
      console.error("[mashforge] failed to serialize db", err);
      return;
    }
    const write = this.chain.then(() => this.writeSnapshot(snapshot));
    this.chain = write
      .catch((err) => {
        console.error("[mashforge] failed to persist db", err);
        this.dirty = true;
        if (!this.closing && !this.saveTimer) {
          this.saveTimer = setTimeout(() => {
            this.saveTimer = null;
            void this.flush();
          }, 5000);
        }
      })
      .finally(() => {
        this.flushing = false;
        if (this.dirty && !this.closing && !this.saveTimer) {
          this.saveTimer = setTimeout(() => {
            this.saveTimer = null;
            void this.flush();
          }, 25);
          this.saveTimer.unref?.();
        }
      });
    await this.chain;
  }

  async close(): Promise<void> {
    this.closing = true;
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    for (let attempt = 0; attempt < 10; attempt += 1) {
      await this.flush();
      await this.chain;
      if (!this.dirty && !this.flushing) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  // ---- profiles ----

  findProfile(id: string | undefined | null): Profile | undefined {
    if (!id) return undefined;
    return this.db.profiles.find((p) => p.id === id);
  }

  findProfileByHandle(handle: string): Profile | undefined {
    const normalized = handle.trim().replace(/^@+/, "").toLowerCase();
    if (!normalized) return undefined;
    return this.db.profiles.find((p) => p.handle.toLowerCase() === normalized);
  }

  findProfileByIdentifier(input: string): { profile?: Profile; ambiguousName?: boolean } {
    const raw = input.trim();
    if (!raw) return {};
    const handle = raw.replace(/^@+/, "").toLowerCase();
    const byHandle = this.db.profiles.find((p) => p.handle.toLowerCase() === handle);
    if (byHandle) return { profile: byHandle };
    const code = raw.replace(/^#/, "").replace(/[^a-z0-9]/gi, "").toUpperCase();
    if (code) {
      const byCode = this.db.profiles.find(
        (p) => (p.friendCode || "").replace(/[^a-z0-9]/gi, "").toUpperCase() === code,
      );
      if (byCode) return { profile: byCode };
    }
    const name = raw.replace(/^@+/, "").trim().toLowerCase();
    const byName = this.db.profiles.filter((p) => p.name.trim().toLowerCase() === name);
    if (byName.length === 1) return { profile: byName[0] };
    if (byName.length > 1) return { ambiguousName: true };
    return {};
  }

  humanProfiles(): Profile[] {
    return this.db.profiles.filter((p) => !p.isBot);
  }

  bots(): Profile[] {
    return this.db.profiles.filter((p) => p.isBot);
  }

  generateHandle(name: string): string {
    let base = name.toLowerCase().replace(/[^a-z0-9_]/g, "");
    if (base.length < 3) base = `${base}player`.slice(0, 16);
    base = base.slice(0, 16) || "player";
    let candidate = base;
    let counter = 2;
    while (this.findProfileByHandle(candidate)) {
      candidate = `${base.slice(0, 16 - String(counter).length)}${counter}`;
      counter += 1;
    }
    return candidate;
  }

  uniqueFriendCode(): string {
    const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const code = `MASHFORGE-${randomCode(4, alphabet)}`;
      if (!this.db.profiles.some((p) => p.friendCode === code)) return code;
    }
    return `MASHFORGE-${randomCode(8, alphabet)}`;
  }

  pickColor(seed: string): string {
    return AVATAR_COLORS[hashString(seed) % AVATAR_COLORS.length];
  }

  pickEmoji(seed: string): string {
    return AVATAR_EMOJIS[hashString(seed) % AVATAR_EMOJIS.length];
  }

  createProfile(input: CreateProfileInput): Profile {
    const id = crypto.randomUUID();
    const profile: Profile = {
      id,
      name: input.name,
      handle: input.handle,
      avatarColor: input.avatarColor,
      avatarEmoji: input.avatarEmoji,
      bio: input.bio,
      createdAt: nowIso(),
      status: "online",
      currentLobbyId: null,
      isBot: false,
      friendCode: this.uniqueFriendCode(),
    };
    this.db.profiles.push(profile);
    this.db.settingsByProfile[id] = { ...DEFAULT_SETTINGS };
    this.db.installsByProfile[id] = [];
    this.db.favoritesByProfile[id] = [];
    this.db.recentByProfile[id] = [];
    this.db.notificationsByProfile[id] = [];
    this.db.libraryByProfile[id] = { detected: [], manual: [], removed: [], scannedAt: null };
    this.db.aiProvidersByProfile[id] = [];
    this.db.aiSettingsByProfile[id] = { defaultProviderId: null, allowCommands: false, maxIterations: 12 };
    this.seedNewProfileSocial(profile);
    this.scheduleSave();
    return profile;
  }

  updateProfile(id: string, patch: Partial<Pick<Profile, "name" | "handle" | "avatarColor" | "avatarEmoji" | "bio">>): Profile | undefined {
    const profile = this.findProfile(id);
    if (!profile) return undefined;
    if (patch.name !== undefined) profile.name = patch.name;
    if (patch.handle !== undefined) profile.handle = patch.handle;
    if (patch.avatarColor !== undefined) profile.avatarColor = patch.avatarColor;
    if (patch.avatarEmoji !== undefined) profile.avatarEmoji = patch.avatarEmoji;
    if (patch.bio !== undefined) profile.bio = patch.bio;
    this.scheduleSave();
    return profile;
  }

  // ---- authentication ----

  getAuth(profileId: string): ProfileAuth | undefined {
    return this.db.authByProfile[profileId];
  }

  setAuth(profileId: string, auth: ProfileAuth): ProfileAuth {
    this.db.authByProfile[profileId] = auth;
    this.scheduleSave();
    return auth;
  }

  addAuthSession(session: AuthSessionRecord): AuthSessionRecord {
    this.db.authSessions.push(session);
    this.scheduleSave();
    return session;
  }

  findAuthSession(id: string): AuthSessionRecord | undefined {
    return this.db.authSessions.find((session) => session.id === id);
  }

  findAuthSessionByTokenHash(tokenHash: string): AuthSessionRecord | undefined {
    return this.db.authSessions.find((session) => session.tokenHash === tokenHash);
  }

  listAuthSessions(profileId: string): AuthSessionRecord[] {
    return this.db.authSessions.filter((session) => session.profileId === profileId);
  }

  revokeAuthSession(id: string, profileId?: string): boolean {
    const session = this.db.authSessions.find((item) => item.id === id && (!profileId || item.profileId === profileId));
    if (!session || session.revokedAt) return false;
    session.revokedAt = nowIso();
    this.scheduleSave();
    return true;
  }

  revokeAuthSessions(profileId: string, exceptSessionId?: string): number {
    let revoked = 0;
    const now = nowIso();
    for (const session of this.db.authSessions) {
      if (session.profileId !== profileId || session.revokedAt) continue;
      if (exceptSessionId && session.id === exceptSessionId) continue;
      session.revokedAt = now;
      revoked += 1;
    }
    if (revoked > 0) this.scheduleSave();
    return revoked;
  }

  pruneAuthSessions(now = Date.now()): number {
    const before = this.db.authSessions.length;
    this.db.authSessions = this.db.authSessions.filter((session) => {
      if (session.revokedAt) return false;
      return Date.parse(session.expiresAt) > now;
    });
    const removed = before - this.db.authSessions.length;
    if (removed > 0) this.scheduleSave();
    return removed;
  }

  // ---- settings ----

  getSettings(profileId: string): Settings {
    const existing = this.db.settingsByProfile[profileId];
    if (!existing) {
      this.db.settingsByProfile[profileId] = { ...DEFAULT_SETTINGS };
      this.scheduleSave();
    }
    return { ...DEFAULT_SETTINGS, ...(this.db.settingsByProfile[profileId] ?? {}) };
  }

  updateSettings(profileId: string, patch: Partial<Settings>): Settings {
    const merged = { ...this.getSettings(profileId), ...patch };
    this.db.settingsByProfile[profileId] = merged;
    this.scheduleSave();
    return merged;
  }

  // ---- catalog ----

  findMashup(slug: string): Mashup | undefined {
    return this.db.localMashups.find((m) => m.slug === slug) ?? this.db.seedCatalog.find((m) => m.slug === slug);
  }

  findLiveMashup(slug: string): Mashup | undefined {
    const mashup = this.findMashup(slug);
    if (!mashup) return undefined;
    return mashup.status === "live" ? mashup : undefined;
  }

  liveMashups(): Mashup[] {
    const local = this.db.localMashups.filter((m) => m.status === "live");
    return [...this.db.seedCatalog.filter((m) => m.status === "live"), ...local];
  }

  localMashup(slug: string): Mashup | undefined {
    return this.db.localMashups.find((m) => m.slug === slug);
  }

  uniqueSlug(base: string): string {
    const used = new Set<string>([
      ...this.db.seedCatalog.map((m) => m.slug),
      ...this.db.localMashups.map((m) => m.slug),
    ]);
    let slug = slugify(base);
    let counter = 2;
    while (used.has(slug)) {
      slug = `${slugify(base)}-${counter}`;
      counter += 1;
    }
    return slug;
  }

  addLocalMashup(mashup: Mashup): void {
    this.db.localMashups.push(mashup);
    this.scheduleSave();
  }

  removeLocalMashup(slug: string): boolean {
    const index = this.db.localMashups.findIndex((m) => m.slug === slug);
    if (index < 0) return false;
    this.db.localMashups.splice(index, 1);
    this.scheduleSave();
    return true;
  }

  // ---- installs / favorites / recent ----

  getInstalls(profileId: string): InstallRecord[] {
    if (!this.db.installsByProfile[profileId]) this.db.installsByProfile[profileId] = [];
    return this.db.installsByProfile[profileId];
  }

  getInstall(profileId: string, slug: string): InstallRecord | undefined {
    return this.getInstalls(profileId).find((record) => record.slug === slug);
  }

  upsertInstall(profileId: string, record: InstallRecord): void {
    const installs = this.getInstalls(profileId);
    const index = installs.findIndex((item) => item.slug === record.slug);
    if (index >= 0) installs[index] = record;
    else installs.push(record);
    this.scheduleSave();
  }

  removeInstall(profileId: string, slug: string): boolean {
    const installs = this.getInstalls(profileId);
    const index = installs.findIndex((item) => item.slug === slug);
    if (index < 0) return false;
    installs.splice(index, 1);
    this.scheduleSave();
    return true;
  }

  getFavorites(profileId: string): string[] {
    if (!this.db.favoritesByProfile[profileId]) this.db.favoritesByProfile[profileId] = [];
    return this.db.favoritesByProfile[profileId];
  }

  setFavorites(profileId: string, favorites: string[]): void {
    this.db.favoritesByProfile[profileId] = favorites;
    this.scheduleSave();
  }

  getRecent(profileId: string): RecentEntry[] {
    if (!this.db.recentByProfile[profileId]) this.db.recentByProfile[profileId] = [];
    return this.db.recentByProfile[profileId];
  }

  addRecent(profileId: string, slug: string): RecentEntry[] {
    const entry: RecentEntry = { slug, playedAt: nowIso() };
    const next = [entry, ...this.getRecent(profileId).filter((item) => item.slug !== slug)].slice(0, 20);
    this.db.recentByProfile[profileId] = next;
    this.scheduleSave();
    return next;
  }

  // ---- friends / requests ----

  getFriendIds(profileId: string): string[] {
    if (!this.db.friendsByProfile[profileId]) this.db.friendsByProfile[profileId] = [];
    return this.db.friendsByProfile[profileId];
  }

  areFriends(a: string, b: string): boolean {
    return this.getFriendIds(a).includes(b);
  }

  addFriend(a: string, b: string): void {
    if (a === b) return;
    const listA = this.getFriendIds(a);
    if (!listA.includes(b)) listA.push(b);
    const listB = this.getFriendIds(b);
    if (!listB.includes(a)) listB.push(a);
    this.scheduleSave();
  }

  removeFriend(a: string, b: string): void {
    this.db.friendsByProfile[a] = this.getFriendIds(a).filter((id) => id !== b);
    this.db.friendsByProfile[b] = this.getFriendIds(b).filter((id) => id !== a);
    this.scheduleSave();
  }

  findRequest(id: string): StoredRequest | undefined {
    return this.db.requests.find((r) => r.id === id);
  }

  pendingRequestBetween(a: string, b: string): StoredRequest | undefined {
    return this.db.requests.find(
      (r) =>
        r.status === "pending" &&
        ((r.fromId === a && r.toId === b) || (r.fromId === b && r.toId === a)),
    );
  }

  createRequest(fromId: string, toId: string): StoredRequest {
    const request: StoredRequest = {
      id: crypto.randomUUID(),
      fromId,
      toId,
      createdAt: nowIso(),
      status: "pending",
    };
    this.db.requests.push(request);
    this.scheduleSave();
    return request;
  }

  hydrateRequest(request: StoredRequest): FriendRequest {
    const from = this.findProfile(request.fromId) ?? {
      id: request.fromId,
      name: "Unknown player",
      handle: "unknown",
      avatarColor: "#008cfd",
      avatarEmoji: "🎮",
      createdAt: request.createdAt,
    };
    return {
      id: request.id,
      from,
      toId: request.toId,
      createdAt: request.createdAt,
      status: request.status,
    };
  }

  incomingRequests(profileId: string): FriendRequest[] {
    return this.db.requests
      .filter((r) => r.toId === profileId && r.status === "pending")
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((r) => this.hydrateRequest(r));
  }

  // ---- DMs ----

  getDms(a: string, b: string): DMMessage[] {
    return this.db.dms
      .filter((m) => (m.fromId === a && m.toId === b) || (m.fromId === b && m.toId === a))
      .sort((x, y) => x.createdAt.localeCompare(y.createdAt))
      .slice(-500);
  }

  addDm(message: DMMessage): void {
    this.db.dms.push(message);
    this.scheduleSave();
  }

  markDmsRead(profileId: string, otherId: string): void {
    let changed = false;
    for (const message of this.db.dms) {
      if (message.fromId === otherId && message.toId === profileId && !message.read) {
        message.read = true;
        changed = true;
      }
    }
    if (changed) this.scheduleSave();
  }

  // ---- notifications ----

  getNotifications(profileId: string): Notification[] {
    if (!this.db.notificationsByProfile[profileId]) this.db.notificationsByProfile[profileId] = [];
    return this.db.notificationsByProfile[profileId];
  }

  addNotification(profileId: string, input: NotificationInput): Notification {
    const notification: Notification = {
      id: crypto.randomUUID(),
      type: input.type,
      title: input.title,
      body: input.body,
      createdAt: nowIso(),
      read: false,
      link: input.link,
    };
    const list = this.getNotifications(profileId);
    list.unshift(notification);
    if (list.length > 60) list.length = 60;
    this.scheduleSave();
    return notification;
  }

  markNotificationsRead(profileId: string, ids?: string[]): void {
    const list = this.getNotifications(profileId);
    if (ids && ids.length > 0) {
      const wanted = new Set(ids);
      for (const notification of list) {
        if (wanted.has(notification.id)) notification.read = true;
      }
    } else {
      for (const notification of list) notification.read = true;
    }
    this.scheduleSave();
  }

  // ---- library ----

  getLibrary(profileId: string): LibraryState {
    if (!this.db.libraryByProfile[profileId]) {
      this.db.libraryByProfile[profileId] = { detected: [], manual: [], removed: [], scannedAt: null, steamExtraLibraries: [], epicExtraManifests: [] };
    }
    const lib = this.db.libraryByProfile[profileId];
    if (!Array.isArray(lib.steamExtraLibraries)) lib.steamExtraLibraries = [];
    if (!Array.isArray(lib.epicExtraManifests)) lib.epicExtraManifests = [];
    return lib;
  }

  // ---- lobbies snapshot ----

  setLobbySnapshot(lobbies: Lobby[]): void {
    this.db.lobbies = lobbies;
    this.scheduleSave();
  }

  // ---- mod projects / installs ----

  getModProjects(profileId: string): ModProject[] {
    return this.db.modProjects.filter((project) => project.profileId === profileId);
  }

  findModProject(profileId: string, id: string): ModProject | undefined {
    return this.db.modProjects.find((project) => project.profileId === profileId && project.id === id);
  }

  addModProject(project: ModProject): void {
    this.db.modProjects.push(project);
    this.scheduleSave();
  }

  removeModProject(profileId: string, id: string): boolean {
    const index = this.db.modProjects.findIndex((project) => project.profileId === profileId && project.id === id);
    if (index < 0) return false;
    this.db.modProjects.splice(index, 1);
    this.scheduleSave();
    return true;
  }

  getModInstalls(profileId: string): ModInstallRecord[] {
    return this.db.modInstalls.filter((install) => install.profileId === profileId);
  }

  findModInstall(profileId: string, projectId: string): ModInstallRecord | undefined {
    return this.db.modInstalls
      .filter((install) => install.profileId === profileId && install.projectId === projectId && install.status !== "restored")
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  }

  findModInstallById(id: string): ModInstallRecord | undefined {
    return this.db.modInstalls.find((install) => install.id === id);
  }

  upsertModInstall(record: ModInstallRecord): void {
    const index = this.db.modInstalls.findIndex((install) => install.id === record.id);
    if (index >= 0) this.db.modInstalls[index] = record;
    else this.db.modInstalls.push(record);
    this.scheduleSave();
  }

  // ---- external agents ----

  getExternalAgents(profileId: string): ExternalAgentConfig[] {
    if (!this.db.externalAgentsByProfile[profileId]) this.db.externalAgentsByProfile[profileId] = [];
    return this.db.externalAgentsByProfile[profileId];
  }

  setExternalAgents(profileId: string, agents: ExternalAgentConfig[]): void {
    this.db.externalAgentsByProfile[profileId] = agents;
    this.scheduleSave();
  }

  getAgentAssignments(profileId: string): Record<string, string> {
    if (!this.db.agentAssignmentsByProfile[profileId]) this.db.agentAssignmentsByProfile[profileId] = {};
    return this.db.agentAssignmentsByProfile[profileId];
  }

  setAgentAssignment(profileId: string, projectId: string, agentId: string): void {
    const assignments = this.getAgentAssignments(profileId);
    assignments[projectId] = agentId;
    this.scheduleSave();
  }

  // ---- AI providers / agent runs ----

  getAIProviders(profileId: string): AIProviderConfig[] {
    if (!this.db.aiProvidersByProfile[profileId]) this.db.aiProvidersByProfile[profileId] = [];
    return this.db.aiProvidersByProfile[profileId];
  }

  setAIProviders(profileId: string, providers: AIProviderConfig[]): void {
    this.db.aiProvidersByProfile[profileId] = providers;
    this.scheduleSave();
  }

  getAISettings(profileId: string): AISettings {
    if (!this.db.aiSettingsByProfile[profileId]) {
      this.db.aiSettingsByProfile[profileId] = { defaultProviderId: null, allowCommands: false, maxIterations: 12, defaultAgentId: "builtin" };
    }
    const settings = this.db.aiSettingsByProfile[profileId];
    if (settings.defaultAgentId === undefined) settings.defaultAgentId = "builtin";
    return settings;
  }

  updateAISettings(profileId: string, patch: Partial<AISettings>): AISettings {
    const next = { ...this.getAISettings(profileId), ...patch };
    this.db.aiSettingsByProfile[profileId] = next;
    this.scheduleSave();
    return next;
  }

  getAgentRuns(profileId: string, projectId?: string): AgentRun[] {
    return this.db.agentRuns
      .filter((run) => run.profileId === profileId && (!projectId || run.projectId === projectId))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  findAgentRun(profileId: string, id: string): AgentRun | undefined {
    return this.db.agentRuns.find((run) => run.profileId === profileId && run.id === id);
  }

  addAgentRun(run: AgentRun): void {
    this.db.agentRuns.push(run);
    this.scheduleSave();
  }

  // ---- v1.2: favorites, load order, catalog, orchestration, collaboration ----

  getFavoriteGames(profileId: string): string[] {
    if (!this.db.favoriteGamesByProfile[profileId]) this.db.favoriteGamesByProfile[profileId] = [];
    return this.db.favoriteGamesByProfile[profileId];
  }

  setFavoriteGame(profileId: string, gameSlug: string, favorite: boolean): string[] {
    const current = this.getFavoriteGames(profileId);
    const next = favorite ? (current.includes(gameSlug) ? current : [...current, gameSlug]) : current.filter((slug) => slug !== gameSlug);
    this.db.favoriteGamesByProfile[profileId] = next;
    this.scheduleSave();
    return next;
  }

  getModLoadOrder(profileId: string, gameSlug: string): string[] {
    const byGame = this.db.modLoadOrderByProfile[profileId] ?? {};
    return byGame[gameSlug] ?? [];
  }

  setModLoadOrder(profileId: string, gameSlug: string, order: string[]): string[] {
    if (!this.db.modLoadOrderByProfile[profileId]) this.db.modLoadOrderByProfile[profileId] = {};
    this.db.modLoadOrderByProfile[profileId][gameSlug] = [...order];
    this.scheduleSave();
    return this.db.modLoadOrderByProfile[profileId][gameSlug];
  }

  getModListings(): ModListing[] {
    return this.db.modListings;
  }

  findModListing(idOrSlug: string): ModListing | undefined {
    return this.db.modListings.find((listing) => listing.id === idOrSlug || listing.slug === idOrSlug);
  }

  upsertModListing(listing: ModListing): void {
    const index = this.db.modListings.findIndex((item) => item.id === listing.id);
    if (index >= 0) this.db.modListings[index] = listing;
    else this.db.modListings.push(listing);
    this.scheduleSave();
  }

  removeModListing(id: string): void {
    this.db.modListings = this.db.modListings.filter((listing) => listing.id !== id);
    this.scheduleSave();
  }

  getModFavorites(profileId: string): string[] {
    if (!this.db.modFavoritesByProfile[profileId]) this.db.modFavoritesByProfile[profileId] = [];
    return this.db.modFavoritesByProfile[profileId];
  }

  setModFavorite(profileId: string, listingId: string, favorite: boolean): string[] {
    const current = this.getModFavorites(profileId);
    const next = favorite ? (current.includes(listingId) ? current : [...current, listingId]) : current.filter((id) => id !== listingId);
    this.db.modFavoritesByProfile[profileId] = next;
    this.scheduleSave();
    return next;
  }

  getModDownloads(profileId?: string): ModDownloadRecord[] {
    return this.db.modDownloads.filter((record) => !profileId || record.profileId === profileId);
  }

  addModDownload(record: ModDownloadRecord): void {
    this.db.modDownloads.push(record);
    this.scheduleSave();
  }

  getOrchestrations(profileId?: string, projectId?: string): Orchestration[] {
    return this.db.orchestrations.filter((item) => (!profileId || item.profileId === profileId) && (!projectId || item.projectId === projectId));
  }

  findOrchestration(id: string): Orchestration | undefined {
    return this.db.orchestrations.find((item) => item.id === id);
  }

  addOrchestration(orchestration: Orchestration): void {
    this.db.orchestrations.push(orchestration);
    this.scheduleSave();
  }

  removeOrchestration(id: string): void {
    this.db.orchestrations = this.db.orchestrations.filter((item) => item.id !== id);
    this.scheduleSave();
  }

  getCollabSessions(): CollabSession[] {
    return this.db.collabSessions;
  }

  findCollabSession(id: string): CollabSession | undefined {
    return this.db.collabSessions.find((session) => session.id === id);
  }

  findCollabSessionByProject(projectId: string): CollabSession | undefined {
    return this.db.collabSessions.find((session) => session.projectId === projectId);
  }

  addCollabSession(session: CollabSession): void {
    this.db.collabSessions.push(session);
    this.scheduleSave();
  }

  removeCollabSession(id: string): void {
    this.db.collabSessions = this.db.collabSessions.filter((session) => session.id !== id);
    this.db.collabProposals = this.db.collabProposals.filter((proposal) => proposal.sessionId !== id);
    this.scheduleSave();
  }

  getCollabProposals(sessionId?: string): CollabProposal[] {
    return this.db.collabProposals.filter((proposal) => !sessionId || proposal.sessionId === sessionId);
  }

  findCollabProposal(id: string): CollabProposal | undefined {
    return this.db.collabProposals.find((proposal) => proposal.id === id);
  }

  addCollabProposal(proposal: CollabProposal): void {
    this.db.collabProposals.push(proposal);
    this.scheduleSave();
  }

  removeCollabProposal(id: string): void {
    this.db.collabProposals = this.db.collabProposals.filter((proposal) => proposal.id !== id);
    this.scheduleSave();
  }

  // ---- v1.3: agent bridge & verification ----

  getAgentBridgeTasks(profileId?: string, projectId?: string): AgentBridgeTask[] {
    return this.db.agentBridgeTasks.filter(
      (task) => (!profileId || task.profileId === profileId) && (!projectId || task.projectId === projectId),
    );
  }

  findAgentBridgeTask(id: string): AgentBridgeTask | undefined {
    return this.db.agentBridgeTasks.find((task) => task.id === id);
  }

  addAgentBridgeTask(task: AgentBridgeTask): void {
    this.db.agentBridgeTasks.push(task);
    this.scheduleSave();
  }

  removeAgentBridgeTask(id: string): void {
    this.db.agentBridgeTasks = this.db.agentBridgeTasks.filter((task) => task.id !== id);
    this.db.agentBridgeImports = this.db.agentBridgeImports.filter((item) => item.taskId !== id);
    this.scheduleSave();
  }

  getAgentBridgeImports(profileId?: string, projectId?: string, taskId?: string): AgentBridgeImport[] {
    return this.db.agentBridgeImports.filter(
      (item) =>
        (!profileId || item.profileId === profileId) &&
        (!projectId || item.projectId === projectId) &&
        (!taskId || item.taskId === taskId),
    );
  }

  findAgentBridgeImport(id: string): AgentBridgeImport | undefined {
    return this.db.agentBridgeImports.find((item) => item.id === id);
  }

  addAgentBridgeImport(item: AgentBridgeImport): void {
    this.db.agentBridgeImports.push(item);
    this.scheduleSave();
  }

  getVerificationReports(profileId?: string, projectId?: string): VerificationReport[] {
    return this.db.verificationReports.filter(
      (report) => (!profileId || report.profileId === profileId) && (!projectId || report.projectId === projectId),
    );
  }

  findVerificationReport(id: string): VerificationReport | undefined {
    return this.db.verificationReports.find((report) => report.id === id);
  }

  addVerificationReport(report: VerificationReport): void {
    this.db.verificationReports.push(report);
    this.scheduleSave();
  }

  // ---- misc ----

  stats(): { mashups: number; players: number; lobbies: number } {
    return {
      mashups: this.liveMashups().length,
      players: this.humanProfiles().length + this.bots().length,
      lobbies: this.db.lobbies.length,
    };
  }
}
