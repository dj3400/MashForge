import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express, { type NextFunction, type Request, type Response } from "express";
import { AIManager } from "./ai";
import { AgentBridgeManager } from "./agentBridge";
import { ExternalAgentManager } from "./agents/manager";
import { ArenaManager } from "./arena";
import { AuthManager, clientAddress } from "./auth";
import { SERVER_VERSION } from "./fallbackSeed";
import type { ScanRoots } from "./gameScan";
import { HttpError } from "./http";
import { InstallManager } from "./installs";
import { LobbyManager } from "./lobbies";
import { ModManager } from "./mods";
import { ModStatusManager } from "./modManager";
import { Orchestrator } from "./agents/orchestrator";
import { ModCatalogManager } from "./modCatalog";
import { CollabManager } from "./collab";
import { VerificationManager } from "./verification";
import { rateLimit } from "./rateLimit";
import { createApiRouter } from "./routes";
import { Store } from "./store";
import { UploadManager } from "./uploads";
import { WsHub, type WsBridge } from "./ws";
import type { NetworkInfo } from "../shared/types";

export interface StartServerOptions {
  port?: number;
  host?: string;
  dataDir?: string;
  staticDir?: string;
  seedDir?: string;
  scanRoots?: ScanRoots;
  env?: NodeJS.ProcessEnv;
  quiet?: boolean;
}

export interface StartedServer {
  port: number;
  host: string;
  url: string;
  close: () => Promise<void>;
}

function isLoopbackHost(host: string): boolean {
  const h = host.toLowerCase();
  return h === "127.0.0.1" || h === "localhost" || h === "::1" || h === "[::1]";
}

function isLanHost(host: string): boolean {
  return host === "0.0.0.0" || host === "::" || !isLoopbackHost(host);
}

function listLanIps(host: string): string[] {
  if (!isLanHost(host)) return [];
  const ips: string[] = [];
  if (host !== "0.0.0.0" && host !== "::" && !isLoopbackHost(host)) ips.push(host);
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries || []) {
      const family = String(entry.family);
      if ((family !== "IPv4" && family !== "4") || entry.internal) continue;
      if (entry.address.startsWith("169.254.")) continue;
      if (!ips.includes(entry.address)) ips.push(entry.address);
    }
  }
  const score = (ip: string) =>
    ip.startsWith("192.168.") ? 0 : ip.startsWith("10.") ? 1 : /^172\.(1[6-9]|2\d|3[01])\./.test(ip) ? 2 : 3;
  return ips.sort((a, b) => score(a) - score(b));
}

function isAllowedOrigin(req: { headers: Record<string, string | string[] | undefined> }, origin: string, lanIps: string[] = []): boolean {
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  const hostHeader = String(req.headers.host ?? "").toLowerCase();
  if (hostHeader && parsed.host.toLowerCase() === hostHeader) return true;
  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const port = parsed.port || (parsed.protocol === "https:" ? "443" : "80");
  if (hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1") {
    if (port === "5180" || port === "5173") return true;
  }
  if (lanIps.length > 0 && lanIps.includes(hostname)) {
    if (port === "5180" || port === "5173" || (hostHeader && hostHeader.endsWith(`:${port}`))) return true;
  }
  const publicUrl = (process.env.MASHFORGE_PUBLIC_URL ?? "").trim();
  if (publicUrl) {
    try {
      if (new URL(publicUrl).origin === parsed.origin) return true;
    } catch {
      // ignore malformed public URL
    }
  }
  return false;
}

function errorHandler(err: unknown, _req: Request, res: Response, next: NextFunction): void {
  if (res.headersSent) {
    next(err);
    return;
  }
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: { code: err.code, message: err.message } });
    return;
  }
  const candidate = err as { type?: string; status?: number; message?: string } | null;
  if (candidate?.type === "entity.parse.failed") {
    res.status(400).json({ error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } });
    return;
  }
  if (candidate?.type === "entity.too.large") {
    res.status(413).json({ error: { code: "PAYLOAD_TOO_LARGE", message: "Request body is too large" } });
    return;
  }
  console.error("[mashforge] unhandled error", err);
  res.status(500).json({ error: { code: "INTERNAL", message: "Something went wrong" } });
}

