import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { ArrowLeft, Gamepad2, LoaderCircle } from "lucide-react";
import type { ArenaInput, ArenaState, Lobby as LobbyType, Mashup } from "../../shared/types";
import { apiClient } from "../lib/api";
import { socket } from "../lib/ws";
import { useApp } from "../state/AppContext";
import { ArenaView } from "../game/ArenaView";

interface ArenaChat {
  id: string;
  name: string;
  text: string;
  avatarColor: string;
  avatarEmoji: string;
  createdAt: string;
}

export function Play() {
  const { slug = "" } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const { profile, wsStatus, setActiveLobby, toast } = useApp();
  const arenaIdParam = searchParams.get("arena") || "";
  const lobbyId = searchParams.get("lobby") || "";

  const [mashup, setMashup] = useState<Mashup | null>(null);
  const [arenaId, setArenaId] = useState(arenaIdParam);
  const [state, setState] = useState<ArenaState | null>(null);
  const [chat, setChat] = useState<ArenaChat[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const arenaIdRef = useRef(arenaId);
  const registeredRef = useRef(false);
  const leavingRef = useRef(false);

  useEffect(() => {
    arenaIdRef.current = arenaId;
  }, [arenaId]);

  const registerInput = useCallback((input: ArenaInput) => {
    const id = arenaIdRef.current;
    if (!id) return;
    socket.send({ type: "arena:input", arenaId: id, input });
  }, []);

  useEffect(() => {
    if (arenaIdParam && arenaIdParam === arenaIdRef.current && state) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    (async () => {
      try {
        const m = await apiClient.mashup(slug);
        if (cancelled) return;
        setMashup(m.mashup);
        let id = arenaIdParam;
        if (!id) {
          const solo = await apiClient.soloArena(slug);
          if (cancelled) return;
          id = solo.arenaId;
          setArenaId(id);
          arenaIdRef.current = id;
          setState(solo.state);
          const next = new URLSearchParams(searchParams);
          next.set("arena", id);
          setSearchParams(next, { replace: true });
        } else {
          setArenaId(id);
          arenaIdRef.current = id;
          const res = await apiClient.arena(id);
          if (cancelled) return;
          setState(res.state);
        }
        if (lobbyId) {
          socket.send({ type: "lobby:subscribe", lobbyId });
          apiClient
            .lobby(lobbyId)
            .then((res) => {
              if (cancelled) return;
              setActiveLobby(res.lobby);
              setChat(
                res.lobby.chat
                  .filter((c) => !c.system)
                  .slice(-20)
                  .map((c) => ({
                    id: c.id,
                    name: c.name,
                    text: c.text,
                    avatarColor: c.avatarColor,
                    avatarEmoji: c.avatarEmoji,
                    createdAt: c.createdAt,
                  })),
              );
            })
            .catch(() => undefined);
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : "Could not start the MashForge Arena session.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
      if (lobbyId) socket.send({ type: "lobby:unsubscribe", lobbyId });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug, arenaIdParam, lobbyId]);

  useEffect(() => {
    const offs: Array<() => void> = [];
    offs.push(
      socket.on<{ state: ArenaState }>("arena:state", ({ state: next }) => {
        if (next.id === arenaIdRef.current) setState(next);
      }),
    );
    offs.push(
      socket.on<{ state: ArenaState }>("arena:ended", ({ state: next }) => {
        if (next.id === arenaIdRef.current) setState(next);
      }),
    );
    offs.push(
      socket.on<{ lobbyId: string; message: LobbyType["chat"][number] }>("lobby:chat", ({ lobbyId: lid, message }) => {
        if (!lobbyId || lid !== lobbyId || message.system) return;
        setChat((prev) => {
          if (prev.some((c) => c.id === message.id)) return prev;
          return [
            ...prev.slice(-19),
            {
              id: message.id,
              name: message.name,
              text: message.text,
              avatarColor: message.avatarColor,
              avatarEmoji: message.avatarEmoji,
              createdAt: message.createdAt,
            },
          ];
        });
      }),
    );
    return () => {
      for (const off of offs) off();
    };
  }, [lobbyId]);

  // Register with the arena loop once WS is open and re-subscribe lobby chat on reconnect
  useEffect(() => {
    if (!arenaId || wsStatus !== "open") return;
    if (lobbyId) socket.send({ type: "lobby:subscribe", lobbyId });
    if (registeredRef.current) return;
    registeredRef.current = true;
    registerInput({ up: false, down: false, left: false, right: false });
  }, [arenaId, lobbyId, registerInput, wsStatus]);

  // Leave arena cleanly if user navigates away without clicking Leave
  useEffect(() => {
    return () => {
      if (!leavingRef.current && arenaIdRef.current) {
        socket.send({ type: "arena:leave", arenaId: arenaIdRef.current });
      }
    };
  }, []);

  // Re-register on reconnect
  useEffect(() => {
    if (wsStatus !== "open") registeredRef.current = false;
  }, [wsStatus]);

  const handleInput = useCallback(
    (input: ArenaInput) => {
      registerInput(input);
    },
    [registerInput],
  );

  const handleRestart = useCallback(async () => {
    if (!arenaId) return;
    try {
      const res = await apiClient.arenaRestart(arenaId);
      setState(res.state);
      registerInput({ up: false, down: false, left: false, right: false });
    } catch (err) {
      toast({ kind: "error", title: "Could not restart", text: err instanceof Error ? err.message : undefined });
    }
  }, [arenaId, registerInput, toast]);

  const handleLeave = useCallback(async () => {
    if (leavingRef.current) return;
    leavingRef.current = true;
    try {
      if (arenaId) await apiClient.arenaLeave(arenaId).catch(() => undefined);
    } finally {
      if (lobbyId) navigate(`/net/lobby/${lobbyId}`);
      else navigate(`/m/${slug}`);
    }
  }, [arenaId, lobbyId, navigate, slug]);

  if (loading) {
    return (
      <div className="play-loading">
        <div className="play-loading-art">
          {mashup?.cover ? <img src={mashup.cover} alt="" /> : <Gamepad2 size={40} />}
          <div className="play-loading-shade" />
          <LoaderCircle size={34} className="spin" />
        </div>
        <div className="play-loading-title">{mashup?.title || "Starting session"}</div>
        <div className="muted">Connecting to MashForge Arena…</div>
      </div>
    );
  }

  if (error || !mashup || !arenaId) {
    return (
      <div className="play-loading">
        <div className="play-loading-title">Could not start the session</div>
        <div className="muted">{error || "The arena link is missing or expired."}</div>
        <div className="row" style={{ gap: 10, marginTop: 12 }}>
          <button className="btn btn-primary" onClick={() => navigate(`/m/${slug}`)}>
            <ArrowLeft size={16} /> Back to mashup
          </button>
          <button className="btn btn-secondary" onClick={() => navigate("/discover")}>
            Discover
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="play-page">
      <ArenaView
        state={state}
        profileId={profile?.id || ""}
        mashup={mashup}
        connected={wsStatus === "open"}
        onInput={handleInput}
        onLeave={() => void handleLeave()}
        onRestart={() => void handleRestart()}
        chat={chat}
      />
    </div>
  );
}
