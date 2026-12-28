export type ID = string;

export interface Game {
  slug: string;
  name: string;
  shortName: string;
  steamAppId?: string | null;
  cover: string;
  storeUrl?: string | null;
  installed?: boolean;
  installPath?: string | null;
  executablePath?: string | null;
  modsDir?: string | null;
  source?: "steam" | "epic" | "gog" | "riot" | "xbox" | "manual" | "demo" | "catalog";
  owned?: boolean;
  launcher?: string | null;
  launcherGameId?: string | null;
  installSizeBytes?: number | null;
  lastUpdatedAt?: string | null;
  installStatus?: "installed" | "missing" | "not-installed";
  libraryPath?: string | null;
}

export interface Creator {
  id: string;
  name: string;
  handle: string;
  avatarColor: string;
  avatarEmoji: string;
}

export interface MultiplayerInfo {
  maxPlayers: number;
  connects: boolean;
  publicRooms: boolean;
}

export interface RecipeStep {
  id: string;
  label: string;
  detail: string;
  durationMs: number;
}

export interface RecipeFile {
  path: string;
  sizeBytes: number;
}

export interface Recipe {
  steps: RecipeStep[];
  files: RecipeFile[];
  sizeBytes: number;
  firstLaunch?: string | null;
  needs: { slug: string; version?: string | null }[];
  mode?: string;
}

export interface Mashup {
  id: string;
  slug: string;
  title: string;
  tagline: string;
  description: string;
  creator: Creator;
  games: Game[];
  cover: string;
  previewVideo: string | null;
  gallery: string[];
  version: string;
  stars: number;
  installs: number;
  publishedAt: string;
  updatedAt: string;
  multiplayer: MultiplayerInfo | null;
  genres: string[];
  featured: boolean;
  launchPick: boolean;
  recipe: Recipe;
  source?: "catalog" | "local";
  status?: "live" | "draft" | "review";
  remixOf?: string | null;
  userCreated?: boolean;
  modProjectId?: string | null;
}

export interface Profile {
  id: string;
  name: string;
  handle: string;
  avatarColor: string;
  avatarEmoji: string;
  bio?: string;
  createdAt: string;
  status?: "online" | "offline" | "in-lobby" | "playing";
  currentLobbyId?: string | null;
  isBot?: boolean;
  friendCode?: string;
}

export interface PlayerSearchResult extends Profile {
  relation: "friend" | "pending" | "none";
}

export interface AuthSessionInfo {
  id: string;
  profileId: string;
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string;
  deviceName?: string | null;
  current?: boolean;
}

export interface AuthSessionResponse {
  profile: Profile;
  sessionToken: string;
  expiresAt: string;
  session: AuthSessionInfo;
  hasPassword: boolean;
}

export interface AuthStatusResponse {
  authenticated: boolean;
  profile?: Profile;
  session?: AuthSessionInfo;
  hasPassword?: boolean;
}

export interface AuthLoginInput {
  handle: string;
  password: string;
  deviceName?: string;
}

export interface AuthPasswordInput {
  currentPassword?: string;
  newPassword: string;
}

export interface Friend {
  profile: Profile;
  online: boolean;
  status: string;
  inLobby?: string | null;
  lastSeen?: string;
}

export interface FriendRequest {
  id: string;
  from: Profile;
  toId: string;
  createdAt: string;
  status: "pending" | "accepted" | "declined";
}

export interface DMMessage {
  id: string;
  fromId: string;
  toId: string;
  text: string;
  createdAt: string;
  read?: boolean;
}

export interface LobbyPlayer {
  id: string;
  name: string;
  handle: string;
  avatarColor: string;
  avatarEmoji: string;
  ready: boolean;
  isHost: boolean;
  joinedAt: string;
  ping: number;
  muted: boolean;
  deafened: boolean;
  speaking: boolean;
  inVoice: boolean;
  connected?: boolean;
  score?: number;
}

export interface LobbyChatMessage {
  id: string;
  fromId: string;
  name: string;
  avatarColor: string;
  avatarEmoji: string;
  text: string;
  createdAt: string;
  system?: boolean;
}

export interface Lobby {
  id: string;
  code: string;
  mashupSlug: string;
  name: string;
  hostId: string;
  visibility: "private" | "public";
  maxPlayers: number;
  region: string;
  locked: boolean;
  status: "waiting" | "playing";
  voiceEnabled: boolean;
  players: LobbyPlayer[];
  chat: LobbyChatMessage[];
  createdAt: string;
  updatedAt: string;
  arenaId?: string | null;
}

export interface LobbySummary {
  id: string;
  code: string;
  mashupSlug: string;
  mashupTitle: string;
  mashupCover: string;
  name: string;
  hostName: string;
  visibility: "private" | "public";
  maxPlayers: number;
  playerCount: number;
  region: string;
  locked: boolean;
  status: "waiting" | "playing";
  createdAt: string;
  voiceEnabled: boolean;
}

export interface InstallRecord {
  slug: string;
  version: string;
  status: "installing" | "installed" | "update_available" | "failed";
  installedAt: string;
  updatedAt: string;
  sizeBytes: number;
  path: string;
  manifest: string[];
  progress?: number;
  step?: string;
}

