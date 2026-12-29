import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  AudioLines,
  Bot,
  Check,
  ChevronRight,
  CircleUser,
  Copy,
  Download,
  FolderOpen,
  Gamepad2,
  HardDrive,
  Info,
  KeyRound,
  LogOut,
  Mic,
  MicOff,
  Monitor,
  Palette,
  Plus,
  RadioTower,
  RefreshCw,
  Save,
  ScanSearch,
  Settings as SettingsIcon,
  ShieldCheck,
  Sparkles,
  Trash2,
  UserPlus,
  Users,
  Volume2,
  Wifi,
  X,
} from "lucide-react";
import type { AIProviderConfig, AISettings, AuthSessionInfo, Game, NetworkDiagnostics } from "../../shared/types";
import { apiClient } from "../lib/api";
import { useApp } from "../state/AppContext";
import { Avatar, GameCover, MashForgeMark } from "../components/Brand";
import { Modal } from "../components/Modal";
import { AVATAR_COLORS, AVATAR_EMOJIS, REGIONS } from "../lib/constants";
import { classNames, copyText, formatBytes, inviteBaseUrl, timeAgo } from "../lib/format";

type Tab = "profile" | "games" | "downloads" | "voice" | "net" | "ai" | "appearance" | "about";

const TABS: { id: Tab; label: string; icon: typeof CircleUser }[] = [
  { id: "profile", label: "Profile", icon: CircleUser },
  { id: "games", label: "Library & games", icon: Gamepad2 },
  { id: "downloads", label: "Downloads & storage", icon: HardDrive },
  { id: "voice", label: "Voice & audio", icon: Mic },
  { id: "net", label: "MashForge Net", icon: RadioTower },
  { id: "ai", label: "AI & modding", icon: Bot },
  { id: "appearance", label: "Appearance", icon: Palette },
  { id: "about", label: "About", icon: Info },
];

