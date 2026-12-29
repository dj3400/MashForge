import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  Copy,
  Crown,
  DoorOpen,
  Globe2,
  Link2,
  Lock,
  LogOut,
  Mic,
  MicOff,
  Play,
  Plus,
  RadioTower,
  Send,
  Shield,
  Sparkles,
  UserMinus,
  UserPlus,
  Users,
  Volume2,
  VolumeX,
  Wifi,
  X,
} from "lucide-react";
import type { Lobby as LobbyType, LobbyChatMessage, Mashup } from "../../shared/types";
import { apiClient } from "../lib/api";
import { socket } from "../lib/ws";
import { useApp } from "../state/AppContext";
import { useVoice } from "../state/VoiceContext";
import { Avatar, GamePair } from "../components/Brand";
import { Modal } from "../components/Modal";
import { EmptyState } from "../components/EmptyState";
import { classNames, copyText, formatClock, inviteDisplay as formatInviteDisplay, inviteUrl, timeAgo } from "../lib/format";

export function Lobby() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const { profile, setActiveLobby, friends, toast, wsStatus, latency, networkInfo, launchMashup } = useApp();
  const voice = useVoice();

  const [lobby, setLobby] = useState<LobbyType | null>(null);
  const [mashup, setMashup] = useState<Mashup | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [chatInput, setChatInput] = useState("");
  const [sendingChat, setSendingChat] = useState(false);
  const [starting, setStarting] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [copied, setCopied] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [invited, setInvited] = useState<Record<string, boolean>>({});
  const chatEndRef = useRef<HTMLDivElement>(null);
  const navigatedRef = useRef(false);
  const lobbyRef = useRef<LobbyType | null>(null);
  const mashupRef = useRef<Mashup | null>(null);

  useEffect(() => {
    lobbyRef.current = lobby;
  }, [lobby]);
  useEffect(() => {
    if (lobby) setActiveLobby(lobby);
  }, [lobby, setActiveLobby]);
  useEffect(() => {
    mashupRef.current = mashup;
  }, [mashup]);

  const applyLobby = useCallback(
    (next: LobbyType) => {
      setLobby(next);
      setActiveLobby(next);
    },
    [setActiveLobby],
  );

  const hostStartedRef = useRef(false);

  const goPlay = useCallback(
    (arenaId: string, lobbyId: string, slug: string) => {
      if (navigatedRef.current) return;
      navigatedRef.current = true;
      navigate(`/play/${slug}?arena=${encodeURIComponent(arenaId)}&lobby=${encodeURIComponent(lobbyId)}`);
    },
    [navigate],
  );

  const launchRealGame = useCallback(
    async (slug: string, lobbyId: string) => {
      try {
        const res = await launchMashup(slug, lobbyId);
        if (res.mode === "game" && res.launch?.ok) {
          toast({ kind: "success", title: "Game launched", text: res.launch.message });
          return;
        }
        if (res.mode === "blocked") {
          toast({ kind: "error", title: "Could not launch the real game", text: res.reason || res.launch?.message || "Game integration is not ready." });
          return;
        }
        if (res.arenaId) goPlay(res.arenaId, lobbyId, slug);
      } catch (err) {
        toast({ kind: "error", title: "Could not launch the session", text: err instanceof Error ? err.message : undefined });
      }
    },
    [goPlay, launchMashup, toast],
  );

  useEffect(() => {
    let cancelled = false;
    navigatedRef.current = false;
    setLoading(true);
    setError(null);
    (async () => {
      if (!profile) return;
      try {
        const res = await apiClient.lobby(id);
        let l = res.lobby;
        if (!l.players.some((p) => p.id === profile.id)) {
          const joined = await apiClient.joinLobby({ lobbyId: id });
          l = joined.lobby;
        }
        if (cancelled) return;
        applyLobby(l);
        socket.send({ type: "lobby:subscribe", lobbyId: id });
        apiClient
          .mashup(l.mashupSlug)
          .then((m) => {
            if (!cancelled) setMashup(m.mashup);
          })
          .catch(() => undefined);
      } catch (err) {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "Could not join this lobby.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
      socket.send({ type: "lobby:unsubscribe", lobbyId: id });
    };
  }, [applyLobby, id, profile]);

  useEffect(() => {
    if (wsStatus === "open" && id && lobbyRef.current?.id === id) {
      socket.send({ type: "lobby:subscribe", lobbyId: id });
    }
  }, [id, wsStatus]);

  useEffect(() => {
    const offs: Array<() => void> = [];
    offs.push(
      socket.on<{ lobby: LobbyType }>("lobby:update", ({ lobby: next }) => {
        if (next.id !== id) return;
        if (profile && !next.players.some((p) => p.id === profile.id)) {
          if (voice.joinedLobbyId === id) voice.leave();
          setActiveLobby(null);
          navigate("/net");
          return;
        }
        applyLobby(next);
      }),
    );
    offs.push(
      socket.on<{ lobbyId: string; message: LobbyChatMessage }>("lobby:chat", ({ lobbyId, message }) => {
        if (lobbyId !== id) return;
        setLobby((prev) => {
          if (!prev) return prev;
          if (prev.chat.some((m) => m.id === message.id)) return prev;
          const next = { ...prev, chat: [...prev.chat, message] };
          return next;
        });
      }),
    );
    offs.push(
      socket.on<{ lobbyId: string; arenaId: string; mashupSlug: string; mode?: "arena" | "game" }>("lobby:started", ({ lobbyId, arenaId, mashupSlug, mode }) => {
        if (lobbyId !== id) return;
        const slug = mashupSlug || lobbyRef.current?.mashupSlug || "";
        if (mode === "game") {
          if (hostStartedRef.current) return;
          void launchRealGame(slug, id);
          return;
        }
        goPlay(arenaId, id, slug);
      }),
    );
    offs.push(
      socket.on<{ lobbyId: string; reason: string }>("lobby:closed", ({ lobbyId }) => {
        if (lobbyId !== id) return;
        if (voice.joinedLobbyId === id) voice.leave();
        setActiveLobby(null);
        navigate("/net");
      }),
    );
    return () => {
      for (const off of offs) off();
    };
  }, [applyLobby, goPlay, id, launchRealGame, navigate, profile, setActiveLobby, voice]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [lobby?.chat.length]);

  const me = useMemo(() => lobby?.players.find((p) => p.id === profile?.id) || null, [lobby, profile?.id]);
  const isHost = Boolean(me?.isHost || lobby?.hostId === profile?.id);
  const sortedPlayers = useMemo(() => {
    if (!lobby) return [];
    return [...lobby.players].sort((a, b) => {
      if (a.isHost !== b.isHost) return a.isHost ? -1 : 1;
      if (a.ready !== b.ready) return a.ready ? -1 : 1;
      return +new Date(a.joinedAt) - +new Date(b.joinedAt);
    });
  }, [lobby]);
  const readyCount = lobby?.players.filter((p) => p.ready).length || 0;
  const inVoice = voice.joinedLobbyId === id;
  const inviteCopy = lobby ? inviteUrl(lobby.code, networkInfo) : "";
  const inviteDisplay = lobby ? formatInviteDisplay(lobby.code, networkInfo) : "";
  const inviteIsLocal = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/)/i.test(inviteCopy);
  const sessionElapsed = lobby?.arenaId ? "" : "";

  const copyInvite = async () => {
    if (!lobby) return;
    const ok = await copyText(inviteCopy);
    setCopied(ok);
    toast({ kind: ok ? "success" : "error", title: ok ? "Invite link copied" : "Could not copy link", text: inviteCopy });
    window.setTimeout(() => setCopied(false), 2000);
  };

  const toggleReady = async () => {
    if (!lobby || !me) return;
    try {
      const res = await apiClient.readyLobby(id, !me.ready);
      applyLobby(res.lobby);
    } catch (err) {
      toast({ kind: "error", title: "Could not update ready state", text: err instanceof Error ? err.message : undefined });
    }
  };

  const startSession = async () => {
    if (!lobby || !isHost) return;
    setStarting(true);
    hostStartedRef.current = true;
    try {
      const res = await apiClient.startLobby(id);
      applyLobby(res.lobby);
      if (res.mode === "game") {
        toast({ kind: "success", title: "Game launched", text: res.launch?.message || "Launched the real game for this lobby." });
        window.setTimeout(() => {
          hostStartedRef.current = false;
        }, 1500);
      } else {
        goPlay(res.arenaId, id, lobby.mashupSlug);
      }
    } catch (err) {
      hostStartedRef.current = false;
      toast({ kind: "error", title: "Could not start the session", text: err instanceof Error ? err.message : undefined });
    } finally {
      setStarting(false);
    }
  };

  const patchLobby = async (patch: { locked?: boolean; visibility?: "private" | "public" }) => {
    if (!lobby) return;
    try {
      const res = await apiClient.patchLobby(id, patch);
      applyLobby(res.lobby);
      toast({
        kind: "success",
        title:
          patch.locked !== undefined
            ? res.lobby.locked
              ? "Lobby locked"
              : "Lobby unlocked"
            : res.lobby.visibility === "public"
              ? "Lobby is now public"
              : "Lobby is now invite-only",
      });
    } catch (err) {
      toast({ kind: "error", title: "Could not update lobby", text: err instanceof Error ? err.message : undefined });
    }
  };

  const kick = async (playerId: string, name: string) => {
    try {
      const res = await apiClient.kickFromLobby(id, playerId);
      applyLobby(res.lobby);
      toast({ kind: "success", title: `${name} was removed from the lobby` });
    } catch (err) {
      toast({ kind: "error", title: "Could not kick player", text: err instanceof Error ? err.message : undefined });
    }
  };

  const leave = async () => {
    if (!lobby || leaving) return;
    setLeaving(true);
    try {
      if (inVoice) voice.leave();
      await apiClient.leaveLobby(id);
      setActiveLobby(null);
      navigate("/net");
    } catch (err) {
      toast({ kind: "error", title: "Could not leave lobby", text: err instanceof Error ? err.message : undefined });
      setLeaving(false);
    }
  };

  const sendChat = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = chatInput.trim();
    if (!text || sendingChat) return;
    setSendingChat(true);
    setChatInput("");
    try {
      const res = await apiClient.chatLobby(id, text);
      setLobby((prev) => {
        if (!prev) return prev;
        if (prev.chat.some((m) => m.id === res.message.id)) return prev;
        const next = { ...prev, chat: [...prev.chat, res.message] };
        return next;
      });
    } catch (err) {
      setChatInput(text);
      toast({ kind: "error", title: "Message not sent", text: err instanceof Error ? err.message : undefined });
    } finally {
      setSendingChat(false);
    }
  };

  const inviteFriend = async (friendId: string, name: string) => {
    try {
      await apiClient.inviteToLobby(id, friendId);
      setInvited((prev) => ({ ...prev, [friendId]: true }));
      toast({ kind: "success", title: `Invite sent to ${name}`, text: "They'll get a notification with a link to this lobby." });
    } catch (err) {
      toast({ kind: "error", title: "Could not send invite", text: err instanceof Error ? err.message : undefined });
    }
  };

  if (loading) {
    return (
      <div className="page lobby-page">
        <div className="skeleton" style={{ height: 28, width: 180, borderRadius: 8 }} />
        <div className="skeleton" style={{ height: 190, borderRadius: 20 }} />
        <div className="lobby-grid">
          <div className="skeleton" style={{ height: 380, borderRadius: 16 }} />
          <div className="skeleton" style={{ height: 380, borderRadius: 16 }} />
        </div>
      </div>
    );
  }

  if (error || !lobby) {
    return (
      <div className="page lobby-page">
        <EmptyState
          icon={<Lock size={36} />}
          title="Could not join this lobby"
          text={error || "The lobby may be full, locked, or closed."}
          actions={
            <>
              <button className="btn btn-primary" onClick={() => navigate("/net")}>
                Browse public lobbies
              </button>
              <button className="btn btn-secondary" onClick={() => navigate("/discover")}>
                Back to Discover
              </button>
            </>
          }
        />
      </div>
    );
  }

  const cover = mashup?.cover || "";
  const voiceParticipants = sortedPlayers.filter((p) => {
    if (p.id === profile?.id) return inVoice;
    const vs = voice.peerStates[p.id];
    return vs ? vs.inVoice : p.inVoice;
  });

  return (
    <div className="page lobby-page fade-in">
      <div className="lobby-topbar">
        <button className="btn btn-ghost" onClick={() => navigate("/net")}>
          <ArrowLeft size={16} /> MashForge Net
        </button>
        <div className="row wrap" style={{ gap: 8 }}>
          <span className={classNames("pill", lobby.visibility === "public" ? "pill-blue" : "pill-purple")}>
            {lobby.visibility === "public" ? <Globe2 size={12} /> : <Lock size={12} />}
            {lobby.visibility === "public" ? "Public lobby" : "Invite only"}
          </span>
          {lobby.locked && (
            <span className="pill pill-warn">
              <Lock size={12} /> Locked
            </span>
          )}
          <span className={classNames("pill", wsStatus === "open" ? "pill-green" : "pill-warn")}>
            <Wifi size={12} /> {wsStatus === "open" ? `${latency || 0} ms` : "Reconnecting"}
          </span>
          <button className="btn btn-danger btn-sm" onClick={() => void leave()} disabled={leaving}>
            <LogOut size={14} /> Leave lobby
          </button>
        </div>
      </div>

      <section className="lobby-hero">
        {cover && <img className="lobby-hero-bg" src={cover} alt="" />}
        <div className="lobby-hero-shade" />
        <div className="lobby-hero-content">
          <div className="lobby-hero-left">
            <div className="lobby-hero-eyebrow">
              <RadioTower size={14} /> MashForge Net lobby
              {mashup && (
                <>
                  <span className="dot">·</span>
                  <span>{mashup.title}</span>
                </>
              )}
            </div>
            <h1>{lobby.name}</h1>
            <div className="lobby-hero-meta">
              <span>
                <Users size={14} /> {lobby.players.length}/{lobby.maxPlayers} players
              </span>
              <span className="dot">·</span>
              <span>
                <Crown size={13} /> Host {lobby.players.find((p) => p.isHost)?.name || "—"}
              </span>
              <span className="dot">·</span>
              <span>{lobby.region || "auto"}</span>
              {mashup && (
                <>
                  <span className="dot">·</span>
                  <GamePair games={mashup.games} size={20} />
                </>
              )}
            </div>
          </div>
          <div className="lobby-invite-card">
            <div className="lobby-invite-label">
              <Link2 size={14} /> Invite link
            </div>
            <div className="lobby-invite-row">
              <code>{inviteDisplay}</code>
              <button className="btn btn-primary btn-sm" onClick={() => void copyInvite()}>
                {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? "Copied" : "Copy link"}
              </button>
            </div>
            <div className="lobby-invite-hint">
              {networkInfo?.publicUrl
                ? "Friends with this link can join straight into this lobby."
                : inviteIsLocal
                  ? "Same-PC link — launch in LAN mode to invite another device."
                  : "Friends on this network can open this link to join straight into the lobby."}
            </div>
          </div>
        </div>
      </section>

      {lobby.status === "playing" && lobby.arenaId && (
        <div className="lobby-session-banner">
          <span className="live-dot" style={{ background: "var(--gold)" }} />
          <div className="grow">
            <strong>Session in progress</strong>
            <span> The host started the built-in MashForge Arena. Jump in whenever you're ready.</span>
          </div>
          <button className="btn btn-primary btn-sm" onClick={() => goPlay(lobby.arenaId!, lobby.id, lobby.mashupSlug)}>
            <Play size={14} fill="currentColor" /> Join session
          </button>
        </div>
      )}

      {lobby.status === "playing" && !lobby.arenaId && (
        <div className="lobby-session-banner">
          <span className="live-dot" style={{ background: "var(--gold)" }} />
          <div className="grow">
            <strong>Real game session in progress</strong>
            <span> The host launched the real game with the installed mod. Launch your copy to join.</span>
          </div>
          <button className="btn btn-primary btn-sm" onClick={() => void launchRealGame(lobby.mashupSlug, lobby.id)}>
            <Play size={14} fill="currentColor" /> Launch game
          </button>
        </div>
      )}

      <div className="lobby-grid">
        <div className="lobby-main">
          <section className="panel lobby-players-panel">
            <div className="panel-head">
              <h2 className="panel-title">
                <Users size={18} /> Players
                <span className="pill pill-blue">
                  {lobby.players.length}/{lobby.maxPlayers}
                </span>
              </h2>
              <div className="row" style={{ gap: 8 }}>
                <span className="pill pill-green">
                  <CheckCircle2 size={12} /> {readyCount} ready
                </span>
                <button className="btn btn-secondary btn-sm" onClick={() => setInviteOpen(true)}>
                  <UserPlus size={14} /> Invite friends
                </button>
              </div>
            </div>
            <div className="lobby-players-grid">
              {sortedPlayers.map((p) => {
                const isMe = p.id === profile?.id;
                const vs = isMe
                  ? { speaking: voice.speaking, muted: voice.muted, deafened: voice.deafened, inVoice }
                  : voice.peerStates[p.id] || {
                      speaking: p.speaking,
                      muted: p.muted,
                      deafened: p.deafened,
                      inVoice: p.inVoice,
                    };
                return (
                  <div
                    key={p.id}
                    className={classNames(
                      "lobby-player-card",
                      p.isHost && "host",
                      p.ready && "ready",
                      vs.speaking && "speaking",
                      isMe && "me",
                    )}
                  >
                    <span className={classNames("lobby-player-avatar", vs.speaking && "speaking")}>
                      <Avatar profile={p} size="lg" presence={vs.inVoice ? "online" : undefined} />
                      {vs.speaking && <span className="speaking-ring" />}
                    </span>
                    <div className="lobby-player-info">
                      <div className="lobby-player-name">
                        {p.name}
                        {isMe && <span className="you-tag">You</span>}
                      </div>
                      <div className="lobby-player-handle">@{p.handle}</div>
                      <div className="lobby-player-badges">
                        {p.isHost && (
                          <span className="pill pill-gold">
                            <Crown size={11} /> Host
                          </span>
                        )}
                        {p.ready ? (
                          <span className="pill pill-green">
                            <Check size={11} /> Ready
                          </span>
                        ) : (
                          <span className="pill">Not ready</span>
                        )}
                        {vs.inVoice && (
                          <span className={classNames("pill", vs.muted ? "pill-warn" : "pill-blue")}>
                            {vs.muted ? <MicOff size={11} /> : <Mic size={11} />} {vs.muted ? "Muted" : "Voice"}
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="lobby-player-side">
                      <span className="lobby-ping" title="Latency">
                        <Wifi size={12} /> {p.ping || 0} ms
                      </span>
                      {isHost && !p.isHost && (
                        <button
                          className="btn btn-ghost btn-sm btn-icon"
                          onClick={() => void kick(p.id, p.name)}
                          title={`Kick ${p.name}`}
                          aria-label={`Kick ${p.name}`}
                        >
                          <UserMinus size={15} />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
              {lobby.players.length < lobby.maxPlayers && (
                <button className="lobby-player-empty" onClick={() => setInviteOpen(true)}>
                  <span className="lobby-player-empty-icon">
                    <Plus size={20} />
                  </span>
                  <span>
                    <strong>Open slot</strong>
                    <small>{lobby.maxPlayers - lobby.players.length} spots left · invite a friend</small>
                  </span>
                </button>
              )}
            </div>
          </section>

          <section className="panel lobby-controls-panel">
            {isHost ? (
              <>
                <div className="panel-head">
                  <h2 className="panel-title">
                    <Shield size={18} /> Host controls
                  </h2>
                  <span className="pill pill-gold">
                    <Crown size={12} /> You're the host
                  </span>
                </div>
                <div className="lobby-start-row">
                  <button className="btn btn-primary btn-xl grow" onClick={() => void startSession()} disabled={starting}>
                    {starting ? <span className="btn-spinner" /> : <Play size={20} fill="currentColor" />}
                    {starting ? "Starting session…" : "Start session for everyone"}
                  </button>
                  <div className="lobby-start-note">
                    <strong>Built-in MashForge Arena</strong>
                    <span>Launches a real-time playable session for everyone in the lobby.</span>
                  </div>
                </div>
                <div className="lobby-host-toggles">
                  <button className="lobby-toggle" onClick={() => void patchLobby({ locked: !lobby.locked })}>
                    <span className={classNames("toggle-ui", lobby.locked && "on")} />
                    <span>
                      <strong>{lobby.locked ? "Lobby locked" : "Lock lobby"}</strong>
                      <small>{lobby.locked ? "New players can't join until you unlock it." : "Stop new players from joining."}</small>
                    </span>
                  </button>
                  <button
                    className="lobby-toggle"
                    onClick={() => void patchLobby({ visibility: lobby.visibility === "public" ? "private" : "public" })}
                  >
                    <span className={classNames("toggle-ui", lobby.visibility === "private" && "on")} />
                    <span>
                      <strong>{lobby.visibility === "public" ? "Listed publicly" : "Invite-only"}</strong>
                      <small>
                        {lobby.visibility === "public"
                          ? "Anyone browsing MashForge Net can join this lobby."
                          : "Only people with the invite link can join."}
                      </small>
                    </span>
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="panel-head">
                  <h2 className="panel-title">
                    <Sparkles size={18} /> Ready up
                  </h2>
                  <span className="pill pill-blue">Waiting for host</span>
                </div>
                <div className="lobby-ready-row">
                  <button
                    className={classNames("btn btn-xl grow", me?.ready ? "btn-secondary" : "btn-primary")}
                    onClick={() => void toggleReady()}
                  >
                    {me?.ready ? <CheckCircle2 size={20} /> : <Check size={20} />}
                    {me?.ready ? "You're ready — waiting for host" : "I'm ready"}
                  </button>
                  <div className="lobby-start-note">
                    <strong>{lobby.players.find((p) => p.isHost)?.name || "The host"} starts the session</strong>
                    <span>You'll jump into the built-in MashForge Arena automatically when they do.</span>
                  </div>
                </div>
              </>
            )}
          </section>
        </div>

        <aside className="lobby-side">
          <section className="panel lobby-voice-panel">
            <div className="panel-head">
              <h2 className="panel-title">
                <Mic size={18} /> Voice chat
              </h2>
              <span className={classNames("pill", inVoice ? "pill-green" : "pill")}>
                <span className="live-dot" style={{ background: inVoice ? undefined : "#77777d" }} />
                {inVoice ? "Connected" : "Not joined"}
              </span>
            </div>
            {!inVoice ? (
              <>
                <p className="lobby-voice-desc">
                  Join open-mic voice with everyone in this lobby. MashForge Net uses peer-to-peer WebRTC audio — headphones
                  recommended.
                </p>
                <button className="btn btn-primary btn-wide" onClick={() => void voice.join(id)} disabled={voice.connecting}>
                  {voice.connecting ? <span className="btn-spinner" /> : <Mic size={16} />}
                  {voice.connecting ? "Requesting microphone…" : "Join voice chat"}
                </button>
              </>
            ) : (
              <>
                <div className="lobby-voice-controls">
                  <button
                    className={classNames("voice-ctl", voice.muted && "active")}
                    onClick={voice.toggleMute}
                    title={voice.muted ? "Unmute microphone" : "Mute microphone"}
                  >
                    {voice.muted ? <MicOff size={18} /> : <Mic size={18} />}
                    <span>{voice.muted ? "Unmute" : "Mute"}</span>
                  </button>
                  <button
                    className={classNames("voice-ctl", voice.deafened && "active")}
                    onClick={voice.toggleDeafen}
                    title={voice.deafened ? "Undeafen" : "Deafen"}
                  >
                    {voice.deafened ? <VolumeX size={18} /> : <Volume2 size={18} />}
                    <span>{voice.deafened ? "Undeafen" : "Deafen"}</span>
                  </button>
                  <button className="voice-ctl danger" onClick={voice.leave} title="Leave voice">
                    <DoorOpen size={18} />
                    <span>Leave</span>
                  </button>
                </div>
                <div className={classNames("lobby-voice-self", voice.speaking && "speaking")}>
                  <span className="voice-level">
                    <span className="voice-level-bar" style={{ width: voice.speaking ? "78%" : voice.muted ? "0%" : "18%" }} />
                  </span>
                  <span>{voice.muted ? "Microphone muted" : voice.speaking ? "You're speaking" : "Mic is live"}</span>
                </div>
              </>
            )}
            {voice.error && (
              <div className="lobby-voice-error">
                <MicOff size={14} /> {voice.error}
              </div>
            )}
            <div className="lobby-voice-participants">
              <div className="lobby-voice-participants-title">
                In voice <span>{voiceParticipants.length}</span>
              </div>
              {voiceParticipants.length === 0 ? (
                <div className="muted small">No one is in voice yet.</div>
              ) : (
                voiceParticipants.map((p) => {
                  const isMe = p.id === profile?.id;
                  const vs = isMe
                    ? { speaking: voice.speaking, muted: voice.muted, deafened: voice.deafened, inVoice }
                    : voice.peerStates[p.id] || { speaking: p.speaking, muted: p.muted, deafened: p.deafened, inVoice: p.inVoice };
                  return (
                    <div key={p.id} className={classNames("voice-participant", vs.speaking && "speaking")}>
                      <span className="voice-participant-avatar">
                        <Avatar profile={p} size="sm" />
                        {vs.speaking && <span className="speaking-ring" />}
                      </span>
                      <span className="grow truncate">{p.name}</span>
                      {vs.muted ? <MicOff size={13} style={{ color: "var(--warn)" }} /> : vs.speaking ? <Volume2 size={13} style={{ color: "var(--green)" }} /> : <Mic size={13} style={{ color: "var(--muted-2)" }} />}
                    </div>
                  );
                })
              )}
            </div>
          </section>

          <section className="panel lobby-chat-panel">
            <div className="panel-head">
              <h2 className="panel-title">
                <Send size={17} /> Lobby chat
              </h2>
              <span className="muted small">{lobby.chat.length} {lobby.chat.length === 1 ? "message" : "messages"}</span>
            </div>
            <div className="lobby-chat-list">
              {lobby.chat.length === 0 && (
                <div className="lobby-chat-empty">
                  <Send size={20} />
                  <span>Say hi to your lobby. Messages are delivered instantly.</span>
                </div>
              )}
              {lobby.chat.map((m) => {
                if (m.system) {
                  return (
                    <div key={m.id} className="lobby-chat-system">
                      {m.text}
                    </div>
                  );
                }
                const own = m.fromId === profile?.id;
                return (
                  <div key={m.id} className={classNames("lobby-chat-msg", own && "own")}>
                    {!own && <Avatar profile={{ name: m.name, avatarColor: m.avatarColor, avatarEmoji: m.avatarEmoji }} size="sm" />}
                    <div className="lobby-chat-bubble">
                      {!own && <div className="lobby-chat-name">{m.name}</div>}
                      <div className="lobby-chat-text">{m.text}</div>
                      <div className="lobby-chat-time">{timeAgo(m.createdAt)}</div>
                    </div>
                  </div>
                );
              })}
              <div ref={chatEndRef} />
            </div>
            <form className="lobby-chat-form" onSubmit={sendChat}>
              <input
                className="input"
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                placeholder="Message your lobby…"
                maxLength={200}
                aria-label="Lobby chat message"
              />
              <button className="btn btn-primary btn-icon" type="submit" disabled={!chatInput.trim() || sendingChat} aria-label="Send message">
                {sendingChat ? <span className="btn-spinner" /> : <Send size={16} />}
              </button>
            </form>
          </section>
        </aside>
      </div>

      <Modal
        open={inviteOpen}
        onClose={() => setInviteOpen(false)}
        title={
          <>
            <UserPlus size={20} /> Invite friends to {lobby.name}
          </>
        }
        subtitle="They'll get a notification with the invite link. You can also copy the link and send it anywhere."
        footer={
          <>
            <button className="btn btn-secondary" onClick={() => void copyInvite()}>
              <Copy size={15} /> Copy invite link
            </button>
            <button className="btn btn-primary" onClick={() => setInviteOpen(false)}>
              Done
            </button>
          </>
        }
      >
        <div className="invite-link-box">
          <code>{inviteDisplay}</code>
          <button className="btn btn-secondary btn-sm" onClick={() => void copyInvite()}>
            {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? "Copied" : "Copy"}
          </button>
        </div>
        <div className="invite-friends-list">
          {friends.length === 0 && (
            <div className="muted small">
              No friends yet. Add friends from the Friends page, or share the invite link anywhere.
            </div>
          )}
          {friends.map((f) => (
            <div className="invite-friend-row" key={f.profile.id}>
              <Avatar profile={f.profile} size="md" presence={f.online ? "online" : "offline"} />
              <div className="grow">
                <div className="invite-friend-name">{f.profile.name}</div>
                <div className="muted small">
                  @{f.profile.handle} · {f.online ? f.status || "Online" : "Offline"}
                </div>
              </div>
              <button
                className={classNames("btn btn-sm", invited[f.profile.id] ? "btn-secondary" : "btn-primary")}
                onClick={() => void inviteFriend(f.profile.id, f.profile.name)}
                disabled={Boolean(invited[f.profile.id])}
              >
                {invited[f.profile.id] ? (
                  <>
                    <Check size={14} /> Invited
                  </>
                ) : (
                  <>
                    <UserPlus size={14} /> Invite
                  </>
                )}
              </button>
            </div>
          ))}
        </div>
      </Modal>
    </div>
  );
}