export interface InstallProgress {
  slug: string;
  status: "installing" | "installed" | "failed";
  progress: number;
  step: string;
  detail?: string;
  error?: string;
}

export interface Settings {
  voiceInput?: string;
  voiceOutput?: string;
  overlay: boolean;
  reduceMotion: boolean;
  sidebarCollapsed: boolean;
  region: string;
  defaultMaxPlayers: number;
  demoLibrary: boolean;
  autoScan: boolean;
  installPath?: string;
  sounds: boolean;
  aiProviderId?: string | null;
  aiAllowCommands?: boolean;
}

export interface Notification {
  id: string;
  type: "friend" | "lobby" | "install" | "system";
  title: string;
  body: string;
  createdAt: string;
  read: boolean;
  link?: string;
}

export interface ArenaPlayer {
  id: string;
  name: string;
  handle: string;
  avatarColor: string;
  avatarEmoji: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  score: number;
  isBot: boolean;
  ping: number;
  dashUntil: number;
  facing: number;
  connected: boolean;
}

export interface ArenaOrb {
  id: string;
  x: number;
  y: number;
  kind: "blue" | "gold";
  value: number;
}

export interface ArenaLeaderboardEntry {
  id: string;
  name: string;
  score: number;
  avatarColor: string;
  avatarEmoji: string;
  isBot?: boolean;
}

export interface ArenaState {
  id: string;
  lobbyId: string | null;
  mashupSlug: string;
  status: "countdown" | "playing" | "ended";
  startsAt: number;
  endsAt: number;
  tick: number;
  players: ArenaPlayer[];
  orbs: ArenaOrb[];
  leaderboard: ArenaLeaderboardEntry[];
  winnerId?: string | null;
  durationMs: number;
}

export interface ArenaInput {
  up: boolean;
  down: boolean;
  left: boolean;
  right: boolean;
  dash?: boolean;
}

export interface HomeData {
  featured: Mashup[];
  picks: Mashup[];
  new: Mashup[];
  multiplayer: Mashup[];
  games: { game: Game; count: number }[];
  stats: { mashups: number; players: number; lobbies: number; online: number };
}

