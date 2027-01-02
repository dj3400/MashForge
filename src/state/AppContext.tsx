import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type {
  DMMessage,
  Friend,
  FriendRequest,
  InstallProgress,
  InstallRecord,
  LaunchResponse,
  Lobby,
  LobbySummary,
  NetworkInfo,
  Notification,
  Profile,
  Settings,
} from "../../shared/types";
import { apiClient, ApiError, getProfileId, getSessionToken, setProfileId, setSessionToken } from "../lib/api";
import { socket } from "../lib/ws";

export interface ToastItem {
  id: string;
  kind: "info" | "success" | "error" | "warn";
  title: string;
  text?: string;
  link?: string;
  linkLabel?: string;
}

interface AppContextValue {
  booting: boolean;
  profile: Profile | null;
  profiles: Profile[];
  settings: Settings;
  notifications: Notification[];
  unreadNotifications: number;
  installs: InstallRecord[];
  installProgress: Record<string, InstallProgress>;
  favorites: string[];
  recent: { slug: string; playedAt: string }[];
  friends: Friend[];
  requests: FriendRequest[];
  suggestions: Profile[];
  lobbies: LobbySummary[];
  activeLobby: Lobby | null;
  dmThreads: Record<string, DMMessage[]>;
  dmUnread: Record<string, number>;
  activeDmFriendId: string | null;
  wsStatus: "connecting" | "open" | "closed";
  latency: number;
  onlineCount: number;
  networkInfo: NetworkInfo | null;
  toasts: ToastItem[];
  setActiveDmFriendId: (id: string | null) => void;
  createProfile: (input: { name: string; handle?: string; avatarColor?: string; avatarEmoji?: string; password?: string }) => Promise<Profile>;
  login: (input: { handle: string; password: string; deviceName?: string }) => Promise<Profile>;
  switchProfile: (id: string) => Promise<void>;
  signOut: () => void;
  refreshMe: () => Promise<void>;
  updateProfile: (input: Partial<Pick<Profile, "name" | "handle" | "avatarColor" | "avatarEmoji" | "bio">>) => Promise<void>;
  updateSettings: (input: Partial<Settings>) => Promise<void>;
  refreshLibrary: () => Promise<void>;
  refreshFriends: () => Promise<void>;
  refreshLobbies: () => Promise<void>;
  refreshNotifications: () => Promise<void>;
  markNotificationsRead: (ids?: string[]) => Promise<void>;
  installMashup: (slug: string) => Promise<void>;
  uninstallMashup: (slug: string) => Promise<void>;
  updateMashup: (slug: string) => Promise<void>;
  toggleFavorite: (slug: string) => Promise<void>;
  launchMashup: (slug: string, lobbyId?: string | null) => Promise<LaunchResponse>;
  setActiveLobby: (lobby: Lobby | null) => void;
  loadDm: (friendId: string) => Promise<void>;
  sendDm: (friendId: string, text: string) => Promise<void>;
  toast: (t: Omit<ToastItem, "id">) => void;
  dismissToast: (id: string) => void;
}

const DEFAULT_SETTINGS: Settings = {
  overlay: true,
  reduceMotion: false,
  sidebarCollapsed: false,
  region: "auto",
  defaultMaxPlayers: 16,
  demoLibrary: true,
  autoScan: true,
  sounds: true,
};

const AppContext = createContext<AppContextValue | null>(null);

