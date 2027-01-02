import type {
  AdapterCompatibility,
  AdapterInfo,
  AgentBridgeAcceptInput,
  AgentBridgeCreateInput,
  AgentBridgeImport,
  AgentBridgeImportInput,
  AgentBridgeState,
  AgentBridgeTask,
  AgentBridgeTaskDetail,
  AgentManagerState,
  AgentProviderStatus,
  AgentRole,
  AgentRoleDefinition,
  AgentRun,
  AIModelDiscoveryResult,
  AIProviderConfig,
  AIProviderTestResult,
  AISettings,
  ArenaInput,
  ArenaState,
  AuthLoginInput,
  AuthSessionInfo,
  AuthSessionResponse,
  AuthStatusResponse,
  CollabProposal,
  CollabRole,
  CollabSession,
  CollabSyncState,
  CreateInstructions,
  DetectedAgent,
  DraftInput,
  DMMessage,
  ExternalAgentConfig,
  Friend,
  FriendRequest,
  Game,
  GameWorkspaceResponse,
  HomeData,
  InstallRecord,
  LaunchResponse,
  LaunchResult,
  LibraryGamesResponse,
  Lobby,
  LobbySummary,
  Mashup,
  ModBuildResult,
  ModCatalogQuery,
  ModCatalogResponse,
  ModConflict,
  ModDownloadRecord,
  ModInstallRecord,
  ModListing,
  ModLoadOrderState,
  ModManagerState,
  ModProject,
  ModTemplate,
  ModValidationResult,
  NetworkDiagnostics,
  NetworkInfo,
  Notification,
  Orchestration,
  OrchestrationDetail,
  PlayerSearchResult,
  Profile,
  Settings,
  UploadCommitInput,
  UploadCommitResult,
  UploadInspection,
  VerificationManualInput,
  VerificationReport,
  VerificationRunInput,
} from "../../shared/types";

const PROFILE_KEY = "mashforge.profileId";
const SESSION_KEY = "mashforge.sessionToken";

export function getProfileId(): string | null {
  try {
    return localStorage.getItem(PROFILE_KEY);
  } catch {
    return null;
  }
}

export function setProfileId(id: string | null) {
  try {
    if (id) localStorage.setItem(PROFILE_KEY, id);
    else localStorage.removeItem(PROFILE_KEY);
  } catch {
    /* ignore */
  }
}

export function getSessionToken(): string | null {
  try {
    return localStorage.getItem(SESSION_KEY);
  } catch {
    return null;
  }
}

export function setSessionToken(token: string | null) {
  try {
    if (token) localStorage.setItem(SESSION_KEY, token);
    else localStorage.removeItem(SESSION_KEY);
  } catch {
    /* ignore */
  }
}

export class ApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

type RequestOptions = Omit<RequestInit, "body"> & { body?: unknown; auth?: boolean };

export async function api<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { body, auth = true, headers, ...rest } = options;
  const finalHeaders = new Headers(headers);
  const token = auth ? getSessionToken() : null;
  if (token) finalHeaders.set("Authorization", `Bearer ${token}`);
  if (body !== undefined && !(body instanceof FormData)) {
    finalHeaders.set("Content-Type", "application/json");
  }
  let res: Response;
  try {
    res = await fetch(path, {
      ...rest,
      headers: finalHeaders,
      body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
    });
  } catch (err) {
    throw new ApiError(0, "NETWORK", err instanceof Error ? err.message : "Network error");
  }
  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (!res.ok) {
    const err = (data as { error?: { code?: string; message?: string } } | null)?.error;
    throw new ApiError(res.status, err?.code || `HTTP_${res.status}`, err?.message || `Request failed (${res.status})`);
  }
  return data as T;
}

function xhrRequest<T>(
  method: string,
  url: string,
  body: Document | XMLHttpRequestBodyInit | null,
  headers: Record<string, string>,
  onProgress?: (percent: number) => void,
  signal?: AbortSignal,
): Promise<T> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new ApiError(0, "ABORTED", "Upload cancelled"));
      return;
    }
    const xhr = new XMLHttpRequest();
    const onAbort = () => {
      try {
        xhr.abort();
      } catch {
        /* ignore */
      }
      reject(new ApiError(0, "ABORTED", "Upload cancelled"));
    };
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
    xhr.open(method, url);
    xhr.timeout = 120_000;
    const token = getSessionToken();
    if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    for (const [key, value] of Object.entries(headers)) xhr.setRequestHeader(key, value);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && onProgress) onProgress(Math.round((event.loaded / event.total) * 100));
    };
    const cleanup = () => {
      if (signal) signal.removeEventListener("abort", onAbort);
    };
    xhr.onerror = () => {
      cleanup();
      reject(new ApiError(0, "NETWORK", "Network error while uploading. Check your connection to the MashForge server and try again."));
    };
    xhr.ontimeout = () => {
      cleanup();
      reject(new ApiError(0, "TIMEOUT", "Upload timed out while waiting for the MashForge server."));
    };
    xhr.onabort = () => {
      cleanup();
      reject(new ApiError(0, "ABORTED", "Upload cancelled"));
    };
    xhr.onload = () => {
      cleanup();
      let data: unknown = null;
      try {
        data = xhr.responseText ? JSON.parse(xhr.responseText) : null;
      } catch {
        data = null;
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(data as T);
        return;
      }
      const err = (data as { error?: { code?: string; message?: string } } | null)?.error;
      const fallbackMsg =
        xhr.status === 413
          ? "The upload is larger than the server or tunnel allows in one request."
          : `Request failed (${xhr.status})`;
      reject(new ApiError(xhr.status, err?.code || `HTTP_${xhr.status}`, err?.message || fallbackMsg));
    };
    xhr.send(body);
  });
}

const CHUNKED_THRESHOLD_BYTES = 4 * 1024 * 1024;
const DEFAULT_UPLOAD_CHUNK_BYTES = 4 * 1024 * 1024;

