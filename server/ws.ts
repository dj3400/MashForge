import type { IncomingMessage, Server as HttpServer } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import type { ArenaInput, Lobby, LobbySummary, Profile, WsServerEvent } from "../shared/types";
import { clientAddress } from "./auth";
import type { Store } from "./store";

export interface WsBridge {
  arenaInput(profileId: string, arenaId: string, input: ArenaInput): void;
  arenaLeave(profileId: string, arenaId: string): void;
  getLobby(lobbyId: string): Lobby | undefined;
  voiceJoin(profileId: string, lobbyId: string): void;
  voiceLeave(profileId: string, lobbyId: string): void;
  voiceSpeaking(profileId: string, lobbyId: string, speaking: boolean): void;
  canSignalVoice(fromProfileId: string, toProfileId: string): boolean;
  lobbyList(profileId?: string): LobbySummary[];
  profileConnected(profileId: string): void;
  profileDisconnected(profileId: string): void;
}

interface ClientState {
  ws: WebSocket;
  profileId: string | null;
  sessionId: string | null;
  subscribed: Set<string>;
  voiceLobbies: Set<string>;
  alive: boolean;
}

export interface WsAuthResult {
  profile: Profile;
  sessionId?: string | null;
}

export function sanitizeArenaInput(raw: unknown): ArenaInput {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    up: Boolean(obj.up),
    down: Boolean(obj.down),
    left: Boolean(obj.left),
    right: Boolean(obj.right),
    dash: Boolean(obj.dash),
  };
}

export class WsHub {
  private readonly store: Store;
  private readonly bridge: WsBridge;
  private readonly authenticateToken: (token: string) => WsAuthResult | null;
  private readonly checkOrigin?: (req: IncomingMessage, origin: string) => boolean;
  private readonly wss: WebSocketServer;
  private readonly clients = new Map<WebSocket, ClientState>();
  private readonly byProfile = new Map<string, Set<WebSocket>>();
  private readonly lobbySubs = new Map<string, Set<WebSocket>>();
  private readonly connectionsByIp = new Map<string, number>();
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private extraOnline = 0;
  private attached = false;

  constructor(
    store: Store,
    bridge: WsBridge,
    authenticateToken?: (token: string) => WsAuthResult | Profile | null,
    checkOrigin?: (req: IncomingMessage, origin: string) => boolean,
  ) {
    this.store = store;
    this.bridge = bridge;
    this.checkOrigin = checkOrigin;
    this.authenticateToken = (token) => {
      if (!authenticateToken) return null;
      const result = authenticateToken(token);
      if (!result) return null;
      if ("profile" in result) return result;
      return { profile: result, sessionId: null };
    };
    this.wss = new WebSocketServer({
      noServer: true,
      maxPayload: 256 * 1024,
      handleProtocols: (protocols) => (protocols.has("mashforge") ? "mashforge" : false),
    });
  }

  setExtraOnline(count: number): void {
    this.extraOnline = Math.max(0, count);
  }