export async function startServer(options: StartServerOptions = {}): Promise<StartedServer> {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const dataDir = path.resolve(
    options.dataDir ?? process.env.MASHFORGE_DATA_DIR ?? path.join(repoRoot, "data", "runtime"),
  );
  const seedDir = path.resolve(options.seedDir ?? process.env.MASHFORGE_SEED_DIR ?? path.join(repoRoot, "data", "seed"));
  const host = options.host ?? process.env.MASHFORGE_HOST ?? "127.0.0.1";
  const envPortRaw = process.env.MASHFORGE_PORT ?? process.env.PORT;
  const envPort = envPortRaw !== undefined && envPortRaw.trim() !== "" ? Number(envPortRaw) : NaN;
  const requestedPort = options.port ?? (Number.isFinite(envPort) ? envPort : 8787);

  const store = new Store({ dataDir, seedDir });
  await store.init();
  const auth = new AuthManager(store);

  const publicUrlRaw = (process.env.MASHFORGE_PUBLIC_URL ?? "").trim();
  const stunRaw = (process.env.MASHFORGE_STUN_URLS ?? "").trim();
  const stunUrls = stunRaw
    ? stunRaw.split(",").map((item) => item.trim()).filter(Boolean)
    : ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302", "stun:stun.cloudflare.com:3478"];
  const iceServers: NetworkInfo["iceServers"] = [{ urls: stunUrls }];
  const turnUrl = (process.env.MASHFORGE_TURN_URL ?? "").trim();
  if (turnUrl) {
    const turn: NetworkInfo["iceServers"][number] = {
      urls: turnUrl.split(",").map((s) => s.trim()).filter(Boolean),
    };
    const turnUser = process.env.MASHFORGE_TURN_USERNAME;
    const turnCred = process.env.MASHFORGE_TURN_CREDENTIAL;
    if (turnUser) turn.username = turnUser;
    if (turnCred) turn.credential = turnCred;
    iceServers.push(turn);
  }
  const network: NetworkInfo = {
    host,
    port: requestedPort,
    lanEnabled: isLanHost(host),
    lanIps: [],
    publicUrl: publicUrlRaw ? publicUrlRaw.replace(/\/+$/, "") : null,
    iceServers,
  };

  const bridge: WsBridge = {
    arenaInput: () => undefined,
    arenaLeave: () => undefined,
    getLobby: () => undefined,
    voiceJoin: () => undefined,
    voiceLeave: () => undefined,
    voiceSpeaking: () => undefined,
    canSignalVoice: () => false,
    lobbyList: () => [],
    profileConnected: () => undefined,
    profileDisconnected: () => undefined,
  };
  const hub = new WsHub(
    store,
    bridge,
    (token) => {
      const validated = auth.validateToken(token);
      return validated ? { profile: validated.profile, sessionId: validated.session.id } : null;
    },
    (req, origin) => isAllowedOrigin(req, origin, network.lanIps),
  );
  hub.setExtraOnline(store.bots().length);

  let lobbies: LobbyManager | undefined;
  const arena = new ArenaManager({
    store,
    hub,
    onEnded: (state) => lobbies?.handleArenaEnded(state),
    onClosed: (info) => lobbies?.handleArenaClosed(info),
    onRestarted: (state) => lobbies?.handleArenaRestarted(state),
  });
  lobbies = new LobbyManager({ store, hub, arena });
  lobbies.init();
  const installs = new InstallManager({ store, hub, dataDir });
  const mods = new ModManager({ store, dataDir, scanRoots: options.scanRoots });
  const ai = new AIManager({ store, hub, mods, scanRoots: options.scanRoots });
  const uploads = new UploadManager({ store, mods, dataDir });
  const agentBridge = new AgentBridgeManager({ store, mods, dataDir, hub });
  const agents = new ExternalAgentManager({ store, hub, mods, dataDir, bridge: agentBridge });
  const modStatus = new ModStatusManager({ store, mods, dataDir });
  const verification = new VerificationManager({ store, mods, dataDir, hub });
  const orchestrator = new Orchestrator({ store, hub, mods, agents, dataDir, bridge: agentBridge });
  agentBridge.setOnImportAccepted(async (task, importRecord) => {
    if (task.orchestrationId && task.orchestrationTaskId) {
      await orchestrator.handleBridgeImport(task, importRecord);
    }
  });
  const catalog = new ModCatalogManager({ store, mods, uploads, dataDir, hub });
  const collab = new CollabManager({ store, mods, hub });
  const timers = new Set<NodeJS.Timeout>();

  bridge.arenaInput = (profileId, arenaId, input) => {
    arena.handleInput(arenaId, profileId, input);
  };
  bridge.arenaLeave = (profileId, arenaId) => {
    arena.leave(arenaId, profileId);
  };
  bridge.getLobby = (lobbyId) => lobbies!.getLobby(lobbyId);
  bridge.voiceJoin = (profileId, lobbyId) => {
    lobbies!.voiceJoin(profileId, lobbyId);
  };
  bridge.voiceLeave = (profileId, lobbyId) => {
    lobbies!.voiceLeave(profileId, lobbyId);
  };
  bridge.voiceSpeaking = (profileId, lobbyId, speaking) => {
    lobbies!.setSpeaking(profileId, lobbyId, speaking);
  };
  bridge.canSignalVoice = (fromProfileId, toProfileId) => lobbies!.canSignalVoice(fromProfileId, toProfileId);
  bridge.lobbyList = (profileId) => lobbies!.listSummaries({ profileId });
  bridge.profileConnected = (profileId) => {
    lobbies!.handleConnect(profileId);
  };
  bridge.profileDisconnected = (profileId) => {
    lobbies!.handleDisconnect(profileId);
    arena.handleDisconnect(profileId);
  };

  const app = express();
  app.disable("x-powered-by");
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    next();
  });
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (!origin) {
      next();
      return;
    }
    if (!isAllowedOrigin(req, origin, network.lanIps)) {
      res.status(403).json({ error: { code: "ORIGIN_NOT_ALLOWED", message: "Request origin is not allowed" } });
      return;
    }
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, PUT, DELETE, OPTIONS");
    res.setHeader(
      "Access-Control-Allow-Headers",
      "Content-Type, Authorization, x-file-name, x-game-slug, x-adapter-id, x-install-root, x-project-id",
    );
    res.setHeader(
      "Access-Control-Expose-Headers",
      "Content-Disposition, x-mashforge-sha256, x-mashforge-version, x-mashforge-files, x-mashforge-executables",
    );
    res.setHeader("Access-Control-Max-Age", "600");
    if (req.method === "OPTIONS") {
      res.status(204).end();
      return;
    }
    next();
  });
  app.use("/api/uploads/inspect", express.raw({ type: () => true, limit: "200mb" }));
  app.use("/api/uploads/chunked/:id/chunk", express.raw({ type: () => true, limit: "16mb" }));
  app.use("/api/uploads/folder", express.json({ limit: "200mb" }));
  app.use("/api/projects/import", express.json({ limit: "150mb" }));
  app.use("/api/agent-bridge/tasks", express.json({ limit: "150mb" }));
  app.use("/api/projects", express.json({ limit: "25mb" }));
  app.use((req, res, next) => {
    if (req.path === "/api/uploads/inspect" || /^\/api\/uploads\/chunked\/[^/]+\/chunk$/.test(req.path)) {
      next();
      return;
    }
    express.json({ limit: "2mb" })(req, res, next);
  });
  app.use(
    "/api",
    rateLimit({
      windowMs: 60_000,
      max: 1500,
      key: (req) => clientAddress(req),
    }),
  );
  app.use(
    "/api",
    createApiRouter({
      store,
      auth,
      hub,
      lobbies,
      arena,
      installs,
      mods,
      ai,
      uploads,
      agents,
      modStatus,
      orchestrator,
      catalog,
      collab,
      agentBridge,
      verification,
      dataDir,
      version: SERVER_VERSION,
      scanRoots: options.scanRoots,
      scanEnv: options.env,
      timers,
      network,
    }),
  );
  // Host-only graceful shutdown used by scripts/online-host.mjs so the
  // shared server flushes its DB before exiting (Windows SIGTERM and
  // taskkill /F cannot guarantee that). Loopback only; if
  // MASHFORGE_HOST_TOKEN is set, the caller must send it as
  // x-mashforge-host-token.
  app.post("/api/host-shutdown", (req, res) => {
    const expected = (process.env.MASHFORGE_HOST_TOKEN || "").trim();
    const provided = String(req.header("x-mashforge-host-token") || "");
    const remote = String(req.socket?.remoteAddress || "");
    const loopback = remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1";
    if (!loopback || (expected && provided !== expected)) {
      res.status(403).json({ error: { code: "FORBIDDEN", message: "Host shutdown is only available to the local host process" } });
      return;
    }
    res.json({ ok: true, shuttingDown: true });
    setTimeout(() => {
      void (closeImpl ? closeImpl() : Promise.resolve()).finally(() => process.exit(0));
    }, 10).unref?.();
  });

  app.use("/api", (_req, res) => {
    res.status(404).json({ error: { code: "NOT_FOUND", message: "Endpoint not found" } });
  });
  let closeImpl: (() => Promise<void>) | null = null;

  const staticDir = options.staticDir ? path.resolve(options.staticDir) : null;
  if (staticDir && fs.existsSync(staticDir)) {
    app.use(express.static(staticDir, { index: "index.html", fallthrough: true }));
    app.use((req, res, next) => {
      if (req.method !== "GET" && req.method !== "HEAD") {
        next();
        return;
      }
      if (req.path.startsWith("/api") || req.path.startsWith("/ws")) {
        next();
        return;
      }
      const indexFile = path.join(staticDir, "index.html");
      if (fs.existsSync(indexFile)) {
        res.sendFile("index.html", { root: staticDir });
        return;
      }
      next();
    });
  }

  app.use((_req, res) => {
    res.status(404).json({ error: { code: "NOT_FOUND", message: "Not found" } });
  });
  app.use(errorHandler);

  const server = http.createServer(app);
  hub.attach(server);

  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error) => {
      server.off("listening", onListening);
      reject(err);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(requestedPort, host);
  });

  const address = server.address();
  const port = typeof address === "object" && address ? address.port : requestedPort;
  network.port = port;
  network.lanIps = listLanIps(host);
  const urlHost = host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host;
  const url = `http://${urlHost}:${port}`;

  let closing: Promise<void> | null = null;
  const close = (): Promise<void> => {
    if (closing) return closing;
    closing = (async () => {
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      lobbies!.close();
      arena.close();
      installs.cancelAll();
      agents.close();
      hub.close();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
      await store.close();
    })();
    return closing;
  };

  closeImpl = close;
  return { port, host, url, close };
}

const isMainModule = (() => {
  try {
    const entry = process.argv[1];
    if (!entry) return false;
    const self = fileURLToPath(import.meta.url);
    const a = path.resolve(entry);
    const b = path.resolve(self);
    return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
  } catch {
    return false;
  }
})();

if (isMainModule) {
  const autoStaticDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "dist");
  startServer({ staticDir: fs.existsSync(autoStaticDir) ? autoStaticDir : undefined })
    .then((started) => {
      console.log(`[mashforge] backend listening on ${started.url} (ws ${started.url.replace(/^http/, "ws")}/ws)`);
      const shutdown = () => {
        void started.close().then(() => process.exit(0));
      };
      process.once("SIGINT", shutdown);
      process.once("SIGTERM", shutdown);
    })
    .catch((err) => {
      console.error("[mashforge] failed to start server", err);
      process.exit(1);
    });
}