function isRetryableUploadError(err: unknown): boolean {
  if (!(err instanceof ApiError)) return false;
  if (err.code === "ABORTED") return false;
  if (err.code === "NETWORK" || err.code === "TIMEOUT") return true;
  return err.status >= 500 || err.status === 429;
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function uploadChunkedFile(
  file: Blob,
  fileName: string,
  options: { gameSlug?: string; adapterId?: string; installRoot?: string; projectId?: string },
  onProgress?: (percent: number) => void,
  signal?: AbortSignal,
): Promise<{ inspection: UploadInspection }> {
  const init = await api<{ uploadId: string; chunkSize: number; totalChunks: number }>("/api/uploads/chunked/init", {
    method: "POST",
    body: {
      fileName,
      sizeBytes: file.size,
      chunkSize: DEFAULT_UPLOAD_CHUNK_BYTES,
      gameSlug: options.gameSlug,
      adapterId: options.adapterId,
      installRoot: options.installRoot,
      projectId: options.projectId,
    },
    signal,
  });
  let uploadedBytes = 0;
  try {
    for (let index = 0; index < init.totalChunks; index += 1) {
      if (signal?.aborted) throw new ApiError(0, "ABORTED", "Upload cancelled");
      const start = index * init.chunkSize;
      const end = Math.min(file.size, start + init.chunkSize);
      const chunk = file.slice(start, end);
      let lastErr: unknown = null;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          await xhrRequest<{ ok: boolean }>(
            "PUT",
            `/api/uploads/chunked/${encodeURIComponent(init.uploadId)}/chunk?index=${index}`,
            chunk,
            { "Content-Type": "application/octet-stream" },
            (pct) => {
              if (onProgress && file.size > 0) {
                const loaded = uploadedBytes + Math.round((pct / 100) * chunk.size);
                onProgress(Math.min(99, Math.round((loaded / file.size) * 100)));
              }
            },
            signal,
          );
          lastErr = null;
          break;
        } catch (err) {
          lastErr = err;
          if (!isRetryableUploadError(err) || attempt === 2) throw err;
          await sleep(600 * (attempt + 1));
        }
      }
      if (lastErr) throw lastErr;
      uploadedBytes += chunk.size;
      if (onProgress && file.size > 0) onProgress(Math.min(99, Math.round((uploadedBytes / file.size) * 100)));
    }
    const result = await api<{ inspection: UploadInspection }>(`/api/uploads/chunked/${encodeURIComponent(init.uploadId)}/complete`, {
      method: "POST",
      signal,
    });
    if (onProgress) onProgress(100);
    return result;
  } catch (err) {
    void api(`/api/uploads/chunked/${encodeURIComponent(init.uploadId)}`, { method: "DELETE" }).catch(() => undefined);
    throw err;
  }
}