export function Settings() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const tabParam = (searchParams.get("tab") as Tab) || "profile";
  const tab: Tab = TABS.some((t) => t.id === tabParam) ? tabParam : "profile";
  const {
    profile,
    profiles,
    settings,
    updateProfile,
    updateSettings,
    switchProfile,
    signOut,
    installs,
    uninstallMashup,
    toast,
    wsStatus,
    latency,
    onlineCount,
    networkInfo,
    refreshLibrary,
  } = useApp();
  const isLoopbackHost = ["localhost", "127.0.0.1", "::1", "[::1]"].includes(window.location.hostname);
  const canLocalSwitch = window.mashforge ? !window.mashforge.isRemoteServer : isLoopbackHost;

  const [name, setName] = useState(profile?.name || "");
  const [handle, setHandle] = useState(profile?.handle || "");
  const [bio, setBio] = useState(profile?.bio || "");
  const [color, setColor] = useState(profile?.avatarColor || AVATAR_COLORS[0]);
  const [emoji, setEmoji] = useState(profile?.avatarEmoji || AVATAR_EMOJIS[0]);
  const [savingProfile, setSavingProfile] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [savingPassword, setSavingPassword] = useState(false);
  const [hasPassword, setHasPassword] = useState(false);
  const [authSessions, setAuthSessions] = useState<AuthSessionInfo[]>([]);

  const [diagnostics, setDiagnostics] = useState<NetworkDiagnostics | null>(null);
  const [diagnosticsLoading, setDiagnosticsLoading] = useState(false);
  const [games, setGames] = useState<Game[]>([]);
  const [gamesLoading, setGamesLoading] = useState(false);
  const [scanning, setScanning] = useState(false);

  const [providers, setProviders] = useState<AIProviderConfig[]>([]);
  const [aiSettings, setAiSettings] = useState<AISettings | null>(null);
  const [providerForm, setProviderForm] = useState({
    name: "",
    kind: "openai-compatible",
    baseUrl: "",
    model: "",
    apiKey: "",
    contextLimit: "",
    timeoutMs: "",
    maxRetries: "",
    workspaceAccess: "project",
  });
  const [editingProviderId, setEditingProviderId] = useState<string | null>(null);
  const [savingProvider, setSavingProvider] = useState(false);
  const [testingProviderId, setTestingProviderId] = useState<string | null>(null);
  const [providerTestResult, setProviderTestResult] = useState<{
    id: string;
    ok: boolean;
    text: string;
    errorKind?: string | null;
    suggestion?: string | null;
    fallbackProviderName?: string | null;
    copyToAgentAvailable?: boolean;
  } | null>(null);
  const [discoveredModels, setDiscoveredModels] = useState<{ id: string; name?: string; contextLength?: number | null }[]>([]);
  const [discoveringModels, setDiscoveringModels] = useState(false);
  const [modelDiscoveryError, setModelDiscoveryError] = useState<string | null>(null);

  const [configGame, setConfigGame] = useState<Game | null>(null);
  const [configInstallPath, setConfigInstallPath] = useState("");
  const [configExecutablePath, setConfigExecutablePath] = useState("");
  const [configModsDir, setConfigModsDir] = useState("");
  const [configSteamAppId, setConfigSteamAppId] = useState("");
  const [savingGameConfig, setSavingGameConfig] = useState(false);

  const [inputs, setInputs] = useState<MediaDeviceInfo[]>([]);
  const [outputs, setOutputs] = useState<MediaDeviceInfo[]>([]);
  const [testingMic, setTestingMic] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [micError, setMicError] = useState<string | null>(null);
  const testStreamRef = useRef<MediaStream | null>(null);
  const testCtxRef = useRef<AudioContext | null>(null);
  const testTimerRef = useRef<number | null>(null);
  const testStopTimeoutRef = useRef<number | null>(null);

  useEffect(() => {
    if (!profile) return;
    setName(profile.name);
    setHandle(profile.handle);
    setBio(profile.bio || "");
    setColor(profile.avatarColor);
    setEmoji(profile.avatarEmoji);
  }, [profile]);

  const setTab = (next: Tab) => {
    const p = new URLSearchParams(searchParams);
    if (next === "profile") p.delete("tab");
    else p.set("tab", next);
    setSearchParams(p, { replace: true });
  };

  const loadGames = useCallback(async () => {
    setGamesLoading(true);
    try {
      const res = await apiClient.games();
      setGames(res.games || []);
    } catch {
      setGames([]);
    } finally {
      setGamesLoading(false);
    }
  }, []);

  useEffect(() => {
    if (tab === "games") void loadGames();
  }, [loadGames, tab]);

  const loadDiagnostics = useCallback(async () => {
    setDiagnosticsLoading(true);
    try {
      setDiagnostics(await apiClient.networkDiagnostics());
    } catch {
      setDiagnostics(null);
    } finally {
      setDiagnosticsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (tab === "net") void loadDiagnostics();
  }, [loadDiagnostics, tab]);

  const loadAI = useCallback(async () => {
    try {
      const res = await apiClient.aiProviders();
      setProviders(res.providers || []);
      setAiSettings(res.settings);
    } catch {
      setProviders([]);
    }
  }, []);

  useEffect(() => {
    if (tab === "ai") void loadAI();
  }, [loadAI, tab]);

  const saveProvider = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!providerForm.model.trim() || !providerForm.baseUrl.trim()) {
      toast({ kind: "warn", title: "Provider needs a base URL and model" });
      return;
    }
    setSavingProvider(true);
    try {
      const payload = {
        name: providerForm.name.trim() || `${providerForm.kind} provider`,
        kind: providerForm.kind as AIProviderConfig["kind"],
        baseUrl: providerForm.baseUrl.trim(),
        model: providerForm.model.trim(),
        ...(providerForm.apiKey.trim() ? { apiKey: providerForm.apiKey.trim() } : {}),
        ...(providerForm.contextLimit.trim() ? { contextLimit: Number(providerForm.contextLimit) } : {}),
        ...(providerForm.timeoutMs.trim() ? { timeoutMs: Number(providerForm.timeoutMs) } : {}),
        ...(providerForm.maxRetries.trim() ? { maxRetries: Number(providerForm.maxRetries) } : {}),
        workspaceAccess: providerForm.workspaceAccess as AIProviderConfig["workspaceAccess"],
      };
      if (editingProviderId) await apiClient.updateAIProvider(editingProviderId, payload);
      else await apiClient.createAIProvider(payload);
      setProviderForm({ name: "", kind: "openai-compatible", baseUrl: "", model: "", apiKey: "", contextLimit: "", timeoutMs: "", maxRetries: "", workspaceAccess: "project" });
      setEditingProviderId(null);
      setDiscoveredModels([]);
      setModelDiscoveryError(null);
      await loadAI();
      toast({ kind: "success", title: editingProviderId ? "Provider updated" : "Provider added" });
    } catch (err) {
      toast({ kind: "error", title: "Could not save provider", text: err instanceof Error ? err.message : undefined });
    } finally {
      setSavingProvider(false);
    }
  };

  const editProvider = (provider: AIProviderConfig) => {
    setEditingProviderId(provider.id);
    setProviderForm({
      name: provider.name,
      kind: provider.kind,
      baseUrl: provider.baseUrl,
      model: provider.model,
      apiKey: "",
      contextLimit: provider.contextLimit ? String(provider.contextLimit) : "",
      timeoutMs: provider.timeoutMs ? String(provider.timeoutMs) : "",
      maxRetries: typeof provider.maxRetries === "number" ? String(provider.maxRetries) : "",
      workspaceAccess: provider.workspaceAccess || "project",
    });
    setDiscoveredModels([]);
    setModelDiscoveryError(null);
  };

  const discoverModels = async (provider?: AIProviderConfig) => {
    setDiscoveringModels(true);
    setModelDiscoveryError(null);
    try {
      const res = provider
        ? await apiClient.providerModels(provider.id)
        : await apiClient.discoverModels({ kind: providerForm.kind, baseUrl: providerForm.baseUrl.trim() });
      setDiscoveredModels(res.models || []);
      if (!res.ok) setModelDiscoveryError(res.error || res.suggestion || "Could not discover models");
      else if ((res.models || []).length === 0) setModelDiscoveryError("No models were returned by this endpoint.");
      else toast({ kind: "success", title: "Models discovered", text: `${res.models.length} model${res.models.length === 1 ? "" : "s"} available` });
    } catch (err) {
      setModelDiscoveryError(err instanceof Error ? err.message : "Could not discover models");
    } finally {
      setDiscoveringModels(false);
    }
  };

  const deleteProvider = async (provider: AIProviderConfig) => {
    if (!window.confirm(`Delete AI provider ${provider.name}?`)) return;
    try {
      await apiClient.deleteAIProvider(provider.id);
      await loadAI();
      toast({ kind: "success", title: "Provider deleted" });
    } catch (err) {
      toast({ kind: "error", title: "Could not delete provider", text: err instanceof Error ? err.message : undefined });
    }
  };

  const testProvider = async (provider: AIProviderConfig) => {
    setTestingProviderId(provider.id);
    setProviderTestResult(null);
    try {
      const res = await apiClient.testAIProvider(provider.id);
      setProviderTestResult({
        id: provider.id,
        ok: res.ok,
        text: res.ok ? `${res.text} (${res.latencyMs} ms)` : res.text,
        errorKind: res.errorKind,
        suggestion: res.suggestion,
        fallbackProviderName: res.fallbackProviderName,
        copyToAgentAvailable: res.copyToAgentAvailable,
      });
      toast({ kind: res.ok ? "success" : "error", title: res.ok ? "Provider responded" : "Provider test failed", text: res.ok ? res.text.slice(0, 120) : res.text.slice(0, 200) });
    } catch (err) {
      toast({ kind: "error", title: "Provider test failed", text: err instanceof Error ? err.message : undefined });
    } finally {
      setTestingProviderId(null);
    }
  };

  const openGameConfig = (game: Game) => {
    setConfigGame(game);
    setConfigInstallPath(game.installPath && game.installPath !== "Demo library" ? game.installPath : "");
    setConfigExecutablePath(game.executablePath || "");
    setConfigModsDir(game.modsDir || "");
    setConfigSteamAppId(game.steamAppId || "");
  };

  const saveGameConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!configGame) return;
    setSavingGameConfig(true);
    try {
      await apiClient.updateGame(configGame.slug, {
        installPath: configInstallPath.trim() || null,
        executablePath: configExecutablePath.trim() || null,
        modsDir: configModsDir.trim() || null,
        steamAppId: configSteamAppId.trim() || null,
      });
      setConfigGame(null);
      await loadGames();
      toast({ kind: "success", title: "Game paths saved", text: configGame.name });
    } catch (err) {
      toast({ kind: "error", title: "Could not save game paths", text: err instanceof Error ? err.message : undefined });
    } finally {
      setSavingGameConfig(false);
    }
  };

  const loadDevices = useCallback(async () => {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      setInputs(devices.filter((d) => d.kind === "audioinput"));
      setOutputs(devices.filter((d) => d.kind === "audiooutput"));
    } catch {
      setInputs([]);
      setOutputs([]);
    }
  }, []);

  useEffect(() => {
    if (tab === "voice") void loadDevices();
  }, [loadDevices, tab]);

  const stopMicTest = useCallback(() => {
    if (testStopTimeoutRef.current) {
      window.clearTimeout(testStopTimeoutRef.current);
      testStopTimeoutRef.current = null;
    }
    if (testTimerRef.current) {
      window.clearInterval(testTimerRef.current);
      testTimerRef.current = null;
    }
    testStreamRef.current?.getTracks().forEach((t) => t.stop());
    testStreamRef.current = null;
    testCtxRef.current?.close().catch(() => undefined);
    testCtxRef.current = null;
    setTestingMic(false);
    setMicLevel(0);
  }, []);

  useEffect(() => {
    return () => stopMicTest();
  }, [stopMicTest]);

  const startMicTest = async () => {
    stopMicTest();
    setMicError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: settings.voiceInput ? { deviceId: { ideal: settings.voiceInput } } : true,
      });
      testStreamRef.current = stream;
      const AudioCtor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AudioCtor();
      testCtxRef.current = ctx;
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      source.connect(analyser);
      const buf = new Uint8Array(analyser.frequencyBinCount);
      setTestingMic(true);
      testTimerRef.current = window.setInterval(() => {
        analyser.getByteTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i++) {
          const v = (buf[i] - 128) / 128;
          sum += v * v;
        }
        const rms = Math.sqrt(sum / buf.length);
        setMicLevel(Math.min(100, Math.round(rms * 420)));
      }, 100);
      testStopTimeoutRef.current = window.setTimeout(() => stopMicTest(), 8000);
    } catch (err) {
      setMicError(
        err instanceof DOMException && (err.name === "NotAllowedError" || err.name === "PermissionDeniedError")
          ? "Microphone permission was denied."
          : err instanceof Error
            ? err.message
            : "Could not access the microphone.",
      );
    }
  };

  const loadAuth = useCallback(async () => {
    try {
      const [status, list] = await Promise.all([apiClient.authSession(), apiClient.authSessions()]);
      setHasPassword(Boolean(status.hasPassword));
      setAuthSessions(list.sessions || []);
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    if (tab === "profile") void loadAuth();
  }, [tab, loadAuth]);

  const savePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPassword.length < 8) {
      toast({ kind: "warn", title: "Password must be at least 8 characters" });
      return;
    }
    setSavingPassword(true);
    try {
      await apiClient.setPassword({ currentPassword: currentPassword || undefined, newPassword });
      setCurrentPassword("");
      setNewPassword("");
      setHasPassword(true);
      toast({ kind: "success", title: "Network password saved" });
      await loadAuth();
    } catch (err) {
      toast({ kind: "error", title: "Could not save password", text: err instanceof Error ? err.message : undefined });
    } finally {
      setSavingPassword(false);
    }
  };

  const saveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (name.trim().length < 2) {
      toast({ kind: "warn", title: "Name is too short", text: "Use at least 2 characters." });
      return;
    }
    setSavingProfile(true);
    try {
      await updateProfile({ name: name.trim(), handle: handle.trim().replace(/^@/, "").toLowerCase() || profile?.handle, bio: bio.trim(), avatarColor: color, avatarEmoji: emoji });
      toast({ kind: "success", title: "Profile saved" });
    } catch (err) {
      toast({ kind: "error", title: "Could not save profile", text: err instanceof Error ? err.message : undefined });
    } finally {
      setSavingProfile(false);
    }
  };

  const scan = async () => {
    setScanning(true);
    try {
      const res = await apiClient.scanGames();
      setGames(res.games || []);
      await refreshLibrary();
      toast({ kind: "success", title: "Library scanned", text: `${res.detected} detected on this PC · ${res.demo} demo library games.` });
    } catch (err) {
      toast({ kind: "error", title: "Scan failed", text: err instanceof Error ? err.message : undefined });
    } finally {
      setScanning(false);
    }
  };

  const removeGame = async (g: Game) => {
    try {
      await apiClient.removeGame(g.slug);
      await loadGames();
      toast({ kind: "success", title: `${g.shortName || g.name} removed from My games` });
    } catch (err) {
      toast({ kind: "error", title: "Could not remove game", text: err instanceof Error ? err.message : undefined });
    }
  };

  const installedGames = useMemo(() => games.filter((g) => g.installed), [games]);
  const totalBytes = installs.reduce((s, i) => s + (i.sizeBytes || 0), 0);
  const preview = { name: name.trim() || "New player", avatarColor: color, avatarEmoji: emoji };

  return (
    <div className="page settings-page fade-in">
      <div className="page-head">
        <div className="page-head-left">
          <h1 className="page-title">Settings</h1>
          <p className="page-sub">Profile, game library, downloads, voice, MashForge Net, and appearance — all stored on your MashForge server.</p>
        </div>
      </div>

      <div className="settings-layout">
        <nav className="settings-nav" aria-label="Settings sections">
          {TABS.map((t) => {
            const Icon = t.icon;
            return (
              <button key={t.id} className={classNames("settings-nav-item", tab === t.id && "active")} onClick={() => setTab(t.id)}>
                <Icon size={17} />
                <span>{t.label}</span>
                <ChevronRight size={14} className="settings-nav-chevron" />
              </button>
            );
          })}
          <div className="settings-nav-foot">
            <div className="settings-nav-user">
              {profile && <Avatar profile={profile} size="md" presence={wsStatus === "open" ? "online" : "offline"} />}
              <div className="grow">
                <div className="truncate" style={{ fontWeight: 650, fontSize: 13 }}>{profile?.name}</div>
                <div className="muted small truncate">@{profile?.handle}</div>
              </div>
            </div>
            <button
              className="btn btn-ghost btn-sm btn-wide"
              onClick={() => {
                signOut();
                navigate("/onboarding");
              }}
            >
              <LogOut size={14} /> Sign out
            </button>
          </div>
        </nav>

        <div className="settings-content">
          {tab === "profile" && (
            <>
              <section className="panel">
                <div className="panel-head">
                  <h2 className="panel-title">
                    <CircleUser size={18} /> Your profile
                  </h2>
                  <span className="pill pill-blue">Local profile</span>
                </div>
                <form className="settings-profile-form" onSubmit={saveProfile}>
                  <div className="settings-avatar-preview">
                    <Avatar profile={preview} size="xl" presence="online" />
                    <div>
                      <div className="settings-preview-name">{preview.name}</div>
                      <div className="muted small">@{handle || "player"}</div>
                      <div className="muted small" style={{ marginTop: 4 }}>
                        Friend code: <code className="mono">{profile?.friendCode || profile?.handle}</code>{" "}
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={async () => {
                            const ok = await copyText(profile?.friendCode || profile?.handle || "");
                            toast({ kind: ok ? "success" : "error", title: ok ? "Friend code copied" : "Could not copy" });
                          }}
                        >
                          Copy
                        </button>
                      </div>
                    </div>
                  </div>
                  <div className="form-grid-2">
                    <div className="field">
                      <label className="label" htmlFor="set-name">
                        Display name
                      </label>
                      <input id="set-name" className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={28} />
                    </div>
                    <div className="field">
                      <label className="label" htmlFor="set-handle">
                        Handle
                      </label>
                      <div className="input-wrap">
                        <span style={{ position: "absolute", left: 13, color: "var(--muted-2)" }}>@</span>
                        <input
                          id="set-handle"
                          className="input"
                          style={{ paddingLeft: 28 }}
                          value={handle}
                          onChange={(e) => setHandle(e.target.value.replace(/[^a-zA-Z0-9_]/g, "").toLowerCase().slice(0, 18))}
                          maxLength={18}
                        />
                      </div>
                    </div>
                  </div>
                  <div className="field">
                    <label className="label" htmlFor="set-bio">
                      Bio <span className="muted">(optional)</span>
                    </label>
                    <textarea
                      id="set-bio"
                      className="textarea"
                      style={{ minHeight: 84 }}
                      value={bio}
                      onChange={(e) => setBio(e.target.value)}
                      placeholder="What do you like to play and build?"
                      maxLength={160}
                    />
                  </div>
                  <div className="field">
                    <span className="label">Avatar color</span>
                    <div className="color-picker">
                      {AVATAR_COLORS.map((c) => (
                        <button
                          type="button"
                          key={c}
                          className={classNames("color-swatch", color === c && "active")}
                          style={{ background: c }}
                          onClick={() => setColor(c)}
                          aria-label={`Pick color ${c}`}
                        >
                          {color === c && <Check size={13} />}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="field">
                    <span className="label">Avatar emoji</span>
                    <div className="emoji-picker">
                      {AVATAR_EMOJIS.map((e) => (
                        <button
                          type="button"
                          key={e}
                          className={classNames("emoji-swatch", emoji === e && "active")}
                          onClick={() => setEmoji(e)}
                        >
                          {e}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="row" style={{ gap: 10 }}>
                    <button className="btn btn-primary" type="submit" disabled={savingProfile}>
                      {savingProfile ? <span className="btn-spinner" /> : <Save size={16} />} Save profile
                    </button>
                  </div>
                </form>
              </section>

              <section className="panel">
                <div className="panel-head">
                  <h2 className="panel-title">
                    <Users size={18} /> Profiles on this server
                  </h2>
                  <button
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      signOut();
                      navigate("/onboarding");
                    }}
                  >
                    <UserPlus size={14} /> Add another profile
                  </button>
                </div>
                <p className="hint" style={{ marginBottom: 12 }}>
                  Profiles on this server are great for testing multiplayer: switch to a second profile on the host PC, open a lobby,
                  then switch back and join with the invite link.
                </p>
                <div className="settings-profiles-list">
                  {profiles
                    .filter((p) => !p.id.startsWith("bot-"))
                    .map((p) => (
                    <div className={classNames("settings-profile-row", p.id === profile?.id && "active")} key={p.id}>
                      <Avatar profile={p} size="md" presence={p.id === profile?.id ? "online" : "offline"} />
                      <div className="grow">
                        <div style={{ fontWeight: 650 }}>{p.name}</div>
                        <div className="muted small">@{p.handle}</div>
                      </div>
                      {p.id === profile?.id ? (
                        <span className="pill pill-green">
                          <Check size={12} /> Current
                        </span>
                      ) : canLocalSwitch ? (
                        <button
                          className="btn btn-secondary btn-sm"
                          onClick={async () => {
                            try {
                              await switchProfile(p.id);
                              toast({ kind: "success", title: `Switched to ${p.name}` });
                            } catch (err) {
                              toast({ kind: "error", title: "Could not switch profile", text: err instanceof Error ? err.message : undefined });
                            }
                          }}
                        >
                          Switch
                        </button>
                      ) : null}
                    </div>
                  ))}
                </div>
              </section>

              <section className="panel">
                <div className="panel-head">
                  <h2 className="panel-title">
                    <KeyRound size={18} /> Network access
                  </h2>
                  <span className={classNames("pill", hasPassword ? "pill-green" : "pill-gold")}>
                    {hasPassword ? "Password set" : "No password yet"}
                  </span>
                </div>
                <p className="hint" style={{ marginBottom: 12 }}>
                  Network requests use bearer session tokens, not profile IDs. Set a password to sign in from another PC or to
                  recover access if this device is unavailable.
                </p>
                <form className="settings-profile-form" onSubmit={savePassword}>
                  {hasPassword && (
                    <div className="field">
                      <label className="label" htmlFor="set-current-password">
                        Current password
                      </label>
                      <input
                        id="set-current-password"
                        className="input"
                        type="password"
                        value={currentPassword}
                        onChange={(e) => setCurrentPassword(e.target.value)}
                        autoComplete="current-password"
                        maxLength={256}
                      />
                    </div>
                  )}
                  <div className="field">
                    <label className="label" htmlFor="set-new-password">
                      {hasPassword ? "New password" : "Password"}
                    </label>
                    <input
                      id="set-new-password"
                      className="input"
                      type="password"
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      placeholder="At least 8 characters"
                      autoComplete="new-password"
                      maxLength={256}
                    />
                  </div>
                  <div className="row" style={{ gap: 10 }}>
                    <button className="btn btn-primary" type="submit" disabled={savingPassword}>
                      {savingPassword ? <span className="btn-spinner" /> : <ShieldCheck size={16} />} Save password
                    </button>
                    <button
                      className="btn btn-secondary"
                      type="button"
                      onClick={async () => {
                        try {
                          const res = await apiClient.revokeOtherSessions();
                          toast({ kind: "success", title: `Revoked ${res.revoked} other session${res.revoked === 1 ? "" : "s"}` });
                          await loadAuth();
                        } catch (err) {
                          toast({ kind: "error", title: "Could not revoke sessions", text: err instanceof Error ? err.message : undefined });
                        }
                      }}
                    >
                      Revoke other sessions
                    </button>
                  </div>
                </form>
                {authSessions.length > 0 && (
                  <div className="settings-profiles-list" style={{ marginTop: 14 }}>
                    {authSessions.map((session) => (
                      <div className="settings-profile-row" key={session.id}>
                        <div className="grow">
                          <div style={{ fontWeight: 650 }}>
                            {session.deviceName || "MashForge session"} {session.current && <span className="pill pill-green">Current</span>}
                          </div>
                          <div className="muted small">
                            Last used {timeAgo(session.lastUsedAt)} · expires {new Date(session.expiresAt).toLocaleDateString()}
                          </div>
                        </div>
                        {!session.current && (
                          <button
                            className="btn btn-ghost btn-sm"
                            onClick={async () => {
                              try {
                                await apiClient.revokeSession(session.id);
                                toast({ kind: "success", title: "Session revoked" });
                                await loadAuth();
                              } catch (err) {
                                toast({ kind: "error", title: "Could not revoke session", text: err instanceof Error ? err.message : undefined });
                              }
                            }}
                          >
                            <Trash2 size={14} /> Revoke
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </>
          )}

          {tab === "games" && (
            <>
              <section className="panel">
                <div className="panel-head">
                  <h2 className="panel-title">
                    <Gamepad2 size={18} /> My games
                  </h2>
                  <div className="row" style={{ gap: 8 }}>
                    <button className="btn btn-secondary btn-sm" onClick={() => navigate("/create")}>
                      <Plus size={14} /> Add games in Create
                    </button>
                    <button className="btn btn-primary btn-sm" onClick={() => void scan()} disabled={scanning}>
                      {scanning ? <span className="btn-spinner" /> : <ScanSearch size={14} />} {scanning ? "Scanning…" : "Scan this PC"}
                    </button>
                  </div>
                </div>
                <p className="hint" style={{ marginBottom: 14 }}>
                  MashForge scans Steam, Epic, GOG, Riot, and Xbox install folders, then merges them with the demo library so Create works
                  out of the box. Detected installs always take priority.
                </p>
                <div className="settings-toggles">
                  <label className="toggle-row">
                    <input
                      type="checkbox"
                      checked={settings.demoLibrary}
                      onChange={(e) => void updateSettings({ demoLibrary: e.target.checked })}
                    />
                    <span className="toggle-ui" />
                    <span className="toggle-text">
                      <strong>Demo library</strong>
                      <small>Include 8 popular games as installed so you can try Create without owning every title.</small>
                    </span>
                  </label>
                  <label className="toggle-row">
                    <input
                      type="checkbox"
                      checked={settings.autoScan}
                      onChange={(e) => void updateSettings({ autoScan: e.target.checked })}
                    />
                    <span className="toggle-ui" />
                    <span className="toggle-text">
                      <strong>Auto-scan on launch</strong>
                      <small>Refresh detected games when MashForge starts.</small>
                    </span>
                  </label>
                </div>
              </section>
              <section className="panel">
                <div className="panel-head">
                  <h2 className="panel-title">
                    Installed games <span className="pill pill-blue">{installedGames.length}</span>
                  </h2>
                  <button className="btn btn-ghost btn-sm" onClick={() => void loadGames()}>
                    <RefreshCw size={14} /> Refresh
                  </button>
                </div>
                {gamesLoading ? (
                  <div className="muted">Loading games…</div>
                ) : installedGames.length === 0 ? (
                  <div className="muted">No games in My games yet. Add some from Create or turn on the demo library.</div>
                ) : (
                  <div className="settings-games-list">
                    {installedGames.map((g) => (
                      <div className="settings-game-row" key={g.slug}>
                        <GameCover game={g} className="settings-game-cover" />
                        <div className="grow">
                          <div style={{ fontWeight: 650 }}>{g.name}</div>
                          <div className="muted small">
                            {g.installPath && g.installPath !== "Demo library" ? `${g.installPath} · ` : ""}
                            {g.source === "demo" ? "Demo library" : g.source === "manual" ? "Added manually" : `Detected (${g.source || "local"})`}
                          </div>
                        </div>
                        <span className={classNames("pill", g.source === "demo" ? "pill-purple" : "pill-green")}>
                          {g.source === "demo" ? "Demo" : "Installed"}
                        </span>
                        <button className="btn btn-secondary btn-sm" onClick={() => openGameConfig(g)}>
                          Configure
                        </button>
                        <button className="btn btn-ghost btn-sm btn-icon" onClick={() => void removeGame(g)} title="Remove from My games" aria-label={`Remove ${g.name}`}>
                          <Trash2 size={15} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </>
          )}

          {tab === "downloads" && (
            <>
              <section className="panel">
                <div className="panel-head">
                  <h2 className="panel-title">
                    <HardDrive size={18} /> Storage
                  </h2>
                  <span className="pill pill-blue">{formatBytes(totalBytes)} used</span>
                </div>
                <div className="settings-storage-grid">
                  <div>
                    <span className="muted small">Installed mashups</span>
                    <strong>{installs.length}</strong>
                  </div>
                  <div>
                    <span className="muted small">Staged files</span>
                    <strong>{installs.reduce((s, i) => s + (i.manifest?.length || 0), 0)}</strong>
                  </div>
                  <div>
                    <span className="muted small">Install location</span>
                    <strong className="mono" style={{ fontSize: 12 }}>{installs[0]?.path ? installs[0].path.replace(/[\\/][^\\/]+[\\/][^\\/]+$/, "") : "data/runtime/installs"}</strong>
                  </div>
                </div>
                <p className="hint" style={{ marginTop: 12 }}>
                  Each install stages a recipe, manifest, and backup notes in its own folder. Uninstalling removes that folder and
                  restores anything MashForge backed up.
                </p>
              </section>
              <section className="panel">
                <div className="panel-head">
                  <h2 className="panel-title">
                    <Download size={18} /> Installed mashups
                  </h2>
                  <button className="btn btn-secondary btn-sm" onClick={() => navigate("/library")}>
                    Open Library <ChevronRight size={14} />
                  </button>
                </div>
                {installs.length === 0 ? (
                  <div className="muted">Nothing installed yet. Press Play on a mashup in Discover.</div>
                ) : (
                  <div className="settings-installs-list">
                    {installs.map((i) => (
                      <div className="settings-install-row" key={i.slug}>
                        <div className="grow">
                          <div style={{ fontWeight: 650 }}>{i.slug}</div>
                          <div className="muted small">
                            v{i.version} · {formatBytes(i.sizeBytes)} · {i.manifest?.length || 0} files · installed {timeAgo(i.installedAt)}
                          </div>
                        </div>
                        <button className="btn btn-ghost btn-sm" onClick={() => navigate(`/m/${i.slug}`)}>
                          Details
                        </button>
                        <button
                          className="btn btn-danger btn-sm"
                          onClick={async () => {
                            await uninstallMashup(i.slug);
                          }}
                        >
                          <Trash2 size={14} /> Uninstall
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </>
          )}

          {tab === "voice" && (
            <>
              <section className="panel">
                <div className="panel-head">
                  <h2 className="panel-title">
                    <Mic size={18} /> Voice chat devices
                  </h2>
                  <span className="pill pill-blue">WebRTC peer-to-peer</span>
                </div>
                <div className="form-grid-2">
                  <div className="field">
                    <label className="label" htmlFor="voice-input">
                      Microphone
                    </label>
                    <select
                      id="voice-input"
                      className="select"
                      value={settings.voiceInput || ""}
                      onChange={(e) => void updateSettings({ voiceInput: e.target.value })}
                    >
                      <option value="">System default</option>
                      {inputs.map((d, i) => (
                        <option key={d.deviceId || i} value={d.deviceId}>
                          {d.label || `Microphone ${i + 1}`}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="field">
                    <label className="label" htmlFor="voice-output">
                      Speaker / headphones
                    </label>
                    <select
                      id="voice-output"
                      className="select"
                      value={settings.voiceOutput || ""}
                      onChange={(e) => void updateSettings({ voiceOutput: e.target.value })}
                    >
                      <option value="">System default</option>
                      {outputs.map((d, i) => (
                        <option key={d.deviceId || i} value={d.deviceId}>
                          {d.label || `Speaker ${i + 1}`}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <div className="mic-test-card">
                  <div className="row-between">
                    <div>
                      <strong>Microphone test</strong>
                      <div className="muted small">Speak and watch the level meter. The test stops automatically after 8 seconds.</div>
                    </div>
                    {testingMic ? (
                      <button className="btn btn-secondary btn-sm" onClick={stopMicTest}>
                        <MicOff size={14} /> Stop test
                      </button>
                    ) : (
                      <button className="btn btn-primary btn-sm" onClick={() => void startMicTest()}>
                        <Mic size={14} /> Test microphone
                      </button>
                    )}
                  </div>
                  <div className="mic-meter">
                    <span style={{ width: `${testingMic ? micLevel : 0}%` }} />
                  </div>
                  {micError && <div className="form-error">{micError}</div>}
                </div>
                <label className="toggle-row" style={{ marginTop: 14 }}>
                  <input type="checkbox" checked={settings.sounds} onChange={(e) => void updateSettings({ sounds: e.target.checked })} />
                  <span className="toggle-ui" />
                  <span className="toggle-text">
                    <strong>
                      <Volume2 size={14} /> Interface sounds
                    </strong>
                    <small>Play subtle sounds for joins, starts, and scores.</small>
                  </span>
                </label>
              </section>
              <section className="panel">
                <div className="panel-head">
                  <h2 className="panel-title">
                    <AudioLines size={18} /> How voice works
                  </h2>
                </div>
                <ul className="settings-info-list">
                  <li>
                    <ShieldCheck size={15} /> Voice is peer-to-peer WebRTC audio. MashForge's local server only relays connection signals —
                    audio never touches the server.
                  </li>
                  <li>
                    <Mic size={15} /> Join voice from any lobby. Mute, deafen, and speaking indicators are synced to everyone in the
                    lobby.
                  </li>
                  <li>
                    <Wifi size={15} /> Headphones are recommended to avoid echo. If your network blocks peer-to-peer UDP, voice may
                    fall back or fail while text chat keeps working.
                  </li>
                </ul>
              </section>
            </>
          )}

          {tab === "net" && (
            <>
              <section className="panel">
                <div className="panel-head">
                  <h2 className="panel-title">
                    <RadioTower size={18} /> MashForge Net defaults
                  </h2>
                  <span className={classNames("pill", wsStatus === "open" ? "pill-green" : "pill-warn")}>
                    <span className="live-dot" style={{ background: wsStatus === "open" ? undefined : "var(--warn)" }} />
                    {wsStatus === "open" ? `Connected · ${latency || 0} ms` : "Reconnecting"}
                  </span>
                </div>
                <div className="form-grid-2">
                  <div className="field">
                    <label className="label" htmlFor="net-region">
                      Preferred region
                    </label>
                    <select id="net-region" className="select" value={settings.region} onChange={(e) => void updateSettings({ region: e.target.value })}>
                      {REGIONS.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="field">
                    <label className="label" htmlFor="net-max">
                      Default lobby size <span className="muted">({settings.defaultMaxPlayers})</span>
                    </label>
                    <input
                      id="net-max"
                      type="range"
                      min={2}
                      max={256}
                      value={settings.defaultMaxPlayers}
                      onChange={(e) => void updateSettings({ defaultMaxPlayers: Number(e.target.value) })}
                      className="range"
                    />
                    <div className="row-between small muted">
                      <span>2</span>
                      <span>256</span>
                    </div>
                  </div>
                </div>
                <label className="toggle-row" style={{ marginTop: 14 }}>
                  <input type="checkbox" checked={settings.overlay} onChange={(e) => void updateSettings({ overlay: e.target.checked })} />
                  <span className="toggle-ui" />
                  <span className="toggle-text">
                    <strong>In-session overlay</strong>
                    <small>Show player names, scores, and voice indicators over the built-in MashForge Arena.</small>
                  </span>
                </label>
              </section>
              <section className="panel">
                <div className="panel-head">
                  <h2 className="panel-title">
                    <Wifi size={18} /> Connection
                  </h2>
                  <span className={classNames("pill", networkInfo?.publicUrl || networkInfo?.lanEnabled ? "pill-green" : "pill")}>
                    {networkInfo?.publicUrl ? "Online · public URL" : networkInfo?.lanEnabled ? "LAN sharing on" : "Local only"}
                  </span>
                </div>
                <div className="settings-storage-grid">
                  <div>
                    <span className="muted small">Server</span>
                    <strong className="mono" style={{ fontSize: 12 }}>{location.host}</strong>
                  </div>
                  <div>
                    <span className="muted small">Online now</span>
                    <strong>{onlineCount || "—"}</strong>
                  </div>
                  <div>
                    <span className="muted small">Latency</span>
                    <strong>{latency || 0} ms</strong>
                  </div>
                </div>
                <div className="field" style={{ marginTop: 14 }}>
                  <span className="label">Invite address</span>
                  <div className="row" style={{ gap: 8 }}>
                    <code
                      className="mono"
                      style={{
                        flex: 1,
                        padding: "9px 12px",
                        borderRadius: 10,
                        background: "var(--panel-soft)",
                        border: "1px solid var(--line-soft)",
                        fontSize: 12,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {inviteBaseUrl(networkInfo)}
                    </code>
                    <button
                      className="btn btn-secondary btn-sm"
                      onClick={async () => {
                        const url = inviteBaseUrl(networkInfo);
                        const ok = await copyText(url);
                        toast({ kind: ok ? "success" : "error", title: ok ? "Address copied" : "Could not copy address", text: url });
                      }}
                    >
                      <Copy size={14} /> Copy
                    </button>
                  </div>
                  <p className="muted small" style={{ marginTop: 8 }}>
                    {networkInfo?.publicUrl
                      ? "Friends can join from anywhere using this public address."
                      : networkInfo?.lanEnabled
                        ? "Friends on the same Wi-Fi can join using this address."
                        : "This PC only. Friends on other PCs can join when LAN sharing or online mode is enabled."}
                  </p>
                </div>
                <div className="row" style={{ gap: 10, marginTop: 14 }}>
                  <button className="btn btn-primary" onClick={() => navigate("/net")}>
                    <RadioTower size={16} /> Open Play Together
                  </button>
                  <button className="btn btn-secondary" onClick={() => navigate("/net?create=1")}>
                    <Plus size={16} /> Create a lobby
                  </button>
                </div>
              </section>
              <section className="panel">
                <div className="panel-head">
                  <h2 className="panel-title">
                    <ShieldCheck size={18} /> Connection diagnostics
                  </h2>
                  <button className="btn btn-secondary btn-sm" onClick={() => void loadDiagnostics()} disabled={diagnosticsLoading}>
                    <RefreshCw size={13} className={diagnosticsLoading ? "spin" : undefined} /> Refresh
                  </button>
                </div>
                {!diagnostics ? (
                  <div className="muted">Diagnostics are not available yet.</div>
                ) : (
                  <>
                    <div className="v12-chip-row" style={{ marginBottom: 10 }}>
                      <span className={classNames("pill", diagnostics.mode === "public" ? "pill-green" : diagnostics.mode === "lan" ? "pill-gold" : "pill-muted")}>{diagnostics.mode}</span>
                      <span className={classNames("pill", diagnostics.secure ? "pill-green" : "pill-muted")}>{diagnostics.secure ? "secure HTTPS/WSS" : "not HTTPS"}</span>
                      <span className={classNames("pill", diagnostics.stunConfigured ? "pill-green" : "pill-red")}>STUN {diagnostics.stunConfigured ? "configured" : "missing"}</span>
                      <span className={classNames("pill", diagnostics.turnConfigured ? "pill-green" : "pill-warn")}>TURN {diagnostics.turnConfigured ? "configured" : "not configured"}</span>
                    </div>
                    <div className="settings-storage-grid">
                      <div><span className="muted small">Version</span><strong>{diagnostics.version}</strong></div>
                      <div><span className="muted small">Host</span><strong className="mono" style={{ fontSize: 12 }}>{diagnostics.host}:{diagnostics.port}</strong></div>
                      <div><span className="muted small">LAN sharing</span><strong>{diagnostics.lanEnabled ? "on" : "off"}</strong></div>
                      <div><span className="muted small">Public URL</span><strong className="mono" style={{ fontSize: 12, overflowWrap: "anywhere" }}>{diagnostics.publicUrl || "—"}</strong></div>
                      <div><span className="muted small">LAN IPs</span><strong className="mono" style={{ fontSize: 12 }}>{diagnostics.lanIps.length ? diagnostics.lanIps.join(", ") : "—"}</strong></div>
                      <div><span className="muted small">ICE servers</span><strong>{diagnostics.iceServers.length}</strong></div>
                    </div>
                    <div className="v12-list" style={{ marginTop: 10 }}>
                      {diagnostics.notes.map((note) => <div className="muted small" key={note}>· {note}</div>)}
                    </div>
                    <div className="v12-chip-row" style={{ marginTop: 8 }}>
                      {diagnostics.iceServers.flatMap((server) => (Array.isArray(server.urls) ? server.urls : [server.urls])).map((url) => (
                        <span className="format-chip" key={url}>{url}</span>
                      ))}
                    </div>
                  </>
                )}
              </section>
            </>
          )}

          {tab === "ai" && (
            <>
              <section className="panel">
                <div className="panel-head">
                  <h2 className="panel-title">
                    <Bot size={18} /> AI providers
                  </h2>
                  <span className="pill pill-blue">{providers.length} configured</span>
                </div>
                <p className="hint" style={{ marginBottom: 12 }}>
                  Optional — MashForge works without any AI provider. Add OpenAI, Anthropic, Ollama, LM Studio, OpenRouter, or any
                  OpenAI-compatible endpoint to enable the project coding agent. API keys stay in your local data store and are masked
                  after saving.
                </p>
                {providers.length === 0 ? (
                  <div className="muted">No AI providers yet. Add one below to enable the project coding agent.</div>
                ) : (
                  <div className="settings-profiles-list">
                    {providers.map((provider) => (
                      <div className="settings-profile-row" key={provider.id} style={{ flexWrap: "wrap" }}>
                        <div className="grow">
                          <div style={{ fontWeight: 650 }}>
                            {provider.name}{" "}
                            {aiSettings?.defaultProviderId === provider.id && <span className="pill pill-green">Default</span>}
                          </div>
                          <div className="muted small">
                            {provider.kind} · {provider.model} · {provider.baseUrl}
                            {provider.hasApiKey ? ` · key ${provider.apiKeyPreview || "saved"}` : " · no key"}
                          </div>
                          <div className="v12-chip-row" style={{ marginTop: 4 }}>
                            <span className="pill pill-muted">workspace: {provider.workspaceAccess || "project"}</span>
                            {provider.contextLimit ? <span className="pill pill-muted">context: {provider.contextLimit} tokens</span> : null}
                            {provider.timeoutMs ? <span className="pill pill-muted">timeout: {provider.timeoutMs} ms</span> : null}
                            {typeof provider.maxRetries === "number" ? <span className="pill pill-muted">retries: {provider.maxRetries}</span> : null}
                          </div>
                          {providerTestResult?.id === provider.id && (
                            <div className={providerTestResult.ok ? "muted small" : "form-error"} style={{ marginTop: 4 }}>
                              <div>{providerTestResult.text}</div>
                              {!providerTestResult.ok && providerTestResult.errorKind && (
                                <div className="small" style={{ marginTop: 4 }}>Error type: {providerTestResult.errorKind}</div>
                              )}
                              {!providerTestResult.ok && providerTestResult.suggestion && (
                                <div className="small" style={{ marginTop: 4 }}>{providerTestResult.suggestion}</div>
                              )}
                              {!providerTestResult.ok && providerTestResult.fallbackProviderName && (
                                <div className="small" style={{ marginTop: 4 }}>Configured fallback: {providerTestResult.fallbackProviderName}</div>
                              )}
                              {!providerTestResult.ok && providerTestResult.copyToAgentAvailable && (
                                <div style={{ marginTop: 6 }}>
                                  <button className="btn btn-secondary btn-sm" onClick={() => navigate("/agent-bridge")}>
                                    <Bot size={13} /> Use Copy to Agent instead
                                  </button>
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                        <button className="btn btn-secondary btn-sm" onClick={() => editProvider(provider)}>
                          Edit
                        </button>
                        <button className="btn btn-secondary btn-sm" onClick={() => void discoverModels(provider)} disabled={discoveringModels}>
                          {discoveringModels ? <span className="btn-spinner" /> : <RefreshCw size={14} />} Models
                        </button>
                        <button className="btn btn-secondary btn-sm" onClick={() => void testProvider(provider)} disabled={testingProviderId === provider.id}>
                          {testingProviderId === provider.id ? <span className="btn-spinner" /> : <ShieldCheck size={14} />} Test
                        </button>
                        <button className="btn btn-ghost btn-sm btn-icon" onClick={() => void deleteProvider(provider)} title="Delete provider" aria-label={`Delete ${provider.name}`}>
                          <Trash2 size={15} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              <section className="panel">
                <div className="panel-head">
                  <h2 className="panel-title">
                    <KeyRound size={18} /> {editingProviderId ? "Edit provider" : "Add provider"}
                  </h2>
                  {editingProviderId && (
                    <button
                      className="btn btn-ghost btn-sm"
                      onClick={() => {
                        setEditingProviderId(null);
                        setProviderForm({ name: "", kind: "openai-compatible", baseUrl: "", model: "", apiKey: "", contextLimit: "", timeoutMs: "", maxRetries: "", workspaceAccess: "project" });
                        setDiscoveredModels([]);
                        setModelDiscoveryError(null);
                      }}
                    >
                      <X size={14} /> Cancel edit
                    </button>
                  )}
                </div>
                <form onSubmit={saveProvider}>
                  <div className="form-grid-2">
                    <div className="field">
                      <label className="label" htmlFor="ai-name">
                        Name
                      </label>
                      <input
                        id="ai-name"
                        className="input"
                        value={providerForm.name}
                        onChange={(e) => setProviderForm((prev) => ({ ...prev, name: e.target.value }))}
                        placeholder="My OpenAI / Local Ollama"
                      />
                    </div>
                    <div className="field">
                      <label className="label" htmlFor="ai-kind">
                        Provider kind
                      </label>
                      <select
                        id="ai-kind"
                        className="select"
                        value={providerForm.kind}
                        onChange={(e) => {
                          const kind = e.target.value;
                          const defaults: Record<string, string> = {
                            ollama: "http://127.0.0.1:11434/v1",
                            lmstudio: "http://127.0.0.1:1234/v1",
                            openai: "https://api.openai.com/v1",
                            anthropic: "https://api.anthropic.com",
                          };
                          setProviderForm((prev) => ({
                            ...prev,
                            kind,
                            baseUrl: prev.baseUrl.trim() ? prev.baseUrl : defaults[kind] || "",
                          }));
                        }}
                      >
                        <option value="openai-compatible">OpenAI-compatible</option>
                        <option value="openai">OpenAI</option>
                        <option value="anthropic">Anthropic</option>
                        <option value="ollama">Ollama (local)</option>
                        <option value="lmstudio">LM Studio (local)</option>
                      </select>
                    </div>
                  </div>
                  <div className="form-grid-2">
                    <div className="field">
                      <label className="label" htmlFor="ai-base">
                        Base URL
                      </label>
                      <input
                        id="ai-base"
                        className="input"
                        value={providerForm.baseUrl}
                        onChange={(e) => setProviderForm((prev) => ({ ...prev, baseUrl: e.target.value }))}
                        placeholder="https://api.openai.com/v1 or http://127.0.0.1:11434/v1"
                      />
                    </div>
                    <div className="field">
                      <label className="label" htmlFor="ai-model">
                        Model
                      </label>
                      <div className="row" style={{ gap: 6 }}>
                        <input
                          id="ai-model"
                          className="input"
                          list="ai-model-options"
                          value={providerForm.model}
                          onChange={(e) => setProviderForm((prev) => ({ ...prev, model: e.target.value }))}
                          placeholder="gpt-4.1-mini / claude-sonnet-4-5 / llama3.1"
                        />
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => void discoverModels()}
                          disabled={discoveringModels || !providerForm.baseUrl.trim()}
                          title="Discover models from this endpoint"
                        >
                          {discoveringModels ? <span className="btn-spinner" /> : <RefreshCw size={14} />} Discover
                        </button>
                      </div>
                      <datalist id="ai-model-options">
                        {discoveredModels.map((model) => (
                          <option key={model.id} value={model.id}>{model.name || model.id}</option>
                        ))}
                      </datalist>
                      {modelDiscoveryError && <div className="muted small" style={{ marginTop: 4 }}>{modelDiscoveryError}</div>}
                      {discoveredModels.length > 0 && (
                        <div className="v12-chip-row" style={{ marginTop: 6 }}>
                          {discoveredModels.slice(0, 12).map((model) => (
                            <button
                              type="button"
                              key={model.id}
                              className={classNames("chip", providerForm.model === model.id && "active")}
                              onClick={() => setProviderForm((prev) => ({ ...prev, model: model.id, ...(model.contextLength ? { contextLimit: String(model.contextLength) } : {}) }))}
                            >
                              {model.id}{model.contextLength ? ` · ${model.contextLength}` : ""}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="form-grid-2">
                    <div className="field">
                      <label className="label" htmlFor="ai-workspace">
                        Workspace access
                      </label>
                      <select
                        id="ai-workspace"
                        className="select"
                        value={providerForm.workspaceAccess}
                        onChange={(e) => setProviderForm((prev) => ({ ...prev, workspaceAccess: e.target.value }))}
                      >
                        <option value="project">Project files (read/write inside project)</option>
                        <option value="read-only">Read-only (no writes or shell)</option>
                        <option value="none">No workspace access (chat only)</option>
                      </select>
                    </div>
                    <div className="field">
                      <label className="label" htmlFor="ai-context">
                        Context limit (tokens, optional)
                      </label>
                      <input
                        id="ai-context"
                        className="input"
                        type="number"
                        min={512}
                        value={providerForm.contextLimit}
                        onChange={(e) => setProviderForm((prev) => ({ ...prev, contextLimit: e.target.value }))}
                        placeholder="e.g. 8192 or 32768"
                      />
                    </div>
                  </div>
                  <div className="form-grid-2">
                    <div className="field">
                      <label className="label" htmlFor="ai-timeout">
                        Request timeout (ms, optional)
                      </label>
                      <input
                        id="ai-timeout"
                        className="input"
                        type="number"
                        min={1000}
                        value={providerForm.timeoutMs}
                        onChange={(e) => setProviderForm((prev) => ({ ...prev, timeoutMs: e.target.value }))}
                        placeholder="180000"
                      />
                    </div>
                    <div className="field">
                      <label className="label" htmlFor="ai-retries">
                        Max retries (0–5, optional)
                      </label>
                      <input
                        id="ai-retries"
                        className="input"
                        type="number"
                        min={0}
                        max={5}
                        value={providerForm.maxRetries}
                        onChange={(e) => setProviderForm((prev) => ({ ...prev, maxRetries: e.target.value }))}
                        placeholder="0"
                      />
                    </div>
                  </div>
                  <div className="field">
                    <label className="label" htmlFor="ai-key">
                      API key {editingProviderId && <span className="muted">(leave blank to keep the saved key)</span>}
                    </label>
                    <input
                      id="ai-key"
                      className="input"
                      type="password"
                      value={providerForm.apiKey}
                      onChange={(e) => setProviderForm((prev) => ({ ...prev, apiKey: e.target.value }))}
                      placeholder="sk-… (not needed for local Ollama)"
                      autoComplete="off"
                    />
                  </div>
                  <button className="btn btn-primary" type="submit" disabled={savingProvider}>
                    {savingProvider ? <span className="btn-spinner" /> : <Save size={16} />} {editingProviderId ? "Save provider" : "Add provider"}
                  </button>
                </form>
              </section>

              <section className="panel">
                <div className="panel-head">
                  <h2 className="panel-title">
                    <ShieldCheck size={18} /> Agent permissions
                  </h2>
                </div>
                <label className="toggle-row">
                  <input
                    type="checkbox"
                    checked={aiSettings?.allowCommands ?? false}
                    onChange={async (e) => {
                      try {
                        const res = await apiClient.updateAISettings({ allowCommands: e.target.checked });
                        setAiSettings(res.settings);
                      } catch (err) {
                        toast({ kind: "error", title: "Could not save AI settings", text: err instanceof Error ? err.message : undefined });
                      }
                    }}
                  />
                  <span className="toggle-ui" />
                  <span className="toggle-text">
                    <strong>Allow shell commands in project folders</strong>
                    <small>The agent can run build and test commands inside the project directory. Disable to restrict it to file edits and adapter tools.</small>
                  </span>
                </label>
                <div className="field" style={{ maxWidth: 220, marginTop: 12 }}>
                  <label className="label" htmlFor="ai-max-iter">
                    Max agent turns
                  </label>
                  <input
                    id="ai-max-iter"
                    className="input"
                    type="number"
                    min={1}
                    max={30}
                    value={aiSettings?.maxIterations ?? 12}
                    onChange={async (e) => {
                      const value = Math.max(1, Math.min(30, Number(e.target.value) || 12));
                      try {
                        const res = await apiClient.updateAISettings({ maxIterations: value });
                        setAiSettings(res.settings);
                      } catch {
                        /* ignore */
                      }
                    }}
                  />
                </div>
                <div className="form-grid-2" style={{ marginTop: 12 }}>
                  <div className="field">
                    <label className="label" htmlFor="ai-default-role">
                      Default agent role
                    </label>
                    <select
                      id="ai-default-role"
                      className="select"
                      value={aiSettings?.defaultRole || "developer"}
                      onChange={async (e) => {
                        try {
                          const res = await apiClient.updateAISettings({ defaultRole: e.target.value as AISettings["defaultRole"] });
                          setAiSettings(res.settings);
                        } catch (err) {
                          toast({ kind: "error", title: "Could not save role", text: err instanceof Error ? err.message : undefined });
                        }
                      }}
                    >
                      <option value="researcher">Researcher</option>
                      <option value="designer">Designer</option>
                      <option value="developer">Developer</option>
                      <option value="tester">Tester</option>
                      <option value="reviewer">Reviewer</option>
                    </select>
                  </div>
                  <div className="field">
                    <label className="label" htmlFor="ai-fallback-provider">
                      Explicit fallback provider
                    </label>
                    <select
                      id="ai-fallback-provider"
                      className="select"
                      value={aiSettings?.fallbackProviderId || ""}
                      onChange={async (e) => {
                        try {
                          const res = await apiClient.updateAISettings({ fallbackProviderId: e.target.value || null });
                          setAiSettings(res.settings);
                        } catch (err) {
                          toast({ kind: "error", title: "Could not save fallback", text: err instanceof Error ? err.message : undefined });
                        }
                      }}
                    >
                      <option value="">No fallback</option>
                      {providers.map((provider) => (
                        <option key={provider.id} value={provider.id}>{provider.name} · {provider.model}</option>
                      ))}
                    </select>
                  </div>
                </div>
                <label className="toggle-row" style={{ marginTop: 12 }}>
                  <input
                    type="checkbox"
                    checked={aiSettings?.allowFallback ?? false}
                    onChange={async (e) => {
                      try {
                        const res = await apiClient.updateAISettings({ allowFallback: e.target.checked });
                        setAiSettings(res.settings);
                      } catch (err) {
                        toast({ kind: "error", title: "Could not save fallback setting", text: err instanceof Error ? err.message : undefined });
                      }
                    }}
                  />
                  <span className="toggle-ui" />
                  <span className="toggle-text">
                    <strong>Allow explicit fallback provider</strong>
                    <small>Only when a fallback provider is selected above. MashForge reports the switch on the run and never silently changes providers or switches to a paid service.</small>
                  </span>
                </label>
                <div className="v13-note" style={{ marginTop: 12 }}>
                  <Bot size={15} />
                  <div>
                    Provider failures are classified as quota, auth, model, timeout, context, unavailable, or network errors. When a direct provider is unavailable or
                    you do not want to configure one, <button className="link-button" onClick={() => navigate("/agent-bridge")}>Copy to Agent</button> works with any agent without an API key.
                  </div>
                </div>
              </section>

              <section className="panel">
                <div className="panel-head">
                  <h2 className="panel-title">
                    <Bot size={18} /> Bring your own agent
                  </h2>
                </div>
                <p className="muted" style={{ marginTop: 0 }}>
                  Connect OpenCode, Claude Code, Codex CLI, Aider, Continue, Cline, Roo Code, or a custom CLI. MashForge owns the shared task contract, snapshots, and review/rollback; the connected agent owns execution. Every external executable must be approved before it can run.
                </p>
                <button className="btn btn-primary" onClick={() => navigate("/agents")}>
                  <Bot size={15} /> Open Agent Manager
                </button>
              </section>
            </>
          )}

          {tab === "appearance" && (
            <section className="panel">
              <div className="panel-head">
                <h2 className="panel-title">
                  <Palette size={18} /> Appearance & motion
                </h2>
              </div>
              <div className="settings-toggles">
                <label className="toggle-row">
                  <input
                    type="checkbox"
                    checked={settings.reduceMotion}
                    onChange={(e) => void updateSettings({ reduceMotion: e.target.checked })}
                  />
                  <span className="toggle-ui" />
                  <span className="toggle-text">
                    <strong>Reduce motion</strong>
                    <small>Turn off carousel autoplay and most transitions.</small>
                  </span>
                </label>
                <label className="toggle-row">
                  <input type="checkbox" checked={settings.sounds} onChange={(e) => void updateSettings({ sounds: e.target.checked })} />
                  <span className="toggle-ui" />
                  <span className="toggle-text">
                    <strong>Interface sounds</strong>
                    <small>Subtle audio cues for joins, starts, and scores.</small>
                  </span>
                </label>
              </div>
              <div className="settings-theme-preview">
                <div className="settings-theme-card">
                  <span className="settings-theme-swatch" style={{ background: "linear-gradient(135deg, #3b82f6, #ef4444)" }} />
                  <div>
                    <strong>Cobalt Crimson</strong>
                    <span className="muted small">Blue-to-red gradient theme</span>
                  </div>
                  <span className="pill pill-green">
                    <Check size={12} /> Active
                  </span>
                </div>
              </div>
            </section>
          )}

          {tab === "about" && (
            <>
              <section className="panel about-hero">
                <div className="about-brand">
                  <MashForgeMark size={54} />
                  <div>
                    <div className="about-title">MashForge</div>
                    <div className="muted">Mashups and Mods · v1.5.4</div>
                  </div>
                </div>
                <p className="about-copy">
                  MashForge is a desktop workspace for game mashups and mods. Discover and play mashups, keep your games
                  and projects in one place, create real mods with AI, and play with friends through invite-link lobbies and voice chat.
                </p>
                <div className="about-pills">
                  <span className="pill pill-blue">
                    <Sparkles size={12} /> Create your own mashups
                  </span>
                  <span className="pill pill-green">
                    <RadioTower size={12} /> Play Together up to 256 players
                  </span>
                  <span className="pill pill-purple">
                    <Monitor size={12} /> Windows desktop + local web
                  </span>
                  <span className="pill">
                    <ShieldCheck size={12} /> Local-first data
                  </span>
                </div>
              </section>
              <section className="panel">
                <div className="panel-head">
                  <h2 className="panel-title">
                    <SettingsIcon size={18} /> What's real and what's a preview
                  </h2>
                </div>
                <ul className="settings-info-list">
                  <li>
                    <Check size={15} /> <strong>Real:</strong> catalog, search, profiles, library installs with staged files, reversible
                    uninstall, real mod projects with file editing, validation, build, install/backup/restore, enable/disable, game launch
                    adapters, configurable AI providers with a tool-using coding agent, publishing, Play Together lobbies, chat, invite
                    links, voice signaling, and the server-authoritative MashForge Arena multiplayer game.
                  </li>
                  <li>
                    <Check size={15} /> <strong>Real game adapters:</strong> Minecraft Java resource packs and Stardew Valley SMAPI mods
                    create real files and install into the game folder with backups. Imported mod archives can be installed through the
                    generic overlay adapter when the game loads files from that folder.
                  </li>
                  <li>
                    <Info size={15} /> <strong>Arena preview:</strong> catalog mashups without a real mod project still stage a recipe and
                    launch the built-in MashForge Arena preview. It is clearly labeled and never claims to modify a real game.
                  </li>
                  <li>
                    <Info size={15} /> <strong>Not included:</strong> proprietary game-patching engines, bundled AI models, or
                    third-party game files. AI features use providers you configure; unsupported games show a compatibility status and
                    missing integration instead of pretending to work.
                  </li>
                  <li>
                    <Info size={15} /> <strong>Independent project:</strong> MashForge is not affiliated with any game publisher or
                    third-party catalog. Catalog metadata and media are provided for personal use.
                  </li>
                </ul>
              </section>
              <section className="panel">
                <div className="panel-head">
                  <h2 className="panel-title">
                    <FolderOpen size={18} /> Data & credits
                  </h2>
                </div>
                <div className="about-credits">
                  <div>
                    <span className="muted small">Data</span>
                    <strong>Local JSON store + staged install folders</strong>
                  </div>
                  <div>
                    <span className="muted small">Stack</span>
                    <strong>Electron · React · Vite · Express · WebSocket · WebRTC · Canvas</strong>
                  </div>
                  <div>
                    <span className="muted small">Catalog</span>
                    <strong>Catalog snapshot (Oct 2026)</strong>
                  </div>
                </div>
                <div className="row" style={{ gap: 10, marginTop: 14 }}>
                  <button className="btn btn-secondary" onClick={() => navigate("/discover")}>
                    Back to Discover
                  </button>
                  <button className="btn btn-secondary" onClick={() => navigate("/create")}>
                    Start creating
                  </button>
                </div>
              </section>
            </>
          )}
        </div>
      </div>

      <Modal
        open={Boolean(configGame)}
        onClose={() => setConfigGame(null)}
        title={
          <>
            <Gamepad2 size={20} /> Configure {configGame?.name}
          </>
        }
        subtitle="Point MashForge at the real game folder, executable, and mod directory. These paths are used by adapters for install, backup, and launch."
        footer={
          <>
            <button className="btn btn-secondary" onClick={() => setConfigGame(null)} disabled={savingGameConfig}>
              Cancel
            </button>
            <button className="btn btn-primary" type="submit" form="game-config-form" disabled={savingGameConfig}>
              {savingGameConfig ? <span className="btn-spinner" /> : <Save size={15} />} Save paths
            </button>
          </>
        }
      >
        <form id="game-config-form" onSubmit={saveGameConfig}>
          <div className="field">
            <label className="label" htmlFor="game-install-path">
              Game / profile folder
            </label>
            <input
              id="game-install-path"
              className="input"
              value={configInstallPath}
              onChange={(e) => setConfigInstallPath(e.target.value)}
              placeholder="C:\Program Files (x86)\Steam\steamapps\common\Stardew Valley or %APPDATA%\.minecraft"
            />
          </div>
          <div className="field">
            <label className="label" htmlFor="game-exe-path">
              Executable or launcher <span className="muted">(optional)</span>
            </label>
            <input
              id="game-exe-path"
              className="input"
              value={configExecutablePath}
              onChange={(e) => setConfigExecutablePath(e.target.value)}
              placeholder="C:\...\MinecraftLauncher.exe or C:\...\StardewModdingAPI.exe"
            />
          </div>
          <div className="form-grid-2">
            <div className="field">
              <label className="label" htmlFor="game-mods-dir">
                Mods folder <span className="muted">(optional)</span>
              </label>
              <input
                id="game-mods-dir"
                className="input"
                value={configModsDir}
                onChange={(e) => setConfigModsDir(e.target.value)}
                placeholder="Mods or Data"
              />
            </div>
            <div className="field">
              <label className="label" htmlFor="game-steam-id">
                Steam App ID <span className="muted">(optional)</span>
              </label>
              <input
                id="game-steam-id"
                className="input"
                value={configSteamAppId}
                onChange={(e) => setConfigSteamAppId(e.target.value)}
                placeholder="413150"
              />
            </div>
          </div>
        </form>
      </Modal>
    </div>
  );
}
