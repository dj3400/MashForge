import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  ArrowRight,
  CheckCircle2,
  Copy,
  Globe2,
  Link2,
  Lock,
  Mic,
  Plus,
  RadioTower,
  RefreshCw,
  Search,
  ShieldCheck,
  Signal,
  Sparkles,
  Users,
  Wifi,
  Zap,
} from "lucide-react";
import type { Lobby, Mashup } from "../../shared/types";
import { apiClient } from "../lib/api";
import { useApp } from "../state/AppContext";
import { LobbyCard } from "../components/LobbyCard";
import { CreateLobbyModal } from "../components/CreateLobbyModal";
import { MashupCard, MashupCardSkeleton } from "../components/MashupCard";
import { EmptyState } from "../components/EmptyState";
import { classNames, copyText } from "../lib/format";

type Tab = "lobbies" | "mashups" | "how";

export function MashForgeNet() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { lobbies, onlineCount, wsStatus, activeLobby, refreshLobbies, toast } = useApp();
  const [tab, setTab] = useState<Tab>("lobbies");
  const [createOpen, setCreateOpen] = useState(false);
  const [createDefault, setCreateDefault] = useState<string | undefined>(undefined);
  const [joinInput, setJoinInput] = useState("");
  const [joining, setJoining] = useState(false);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "waiting" | "playing">("all");
  const [mashups, setMashups] = useState<Mashup[]>([]);
  const [mashupsLoading, setMashupsLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [quickBusy, setQuickBusy] = useState(false);

  const loadMashups = useCallback(async () => {
    setMashupsLoading(true);
    try {
      const res = await apiClient.catalog({ multiplayer: true, sort: "popular", limit: 60 });
      setMashups((res.items || []).filter((m) => m.multiplayer));
    } catch {
      setMashups([]);
    } finally {
      setMashupsLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshLobbies();
    void loadMashups();
  }, [loadMashups, refreshLobbies]);

  useEffect(() => {
    if (searchParams.get("create") === "1") {
      setCreateDefault(undefined);
      setCreateOpen(true);
      const next = new URLSearchParams(searchParams);
      next.delete("create");
      setSearchParams(next, { replace: true });
    }
  }, [searchParams, setSearchParams]);

  const filteredLobbies = useMemo(() => {
    const q = search.trim().toLowerCase();
    return lobbies.filter((l) => {
      if (statusFilter !== "all" && l.status !== statusFilter) return false;
      if (!q) return true;
      return `${l.name} ${l.mashupTitle} ${l.hostName} ${l.code} ${l.region}`.toLowerCase().includes(q);
    });
  }, [lobbies, search, statusFilter]);

  const totalPlayers = lobbies.reduce((sum, l) => sum + l.playerCount, 0);
  const online = onlineCount || totalPlayers;

  const joinByCode = async (e: React.FormEvent) => {
    e.preventDefault();
    const raw = joinInput.trim();
    if (!raw) return;
    const code = raw.split(/[\/?#]/).filter(Boolean).pop() || raw;
    setJoining(true);
    try {
      const res = await apiClient.joinLobby({ code });
      navigate(`/net/lobby/${res.lobby.id}`);
    } catch (err) {
      toast({ kind: "error", title: "Could not join lobby", text: err instanceof Error ? err.message : undefined });
    } finally {
      setJoining(false);
    }
  };

  const openCreate = (slug?: string) => {
    setCreateDefault(slug);
    setCreateOpen(true);
  };

  const refresh = async () => {
    setRefreshing(true);
    await refreshLobbies();
    window.setTimeout(() => setRefreshing(false), 500);
  };

  const quickLobby = async () => {
    if (quickBusy) return;
    setQuickBusy(true);
    try {
      let pool = mashups;
      if (!pool.length) {
        const res = await apiClient.catalog({ multiplayer: true, sort: "popular", limit: 60 });
        pool = (res.items || []).filter((m) => m.multiplayer);
      }
      if (!pool.length) throw new Error("No multiplayer mashups available yet");
      const pick = pool[Math.floor(Math.random() * pool.length)];
      const res = await apiClient.createLobby({
        mashupSlug: pick.slug,
        name: `${pick.title} · quick lobby`,
        visibility: "public",
        maxPlayers: Math.min(16, pick.multiplayer?.maxPlayers || 16),
        region: "auto",
        voiceEnabled: true,
      });
      await refreshLobbies();
      navigate(`/net/lobby/${res.lobby.id}`);
    } catch (err) {
      toast({ kind: "error", title: "Could not open a quick lobby", text: err instanceof Error ? err.message : undefined });
    } finally {
      setQuickBusy(false);
    }
  };

  return (
    <div className="page net-page fade-in">
      <div className="page-head">
        <div className="page-head-left">
          <h1 className="page-title">
            MashForge Net
            <span className="pill pill-green" style={{ fontSize: 12, height: 26 }}>
              <span className="live-dot" /> {wsStatus === "open" ? "Connected" : "Reconnecting"}
            </span>
          </h1>
          <p className="page-sub">
            Multiplayer out of the box. Up to 256 players in one shared lobby, with invite links, public rooms, and voice chat
            built into the app.
          </p>
        </div>
        <div className="page-actions">
          <button className="btn btn-secondary" onClick={() => void refresh()}>
            <RefreshCw size={15} className={refreshing ? "spin" : ""} /> Refresh
          </button>
          <button className="btn btn-primary" onClick={() => void quickLobby()} disabled={quickBusy}>
            {quickBusy ? <span className="btn-spinner" /> : <Zap size={16} />} Quick lobby
          </button>
          <button className="btn btn-secondary" onClick={() => openCreate()}>
            <Plus size={17} /> Create a lobby
          </button>
        </div>
      </div>

      <section className="net-hero">
        <div className="net-hero-glow" />
        <div className="net-hero-main">
          <div className="net-hero-eyebrow">
            <RadioTower size={14} /> Unsharded lobbies · no port forwarding
          </div>
          <h2>
            One shared lobby.
            <br />
            Up to <span>256</span> players.
          </h2>
          <p>
            Press Play on a multiplayer mashup to get an invite link. Keep it private, send it to friends, or open it to the
            public lobby browser. MashForge Net handles connections, voice, and host controls.
          </p>
          <form className="net-join-form" onSubmit={joinByCode}>
            <div className="input-wrap grow">
              <Link2 size={16} />
              <input
                className="input"
                value={joinInput}
                onChange={(e) => setJoinInput(e.target.value)}
                placeholder="Paste an invite link or code (e.g. turbo-toucan-ynb6)"
                aria-label="Invite link or code"
              />
            </div>
            <button className="btn btn-primary" type="submit" disabled={joining || !joinInput.trim()}>
              {joining ? <span className="btn-spinner" /> : <ArrowRight size={16} />} Join lobby
            </button>
          </form>
          {activeLobby && (
            <button className="net-rejoin" onClick={() => navigate(`/net/lobby/${activeLobby.id}`)}>
              <span className="live-dot" /> You're in <strong>{activeLobby.name}</strong> · {activeLobby.players.length}/
              {activeLobby.maxPlayers} players — rejoin <ArrowRight size={14} />
            </button>
          )}
        </div>
        <div className="net-hero-stats">
          <div className="net-stat-card">
            <span className="net-stat-icon blue">
              <Users size={19} />
            </span>
            <strong>{online}</strong>
            <span>players online</span>
          </div>
          <div className="net-stat-card">
            <span className="net-stat-icon green">
              <RadioTower size={19} />
            </span>
            <strong>{lobbies.length}</strong>
            <span>public lobbies</span>
          </div>
          <div className="net-stat-card">
            <span className="net-stat-icon purple">
              <Signal size={19} />
            </span>
            <strong>{lobbies.filter((l) => l.status === "playing").length}</strong>
            <span>sessions running</span>
          </div>
          <div className="net-stat-card">
            <span className="net-stat-icon gold">
              <Zap size={19} />
            </span>
            <strong>256</strong>
            <span>max per lobby</span>
          </div>
        </div>
      </section>

      <div className="tabs">
        <button className={classNames("tab", tab === "lobbies" && "active")} onClick={() => setTab("lobbies")}>
          <Globe2 size={17} /> Public lobbies <span className="tab-count">{lobbies.length}</span>
        </button>
        <button className={classNames("tab", tab === "mashups" && "active")} onClick={() => setTab("mashups")}>
          <Sparkles size={17} /> Multiplayer mashups <span className="tab-count">{mashups.length}</span>
        </button>
        <button className={classNames("tab", tab === "how" && "active")} onClick={() => setTab("how")}>
          <ShieldCheck size={17} /> How it works
        </button>
      </div>

      {tab === "lobbies" && (
        <section className="section">
          <div className="net-lobby-toolbar">
            <div className="input-wrap" style={{ width: "min(340px, 100%)" }}>
              <Search size={16} />
              <input
                className="input"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search lobbies, mashups, hosts…"
                aria-label="Search lobbies"
              />
            </div>
            <div className="segmented">
              {(["all", "waiting", "playing"] as const).map((s) => (
                <button key={s} className={statusFilter === s ? "active" : ""} onClick={() => setStatusFilter(s)}>
                  {s === "all" ? "All" : s === "waiting" ? "Waiting" : "In session"}
                </button>
              ))}
            </div>
            <span className="muted small" style={{ marginLeft: "auto" }}>
              {filteredLobbies.length} {filteredLobbies.length === 1 ? "lobby" : "lobbies"} · live updates
            </span>
          </div>
          {filteredLobbies.length === 0 ? (
            <EmptyState
              icon={<RadioTower size={36} />}
              title={lobbies.length === 0 ? "No public lobbies right now" : "No lobbies match those filters"}
              text={
                lobbies.length === 0
                  ? "Open a public lobby for a multiplayer mashup and it will show up here for everyone on MashForge Net."
                  : "Try clearing the search or switching the status filter."
              }
              actions={
                <>
                  <button className="btn btn-primary" onClick={() => openCreate()}>
                    <Plus size={16} /> Create a lobby
                  </button>
                  {(search || statusFilter !== "all") && (
                    <button
                      className="btn btn-secondary"
                      onClick={() => {
                        setSearch("");
                        setStatusFilter("all");
                      }}
                    >
                      Clear filters
                    </button>
                  )}
                </>
              }
            />
          ) : (
            <div className="lobby-grid">
              {filteredLobbies.map((l) => (
                <LobbyCard key={l.id} lobby={l} />
              ))}
            </div>
          )}
        </section>
      )}

      {tab === "mashups" && (
        <section className="section">
          <div className="section-head">
            <div>
              <h2 className="section-title">
                Multiplayer mashups
                <span className="count">Invite links included</span>
              </h2>
              <p className="page-sub" style={{ marginTop: 4 }}>
                Every mashup below supports MashForge Net. Host a lobby, share the link, and launch together.
              </p>
            </div>
          </div>
          {mashupsLoading ? (
            <div className="mashup-grid">
              {Array.from({ length: 8 }).map((_, i) => (
                <MashupCardSkeleton key={i} />
              ))}
            </div>
          ) : (
            <div className="mashup-grid">
              {mashups.map((m) => (
                <div className="net-mashup-item" key={m.id}>
                  <MashupCard mashup={m} onPlay={() => openCreate(m.slug)} />
                  <button className="btn btn-secondary btn-sm btn-wide" onClick={() => openCreate(m.slug)}>
                    <RadioTower size={14} /> Host a lobby · up to {m.multiplayer?.maxPlayers}
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {tab === "how" && (
        <section className="net-how-grid">
          {[
            {
              icon: Link2,
              title: "Invite links that just work",
              body: "Every lobby gets a short code like turbo-toucan-ynb6. Copy the link, send it to a friend, and they join straight into your lobby — no port forwarding, no server browser required.",
            },
            {
              icon: Users,
              title: "Up to 256 players, unsharded",
              body: "MashForge Net never splits your group across shards. One shared lobby holds everyone the mashup supports, from 2-player co-op to 256-player chaos.",
            },
            {
              icon: Lock,
              title: "Private or public, your call",
              body: "Keep a lobby invite-only for friends, or flip it public so anyone browsing MashForge Net can join. Hosts can lock, kick, and change visibility at any time.",
            },
            {
              icon: Mic,
              title: "Voice chat beside the game",
              body: "Open-mic voice runs through MashForge Net with per-player mute, deafen, and speaking indicators. Text chat and system messages stay in the lobby.",
            },
            {
              icon: RadioTower,
              title: "Host controls & handoff",
              body: "The host starts the session for everyone. If the host leaves, MashForge Net hands host to the next player so the lobby stays alive.",
            },
            {
              icon: ShieldCheck,
              title: "Built-in MashForge Arena preview",
              body: "Every mashup can launch a playable built-in MashForge Arena session themed around it — a real-time multiplayer preview that never touches your game folders.",
            },
          ].map((c) => {
            const Icon = c.icon;
            return (
              <div className="net-how-card" key={c.title}>
                <span className="net-how-icon">
                  <Icon size={20} />
                </span>
                <h3>{c.title}</h3>
                <p>{c.body}</p>
              </div>
            );
          })}
          <div className="net-how-cta">
            <div>
              <h3>Ready to play with friends?</h3>
              <p>Create a lobby for any multiplayer mashup, or join one from the public list.</p>
            </div>
            <div className="row wrap" style={{ gap: 10 }}>
              <button className="btn btn-primary btn-lg" onClick={() => openCreate()}>
                <Plus size={18} /> Create a lobby
              </button>
              <button className="btn btn-secondary btn-lg" onClick={() => setTab("lobbies")}>
                <Globe2 size={18} /> Browse public lobbies
              </button>
            </div>
          </div>
        </section>
      )}

      <CreateLobbyModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        defaultMashupSlug={createDefault}
        onCreated={(lobby: Lobby) => {
          setCreateOpen(false);
          navigate(`/net/lobby/${lobby.id}`);
        }}
      />
    </div>
  );
}