async function fileToBase64(file: File): Promise<string> {
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

async function buildStoreZipBlob(files: { path: string; file: File }[]): Promise<Blob> {
  const encoder = new TextEncoder();
  const parts: BlobPart[] = [];
  const central: BlobPart[] = [];
  let offset = 0;
  for (const item of files) {
    const cleanPath = item.path.replace(/\\/g, "/").replace(/^\/+/, "");
    const nameBytes = encoder.encode(cleanPath);
    const data = new Uint8Array(await item.file.arrayBuffer());
    const crc = crc32(data);
    const localHeader = new ArrayBuffer(30);
    const lv = new DataView(localHeader);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, 0, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    parts.push(localHeader, nameBytes, data);

    const centralHeader = new ArrayBuffer(46);
    const cv = new DataView(centralHeader);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    central.push(centralHeader, nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const centralSize = central.reduce((sum, part) => sum + (part instanceof ArrayBuffer ? part.byteLength : (part as Uint8Array).byteLength), 0);
  const end = new ArrayBuffer(22);
  const ev = new DataView(end);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end], { type: "application/zip" });
}

export const apiClient = {
  health: () => api<{ ok: boolean; version: string; time: string }>("/api/health"),
  network: () => api<NetworkInfo>("/api/network", { auth: false }),
  networkDiagnostics: () => api<NetworkDiagnostics>("/api/network/diagnostics", { auth: false }),

  profiles: () => api<{ profiles: Profile[] }>("/api/profiles", { auth: false }),
  createProfile: (input: { name: string; handle?: string; avatarColor?: string; avatarEmoji?: string; password?: string; deviceName?: string }) =>
    api<AuthSessionResponse>("/api/profiles", { method: "POST", body: input, auth: false }),
  login: (input: AuthLoginInput) => api<AuthSessionResponse>("/api/auth/login", { method: "POST", body: input, auth: false }),
  logout: () => api<{ ok: boolean }>("/api/auth/logout", { method: "POST" }),
  authSession: () => api<AuthStatusResponse>("/api/auth/session"),
  setPassword: (input: { currentPassword?: string; newPassword: string }) =>
    api<{ ok: boolean; hasPassword: boolean }>("/api/auth/password", { method: "POST", body: input }),
  authSessions: () => api<{ sessions: AuthSessionInfo[] }>("/api/auth/sessions"),
  revokeSession: (id: string) => api<{ ok: boolean }>(`/api/auth/sessions/${encodeURIComponent(id)}`, { method: "DELETE" }),
  revokeOtherSessions: () => api<{ ok: boolean; revoked: number }>("/api/auth/sessions/revoke-others", { method: "POST" }),
  localClaim: (profileId: string) =>
    api<AuthSessionResponse>("/api/auth/local-claim", { method: "POST", body: { profileId }, auth: false }),
  localSignIn: (profileId: string) =>
    api<AuthSessionResponse>("/api/auth/local-signin", { method: "POST", body: { profileId }, auth: false }),
  me: () => api<{ profile: Profile; settings: Settings; notifications: Notification[] }>("/api/me"),
  updateMe: (input: Partial<Pick<Profile, "name" | "handle" | "avatarColor" | "avatarEmoji" | "bio">>) =>
    api<{ profile: Profile }>("/api/me", { method: "PATCH", body: input }),
  updateSettings: (input: Partial<Settings>) => api<{ settings: Settings }>("/api/settings", { method: "PATCH", body: input }),

  home: () => api<HomeData>("/api/home"),
  catalog: (params: {
    search?: string;
    game?: string;
    sort?: "popular" | "new" | "rating" | "az";
    multiplayer?: boolean;
    genre?: string;
    limit?: number;
    offset?: number;
  } = {}) => {
    const q = new URLSearchParams();
    if (params.search) q.set("search", params.search);
    if (params.game) q.set("game", params.game);
    if (params.sort) q.set("sort", params.sort);
    if (params.multiplayer) q.set("multiplayer", "1");
    if (params.genre) q.set("genre", params.genre);
    if (params.limit) q.set("limit", String(params.limit));
    if (params.offset) q.set("offset", String(params.offset));
    const qs = q.toString();
    return api<{ items: Mashup[]; total: number }>(`/api/catalog${qs ? `?${qs}` : ""}`);
  },
  mashup: (slug: string) =>
    api<{ mashup: Mashup; related: Mashup[]; lobbies: LobbySummary[] }>(`/api/mashups/${encodeURIComponent(slug)}`),
  games: () => api<{ games: Game[]; installedCount: number }>("/api/games"),

  scanGames: () => api<{ games: Game[]; detected: number; demo: number }>("/api/library/scan", { method: "POST" }),
  addGame: (input: { slug?: string; name?: string; path?: string }) =>
    api<{ game: Game }>("/api/library/games", { method: "POST", body: input }),
  updateGame: (slug: string, input: { installPath?: string | null; executablePath?: string | null; modsDir?: string | null; steamAppId?: string | null }) =>
    api<{ game: Game }>(`/api/library/games/${encodeURIComponent(slug)}`, { method: "PATCH", body: input }),
  removeGame: (slug: string) => api<{ ok: boolean }>(`/api/library/games/${encodeURIComponent(slug)}`, { method: "DELETE" }),
  libraryGames: (params: { search?: string; filter?: string; sort?: string } = {}) => {
    const q = new URLSearchParams();
    if (params.search) q.set("search", params.search);
    if (params.filter) q.set("filter", params.filter);
    if (params.sort) q.set("sort", params.sort);
    const qs = q.toString();
    return api<LibraryGamesResponse>(`/api/library/games${qs ? `?${qs}` : ""}`);
  },
  favoriteLibraryGame: (slug: string, favorite: boolean) =>
    api<{ favorite: boolean; favorites: string[] }>(`/api/library/games/${encodeURIComponent(slug)}/favorite`, {
      method: "PATCH",
      body: { favorite },
    }),
  gameWorkspace: (slug: string) => api<GameWorkspaceResponse>(`/api/games/${encodeURIComponent(slug)}/workspace`),
  launchers: () => api<{ launchers: import("../../shared/types").LauncherInfo[] }>("/api/library/launchers"),
  scanSteam: () => api<{ launchers: import("../../shared/types").LauncherInfo[]; library: LibraryGamesResponse }>("/api/library/steam/scan", { method: "POST" }),
  scanEpic: () => api<{ launchers: import("../../shared/types").LauncherInfo[]; library: LibraryGamesResponse }>("/api/library/epic/scan", { method: "POST" }),
  addSteamLibrary: (path: string) =>
    api<{ launchers: import("../../shared/types").LauncherInfo[]; library: LibraryGamesResponse }>("/api/library/steam/libraries", { method: "POST", body: { path } }),
  removeSteamLibrary: (path: string) =>
    api<{ launchers: import("../../shared/types").LauncherInfo[]; library: LibraryGamesResponse }>("/api/library/steam/libraries", { method: "DELETE", body: { path } }),
  addEpicManifests: (path: string) =>
    api<{ launchers: import("../../shared/types").LauncherInfo[]; library: LibraryGamesResponse }>("/api/library/epic/manifests", { method: "POST", body: { path } }),
  removeEpicManifests: (path: string) =>
    api<{ launchers: import("../../shared/types").LauncherInfo[]; library: LibraryGamesResponse }>("/api/library/epic/manifests", { method: "DELETE", body: { path } }),

  inspectUpload: async (
    file: File,
    options: { gameSlug?: string; adapterId?: string; installRoot?: string; projectId?: string } = {},
    onProgress?: (percent: number) => void,
    signal?: AbortSignal,
  ) => {
    if (file.size > CHUNKED_THRESHOLD_BYTES) {
      return uploadChunkedFile(file, file.name, options, onProgress, signal);
    }
    const headers: Record<string, string> = {
      "Content-Type": "application/octet-stream",
      "x-file-name": encodeURIComponent(file.name),
    };
    if (options.gameSlug) headers["x-game-slug"] = options.gameSlug;
    if (options.adapterId) headers["x-adapter-id"] = options.adapterId;
    if (options.installRoot) headers["x-install-root"] = options.installRoot;
    if (options.projectId) headers["x-project-id"] = options.projectId;
    try {
      return await xhrRequest<{ inspection: UploadInspection }>("POST", "/api/uploads/inspect", file, headers, onProgress, signal);
    } catch (err) {
      if (isRetryableUploadError(err) && !signal?.aborted) {
        return uploadChunkedFile(file, file.name, options, onProgress, signal);
      }
      throw err;
    }
  },
  inspectFolder: async (
    name: string,
    files: { path: string; file: File }[],
    options: { gameSlug?: string; adapterId?: string; installRoot?: string; projectId?: string } = {},
    onProgress?: (percent: number) => void,
    signal?: AbortSignal,
  ) => {
    const totalBytes = files.reduce((sum, item) => sum + item.file.size, 0);
    if (totalBytes > 3 * 1024 * 1024) {
      const zipBlob = await buildStoreZipBlob(files);
      const safeName = `${(name || "folder").replace(/[^a-zA-Z0-9._-]+/g, "_")}.zip`;
      return uploadChunkedFile(zipBlob, safeName, options, onProgress, signal);
    }
    const payload = {
      name,
      gameSlug: options.gameSlug,
      adapterId: options.adapterId,
      installRoot: options.installRoot,
      projectId: options.projectId,
      files: await Promise.all(files.map(async (item) => ({ path: item.path, base64: await fileToBase64(item.file) }))),
    };
    return xhrRequest<{ inspection: UploadInspection }>("POST", "/api/uploads/folder", JSON.stringify(payload), { "Content-Type": "application/json" }, onProgress, signal);
  },
  commitUpload: (id: string, input: UploadCommitInput) =>
    api<UploadCommitResult>(`/api/uploads/${encodeURIComponent(id)}/commit`, { method: "POST", body: input }),
  discardUpload: (id: string) => api<{ ok: boolean }>(`/api/uploads/${encodeURIComponent(id)}`, { method: "DELETE" }),

  agents: () => api<AgentManagerState>("/api/agents"),
  detectAgents: () => api<{ detected: DetectedAgent[] }>("/api/agents/detect", { method: "POST" }),
  createAgent: (input: Partial<ExternalAgentConfig> & { executable?: string }) =>
    api<{ agent: ExternalAgentConfig }>("/api/agents", { method: "POST", body: input }),
  updateAgent: (id: string, input: Partial<ExternalAgentConfig>) =>
    api<{ agent: ExternalAgentConfig }>(`/api/agents/${encodeURIComponent(id)}`, { method: "PATCH", body: input }),
  deleteAgent: (id: string) => api<{ ok: boolean }>(`/api/agents/${encodeURIComponent(id)}`, { method: "DELETE" }),
  approveAgent: (id: string, input: { fileAccess: boolean; shell: boolean }) =>
    api<{ agent: ExternalAgentConfig }>(`/api/agents/${encodeURIComponent(id)}/approve`, { method: "POST", body: input }),
  testAgent: (id: string) =>
    api<{
      ok: boolean;
      needsApproval?: boolean;
      message: string;
      version?: string | null;
      executablePath?: string | null;
      executableHash?: string | null;
      capabilities?: import("../../shared/types").AgentCapabilities;
      models?: string[];
      defaultModel?: string | null;
      providerStatus?: AgentProviderStatus;
    }>(
      `/api/agents/${encodeURIComponent(id)}/test`,
      { method: "POST" },
    ),
  recordAgentAcceptance: (id: string, input: { status: AgentProviderStatus; evidence: string[]; notes?: string | null }) =>
    api<{ agent: ExternalAgentConfig }>(`/api/agents/${encodeURIComponent(id)}/acceptance`, { method: "POST", body: input }),
  createAgentCopyTask: (projectId: string, agentId: string, input: { prompt: string; title?: string; notes?: string }) =>
    api<{ task: AgentBridgeTaskDetail }>(`/api/projects/${encodeURIComponent(projectId)}/agents/${encodeURIComponent(agentId)}/copy-task`, { method: "POST", body: input }),
  setDefaultAgent: (agentId: string) => api<{ defaultAgentId: string }>("/api/agents/default", { method: "POST", body: { agentId } }),
  assignAgent: (projectId: string, agentId: string) =>
    api<{ assignments: Record<string, string> }>(`/api/projects/${encodeURIComponent(projectId)}/agent/assign`, { method: "POST", body: { agentId } }),
  reviewAgentRun: (runId: string, action: "accept" | "reject") =>
    api<{ run: AgentRun }>(`/api/ai/runs/${encodeURIComponent(runId)}/review`, { method: "POST", body: { action } }),

  library: () =>
    api<{ installs: InstallRecord[]; favorites: string[]; recent: { slug: string; playedAt: string }[] }>("/api/library"),
  install: (slug: string) => api<{ install: InstallRecord }>(`/api/library/${encodeURIComponent(slug)}/install`, { method: "POST" }),
  uninstall: (slug: string) => api<{ ok: boolean }>(`/api/library/${encodeURIComponent(slug)}/uninstall`, { method: "POST" }),
  updateInstall: (slug: string) => api<{ install: InstallRecord }>(`/api/library/${encodeURIComponent(slug)}/update`, { method: "POST" }),
  favorite: (slug: string, favorite: boolean) =>
    api<{ favorites: string[] }>(`/api/library/${encodeURIComponent(slug)}/favorite`, { method: "POST", body: { favorite } }),
  launch: (slug: string, lobbyId?: string | null) =>
    api<LaunchResponse>(`/api/library/${encodeURIComponent(slug)}/launch`, {
      method: "POST",
      body: { lobbyId: lobbyId || undefined },
    }),

  adapters: () => api<{ adapters: AdapterInfo[] }>("/api/adapters"),
  adapterCompatibility: (gameSlug: string, projectId?: string) => {
    const q = new URLSearchParams({ gameSlug });
    if (projectId) q.set("projectId", projectId);
    return api<{ compatibility: AdapterCompatibility }>(`/api/adapters/compatibility?${q.toString()}`);
  },

  projects: () => api<{ projects: ModProject[] }>("/api/projects"),
  project: (id: string) => api<{ project: ModProject; install: ModInstallRecord | null }>(`/api/projects/${encodeURIComponent(id)}`),
  createProject: (input: { name: string; gameSlug: string; description?: string; brief?: string; version?: string; templateId?: string; modType?: string }) =>
    api<{ project: ModProject }>("/api/projects", { method: "POST", body: input }),
  updateProject: (
    id: string,
    input: {
      name?: string;
      description?: string;
      version?: string;
      changelog?: string;
      tags?: string[];
      gameVersion?: string | null;
      loader?: string | null;
      license?: string | null;
      sourceUrl?: string | null;
      compatibility?: string[];
      buildConfig?: Record<string, unknown>;
      dependencies?: { id: string; name?: string; version?: string | null; optional?: boolean; projectId?: string | null; loader?: string | null }[];
    },
  ) => api<{ project: ModProject }>(`/api/projects/${encodeURIComponent(id)}`, { method: "PATCH", body: input }),
  projectArtifactUrl: (id: string, artifactPath: string) =>
    `/api/projects/${encodeURIComponent(id)}/artifacts?path=${encodeURIComponent(artifactPath)}`,
  downloadProjectArtifact: async (id: string, artifactPath: string, fileName: string) => {
    const headers = new Headers();
    const token = getSessionToken();
    if (token) headers.set("Authorization", `Bearer ${token}`);
    const res = await fetch(`/api/projects/${encodeURIComponent(id)}/artifacts?path=${encodeURIComponent(artifactPath)}`, { headers });
    if (!res.ok) throw new ApiError(res.status, `HTTP_${res.status}`, `Artifact download failed (${res.status})`);
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = fileName;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
    return { sha256: res.headers.get("x-mashforge-sha256") || "" };
  },
  verifyProject: (id: string, input: VerificationRunInput = {}) =>
    api<{ report: VerificationReport }>(`/api/projects/${encodeURIComponent(id)}/verify`, { method: "POST", body: input }),
  projectVerifications: (id: string) =>
    api<{ reports: VerificationReport[] }>(`/api/projects/${encodeURIComponent(id)}/verifications`),
  latestVerification: (id: string) =>
    api<{ report: VerificationReport | null }>(`/api/projects/${encodeURIComponent(id)}/verifications/latest`),
  manualVerification: (id: string, input: VerificationManualInput) =>
    api<{ report: VerificationReport }>(`/api/projects/${encodeURIComponent(id)}/verifications/manual`, { method: "POST", body: input }),
  verification: (id: string) => api<{ report: VerificationReport }>(`/api/verifications/${encodeURIComponent(id)}`),

  agentBridgeState: () => api<AgentBridgeState>("/api/agent-bridge"),
  agentBridgeRoles: () => api<{ roles: AgentRoleDefinition[] }>("/api/agent-bridge/roles"),
  bridgeTasks: (projectId: string) =>
    api<{ tasks: AgentBridgeTask[] }>(`/api/projects/${encodeURIComponent(projectId)}/agent-bridge/tasks`),
  createBridgeTask: (projectId: string, input: AgentBridgeCreateInput) =>
    api<{ task: AgentBridgeTaskDetail }>(`/api/projects/${encodeURIComponent(projectId)}/agent-bridge/tasks`, { method: "POST", body: input }),
  bridgeTask: (id: string) => api<{ task: AgentBridgeTaskDetail }>(`/api/agent-bridge/tasks/${encodeURIComponent(id)}`),
  regenerateBridgeTask: (id: string) =>
    api<{ task: AgentBridgeTaskDetail }>(`/api/agent-bridge/tasks/${encodeURIComponent(id)}/regenerate`, { method: "POST" }),
  deleteBridgeTask: (id: string) => api<{ ok: boolean }>(`/api/agent-bridge/tasks/${encodeURIComponent(id)}`, { method: "DELETE" }),
  bridgeTaskExportUrl: (id: string) => `/api/agent-bridge/tasks/${encodeURIComponent(id)}/export`,
  downloadBridgeTask: async (id: string, fileName: string) => {
    const headers = new Headers();
    const token = getSessionToken();
    if (token) headers.set("Authorization", `Bearer ${token}`);
    const res = await fetch(`/api/agent-bridge/tasks/${encodeURIComponent(id)}/export`, { headers });
    if (!res.ok) throw new ApiError(res.status, `HTTP_${res.status}`, `Package download failed (${res.status})`);
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = fileName;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  },
  previewBridgeImport: (taskId: string, input: AgentBridgeImportInput) =>
    api<{ import: AgentBridgeImport }>(`/api/agent-bridge/tasks/${encodeURIComponent(taskId)}/imports`, { method: "POST", body: input }),
  bridgeImports: (params: { projectId?: string; taskId?: string } = {}) => {
    const q = new URLSearchParams();
    if (params.projectId) q.set("projectId", params.projectId);
    if (params.taskId) q.set("taskId", params.taskId);
    const qs = q.toString();
    return api<{ imports: AgentBridgeImport[] }>(`/api/agent-bridge/imports${qs ? `?${qs}` : ""}`);
  },
  bridgeImport: (id: string) => api<{ import: AgentBridgeImport }>(`/api/agent-bridge/imports/${encodeURIComponent(id)}`),
  acceptBridgeImport: (id: string, input: AgentBridgeAcceptInput) =>
    api<{ import: AgentBridgeImport; project: ModProject }>(`/api/agent-bridge/imports/${encodeURIComponent(id)}/accept`, { method: "POST", body: input }),
  rejectBridgeImport: (id: string, files?: string[]) =>
    api<{ import: AgentBridgeImport }>(`/api/agent-bridge/imports/${encodeURIComponent(id)}/reject`, { method: "POST", body: { files } }),
  rollbackBridgeImport: (id: string) =>
    api<{ import: AgentBridgeImport; project: ModProject }>(`/api/agent-bridge/imports/${encodeURIComponent(id)}/rollback`, { method: "POST" }),
  importProject: (input: { name?: string; gameSlug: string; archivePath?: string; archiveBase64?: string; installRoot?: string; adapterId?: string }) =>
    api<{ project: ModProject }>("/api/projects/import", { method: "POST", body: input }),
  projectFile: (id: string, filePath: string) =>
    api<{ path: string; content: string; sizeBytes: number }>(`/api/projects/${encodeURIComponent(id)}/files?path=${encodeURIComponent(filePath)}`),
  saveProjectFile: (id: string, filePath: string, content: string) =>
    api<{ project: ModProject }>(`/api/projects/${encodeURIComponent(id)}/files`, { method: "PUT", body: { path: filePath, content } }),
  deleteProjectFile: (id: string, filePath: string) =>
    api<{ project: ModProject }>(`/api/projects/${encodeURIComponent(id)}/files?path=${encodeURIComponent(filePath)}`, { method: "DELETE" }),
  validateProject: (id: string) => api<ModValidationResult>(`/api/projects/${encodeURIComponent(id)}/validate`, { method: "POST" }),
  buildProject: (id: string) => api<ModBuildResult>(`/api/projects/${encodeURIComponent(id)}/build`, { method: "POST" }),
  installProject: (id: string) => api<{ install: ModInstallRecord; project: ModProject }>(`/api/projects/${encodeURIComponent(id)}/install`, { method: "POST" }),
  uninstallProject: (id: string) => api<{ ok: boolean }>(`/api/projects/${encodeURIComponent(id)}/uninstall`, { method: "POST" }),
  enableProject: (id: string) => api<{ install: ModInstallRecord; project: ModProject }>(`/api/projects/${encodeURIComponent(id)}/enable`, { method: "POST" }),
  disableProject: (id: string) => api<{ install: ModInstallRecord; project: ModProject }>(`/api/projects/${encodeURIComponent(id)}/disable`, { method: "POST" }),
  launchProject: (id: string) => api<{ launch: LaunchResult }>(`/api/projects/${encodeURIComponent(id)}/launch`, { method: "POST" }),
  publishProject: (id: string) => api<{ mashup: Mashup; project: ModProject }>(`/api/projects/${encodeURIComponent(id)}/publish`, { method: "POST" }),
  deleteProject: (id: string) => api<{ ok: boolean }>(`/api/projects/${encodeURIComponent(id)}`, { method: "DELETE" }),
  rollbackProject: (id: string, revisionId: string) =>
    api<{ project: ModProject }>(`/api/projects/${encodeURIComponent(id)}/rollback`, { method: "POST", body: { revisionId } }),
  projectExportUrl: (id: string) => `/api/projects/${encodeURIComponent(id)}/export`,
  modInstalls: () => api<{ installs: ModInstallRecord[] }>("/api/mods/installed"),
  modStatus: (gameSlug?: string) =>
    api<ModManagerState>(`/api/mods/status${gameSlug ? `?gameSlug=${encodeURIComponent(gameSlug)}` : ""}`),
  modLoadOrder: (gameSlug: string) =>
    api<ModLoadOrderState>(`/api/mods/load-order?gameSlug=${encodeURIComponent(gameSlug)}`),
  setModLoadOrder: (gameSlug: string, order: string[]) =>
    api<ModLoadOrderState>("/api/mods/load-order", { method: "PUT", body: { gameSlug, order } }),
  resolveModConflict: (input: { gameSlug: string; conflictId: string; action: "disable-loser" | "keep-winner" }) =>
    api<{ state: ModManagerState; conflict: ModConflict }>("/api/mods/conflicts/resolve", { method: "POST", body: input }),

  orchestrations: (projectId?: string) =>
    api<{ orchestrations: Orchestration[] }>(`/api/orchestrations${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ""}`),
  createOrchestration: (
    projectId: string,
    input: {
      title?: string;
      prompt: string;
      agentId?: string;
      autoSplit?: boolean;
      tasks?: { title?: string; prompt: string; agentId?: string; role?: AgentRole; mode?: "agent" | "copy-to-agent"; files?: string[] }[];
    },
  ) => api<{ orchestration: OrchestrationDetail }>(`/api/projects/${encodeURIComponent(projectId)}/orchestrations`, { method: "POST", body: input }),
  orchestration: (id: string) => api<{ orchestration: OrchestrationDetail }>(`/api/orchestrations/${encodeURIComponent(id)}`),
  reviewOrchestrationTask: (orchId: string, taskId: string, action: "accept" | "reject", files?: string[]) =>
    api<{ orchestration: OrchestrationDetail }>(`/api/orchestrations/${encodeURIComponent(orchId)}/tasks/${encodeURIComponent(taskId)}/review`, {
      method: "POST",
      body: { action, files },
    }),
  mergeOrchestration: (orchId: string, input: { taskIds?: string[]; files?: Record<string, string[]>; strategy?: "fail-on-conflict" | "last-wins" }) =>
    api<{ orchestration: OrchestrationDetail }>(`/api/orchestrations/${encodeURIComponent(orchId)}/merge`, { method: "POST", body: input }),
  rollbackOrchestration: (orchId: string) =>
    api<{ orchestration: OrchestrationDetail }>(`/api/orchestrations/${encodeURIComponent(orchId)}/rollback`, { method: "POST" }),
  retryOrchestrationTask: (orchId: string, taskId: string) =>
    api<{ orchestration: OrchestrationDetail }>(`/api/orchestrations/${encodeURIComponent(orchId)}/tasks/${encodeURIComponent(taskId)}/retry`, { method: "POST" }),
  ensureOrchestrationBridge: (orchId: string, taskId: string) =>
    api<{ orchestration: OrchestrationDetail }>(`/api/orchestrations/${encodeURIComponent(orchId)}/tasks/${encodeURIComponent(taskId)}/bridge`, { method: "POST" }),
  cancelOrchestration: (orchId: string) =>
    api<{ orchestration: OrchestrationDetail }>(`/api/orchestrations/${encodeURIComponent(orchId)}/cancel`, { method: "POST" }),

  modCatalog: (params: ModCatalogQuery = {}) => {
    const q = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null && String(value).trim()) q.set(key, String(value));
    }
    const qs = q.toString();
    return api<ModCatalogResponse>(`/api/mod-catalog${qs ? `?${qs}` : ""}`);
  },
  modCatalogListing: (slug: string) => api<{ listing: ModListing }>(`/api/mod-catalog/${encodeURIComponent(slug)}`),
  publishModCatalog: (input: {
    projectId: string;
    listingId?: string;
    name?: string;
    description?: string;
    changelog?: string;
    gameVersion?: string;
    modVersion?: string;
    loader?: string;
    tags?: string[];
    categories?: string[];
    screenshots?: string[];
    previewImage?: string;
    installInstructions?: string;
    compatibility?: string[];
    sourceUrl?: string;
    license?: string;
    releaseNotes?: string;
    visibility?: "public" | "unlisted" | "private";
  }) => api<{ listing: ModListing }>("/api/mod-catalog/publish", { method: "POST", body: input }),
  verifyModCatalog: (slug: string) =>
    api<{ verification: { ok: boolean; expectedSha256: string; actualSha256: string; fileCount: number; warnings: string[]; checkedAt: string } }>(
      `/api/mod-catalog/${encodeURIComponent(slug)}/verify`,
      { method: "POST" },
    ),
  unpublishModCatalog: (slug: string) =>
    api<{ listing: ModListing }>(`/api/mod-catalog/${encodeURIComponent(slug)}/unpublish`, { method: "POST" }),
  deleteModCatalogListing: (slug: string) => api<{ ok: boolean }>(`/api/mod-catalog/${encodeURIComponent(slug)}`, { method: "DELETE" }),
  favoriteModCatalog: (slug: string, favorite?: boolean) =>
    api<{ listing: ModListing; favorite: boolean }>(`/api/mod-catalog/${encodeURIComponent(slug)}/favorite`, { method: "POST", body: { favorite } }),
  modCatalogHistory: () => api<{ downloads: ModDownloadRecord[] }>("/api/mod-catalog/history"),
  installModCatalog: (slug: string) =>
    api<{ project: ModProject; listing: ModListing }>(`/api/mod-catalog/${encodeURIComponent(slug)}/install`, { method: "POST" }),
  downloadModCatalog: async (slug: string) => {
    const headers = new Headers();
    const token = getSessionToken();
    if (token) headers.set("Authorization", `Bearer ${token}`);
    const res = await fetch(`/api/mod-catalog/${encodeURIComponent(slug)}/download`, { headers });
    if (!res.ok) {
      let code = `HTTP_${res.status}`;
      let message = `Download failed (${res.status})`;
      try {
        const data = (await res.json()) as { error?: { code?: string; message?: string } };
        if (data.error?.code) code = data.error.code;
        if (data.error?.message) message = data.error.message;
      } catch {
        /* ignore */
      }
      throw new ApiError(res.status, code, message);
    }
    const blob = await res.blob();
    const disposition = res.headers.get("Content-Disposition") || "";
    const match = /filename="([^"]+)"/i.exec(disposition);
    return {
      blob,
      fileName: match?.[1] || `${slug}.zip`,
      sha256: res.headers.get("x-mashforge-sha256") || "",
      version: res.headers.get("x-mashforge-version") || "",
      files: res.headers.get("x-mashforge-files") || "",
      executables: res.headers.get("x-mashforge-executables") || "",
    };
  },

  collabSessions: () => api<{ sessions: CollabSession[] }>("/api/collab/sessions"),
  ensureCollabSession: (projectId: string, title?: string) =>
    api<{ session: CollabSession }>(`/api/projects/${encodeURIComponent(projectId)}/collab`, { method: "POST", body: { title } }),
  collabSession: (projectId: string) => api<{ session: CollabSession }>(`/api/projects/${encodeURIComponent(projectId)}/collab`),
  collabSync: (projectId: string) => api<{ sync: CollabSyncState }>(`/api/projects/${encodeURIComponent(projectId)}/collab/sync`),
  inviteCollabMember: (projectId: string, input: { handle?: string; profileId?: string; role: CollabRole }) =>
    api<{ session: CollabSession }>(`/api/projects/${encodeURIComponent(projectId)}/collab/invite`, { method: "POST", body: input }),
  updateCollabMember: (projectId: string, memberId: string, role: CollabRole) =>
    api<{ session: CollabSession }>(`/api/projects/${encodeURIComponent(projectId)}/collab/members/${encodeURIComponent(memberId)}`, {
      method: "PATCH",
      body: { role },
    }),
  removeCollabMember: (projectId: string, memberId: string) =>
    api<{ session: CollabSession }>(`/api/projects/${encodeURIComponent(projectId)}/collab/members/${encodeURIComponent(memberId)}`, { method: "DELETE" }),
  createCollabProposal: (
    projectId: string,
    input: { title: string; description?: string; files: { path: string; content?: string; base64?: string; delete?: boolean }[] },
  ) => api<{ proposal: CollabProposal }>(`/api/projects/${encodeURIComponent(projectId)}/collab/proposals`, { method: "POST", body: input }),
  reviewCollabProposal: (proposalId: string, action: "approve" | "reject", note?: string) =>
    api<{ proposal: CollabProposal }>(`/api/collab/proposals/${encodeURIComponent(proposalId)}/review`, { method: "POST", body: { action, note } }),
  applyCollabProposal: (proposalId: string) =>
    api<{ proposal: CollabProposal; project: ModProject; session: CollabSession }>(`/api/collab/proposals/${encodeURIComponent(proposalId)}/apply`, { method: "POST" }),
  withdrawCollabProposal: (proposalId: string) =>
    api<{ proposal: CollabProposal }>(`/api/collab/proposals/${encodeURIComponent(proposalId)}/withdraw`, { method: "POST" }),

  aiProviders: () => api<{ providers: AIProviderConfig[]; settings: AISettings }>("/api/ai/providers"),
  createAIProvider: (input: Partial<AIProviderConfig> & { apiKey?: string; clearApiKey?: boolean }) =>
    api<{ provider: AIProviderConfig }>("/api/ai/providers", { method: "POST", body: input }),
  updateAIProvider: (id: string, input: Partial<AIProviderConfig> & { apiKey?: string; clearApiKey?: boolean }) =>
    api<{ provider: AIProviderConfig }>(`/api/ai/providers/${encodeURIComponent(id)}`, { method: "PATCH", body: input }),
  deleteAIProvider: (id: string) => api<{ ok: boolean }>(`/api/ai/providers/${encodeURIComponent(id)}`, { method: "DELETE" }),
  testAIProvider: (id: string) => api<AIProviderTestResult>(`/api/ai/providers/${encodeURIComponent(id)}/test`, { method: "POST" }),
  discoverModels: (params: { kind?: string; baseUrl?: string; providerId?: string } = {}) => {
    const q = new URLSearchParams();
    if (params.kind) q.set("kind", params.kind);
    if (params.baseUrl) q.set("baseUrl", params.baseUrl);
    if (params.providerId) q.set("providerId", params.providerId);
    const qs = q.toString();
    return api<AIModelDiscoveryResult>(`/api/ai/models${qs ? `?${qs}` : ""}`);
  },
  providerModels: (id: string) => api<AIModelDiscoveryResult>(`/api/ai/providers/${encodeURIComponent(id)}/models`, { method: "POST" }),
  aiSettings: () => api<{ settings: AISettings }>("/api/ai/settings"),
  updateAISettings: (input: Partial<AISettings>) => api<{ settings: AISettings }>("/api/ai/settings", { method: "PATCH", body: input }),
  agentRuns: (projectId: string) => api<{ runs: AgentRun[] }>(`/api/projects/${encodeURIComponent(projectId)}/agent/runs`),
  allAgentRuns: (projectId?: string) => api<{ runs: AgentRun[] }>(`/api/ai/runs${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ""}`),
  startAgentRun: (projectId: string, input: { prompt: string; providerId?: string; agentId?: string; role?: AgentRole }) =>
    api<{ run: AgentRun }>(`/api/projects/${encodeURIComponent(projectId)}/agent/runs`, { method: "POST", body: input }),
  agentRun: (id: string) => api<{ run: AgentRun }>(`/api/ai/runs/${encodeURIComponent(id)}`),
  cancelAgentRun: (id: string) => api<{ run: AgentRun }>(`/api/ai/runs/${encodeURIComponent(id)}/cancel`, { method: "POST" }),

  createInstructions: (input: { gameSlugs: string[]; mode: "mod" | "mash"; brief?: string; remixOf?: string | null }) =>
    api<CreateInstructions>("/api/create/instructions", { method: "POST", body: input }),
  createDraft: (input: DraftInput) => api<{ mashup: Mashup }>("/api/create/drafts", { method: "POST", body: input }),
  myMashups: () => api<{ items: Mashup[] }>("/api/my-mashups"),
  publishMashup: (slug: string) => api<{ mashup: Mashup }>(`/api/my-mashups/${encodeURIComponent(slug)}/publish`, { method: "POST" }),
  deleteMashup: (slug: string) => api<{ ok: boolean }>(`/api/my-mashups/${encodeURIComponent(slug)}`, { method: "DELETE" }),

  lobbies: (params: { mashup?: string; visibility?: "public" | "private" } = {}) => {
    const q = new URLSearchParams();
    if (params.mashup) q.set("mashup", params.mashup);
    if (params.visibility) q.set("visibility", params.visibility);
    const qs = q.toString();
    return api<{ lobbies: LobbySummary[] }>(`/api/lobbies${qs ? `?${qs}` : ""}`);
  },
  createLobby: (input: {
    mashupSlug: string;
    name?: string;
    visibility: "private" | "public";
    maxPlayers: number;
    region?: string;
    voiceEnabled?: boolean;
  }) => api<{ lobby: Lobby }>("/api/lobbies", { method: "POST", body: input }),
  lobby: (id: string) => api<{ lobby: Lobby }>(`/api/lobbies/${encodeURIComponent(id)}`),
  joinLobby: (input: { code?: string; lobbyId?: string }) =>
    api<{ lobby: Lobby }>("/api/lobbies/join", { method: "POST", body: input }),
  leaveLobby: (id: string) => api<{ ok: boolean }>(`/api/lobbies/${encodeURIComponent(id)}/leave`, { method: "POST" }),
  readyLobby: (id: string, ready: boolean) =>
    api<{ lobby: Lobby }>(`/api/lobbies/${encodeURIComponent(id)}/ready`, { method: "POST", body: { ready } }),
  startLobby: (id: string) =>
    api<{ lobby: Lobby; arenaId: string; mode?: "arena" | "game"; launch?: LaunchResult }>(`/api/lobbies/${encodeURIComponent(id)}/start`, { method: "POST" }),
  kickFromLobby: (id: string, playerId: string) =>
    api<{ lobby: Lobby }>(`/api/lobbies/${encodeURIComponent(id)}/kick`, { method: "POST", body: { playerId } }),
  patchLobby: (id: string, input: { visibility?: "private" | "public"; locked?: boolean; name?: string; maxPlayers?: number }) =>
    api<{ lobby: Lobby }>(`/api/lobbies/${encodeURIComponent(id)}`, { method: "PATCH", body: input }),
  chatLobby: (id: string, text: string) =>
    api<{ message: Lobby["chat"][number] }>(`/api/lobbies/${encodeURIComponent(id)}/chat`, { method: "POST", body: { text } }),
  voiceLobby: (id: string, input: { inVoice: boolean; muted?: boolean; deafened?: boolean }) =>
    api<{ lobby: Lobby }>(`/api/lobbies/${encodeURIComponent(id)}/voice`, { method: "POST", body: input }),
  inviteToLobby: (id: string, friendId: string) =>
    api<{ ok: boolean }>(`/api/lobbies/${encodeURIComponent(id)}/invite`, { method: "POST", body: { friendId } }),

  friends: () => api<{ friends: Friend[]; requests: FriendRequest[]; suggestions: Profile[] }>("/api/friends"),
  searchPlayers: (q: string) => api<{ players: PlayerSearchResult[] }>(`/api/players/search?q=${encodeURIComponent(q)}`),
  friendRequest: (identifier: string) => api<{ request: FriendRequest | null; friend?: Friend; target?: Friend }>("/api/friends/request", { method: "POST", body: { handle: identifier } }),
  acceptFriend: (id: string) => api<{ friend: Friend }>(`/api/friends/requests/${encodeURIComponent(id)}/accept`, { method: "POST" }),
  declineFriend: (id: string) => api<{ ok: boolean }>(`/api/friends/requests/${encodeURIComponent(id)}/decline`, { method: "POST" }),
  removeFriend: (id: string) => api<{ ok: boolean }>(`/api/friends/${encodeURIComponent(id)}`, { method: "DELETE" }),
  dm: (friendId: string) => api<{ messages: DMMessage[] }>(`/api/dm/${encodeURIComponent(friendId)}`),
  sendDm: (friendId: string, text: string) => api<{ message: DMMessage }>(`/api/dm/${encodeURIComponent(friendId)}`, { method: "POST", body: { text } }),

  notifications: () => api<{ notifications: Notification[] }>("/api/notifications"),
  readNotifications: (ids?: string[]) => api<{ ok: boolean }>("/api/notifications/read", { method: "POST", body: { ids } }),

  soloArena: (mashupSlug: string) => api<{ arenaId: string; state: ArenaState }>("/api/arena/solo", { method: "POST", body: { mashupSlug } }),
  arena: (id: string) => api<{ state: ArenaState }>(`/api/arena/${encodeURIComponent(id)}`),
  arenaInput: (id: string, input: ArenaInput) =>
    api<{ ok: boolean }>(`/api/arena/${encodeURIComponent(id)}/input`, { method: "POST", body: { input } }),
  arenaRestart: (id: string) => api<{ state: ArenaState }>(`/api/arena/${encodeURIComponent(id)}/restart`, { method: "POST" }),
  arenaLeave: (id: string) => api<{ ok: boolean }>(`/api/arena/${encodeURIComponent(id)}/leave`, { method: "POST" }),
};