export interface IceServerConfig {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export interface NetworkInfo {
  host: string;
  port: number;
  lanEnabled: boolean;
  lanIps: string[];
  publicUrl: string | null;
  iceServers: IceServerConfig[];
}

export interface CreateInstructions {
  text: string;
  games: Game[];
  mode: "mod" | "mash";
  sourceMashup?: Mashup | null;
}

export interface DraftInput {
  title: string;
  tagline: string;
  brief: string;
  gameSlugs: string[];
  remixOf?: string | null;
  cover?: string | null;
}

// ---- real mod platform ----

export interface ModDependency {
  id: string;
  name?: string;
  version?: string | null;
  optional?: boolean;
  projectId?: string | null;
  loader?: string | null;
}

export interface ModManifestFile {
  source: string;
  target: string;
  kind?: "file" | "directory";
  optional?: boolean;
}

export interface ModManifest {
  schemaVersion: 1;
  id: string;
  name: string;
  version: string;
  gameSlug: string;
  adapterId: string;
  description: string;
  author: { id: string; name: string; handle: string };
  dependencies: ModDependency[];
  files: ModManifestFile[];
  installRoot?: string | null;
  launch?: { executable?: string | null; args?: string[]; steamAppId?: string | null; method?: string | null };
  capabilities?: string[];
  loader?: string | null;
  gameVersion?: string | null;
  loadOrder?: number | null;
  modType?: string | null;
  templateId?: string | null;
  license?: string | null;
  sourceUrl?: string | null;
  tags?: string[];
  changelog?: string;
  compatibility?: string[];
  createdAt: string;
  updatedAt: string;
}

export interface ModProjectFile {
  path: string;
  sizeBytes: number;
  kind: "file" | "directory";
  updatedAt: string;
}

export interface ModProjectRevision {
  id: string;
  createdAt: string;
  label: string;
  files: string[];
  runId?: string | null;
}

export interface ModProject {
  id: string;
  profileId: string;
  slug: string;
  name: string;
  description: string;
  gameSlug: string;
  adapterId: string;
  version: string;
  authorId: string;
  authorName: string;
  createdAt: string;
  updatedAt: string;
  status: "draft" | "ready" | "built" | "installed" | "published" | "error";
  dir: string;
  files: ModProjectFile[];
  manifest: ModManifest;
  revisions: ModProjectRevision[];
  lastBuild?: { ok: boolean; at: string; log: string; artifacts: string[] } | null;
  lastValidation?: { ok: boolean; at: string; errors: string[]; warnings: string[] } | null;
  publishedMashupSlug?: string | null;
  source: "scaffold" | "import" | "ai" | "manual";
  sourceHash?: string | null;
  importedFrom?: string | null;
  catalogListingId?: string | null;
  catalogVersion?: string | null;
  templateId?: string | null;
  modType?: string | null;
  creationLevel?: string | null;
  changelog?: string;
  tags?: string[];
  gameVersion?: string | null;
  loader?: string | null;
  compatibility?: string[];
  license?: string | null;
  sourceUrl?: string | null;
  buildConfig?: { reproducible?: boolean; [key: string]: unknown };
  releaseArtifacts?: ModProjectReleaseArtifact[];
  history?: ModProjectEvent[];
  lastVerification?: VerificationReport | null;
  verificationSummary?: string | null;
}

export interface ModProjectEvent {
  id: string;
  at: string;
  type:
    | "created"
    | "updated"
    | "template"
    | "build"
    | "validation"
    | "install"
    | "uninstall"
    | "enable"
    | "disable"
    | "launch"
    | "publish"
    | "import"
    | "export"
    | "rollback"
    | "verification"
    | "agent"
    | "agent-bridge"
    | "catalog";
  message: string;
  detail?: string | null;
  actor?: string | null;
}

export interface ModProjectReleaseArtifact {
  name: string;
  path: string;
  sizeBytes: number;
  sha256: string;
  createdAt: string;
  kind: "archive" | "plugin" | "binary" | "source" | "other";
  reproducible?: boolean;
}

export interface ModInstalledFile {
  target: string;
  source: string;
  backupPath?: string | null;
  existed: boolean;
  enabled: boolean;
  sha256?: string | null;
}

export interface LaunchResult {
  ok: boolean;
  method: "direct" | "steam" | "launcher" | "smapi" | "none";
  command?: string;
  args?: string[];
  pid?: number | null;
  message: string;
  launchedAt?: string;
}

export interface ModInstallRecord {
  id: string;
  projectId: string;
  profileId: string;
  gameSlug: string;
  adapterId: string;
  status: "installed" | "disabled" | "failed" | "restored";
  installedAt: string;
  updatedAt: string;
  targetDir: string;
  backupDir: string;
  installRoot: string;
  files: ModInstalledFile[];
  launch?: LaunchResult | null;
  error?: string | null;
  loadOrder?: number | null;
  metadata?: Record<string, unknown>;
}

export type AdapterSupportLevel = "full" | "partial" | "import-export" | "detection-only" | "unsupported";

export interface AdapterCapabilities {
  create: boolean;
  build: boolean;
  install: boolean;
  launch: boolean;
  import: boolean;
  enableDisable: boolean;
  loadOrder?: boolean;
  dependencies?: boolean;
  conflictDetection?: boolean;
}

export interface ModTemplate {
  id: string;
  adapterId: string;
  name: string;
  description: string;
  modType: string;
  creationLevel: "native" | "scaffold" | "source-project" | "import-only";
  files: string[];
  buildRequirements: string[];
  installMethod: string;
  validation: string[];
  limitations: string[];
  requiresTools: string[];
  default?: boolean;
}

export interface AdapterInfo {
  id: string;
  name: string;
  description: string;
  gameSlugs: string[];
  capabilities: AdapterCapabilities;
  requirements: string[];
  supported: boolean;
  supportLevel: AdapterSupportLevel;
  supportNotes: string[];
  templates?: ModTemplate[];
  creationLevel?: string;
  creationNotes?: string[];
}

export interface AdapterCompatibility {
  adapterId: string;
  gameSlug: string;
  supported: boolean;
  gameDetected: boolean;
  gamePath: string | null;
  canCreate: boolean;
  canBuild: boolean;
  canInstall: boolean;
  canLaunch: boolean;
  issues: string[];
  warnings: string[];
  notes: string[];
  supportLevel?: AdapterSupportLevel;
  supportNotes?: string[];
}

export interface ModValidationResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
  compatibility: AdapterCompatibility;
  conflicts: { path: string; withProjectId: string; withProjectName: string }[];
}

export interface ModBuildResult {
  ok: boolean;
  log: string;
  artifacts: string[];
}

export interface ModInstallResult {
  install: ModInstallRecord;
  project: ModProject;
}

export interface LaunchResponse {
  mode: "game" | "arena" | "blocked";
  arenaId?: string;
  lobbyId?: string | null;
  projectId?: string;
  install?: ModInstallRecord;
  launch?: LaunchResult;
  preview?: boolean;
  reason?: string;
  compatibility?: AdapterCompatibility;
}

export type AIProviderKind = "openai" | "openai-compatible" | "anthropic" | "ollama" | "lmstudio";

export type ProviderErrorKind =
  | "auth"
  | "quota"
  | "rate-limit"
  | "unavailable"
  | "model"
  | "context"
  | "timeout"
  | "network"
  | "invalid-response"
  | "unknown";

export type ProviderWorkspaceAccess = "project" | "read-only" | "none";

export interface AIModelInfo {
  id: string;
  name?: string;
  sizeBytes?: number | null;
  contextLength?: number | null;
  modifiedAt?: string | null;
}

export interface AIModelDiscoveryResult {
  ok: boolean;
  models: AIModelInfo[];
  error?: string | null;
  errorKind?: ProviderErrorKind | null;
  suggestion?: string | null;
  endpoint?: string | null;
}

export interface AIProviderTestResult {
  ok: boolean;
  text: string;
  latencyMs: number;
  errorKind?: ProviderErrorKind | null;
  errorCode?: string | null;
  suggestion?: string | null;
  fallbackProviderId?: string | null;
  fallbackProviderName?: string | null;
  copyToAgentAvailable?: boolean;
}