export function AppProvider({ children }: { children: ReactNode }) {
  const [booting, setBooting] = useState(true);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [installs, setInstalls] = useState<InstallRecord[]>([]);
  const [installProgress, setInstallProgress] = useState<Record<string, InstallProgress>>({});
  const [favorites, setFavorites] = useState<string[]>([]);
  const [recent, setRecent] = useState<{ slug: string; playedAt: string }[]>([]);
  const [friends, setFriends] = useState<Friend[]>([]);
  const [requests, setRequests] = useState<FriendRequest[]>([]);
  const [suggestions, setSuggestions] = useState<Profile[]>([]);
  const [lobbies, setLobbies] = useState<LobbySummary[]>([]);
  const [activeLobby, setActiveLobbyState] = useState<Lobby | null>(null);
  const [dmThreads, setDmThreads] = useState<Record<string, DMMessage[]>>({});
  const [dmUnread, setDmUnread] = useState<Record<string, number>>({});
  const [activeDmFriendId, setActiveDmFriendId] = useState<string | null>(null);
  const [wsStatus, setWsStatus] = useState<"connecting" | "open" | "closed">("closed");
  const [latency, setLatency] = useState(0);
  const [onlineCount, setOnlineCount] = useState(0);
  const [networkInfo, setNetworkInfo] = useState<NetworkInfo | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const activeDmRef = useRef<string | null>(null);
  const profileRef = useRef<Profile | null>(null);
  const activeLobbyRef = useRef<Lobby | null>(null);
  const friendsRef = useRef<Friend[]>([]);
  const installProgressRef = useRef<Record<string, InstallProgress>>({});

  useEffect(() => {
    activeDmRef.current = activeDmFriendId;
  }, [activeDmFriendId]);
  useEffect(() => {
    profileRef.current = profile;
  }, [profile]);
  useEffect(() => {
    activeLobbyRef.current = activeLobby;
  }, [activeLobby]);
  useEffect(() => {
    friendsRef.current = friends;
  }, [friends]);
  useEffect(() => {
    installProgressRef.current = installProgress;
  }, [installProgress]);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const toast = useCallback(
    (t: Omit<ToastItem, "id">) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setToasts((prev) => [...prev.slice(-3), { ...t, id }]);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((x) => x.id !== id));
      }, 5200);
    },
    [],
  );

  const refreshMe = useCallback(async () => {
    const data = await apiClient.me();
    setProfile(data.profile);
    setSettings({ ...DEFAULT_SETTINGS, ...data.settings });
    setNotifications(data.notifications || []);
  }, []);

  const refreshLibrary = useCallback(async () => {
    try {
      const data = await apiClient.library();
      setInstalls(data.installs || []);
      setFavorites(data.favorites || []);
      setRecent(data.recent || []);
    } catch {
      /* ignore */
    }
  }, []);

  const refreshFriends = useCallback(async () => {
    try {
      const data = await apiClient.friends();
      setFriends(data.friends || []);
      setRequests(data.requests || []);
      setSuggestions(data.suggestions || []);
    } catch {
      /* ignore */
    }
  }, []);

  const refreshLobbies = useCallback(async () => {
    try {
      const data = await apiClient.lobbies({ visibility: "public" });
      setLobbies(data.lobbies || []);
    } catch {
      /* ignore */
    }
  }, []);

  const refreshNotifications = useCallback(async () => {
    try {
      const data = await apiClient.notifications();
      setNotifications(data.notifications || []);
    } catch {
      /* ignore */
    }
  }, []);

  const markNotificationsRead = useCallback(async (ids?: string[]) => {
    setNotifications((prev) => prev.map((n) => (!ids || ids.includes(n.id) ? { ...n, read: true } : n)));
    try {
      await apiClient.readNotifications(ids);
    } catch {
      /* ignore */
    }
  }, []);

  const bootstrap = useCallback(
    async (pid: string) => {
      setBooting(true);
      try {
        const data = await apiClient.me();
        setProfile(data.profile);
        setSettings({ ...DEFAULT_SETTINGS, ...data.settings });
        setNotifications(data.notifications || []);
        socket.connect(pid, getSessionToken());
        await Promise.all([refreshLibrary(), refreshFriends(), refreshLobbies()]);
      } catch (err) {
        if (err instanceof ApiError && (err.status === 401 || err.status === 404 || err.code === "NO_PROFILE" || err.code === "INVALID_SESSION" || err.code === "UNAUTHENTICATED")) {
          setSessionToken(null);
          setProfileId(null);
          setProfile(null);
        } else {
          console.error("bootstrap failed", err);
          toast({ kind: "error", title: "Could not reach the MashForge server", text: "Make sure the MashForge server is running, then reload." });
        }
      } finally {
        setBooting(false);
      }
    },
    [refreshFriends, refreshLibrary, refreshLobbies, toast],
  );

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const list = await apiClient.profiles();
        if (!cancelled) setProfiles(list.profiles || []);
      } catch {
        /* ignore */
      }
      try {
        const net = await apiClient.network();
        if (!cancelled) setNetworkInfo(net);
      } catch {
        /* ignore */
      }
      const pid = getProfileId();
      if (pid) {
        if (!getSessionToken()) {
          try {
            const claimed = await apiClient.localSignIn(pid);
            setSessionToken(claimed.sessionToken);
          } catch {
            setProfileId(null);
            setBooting(false);
            return;
          }
        }
        await bootstrap(pid);
      } else {
        setBooting(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const createProfile = useCallback(
    async (input: { name: string; handle?: string; avatarColor?: string; avatarEmoji?: string; password?: string }) => {
      const data = await apiClient.createProfile(input);
      setSessionToken(data.sessionToken);
      setProfileId(data.profile.id);
      setProfiles((prev) => [...prev.filter((p) => p.id !== data.profile.id), data.profile]);
      await bootstrap(data.profile.id);
      return data.profile;
    },
    [bootstrap],
  );

  const login = useCallback(
    async (input: { handle: string; password: string; deviceName?: string }) => {
      const data = await apiClient.login(input);
      setSessionToken(data.sessionToken);
      setProfileId(data.profile.id);
      setProfiles((prev) => [...prev.filter((p) => p.id !== data.profile.id), data.profile]);
      await bootstrap(data.profile.id);
      return data.profile;
    },
    [bootstrap],
  );

  const switchProfile = useCallback(
    async (id: string) => {
      const claimed = await apiClient.localSignIn(id);
      socket.disconnect();
      setSessionToken(claimed.sessionToken);
      setProfileId(id);
      setActiveLobbyState(null);
      setDmThreads({});
      setDmUnread({});
      setActiveDmFriendId(null);
      await bootstrap(id);
    },
    [bootstrap],
  );

  const signOut = useCallback(() => {
    if (getSessionToken()) {
      void apiClient.logout().catch(() => undefined);
    }
    socket.disconnect();
    setSessionToken(null);
    setProfileId(null);
    setProfile(null);
    setInstalls([]);
    setFavorites([]);
    setRecent([]);
    setFriends([]);
    setRequests([]);
    setSuggestions([]);
    setLobbies([]);
    setActiveLobbyState(null);
    setDmThreads({});
    setDmUnread({});
    setActiveDmFriendId(null);
    setNotifications([]);
    setInstallProgress({});
    setOnlineCount(0);
    setLatency(0);
  }, []);

  const updateProfile = useCallback(async (input: Partial<Pick<Profile, "name" | "handle" | "avatarColor" | "avatarEmoji" | "bio">>) => {
    const data = await apiClient.updateMe(input);
    setProfile(data.profile);
    setProfiles((prev) => prev.map((p) => (p.id === data.profile.id ? data.profile : p)));
  }, []);

  const updateSettings = useCallback(async (input: Partial<Settings>) => {
    setSettings((prev) => ({ ...prev, ...input }));
    try {
      const data = await apiClient.updateSettings(input);
      setSettings((prev) => ({ ...DEFAULT_SETTINGS, ...data.settings }));
    } catch (err) {
      toast({ kind: "error", title: "Could not save settings", text: err instanceof Error ? err.message : undefined });
    }
  }, [toast]);

  const installMashup = useCallback(
    async (slug: string) => {
      setInstallProgress((prev) => ({
        ...prev,
        [slug]: { slug, status: "installing", progress: 2, step: "Checking game files" },
      }));
      try {
        const res = await apiClient.install(slug);
        if (res.install?.status === "installed") {
          setInstalls((prev) => [...prev.filter((i) => i.slug !== slug), res.install]);
          setInstallProgress((prev) => {
            const next = { ...prev };
            delete next[slug];
            return next;
          });
        }
      } catch (err) {
        setInstallProgress((prev) => {
          const next = { ...prev };
          delete next[slug];
          return next;
        });
        toast({ kind: "error", title: "Install failed", text: err instanceof Error ? err.message : undefined });
        throw err;
      }
    },
    [toast],
  );

  const uninstallMashup = useCallback(
    async (slug: string) => {
      try {
        await apiClient.uninstall(slug);
        setInstalls((prev) => prev.filter((i) => i.slug !== slug));
        toast({ kind: "success", title: "Mashup removed", text: "Your game files were restored to their original state." });
      } catch (err) {
        toast({ kind: "error", title: "Uninstall failed", text: err instanceof Error ? err.message : undefined });
      }
    },
    [toast],
  );

  const updateMashup = useCallback(
    async (slug: string) => {
      try {
        await apiClient.updateInstall(slug);
        setInstallProgress((prev) => ({
          ...prev,
          [slug]: { slug, status: "installing", progress: 2, step: "Checking game files" },
        }));
      } catch (err) {
        toast({ kind: "error", title: "Update failed", text: err instanceof Error ? err.message : undefined });
      }
    },
    [toast],
  );

  const toggleFavorite = useCallback(async (slug: string) => {
    const isFav = favorites.includes(slug);
    setFavorites((prev) => (isFav ? prev.filter((s) => s !== slug) : [...prev, slug]));
    try {
      const data = await apiClient.favorite(slug, !isFav);
      setFavorites(data.favorites || []);
    } catch {
      setFavorites((prev) => (isFav ? [...prev, slug] : prev.filter((s) => s !== slug)));
    }
  }, [favorites]);

  const launchMashup = useCallback(async (slug: string, lobbyId?: string | null) => {
    const data = await apiClient.launch(slug, lobbyId);
    setRecent((prev) => [{ slug, playedAt: new Date().toISOString() }, ...prev.filter((r) => r.slug !== slug)].slice(0, 20));
    return data;
  }, []);

  const setActiveLobby = useCallback((lobby: Lobby | null) => {
    setActiveLobbyState(lobby);
  }, []);

  const loadDm = useCallback(async (friendId: string) => {
    try {
      const data = await apiClient.dm(friendId);
      setDmThreads((prev) => ({ ...prev, [friendId]: data.messages || [] }));
      setDmUnread((prev) => ({ ...prev, [friendId]: 0 }));
    } catch {
      /* ignore */
    }
  }, []);

  const sendDm = useCallback(async (friendId: string, text: string) => {
    const data = await apiClient.sendDm(friendId, text);
    setDmThreads((prev) => {
      const existing = prev[friendId] || [];
      if (existing.some((m) => m.id === data.message.id)) return prev;
      return { ...prev, [friendId]: [...existing, data.message] };
    });
  }, []);

  // WebSocket event wiring
  useEffect(() => {
    if (!profile?.id) return;
    const offs: Array<() => void> = [];
    offs.push(
      socket.onStatus((status) => {
        setWsStatus(status);
        if (status === "open") {
          void refreshLobbies();
          if (Object.keys(installProgressRef.current).length > 0) {
            void refreshLibrary().then(() => {
              setInstallProgress((prev) => {
                const next = { ...prev };
                for (const key of Object.keys(next)) {
                  if (next[key]?.status === "installed") delete next[key];
                }
                return next;
              });
            });
          }
        }
      }),
    );
    offs.push(
      socket.on<{ latency: number } | number>("latency", (v) => {
        const ms = typeof v === "number" ? v : v?.latency ?? 0;
        setLatency(ms);
      }),
    );
    offs.push(
      socket.on<{ online: number }>("hello", (msg) => setOnlineCount(msg.online || 0)),
    );
    offs.push(
      socket.on<{ progress: InstallProgress }>("install:progress", ({ progress }) => {
        setInstallProgress((prev) => ({ ...prev, [progress.slug]: progress }));
      }),
    );
    offs.push(
      socket.on<{ install: InstallRecord }>("install:done", ({ install }) => {
        setInstalls((prev) => [...prev.filter((i) => i.slug !== install.slug), install]);
        setInstallProgress((prev) => {
          const next = { ...prev };
          delete next[install.slug];
          return next;
        });
        toast({ kind: "success", title: "Ready to play", text: "The mashup is installed and set up." });
      }),
    );
    offs.push(
      socket.on<{ lobby: Lobby }>("lobby:update", ({ lobby }) => {
        if (activeLobbyRef.current?.id === lobby.id) setActiveLobbyState(lobby);
        if (lobby.visibility === "public") {
          setLobbies((prev) => {
            const summary: LobbySummary = {
              id: lobby.id,
              code: lobby.code,
              mashupSlug: lobby.mashupSlug,
              mashupTitle: "",
              mashupCover: "",
              name: lobby.name,
              hostName: lobby.players.find((p) => p.isHost)?.name || "",
              visibility: lobby.visibility,
              maxPlayers: lobby.maxPlayers,
              playerCount: lobby.players.length,
              region: lobby.region,
              locked: lobby.locked,
              status: lobby.status,
              createdAt: lobby.createdAt,
              voiceEnabled: lobby.voiceEnabled,
            };
            const existing = prev.find((l) => l.id === lobby.id);
            const merged = existing ? { ...existing, ...summary, mashupTitle: existing.mashupTitle, mashupCover: existing.mashupCover } : summary;
            return [merged, ...prev.filter((l) => l.id !== lobby.id)];
          });
        } else {
          setLobbies((prev) => prev.filter((l) => l.id !== lobby.id));
        }
      }),
    );
    offs.push(
      socket.on<{ lobbies: LobbySummary[] }>("lobby:list", ({ lobbies: list }) => {
        setLobbies(list || []);
      }),
    );
    offs.push(
      socket.on<{ lobbyId: string; reason: string }>("lobby:closed", ({ lobbyId, reason }) => {
        setLobbies((prev) => prev.filter((l) => l.id !== lobbyId));
        if (activeLobbyRef.current?.id === lobbyId) {
          setActiveLobbyState(null);
          toast({ kind: "warn", title: "Lobby closed", text: reason || "The host ended the session." });
        }
      }),
    );
    offs.push(
      socket.on<{ lobby: LobbySummary; from: Profile }>("lobby:invited", ({ lobby, from }) => {
        toast({
          kind: "info",
          title: `${from.name} invited you to ${lobby.name}`,
          text: "Open MashForge Net to join the lobby.",
          link: `/net/lobby/${lobby.id}`,
          linkLabel: "Open lobby",
        });
      }),
    );
    offs.push(
      socket.on<{ friends: Friend[]; requests: FriendRequest[] }>("friend:update", (msg) => {
        if (msg.friends) setFriends(msg.friends);
        if (msg.requests) setRequests(msg.requests);
      }),
    );
    offs.push(
      socket.on<{ message: DMMessage }>("dm:message", ({ message }) => {
        const otherId = message.fromId === profile.id ? message.toId : message.fromId;
        setDmThreads((prev) => {
          const existing = prev[otherId] || [];
          if (existing.some((m) => m.id === message.id)) return prev;
          return { ...prev, [otherId]: [...existing, message] };
        });
        if (message.fromId !== profile.id && activeDmRef.current !== otherId) {
          setDmUnread((prev) => ({ ...prev, [otherId]: (prev[otherId] || 0) + 1 }));
          const friend = friendsRef.current.find((f) => f.profile.id === otherId);
          toast({ kind: "info", title: friend ? `New message from ${friend.profile.name}` : "New message", text: message.text });
        }
      }),
    );
    offs.push(
      socket.on<{ notification: Notification }>("notification", ({ notification }) => {
        setNotifications((prev) => [notification, ...prev.filter((n) => n.id !== notification.id)].slice(0, 60));
        if (notification.type !== "system" && notification.type !== "install") {
          toast({ kind: "info", title: notification.title, text: notification.body, link: notification.link, linkLabel: notification.link ? "Open" : undefined });
        }
      }),
    );
    offs.push(
      socket.on<{ profileId: string; status: string; currentLobbyId?: string | null }>("presence:update", (msg) => {
        setFriends((prev) =>
          prev.map((f) =>
            f.profile.id === msg.profileId
              ? {
                  ...f,
                  online: msg.status !== "offline",
                  status: msg.status,
                  inLobby: "currentLobbyId" in msg ? (msg.currentLobbyId ?? null) : f.inLobby,
                }
              : f,
          ),
        );
      }),
    );
    return () => {
      for (const off of offs) off();
    };
  }, [profile?.id, refreshLibrary, refreshLobbies, toast]);

  const unreadNotifications = useMemo(() => notifications.filter((n) => !n.read).length, [notifications]);

  const value: AppContextValue = {
    booting,
    profile,
    profiles,
    settings,
    notifications,
    unreadNotifications,
    installs,
    installProgress,
    favorites,
    recent,
    friends,
    requests,
    suggestions,
    lobbies,
    activeLobby,
    dmThreads,
    dmUnread,
    activeDmFriendId,
    wsStatus,
    latency,
    onlineCount,
    networkInfo,
    toasts,
    setActiveDmFriendId,
    createProfile,
    login,
    switchProfile,
    signOut,
    refreshMe,
    updateProfile,
    updateSettings,
    refreshLibrary,
    refreshFriends,
    refreshLobbies,
    refreshNotifications,
    markNotificationsRead,
    installMashup,
    uninstallMashup,
    updateMashup,
    toggleFavorite,
    launchMashup,
    setActiveLobby,
    loadDm,
    sendDm,
    toast,
    dismissToast,
  };

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error("useApp must be used inside AppProvider");
  return ctx;
}
