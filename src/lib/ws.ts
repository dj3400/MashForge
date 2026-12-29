import type { WsClientEvent, WsServerEvent } from "../../shared/types";

type Handler<T = unknown> = (payload: T) => void;
type StatusHandler = (status: "connecting" | "open" | "closed") => void;

export class MashForgeSocket {
  private ws: WebSocket | null = null;
  private profileId: string | null = null;
  private sessionToken: string | null = null;
  private handlers = new Map<string, Set<Handler>>();
  private statusHandlers = new Set<StatusHandler>();
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;
  private closedByUser = false;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private queued: WsClientEvent[] = [];
  status: "connecting" | "open" | "closed" = "closed";
  latency = 0;

  connect(profileId: string, sessionToken?: string | null) {
    this.profileId = profileId;
    this.sessionToken = sessionToken ?? null;
    this.closedByUser = false;
    this.reconnectAttempt = 0;
    this.open();
  }

  disconnect() {
    this.closedByUser = true;
    this.clearTimers();
    this.queued = [];
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        /* ignore */
      }
      this.ws = null;
    }
    this.setStatus("closed");
  }

  private wsUrl() {
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    return `${proto}//${location.host}/ws`;
  }

  private open() {
    if (!this.profileId || !this.sessionToken) return;
    this.clearTimers();
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        /* ignore */
      }
      this.ws = null;
    }
    this.setStatus("connecting");
    let ws: WebSocket;
    try {
      ws = new WebSocket(this.wsUrl(), ["mashforge", this.sessionToken]);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.reconnectAttempt = 0;
      this.setStatus("open");
      this.send({ type: "hello" });
      for (const evt of this.queued.splice(0)) this.send(evt);
      this.pingTimer = setInterval(() => {
        this.send({ type: "ping", t: Date.now() });
      }, 5000);
    };
    ws.onmessage = (event) => {
      if (this.ws !== ws) return;
      let msg: WsServerEvent;
      try {
        msg = JSON.parse(String(event.data)) as WsServerEvent;
      } catch {
        return;
      }
      if (msg.type === "pong") {
        this.latency = Math.max(0, Date.now() - msg.t);
        this.emit("latency", { latency: this.latency });
        return;
      }
      this.emit(msg.type, msg);
      this.emit("*", msg);
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.clearPing();
      this.setStatus("closed");
      if (!this.closedByUser) this.scheduleReconnect();
    };
    ws.onerror = () => {
      try {
        ws.close();
      } catch {
        /* ignore */
      }
    };
  }

  private scheduleReconnect() {
    if (this.closedByUser || !this.profileId) return;
    this.clearReconnect();
    const delay = Math.min(8000, 500 * 2 ** Math.min(this.reconnectAttempt, 4));
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => this.open(), delay);
  }

  private clearReconnect() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private clearPing() {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private clearTimers() {
    this.clearReconnect();
    this.clearPing();
  }

  private setStatus(status: "connecting" | "open" | "closed") {
    this.status = status;
    for (const h of this.statusHandlers) h(status);
  }

  on<T = unknown>(type: string, handler: Handler<T>): () => void {
    let set = this.handlers.get(type);
    if (!set) {
      set = new Set();
      this.handlers.set(type, set);
    }
    set.add(handler as Handler);
    return () => {
      set?.delete(handler as Handler);
    };
  }

  onStatus(handler: StatusHandler): () => void {
    this.statusHandlers.add(handler);
    handler(this.status);
    return () => this.statusHandlers.delete(handler);
  }

  private emit(type: string, payload: unknown) {
    const set = this.handlers.get(type);
    if (!set) return;
    for (const h of set) {
      try {
        h(payload);
      } catch (err) {
        console.error("ws handler error", type, err);
      }
    }
  }

  send(event: WsClientEvent) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        this.ws.send(JSON.stringify(event));
      } catch {
        /* ignore */
      }
    } else if (event.type !== "ping") {
      if (this.queued.length < 50) this.queued.push(event);
    }
  }
}

export const socket = new MashForgeSocket();