  attach(server: HttpServer): void {
    if (this.attached) return;
    this.attached = true;
    this.heartbeatTimer = setInterval(() => {
      for (const [ws, state] of this.clients.entries()) {
        if (!state.alive) {
          try {
            ws.terminate();
          } catch {
            // ignore
          }
          continue;
        }
        state.alive = false;
        try {
          ws.ping();
        } catch {
          try {
            ws.terminate();
          } catch {
            // ignore
          }
        }
      }
    }, 25_000);
    this.heartbeatTimer.unref?.();

    server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      let pathname = "";
      let token: string | null = null;
      try {
        const url = new URL(req.url ?? "/", "http://localhost");
        pathname = url.pathname;
        const protocols = String(req.headers["sec-websocket-protocol"] ?? "")
          .split(",")
          .map((item) => item.trim())
          .filter(Boolean);
        if (protocols[0] === "mashforge" && protocols[1]) token = protocols[1];
      } catch {
        socket.destroy();
        return;
      }
      if (pathname !== "/ws" && pathname !== "/ws/") {
        socket.destroy();
        return;
      }
      const origin = req.headers.origin;
      if (origin && this.checkOrigin && !this.checkOrigin(req, origin)) {
        socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
        socket.destroy();
        return;
      }
      if (!token) {
        socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
        socket.destroy();
        return;
      }
      const authResult = this.authenticateToken(token);
      if (!authResult) {
        socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
        socket.destroy();
        return;
      }
      const profileId = authResult.profile.id;
      const sessionId = authResult.sessionId ?? null;
      const ip = clientAddress(req);
      const active = this.connectionsByIp.get(ip) || 0;
      if (active >= 50) {
        socket.destroy();
        return;
      }
      socket.on("error", () => undefined);
      try {
        this.wss.handleUpgrade(req, socket, head, (ws) => {
          this.connectionsByIp.set(ip, (this.connectionsByIp.get(ip) || 0) + 1);
          ws.once("close", () => {
            const next = (this.connectionsByIp.get(ip) || 1) - 1;
            if (next <= 0) this.connectionsByIp.delete(ip);
            else this.connectionsByIp.set(ip, next);
          });
          this.handleConnection(ws, profileId, sessionId);
        });
      } catch {
        socket.destroy();
      }
    });
  }

  private handleConnection(ws: WebSocket, authenticatedProfileId: string | null, sessionId: string | null): void {
    const state: ClientState = {
      ws,
      profileId: null,
      sessionId,
      subscribed: new Set(),
      voiceLobbies: new Set(),
      alive: true,
    };
    this.clients.set(ws, state);
    ws.on("pong", () => {
      state.alive = true;
    });
    ws.on("message", (data) => {
      state.alive = true;
      this.handleMessage(state, data);
    });
    ws.on("close", () => {
      this.handleClose(state);
    });
    ws.on("error", () => {
      try {
        ws.terminate();
      } catch {
        // ignore
      }
    });

    if (authenticatedProfileId) {
      const profile = this.store.findProfile(authenticatedProfileId);
      if (profile) {
        this.bindProfile(state, profile.id);
      } else {
        this.sendToSocket(ws, { type: "error", code: "NO_PROFILE", message: "Unknown profile" } as unknown as WsServerEvent);
      }
    }
  }

  private bindProfile(state: ClientState, profileId: string): void {
    if (state.profileId === profileId) {
      this.sendToSocket(state.ws, { type: "hello", profileId, online: this.onlineCount() });
      return;
    }
    if (state.profileId) this.unbindProfile(state, state.profileId);
    state.profileId = profileId;
    let set = this.byProfile.get(profileId);
    if (!set) {
      set = new Set();
      this.byProfile.set(profileId, set);
    }
    set.add(state.ws);

    const profile = this.store.findProfile(profileId);
    if (profile && !profile.isBot) {
      profile.status = profile.currentLobbyId ? "in-lobby" : "online";
      this.store.scheduleSave();
    }

    this.sendToSocket(state.ws, { type: "hello", profileId, online: this.onlineCount() });
    this.sendToSocket(state.ws, { type: "lobby:list", lobbies: this.bridge.lobbyList(profileId) });
    this.bridge.profileConnected(profileId);
    if (profile && !profile.isBot) {
      this.broadcast({
        type: "presence:update",
        profileId,
        status: profile.status ?? "online",
        currentLobbyId: profile.currentLobbyId ?? null,
      });
    }
  }

  private unbindProfile(state: ClientState, profileId: string): void {
    const set = this.byProfile.get(profileId);
    if (set) {
      set.delete(state.ws);
      if (set.size === 0) this.byProfile.delete(profileId);
    }
    state.profileId = null;
  }

  private handleClose(state: ClientState): void {
    this.clients.delete(state.ws);
    for (const lobbyId of state.subscribed) {
      const subs = this.lobbySubs.get(lobbyId);
      if (subs) {
        subs.delete(state.ws);
        if (subs.size === 0) this.lobbySubs.delete(lobbyId);
      }
    }
    state.subscribed.clear();
    const profileId = state.profileId;
    const voiceLobbies = [...state.voiceLobbies];
    state.voiceLobbies.clear();
    if (!profileId) return;
    this.unbindProfile(state, profileId);
    // If this specific tab/socket was in voice and no other socket for this profile is in that voice lobby, leave voice cleanly.
    if (voiceLobbies.length > 0) {
      const remaining = this.byProfile.get(profileId);
      for (const lobbyId of voiceLobbies) {
        let stillInVoiceOnAnotherTab = false;
        if (remaining) {
          for (const otherWs of remaining) {
            if (this.clients.get(otherWs)?.voiceLobbies.has(lobbyId)) {
              stillInVoiceOnAnotherTab = true;
              break;
            }
          }
        }
        if (!stillInVoiceOnAnotherTab) this.bridge.voiceLeave(profileId, lobbyId);
      }
    }
    if (this.byProfile.has(profileId)) return;

    const profile = this.store.findProfile(profileId);
    if (profile && !profile.isBot) {
      profile.status = "offline";
      this.store.scheduleSave();
      this.broadcast({
        type: "presence:update",
        profileId,
        status: "offline",
        currentLobbyId: profile.currentLobbyId ?? null,
      });
    }
    this.bridge.profileDisconnected(profileId);
  }

  private handleMessage(state: ClientState, raw: unknown): void {
    let msg: Record<string, unknown>;
    try {
      const parsed = JSON.parse(String(raw)) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
      msg = parsed as Record<string, unknown>;
    } catch {
      return;
    }
    const type = typeof msg.type === "string" ? msg.type : "";
    switch (type) {
      case "hello": {
        if (state.profileId) {
          this.sendToSocket(state.ws, { type: "hello", profileId: state.profileId, online: this.onlineCount() });
          return;
        }
        this.sendToSocket(state.ws, { type: "error", code: "UNAUTHENTICATED", message: "WebSocket authentication required" } as unknown as WsServerEvent);
        return;
      }
      case "ping": {
        const t = typeof msg.t === "number" ? msg.t : Date.now();
        this.sendToSocket(state.ws, { type: "pong", t });
        return;
      }
      case "lobby:subscribe": {
        const profileId = state.profileId;
        const lobbyId = typeof msg.lobbyId === "string" ? msg.lobbyId : "";
        if (!profileId || !lobbyId) return;
        const lobby = this.bridge.getLobby(lobbyId);
        if (lobby && lobby.visibility === "private" && !lobby.players.some((p) => p.id === profileId)) {
          this.sendToSocket(state.ws, { type: "error", code: "FORBIDDEN", message: "Not authorized to subscribe to private lobby" } as unknown as WsServerEvent);
          return;
        }
        state.subscribed.add(lobbyId);
        let subs = this.lobbySubs.get(lobbyId);
        if (!subs) {
          subs = new Set();
          this.lobbySubs.set(lobbyId, subs);
        }
        subs.add(state.ws);
        if (lobby) this.sendToSocket(state.ws, { type: "lobby:update", lobby });
        return;
      }
      case "lobby:unsubscribe": {
        const lobbyId = typeof msg.lobbyId === "string" ? msg.lobbyId : "";
        if (!lobbyId) return;
        state.subscribed.delete(lobbyId);
        const subs = this.lobbySubs.get(lobbyId);
        if (subs) {
          subs.delete(state.ws);
          if (subs.size === 0) this.lobbySubs.delete(lobbyId);
        }
        return;
      }
      case "arena:input": {
        const profileId = state.profileId;
        const arenaId = typeof msg.arenaId === "string" ? msg.arenaId : "";
        if (!profileId || !arenaId) return;
        this.bridge.arenaInput(profileId, arenaId, sanitizeArenaInput(msg.input));
        return;
      }
      case "arena:leave": {
        const profileId = state.profileId;
        const arenaId = typeof msg.arenaId === "string" ? msg.arenaId : "";
        if (!profileId || !arenaId) return;
        this.bridge.arenaLeave(profileId, arenaId);
        return;
      }
      case "voice:join": {
        const profileId = state.profileId;
        const lobbyId = typeof msg.lobbyId === "string" ? msg.lobbyId : "";
        if (!profileId || !lobbyId) return;
        state.voiceLobbies.add(lobbyId);
        this.bridge.voiceJoin(profileId, lobbyId);
        return;
      }
      case "voice:leave": {
        const profileId = state.profileId;
        const lobbyId = typeof msg.lobbyId === "string" ? msg.lobbyId : "";
        if (!profileId || !lobbyId) return;
        state.voiceLobbies.delete(lobbyId);
        this.bridge.voiceLeave(profileId, lobbyId);
        return;
      }
      case "voice:signal": {
        const profileId = state.profileId;
        const to = typeof msg.to === "string" ? msg.to : "";
        if (!profileId || !to) return;
        if (!this.bridge.canSignalVoice(profileId, to)) return;
        this.sendToProfile(to, { type: "voice:signal", from: profileId, to, data: msg.data });
        return;
      }
      case "voice:speaking": {
        const profileId = state.profileId;
        const lobbyId = typeof msg.lobbyId === "string" ? msg.lobbyId : "";
        if (!profileId || !lobbyId) return;
        this.bridge.voiceSpeaking(profileId, lobbyId, Boolean(msg.speaking));
        return;
      }
      default:
        return;
    }
  }

  // ---- sending helpers ----

  sendToSocket(ws: WebSocket, event: WsServerEvent): void {
    if (ws.readyState !== WebSocket.OPEN) return;
    try {
      ws.send(JSON.stringify(event));
    } catch {
      // ignore send failures
    }
  }

  sendToProfile(profileId: string, event: WsServerEvent): void {
    const set = this.byProfile.get(profileId);
    if (!set || set.size === 0) return;
    const data = JSON.stringify(event);
    for (const ws of set) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      try {
        ws.send(data);
      } catch {
        // ignore
      }
    }
  }

  sendToProfiles(profileIds: Iterable<string>, event: WsServerEvent): void {
    const data = JSON.stringify(event);
    const sent = new Set<WebSocket>();
    for (const profileId of profileIds) {
      const set = this.byProfile.get(profileId);
      if (!set) continue;
      for (const ws of set) {
        if (sent.has(ws) || ws.readyState !== WebSocket.OPEN) continue;
        sent.add(ws);
        try {
          ws.send(data);
        } catch {
          // ignore
        }
      }
    }
  }

  broadcast(event: WsServerEvent): void {
    const data = JSON.stringify(event);
    for (const ws of this.clients.keys()) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      try {
        ws.send(data);
      } catch {
        // ignore
      }
    }
  }

  sendToLobby(lobbyId: string, playerIds: Iterable<string>, event: WsServerEvent): void {
    const targets = new Set<WebSocket>();
    const subs = this.lobbySubs.get(lobbyId);
    if (subs) {
      for (const ws of subs) targets.add(ws);
    }
    for (const profileId of playerIds) {
      const set = this.byProfile.get(profileId);
      if (!set) continue;
      for (const ws of set) targets.add(ws);
    }
    if (targets.size === 0) return;
    const data = JSON.stringify(event);
    for (const ws of targets) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      try {
        ws.send(data);
      } catch {
        // ignore
      }
    }
  }

  unsubscribeProfileFromLobby(lobbyId: string, profileId: string): void {
    const set = this.byProfile.get(profileId);
    const subs = this.lobbySubs.get(lobbyId);
    if (!set || !subs) return;
    for (const ws of set) {
      subs.delete(ws);
      const state = this.clients.get(ws);
      if (state) state.subscribed.delete(lobbyId);
    }
    if (subs.size === 0) this.lobbySubs.delete(lobbyId);
  }

  broadcastPresence(profileId: string): void {
    const profile = this.store.findProfile(profileId);
    if (!profile || profile.isBot) return;
    this.broadcast({
      type: "presence:update",
      profileId,
      status: profile.status ?? "online",
      currentLobbyId: profile.currentLobbyId ?? null,
    });
  }

  isOnline(profileId: string): boolean {
    return this.byProfile.has(profileId);
  }

  onlineCount(): number {
    return this.byProfile.size + this.extraOnline;
  }

  connectionCount(): number {
    return this.clients.size;
  }

  onlineProfileCount(): number {
    return this.byProfile.size;
  }

  connectedProfileIds(): string[] {
    return [...this.byProfile.keys()];
  }

  disconnectSession(sessionId: string): void {
    for (const [ws, state] of this.clients.entries()) {
      if (state.sessionId === sessionId) {
        try {
          ws.close(4001, "Session revoked");
        } catch {
          try {
            ws.terminate();
          } catch {
            // ignore
          }
        }
      }
    }
  }

  disconnectProfileSessions(profileId: string, exceptSessionId?: string): void {
    const set = this.byProfile.get(profileId);
    if (!set) return;
    for (const ws of [...set]) {
      const state = this.clients.get(ws);
      if (exceptSessionId && state?.sessionId === exceptSessionId) continue;
      try {
        ws.close(4001, "Session revoked");
      } catch {
        try {
          ws.terminate();
        } catch {
          // ignore
        }
      }
    }
  }

  close(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    for (const ws of this.clients.keys()) {
      try {
        ws.terminate();
      } catch {
        // ignore
      }
    }
    this.clients.clear();
    this.byProfile.clear();
    this.lobbySubs.clear();
    try {
      this.wss.close();
    } catch {
      // ignore
    }
  }
}