export interface AIProviderConfig {
  id: string;
  name: string;
  kind: AIProviderKind;
  baseUrl: string;
  model: string;
  apiKey?: string;
  hasApiKey?: boolean;
  apiKeyPreview?: string | null;
  headers?: Record<string, string>;
  temperature?: number;
  maxTokens?: number;
  contextLimit?: number;
  timeoutMs?: number;
  maxRetries?: number;
  workspaceAccess?: ProviderWorkspaceAccess;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AISettings {
  defaultProviderId: string | null;
  allowCommands: boolean;
  maxIterations: number;
  defaultAgentId?: string | null;
  fallbackProviderId?: string | null;
  allowFallback?: boolean;
  defaultRole?: AgentRole;
}

export interface AgentStep {
  id: string;
  index: number;
  type: "inspect" | "plan" | "read" | "write" | "delete" | "shell" | "validate" | "build" | "message" | "error" | "done";
  title: string;
  detail?: string;
  path?: string;
  command?: string;
  exitCode?: number | null;
  output?: string;
  createdAt: string;
}

export interface AgentRun {
  id: string;
  projectId: string;
  profileId: string;
  providerId: string;
  providerName: string;
  model: string;
  prompt: string;
  status: "queued" | "running" | "completed" | "failed" | "cancelled";
  createdAt: string;
  updatedAt: string;
  finishedAt?: string | null;
  steps: AgentStep[];
  filesChanged: string[];
  summary?: string | null;
  error?: string | null;
  revisionId?: string | null;
  agentId?: string;
  agentKind?: AgentKind;
  external?: boolean;
  instructionFile?: string | null;
  exitCode?: number | null;
  stdout?: string;
  stderr?: string;
  reviewStatus?: "pending" | "accepted" | "rejected";
  acceptedAt?: string | null;
  rejectedAt?: string | null;
  contractVersion?: number;
  orchestrationId?: string | null;
  taskId?: string | null;
  isolated?: boolean;
  role?: AgentRole;
  errorKind?: ProviderErrorKind | null;
  errorCode?: string | null;
  suggestion?: string | null;
  fallbackUsed?: boolean;
  fallbackProviderId?: string | null;
  fallbackProviderName?: string | null;
}

// ---- v1.1: unified library, uploads, bring-your-own-agent ----

export interface LauncherLibraryInfo {
  path: string;
  exists: boolean;
  source: "auto" | "manual" | "config";
  appCount: number;
}

export interface LauncherInfo {
  id: "steam" | "epic";
  name: string;
  installed: boolean;
  root: string | null;
  libraries: LauncherLibraryInfo[];
  gameCount: number;
  missingCount: number;
  errors: string[];
  notes: string[];
}

export interface LibraryGame extends Game {
  adapterId: string;
  adapterName: string;
  moddingStatus: "create" | "import" | "unsupported";
  supportedFormats: string[];
  compatibility: AdapterCompatibility;
  projectCount: number;
  installedModCount: number;
  projects: { id: string; name: string; status: ModProject["status"] }[];
  favorite?: boolean;
  lastProjectUpdatedAt?: string | null;
  supportLevel?: AdapterSupportLevel;
  supportNotes?: string[];
  modStatus?: ModStatus;
}

export interface LibraryGamesResponse {
  games: LibraryGame[];
  launchers: LauncherInfo[];
  counts: {
    installed: number;
    steam: number;
    epic: number;
    manual: number;
    demo: number;
    supported: number;
    importable: number;
    partial?: number;
    unsupported?: number;
    favorites?: number;
    missing?: number;
  };
}

export interface GameWorkspaceResponse {
  game: LibraryGame;
  adapter: AdapterInfo;
  compatibility: AdapterCompatibility;
  projects: ModProject[];
  installs: ModInstallRecord[];
  modStatus: ModManagerState;
  loadOrder: ModLoadOrderState;
}

export interface UploadEntryPreview {
  path: string;
  sizeBytes: number;
  kind: "file" | "directory";
  executable: boolean;
}

export interface UploadDuplicate {
  projectId: string;
  name: string;
  slug: string;
  reason: "hash" | "name";
}

export interface UploadInspection {
  id: string;
  fileName: string;
  sizeBytes: number;
  sha256: string;
  kind: "archive" | "mod-file" | "texture" | "config" | "localization" | "project-archive" | "folder" | "unsupported";
  supported: boolean;
  executable: boolean;
  archive: {
    format: "zip" | "folder" | "single";
    entryCount: number;
    totalBytes: number;
    root: string;
    entries: UploadEntryPreview[];
    hasManifest: boolean;
    hasMinecraftPack: boolean;
    hasSmapiManifest: boolean;
  } | null;
  detectedAdapterId: string | null;
  suggestedGameSlug: string | null;
  suggestedName: string;
  suggestedInstallRoot: string | null;
  duplicates: UploadDuplicate[];
  warnings: string[];
  errors: string[];
  canImport: boolean;
  safeFallback: string | null;
  createdAt: string;
}

export interface UploadCommitInput {
  gameSlug: string;
  adapterId?: string;
  name?: string;
  installRoot?: string;
  projectId?: string;
  mode?: "new-project" | "add-to-project";
}

export interface UploadCommitResult {
  project: ModProject;
  addedFiles?: string[];
  mode: "new-project" | "add-to-project";
}

export type AgentKind =
  | "builtin"
  | "capy"
  | "deepai-code"
  | "freecode"
  | "freebuff"
  | "opencode"
  | "claude-code"
  | "codex"
  | "aider"
  | "continue"
  | "cline"
  | "roo-code"
  | "custom";

export type AgentIntegration = "cli" | "api" | "copy-to-agent" | "cli-interactive" | "desktop";

export type AgentProviderStatus =
  | "NOT IMPLEMENTED"
  | "BLOCKED"
  | "CONNECTED"
  | "PARTIALLY SUPPORTED"
  | "FUNCTIONAL"
  | "ACCEPTED"
  | "REGRESSION";

export type AgentInstructionStyle =
  | "agents-md"
  | "claude-md"
  | "conventions-md"
  | "clinerules"
  | "roo-rules"
  | "continue-rules"
  | "system-prompt"
  | "stdin";

export interface AgentCapabilities {
  fileRead: boolean;
  fileEdit: boolean;
  shell: boolean;
  build: boolean;
  toolCalling: boolean;
  streaming: boolean;
  cancellation: boolean;
  permissions: boolean;
  snapshotRollback: boolean;
}

export interface AgentPermissions {
  fileAccess: boolean;
  shell: boolean;
}

export interface ExternalAgentConfig {
  id: string;
  profileId: string;
  kind: Exclude<AgentKind, "builtin">;
  name: string;
  executable: string;
  argsTemplate: string[];
  instructionStyle: AgentInstructionStyle;
  instructionFile?: string | null;
  workingDir?: string | null;
  model?: string | null;
  provider?: string | null;
  env?: Record<string, string>;
  enabled: boolean;
  approved: boolean;
  approvedAt?: string | null;
  approvedExecutableHash?: string | null;
  permissions: AgentPermissions;
  capabilities?: Partial<AgentCapabilities>;
  integration?: AgentIntegration;
  providerStatus?: AgentProviderStatus;
  acceptance?: {
    status: AgentProviderStatus;
    evidence: string[];
    notes?: string | null;
    recordedAt: string;
  } | null;
  lastTest?: {
    ok: boolean;
    at: string;
    message: string;
    version?: string | null;
    executablePath?: string | null;
    executableHash?: string | null;
    capabilities?: AgentCapabilities;
    models?: string[];
    defaultModel?: string | null;
  } | null;
  createdAt: string;
  updatedAt: string;
}

export interface DetectedAgent {
  kind: Exclude<AgentKind, "builtin" | "custom">;
  name: string;
  executable: string | null;
  found: boolean;
  version?: string | null;
  capabilities: AgentCapabilities;
  instructionStyle: AgentInstructionStyle;
  instructionFile: string;
  defaultArgs: string[];
  notes: string[];
  integration?: AgentIntegration;
  priority?: number;
  providerStatus?: AgentProviderStatus;
}

export interface AgentManagerState {
  builtin: {
    id: "builtin";
    name: string;
    available: boolean;
    capabilities: AgentCapabilities;
    instructionStyle: "system-prompt";
  };
  agents: ExternalAgentConfig[];
  detected: DetectedAgent[];
  defaultAgentId: string;
  assignments: Record<string, string>;
}

export interface MashForgeTaskContract {
  version: 1;
  projectId: string;
  projectName: string;
  projectSlug: string;
  game: {
    slug: string;
    name: string;
    installPath: string | null;
    modsDir: string | null;
    adapterId: string;
    adapterName: string;
    moddingEnvironment: string[];
  };
  projectStructure: {
    files: string[];
    manifestPath: string;
    adapterId: string;
    installRoot: string;
  };
  request: string;
  behaviorGoals: string[];
  compatibilityRequirements: string[];
  buildValidation: string[];
  deploymentRestrictions: string[];
  backupRollback: string[];
  reporting: string[];
  createdAt: string;
}

// ---- v1.2: universal adapters, mod management, orchestration, catalog, collaboration ----

export type ModStatus =
  | "ready"
  | "installed"
  | "disabled"
  | "missing-dependency"
  | "version-incompatible"
  | "conflict-detected"
  | "build-failed"
  | "installation-failed"
  | "unsupported";

export interface ModDependencyStatus {
  id: string;
  name: string;
  required: boolean;
  installed: boolean;
  projectId?: string | null;
  actualVersion?: string | null;
  expectedVersion?: string | null;
  status: "ok" | "missing" | "version-mismatch" | "optional-missing";
  message: string;
}

export interface ModConflictParticipant {
  projectId: string;
  projectName: string;
  installId: string;
  target: string;
  enabled: boolean;
  priority: number;
  updatedAt: string;
}

export interface ModConflict {
  id: string;
  gameSlug: string;
  path: string;
  mods: ModConflictParticipant[];
  winnerProjectId: string;
  winnerName: string;
  consequences: string;
  resolution: string;
  canAutoResolve: boolean;
  backupRequired: boolean;
}

export interface ModStatusEntry {
  projectId: string;
  projectName: string;
  gameSlug: string;
  adapterId: string;
  adapterName: string;
  status: ModStatus;
  statusLabel: string;
  reasons: string[];
  suggestions: string[];
  dependencies: ModDependencyStatus[];
  conflicts: ModConflict[];
  installed: boolean;
  enabled: boolean;
  loadOrder: number | null;
  updatedAt: string;
}

export interface ModDependencyGraphNode {
  id: string;
  name: string;
  gameSlug: string;
  status: ModStatus;
  installed: boolean;
  version: string;
}

export interface ModDependencyGraphEdge {
  from: string;
  to: string;
  required: boolean;
  satisfied: boolean;
  expectedVersion?: string | null;
}

export interface ModLoadOrderState {
  gameSlug: string;
  adapterId: string;
  adapterName: string;
  supportsLoadOrder: boolean;
  order: string[];
  entries: { projectId: string; projectName: string; priority: number; enabled: boolean }[];
  note: string;
}

export interface ModManagerState {
  entries: ModStatusEntry[];
  conflicts: ModConflict[];
  duplicates: { projectIds: string[]; names: string[]; reason: "name" | "hash"; message: string }[];
  dependencyGraph: { nodes: ModDependencyGraphNode[]; edges: ModDependencyGraphEdge[] };
  loadOrder: ModLoadOrderState[];
  summary: Record<ModStatus, number>;
}

export type OrchestrationTaskStatus =
  | "queued"
  | "running"
  | "completed"
  | "failed"
  | "cancelled"
  | "merged"
  | "rejected";

export interface OrchestrationTask {
  id: string;
  title: string;
  prompt: string;
  agentId: string;
  agentName: string;
  status: OrchestrationTaskStatus;
  runId?: string | null;
  workDir: string;
  baseDir: string;
  filesChanged: string[];
  reviewStatus: "pending" | "accepted" | "rejected" | "partial";
  approvedFiles: string[];
  rejectedFiles: string[];
  error?: string | null;
  summary?: string | null;
  role?: AgentRole;
  mode?: "agent" | "copy-to-agent";
  bridgeTaskId?: string | null;
  createdAt: string;
  updatedAt: string;
  startedAt?: string | null;
  finishedAt?: string | null;
}

export interface OrchestrationTaskFileDiff {
  path: string;
  change: "added" | "modified" | "deleted";
  base?: string | null;
  current?: string | null;
  binary?: boolean;
  sizeBytes?: number;
}

export interface OrchestrationMergeConflict {
  path: string;
  taskIds: string[];
  taskTitles: string[];
}

export interface Orchestration {
  id: string;
  projectId: string;
  profileId: string;
  title: string;
  prompt: string;
  status: "queued" | "running" | "review" | "completed" | "failed" | "cancelled";
  tasks: OrchestrationTask[];
  createdAt: string;
  updatedAt: string;
  finishedAt?: string | null;
  revisionId?: string | null;
  mergedAt?: string | null;
  integrationNotes: string[];
  roles?: AgentRole[];
}

export interface OrchestrationDetail extends Orchestration {
  diffs: Record<string, OrchestrationTaskFileDiff[]>;
  mergeConflicts: OrchestrationMergeConflict[];
}

export interface ModListingFile {
  path: string;
  sizeBytes: number;
  sha256: string;
  executable: boolean;
}

export interface ModListingVersion {
  version: string;
  changelog: string;
  sha256: string;
  archiveSize: number;
  publishedAt: string;
  releaseFile?: string;
  manifest?: ModListingManifest;
  gameVersion?: string | null;
  loader?: string | null;
  dependencies?: ModDependency[];
  compatibility?: string[];
  sourceUrl?: string | null;
  license?: string | null;
  releaseNotes?: string;
}

export interface ModListingManifest {
  files: ModListingFile[];
  fileCount: number;
  totalBytes: number;
  executableCount: number;
}

export interface ModListing {
  id: string;
  slug: string;
  name: string;
  description: string;
  authorId: string;
  authorName: string;
  authorHandle: string;
  gameSlug: string;
  gameName: string;
  gameVersion: string | null;
  modVersion: string;
  loader: string | null;
  adapterId: string;
  dependencies: ModDependency[];
  compatibility: string[];
  screenshots: string[];
  previewImage: string | null;
  changelog: string;
  archiveFile: string;
  archiveSize: number;
  sha256: string;
  manifest: ModListingManifest;
  installInstructions: string;
  tags: string[];
  categories: string[];
  visibility: "public" | "unlisted" | "private";
  status: "published" | "unpublished";
  publishedAt: string;
  updatedAt: string;
  projectId: string;
  sourceHash?: string | null;
  sourceUrl?: string | null;
  license?: string | null;
  releaseNotes?: string;
  verified?: boolean;
  downloads: number;
  favorites: number;
  isFavorite?: boolean;
  versionHistory: ModListingVersion[];
}

export interface ModCatalogVerifyResult {
  ok: boolean;
  listingId: string;
  slug: string;
  version: string;
  expectedSha256: string;
  actualSha256: string | null;
  archiveExists: boolean;
  archiveSize: number | null;
  fileCount: number;
  executableCount: number;
  warnings: string[];
  checkedAt: string;
}

export interface ModCatalogQuery {
  search?: string;
  game?: string;
  loader?: string;
  category?: string;
  tag?: string;
  author?: string;
  sort?: "trending" | "recently-updated" | "recently-published" | "name" | "downloads";
  visibility?: "public" | "all";
}

export interface ModCatalogResponse {
  listings: ModListing[];
  total: number;
  filters: {
    games: { slug: string; name: string; count: number }[];
    loaders: { id: string; count: number }[];
    categories: { id: string; count: number }[];
    tags: { id: string; count: number }[];
  };
}

export interface ModDownloadRecord {
  id: string;
  listingId: string;
  listingSlug: string;
  listingName: string;
  profileId: string;
  version: string;
  sha256: string;
  downloadedAt: string;
}

export type CollabRole = "owner" | "editor" | "reviewer" | "viewer";

export interface CollabMember {
  profileId: string;
  name: string;
  handle: string;
  avatarColor: string;
  avatarEmoji: string;
  role: CollabRole;
  addedAt: string;
  invitedBy: string;
}

export interface CollabProposalFile {
  path: string;
  action: "write" | "delete";
  content?: string;
  base64?: string;
  sizeBytes?: number;
}

export interface CollabProposal {
  id: string;
  sessionId: string;
  projectId: string;
  authorId: string;
  authorName: string;
  title: string;
  description: string;
  files: CollabProposalFile[];
  status: "pending" | "approved" | "rejected" | "applied" | "withdrawn";
  createdAt: string;
  updatedAt: string;
  reviewedBy?: string | null;
  reviewedByName?: string | null;
  reviewedAt?: string | null;
  reviewNote?: string | null;
  appliedAt?: string | null;
  appliedBy?: string | null;
  revisionId?: string | null;
}

export interface CollabSession {
  id: string;
  projectId: string;
  projectName: string;
  ownerId: string;
  ownerName: string;
  title: string;
  members: CollabMember[];
  createdAt: string;
  updatedAt: string;
  version: number;
  proposals?: CollabProposal[];
}

export interface CollabSyncState {
  sessionId: string;
  version: number;
  updatedAt: string;
  projectUpdatedAt: string;
  files: ModProjectFile[];
}

export interface NetworkDiagnostics {
  version: string;
  host: string;
  port: number;
  lanEnabled: boolean;
  lanIps: string[];
  publicUrl: string | null;
  secure: boolean;
  mode: "local" | "lan" | "public";
  iceServers: IceServerConfig[];
  stunConfigured: boolean;
  turnConfigured: boolean;
  onlineProfiles: number;
  wsConnections: number;
  lobbies: number;
  serverTime: string;
  notes: string[];
}

export interface ApiError {
  error: { code: string; message: string };
}

export type WsServerEvent =
  | { type: "hello"; profileId: string; online: number }
  | { type: "lobby:update"; lobby: Lobby }
  | { type: "lobby:list"; lobbies: LobbySummary[] }
  | { type: "lobby:chat"; lobbyId: string; message: LobbyChatMessage }
  | { type: "lobby:started"; lobbyId: string; arenaId: string; mashupSlug: string; mode?: "arena" | "game" }
  | { type: "lobby:closed"; lobbyId: string; reason: string }
  | { type: "lobby:invited"; lobby: LobbySummary; from: Profile }
  | { type: "install:progress"; progress: InstallProgress }
  | { type: "install:done"; install: InstallRecord }
  | { type: "friend:update"; friends: Friend[]; requests: FriendRequest[] }
  | { type: "dm:message"; message: DMMessage }
  | { type: "notification"; notification: Notification }
  | { type: "arena:state"; state: ArenaState }
  | { type: "arena:ended"; state: ArenaState }
  | { type: "voice:peers"; lobbyId: string; peers: string[] }
  | { type: "voice:signal"; from: string; to: string; data: unknown }
  | { type: "voice:state"; lobbyId: string; playerId: string; speaking: boolean; muted: boolean; deafened: boolean; inVoice: boolean }
  | { type: "presence:update"; profileId: string; status: string; currentLobbyId?: string | null }
  | { type: "agent:update"; run: AgentRun }
  | { type: "orchestration:update"; orchestration: Orchestration }
  | { type: "collab:update"; session: CollabSession; proposal?: CollabProposal | null }
  | { type: "mod:update"; gameSlug: string }
  | AgentBridgeUpdateEvent
  | VerificationUpdateEvent
  | { type: "pong"; t: number };

export type WsClientEvent =
  | { type: "hello"; profileId?: string }
  | { type: "lobby:subscribe"; lobbyId: string }
  | { type: "lobby:unsubscribe"; lobbyId: string }
  | { type: "arena:input"; arenaId: string; input: ArenaInput }
  | { type: "arena:leave"; arenaId: string }
  | { type: "voice:join"; lobbyId: string }
  | { type: "voice:leave"; lobbyId: string }
  | { type: "voice:signal"; to: string; data: unknown }
  | { type: "voice:speaking"; lobbyId: string; speaking: boolean }
  | { type: "ping"; t: number };

// ---- v1.3: Agent Bridge, verification, roles, templates, provider upgrades ----

export type AgentRole = "researcher" | "designer" | "developer" | "tester" | "reviewer";

export interface AgentRoleDefinition {
  id: AgentRole;
  name: string;
  shortName: string;
  description: string;
  focus: string[];
  deliverables: string[];
  instructions: string[];
  defaultTaskTitle: string;
  defaultPrompt: string;
  acceptanceCriteria: string[];
}

export type AgentBridgeMode = "complete" | "instructions-only" | "selected";

export interface AgentBridgePackageFile {
  path: string;
  sizeBytes: number;
  sha256: string;
  kind: "instruction" | "project" | "context" | "manifest";
  executable: boolean;
  suspicious: boolean;
  suspiciousReasons: string[];
}

export interface AgentBridgeTask {
  id: string;
  projectId: string;
  profileId: string;
  projectName: string;
  projectSlug: string;
  gameSlug: string;
  adapterId: string;
  title: string;
  role: AgentRole;
  prompt: string;
  mode: AgentBridgeMode;
  selectedFiles: string[];
  includeContext: boolean;
  agentLabel?: string | null;
  notes?: string | null;
  status: "open" | "imported" | "archived";
  packageDir: string;
  exportFile: string;
  targetDir?: string | null;
  baseHashes: Record<string, string>;
  baseFiles: string[];
  lastImportId?: string | null;
  orchestrationId?: string | null;
  orchestrationTaskId?: string | null;
  createdAt: string;
  updatedAt: string;
  regeneratedAt?: string | null;
}

export interface AgentBridgeTaskDetail extends AgentBridgeTask {
  packageFiles: AgentBridgePackageFile[];
  instructionsMarkdown: string;
  exportUrl: string;
  imports: AgentBridgeImport[];
}

export interface AgentBridgeImportFile {
  path: string;
  action: "added" | "modified" | "deleted" | "renamed" | "unchanged" | "missing" | "conflict";
  originalPath?: string | null;
  sizeBytes: number;
  binary: boolean;
  executable: boolean;
  suspicious: boolean;
  suspiciousReasons: string[];
  baseSha256?: string | null;
  currentSha256?: string | null;
  incomingSha256?: string | null;
  conflict: boolean;
  decision: "pending" | "accepted" | "rejected";
  preview?: string | null;
  note?: string | null;
}

export interface AgentBridgeImport {
  id: string;
  taskId: string;
  projectId: string;
  profileId: string;
  sourceName: string;
  sourceKind: "zip" | "folder" | "files" | "report";
  createdAt: string;
  updatedAt: string;
  status: "preview" | "accepted" | "partial" | "rejected" | "rolled-back";
  files: AgentBridgeImportFile[];
  missingOutputs: string[];
  warnings: string[];
  errors: string[];
  reportText?: string | null;
  summary?: string | null;
  revisionId?: string | null;
  acceptedFiles: string[];
  rejectedFiles: string[];
  rolledBackAt?: string | null;
  acceptedAt?: string | null;
}

export interface AgentBridgeState {
  tasks: AgentBridgeTask[];
  imports: AgentBridgeImport[];
  roles: AgentRoleDefinition[];
  modes: { id: AgentBridgeMode; name: string; description: string }[];
  instructionsVersion: number;
}

export interface AgentBridgeCreateInput {
  title?: string;
  prompt: string;
  role?: AgentRole;
  mode?: AgentBridgeMode;
  files?: string[];
  includeContext?: boolean;
  agentLabel?: string;
  notes?: string;
}

export interface AgentBridgeImportInput {
  archiveBase64?: string;
  fileName?: string;
  files?: { path: string; base64?: string; content?: string }[];
  reportText?: string;
}

export interface AgentBridgeAcceptInput {
  files?: string[];
  acceptAll?: boolean;
  acceptRisky?: boolean;
  rejectFiles?: string[];
}

export type VerificationStage =
  | "structure"
  | "dependencies"
  | "build"
  | "integrity"
  | "install"
  | "preserve"
  | "launch"
  | "behavior"
  | "uninstall";

export type VerificationStageStatus = "passed" | "failed" | "blocked" | "not-tested" | "skipped" | "warning";

export interface VerificationStageResult {
  id: string;
  stage: VerificationStage;
  label: string;
  status: VerificationStageStatus;
  summary: string;
  details: string[];
  automated: boolean;
  startedAt: string;
  finishedAt?: string | null;
  evidence?: string | null;
}

export interface VerificationReport {
  id: string;
  projectId: string;
  profileId: string;
  createdAt: string;
  updatedAt: string;
  status: "verified" | "partial" | "blocked" | "failed" | "not-tested";
  stages: VerificationStageResult[];
  summary: string;
  buildVerified: boolean;
  installationVerified: boolean;
  launchVerified: boolean;
  inGameVerified: boolean;
  notes: string[];
  requestedBy?: string | null;
}

export interface VerificationRunInput {
  install?: boolean;
  uninstall?: boolean;
  launch?: boolean;
  observeLaunch?: boolean;
  notes?: string;
}

export interface VerificationManualInput {
  stage: "launch" | "behavior" | "install" | "build" | "other";
  status: "passed" | "failed" | "blocked" | "not-tested";
  notes: string;
  evidence?: string;
}

export interface AgentBridgeUpdateEvent {
  type: "agent-bridge:update";
  taskId?: string;
  importId?: string;
  projectId?: string;
}

export interface VerificationUpdateEvent {
  type: "verification:update";
  report: VerificationReport;
}

