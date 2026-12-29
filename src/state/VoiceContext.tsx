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
import { apiClient } from "../lib/api";
import { socket } from "../lib/ws";
import { useApp } from "./AppContext";

interface PeerVoiceState {
  speaking: boolean;
  muted: boolean;
  deafened: boolean;
  inVoice: boolean;
}

interface VoiceContextValue {
  joinedLobbyId: string | null;
  connecting: boolean;
  muted: boolean;
  deafened: boolean;
  speaking: boolean;
  peers: string[];
  peerStates: Record<string, PeerVoiceState>;
  remoteStreams: Record<string, MediaStream>;
  error: string | null;
  join: (lobbyId: string) => Promise<void>;
  leave: () => void;
  toggleMute: () => void;
  toggleDeafen: () => void;
  clearError: () => void;
}

const VoiceContext = createContext<VoiceContextValue | null>(null);

function RemoteAudio({ stream, muted, sinkId }: { stream: MediaStream; muted: boolean; sinkId?: string }) {
  const ref = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.srcObject = stream;
    el.play().catch(() => undefined);
    return () => {
      el.srcObject = null;
    };
  }, [stream]);
  useEffect(() => {
    if (ref.current) ref.current.muted = muted;
  }, [muted]);
  useEffect(() => {
    const el = ref.current as (HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> }) | null;
    if (el && sinkId && typeof el.setSinkId === "function") {
      el.setSinkId(sinkId).catch(() => undefined);
    }
  }, [sinkId]);
  return <audio ref={ref} autoPlay playsInline muted={muted} />;
}

export function VoiceProvider({ children }: { children: ReactNode }) {
  const { profile, settings, toast } = useApp();
  const [joinedLobbyId, setJoinedLobbyId] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [muted, setMuted] = useState(false);
  const [deafened, setDeafened] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [peers, setPeers] = useState<string[]>([]);
  const [peerStates, setPeerStates] = useState<Record<string, PeerVoiceState>>({});
  const [remoteStreams, setRemoteStreams] = useState<Record<string, MediaStream>>({});
  const [error, setError] = useState<string | null>(null);

  const localStreamRef = useRef<MediaStream | null>(null);
  const iceServersRef = useRef<RTCIceServer[]>([
    { urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302", "stun:stun.cloudflare.com:3478"] },
  ]);
  const pcsRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const pendingCandidatesRef = useRef<Map<string, RTCIceCandidateInit[]>>(new Map());
  const audioCtxRef = useRef<AudioContext | null>(null);
  const speakTimerRef = useRef<number | null>(null);
  const joinedRef = useRef<string | null>(null);
  const mutedRef = useRef(false);
  const deafenedRef = useRef(false);
  const speakingRef = useRef(false);
  const profileIdRef = useRef<string | null>(null);
  const peersRef = useRef<string[]>([]);
  const connectingRef = useRef(false);
  const retriedIceRef = useRef<Set<string>>(new Set());
  const voiceInputRef = useRef<string | undefined>(settings.voiceInput);

  useEffect(() => {
    voiceInputRef.current = settings.voiceInput;
  }, [settings.voiceInput]);

  useEffect(() => {
    let cancelled = false;
    apiClient
      .network()
      .then((net) => {
        if (!cancelled && net.iceServers?.length) iceServersRef.current = net.iceServers as RTCIceServer[];
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    profileIdRef.current = profile?.id || null;
  }, [profile?.id]);
  useEffect(() => {
    joinedRef.current = joinedLobbyId;
  }, [joinedLobbyId]);
  useEffect(() => {
    mutedRef.current = muted;
  }, [muted]);
  useEffect(() => {
    deafenedRef.current = deafened;
  }, [deafened]);
  useEffect(() => {
    speakingRef.current = speaking;
  }, [speaking]);
  useEffect(() => {
    peersRef.current = peers;
  }, [peers]);

  const closePeer = useCallback((peerId: string) => {
    const pc = pcsRef.current.get(peerId);
    if (pc) {
      try {
        pc.onicecandidate = null;
        pc.ontrack = null;
        pc.onconnectionstatechange = null;
        pc.close();
      } catch {
        /* ignore */
      }
      pcsRef.current.delete(peerId);
    }
    pendingCandidatesRef.current.delete(peerId);
    setRemoteStreams((prev) => {
      if (!(peerId in prev)) return prev;
      const next = { ...prev };
      delete next[peerId];
      return next;
    });
  }, []);

  const stopLocal = useCallback(() => {
    if (speakTimerRef.current) {
      window.clearInterval(speakTimerRef.current);
      speakTimerRef.current = null;
    }
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => undefined);
      audioCtxRef.current = null;
    }
    localStreamRef.current?.getTracks().forEach((t) => t.stop());
    localStreamRef.current = null;
    for (const id of [...pcsRef.current.keys()]) closePeer(id);
    setRemoteStreams({});
    setPeers([]);
    setPeerStates({});
    setSpeaking(false);
    speakingRef.current = false;
  }, [closePeer]);

  const leave = useCallback(() => {
    const lobbyId = joinedRef.current;
    stopLocal();
    if (lobbyId) {
      socket.send({ type: "voice:leave", lobbyId });
      apiClient.voiceLobby(lobbyId, { inVoice: false, muted: false, deafened: false }).catch(() => undefined);
    }
    joinedRef.current = null;
    setJoinedLobbyId(null);
    setMuted(false);
    setDeafened(false);
    mutedRef.current = false;
    deafenedRef.current = false;
    setConnecting(false);
  }, [stopLocal]);

  const ensurePeer = useCallback(
    (peerId: string): RTCPeerConnection | null => {
    const existing = pcsRef.current.get(peerId);
    if (existing) {
      if (existing.connectionState === "failed" || existing.connectionState === "closed" || existing.connectionState === "disconnected") {
        closePeer(peerId);
      } else {
        return existing;
      }
    }
    const local = localStreamRef.current;
    if (!local) return null;
    const pc = new RTCPeerConnection({ iceServers: iceServersRef.current });
    for (const track of local.getTracks()) pc.addTrack(track, local);
    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        socket.send({ type: "voice:signal", to: peerId, data: { type: "candidate", candidate: ev.candidate.toJSON() } });
      }
    };
    pc.ontrack = (ev) => {
      const stream = ev.streams[0] || new MediaStream([ev.track]);
      setRemoteStreams((prev) => ({ ...prev, [peerId]: stream }));
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "connected") {
        retriedIceRef.current.delete(peerId);
        return;
      }
      if (pc.connectionState === "failed") {
        const me = profileIdRef.current;
        if (!retriedIceRef.current.has(peerId) && me && me < peerId) {
          retriedIceRef.current.add(peerId);
          try {
            pc.restartIce?.();
            pc.createOffer({ iceRestart: true })
              .then((offer) => pc.setLocalDescription(offer))
              .then(() => {
                socket.send({ type: "voice:signal", to: peerId, data: { type: "offer", sdp: pc.localDescription } });
              })
              .catch(() => closePeer(peerId));
            return;
          } catch {
            // fall through to close
          }
        }
        closePeer(peerId);
        setError("Voice peer connection failed — strict NAT/firewall may block peer-to-peer audio without a TURN relay.");
      } else if (pc.connectionState === "closed") {
        closePeer(peerId);
      }
    };
    pcsRef.current.set(peerId, pc);
    return pc;
    },
    [closePeer],
  );

  const createOffer = useCallback(
    async (peerId: string) => {
      const pc = ensurePeer(peerId);
      if (!pc) return;
      try {
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        socket.send({ type: "voice:signal", to: peerId, data: { type: "offer", sdp: pc.localDescription } });
      } catch (err) {
        console.warn("voice offer failed", err);
      }
    },
    [ensurePeer],
  );

  const handleSignal = useCallback(
    async (from: string, data: unknown) => {
      const msg = data as { type?: string; sdp?: RTCSessionDescriptionInit; candidate?: RTCIceCandidateInit };
      if (!msg || !msg.type) return;
      if (msg.type === "offer" && msg.sdp) {
        const pc = ensurePeer(from);
        if (!pc) return;
        try {
          await pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
          const queued = pendingCandidatesRef.current.get(from) || [];
          pendingCandidatesRef.current.delete(from);
          for (const c of queued) await pc.addIceCandidate(new RTCIceCandidate(c)).catch(() => undefined);
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          socket.send({ type: "voice:signal", to: from, data: { type: "answer", sdp: pc.localDescription } });
        } catch (err) {
          console.warn("voice answer failed", err);
        }
      } else if (msg.type === "answer" && msg.sdp) {
        const pc = pcsRef.current.get(from);
        if (!pc) return;
        try {
          if (pc.signalingState !== "stable") await pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
          const queued = pendingCandidatesRef.current.get(from) || [];
          pendingCandidatesRef.current.delete(from);
          for (const c of queued) await pc.addIceCandidate(new RTCIceCandidate(c)).catch(() => undefined);
        } catch (err) {
          console.warn("voice set answer failed", err);
        }
      } else if (msg.type === "candidate" && msg.candidate) {
        const pc = pcsRef.current.get(from);
        if (pc && pc.remoteDescription) {
          await pc.addIceCandidate(new RTCIceCandidate(msg.candidate)).catch(() => undefined);
        } else {
          const list = pendingCandidatesRef.current.get(from) || [];
          list.push(msg.candidate);
          pendingCandidatesRef.current.set(from, list);
        }
      }
    },
    [ensurePeer],
  );

  const join = useCallback(
    async (lobbyId: string) => {
      if (joinedRef.current === lobbyId || connectingRef.current) return;
      if (joinedRef.current) leave();
      connectingRef.current = true;
      setConnecting(true);
      setError(null);
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error("This device has no microphone API.");
        const preferredInput = voiceInputRef.current;
        const baseAudio: MediaTrackConstraints = {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          ...(preferredInput ? { deviceId: { ideal: preferredInput } } : {}),
        };
        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({ audio: baseAudio });
        } catch (err) {
          if (!preferredInput) throw err;
          stream = await navigator.mediaDevices.getUserMedia({
            audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
          });
        }
        localStreamRef.current = stream;
        joinedRef.current = lobbyId;
        setJoinedLobbyId(lobbyId);
        setMuted(false);
        setDeafened(false);
        mutedRef.current = false;
        deafenedRef.current = false;
        socket.send({ type: "voice:join", lobbyId });
        apiClient.voiceLobby(lobbyId, { inVoice: true, muted: false, deafened: false }).catch(() => undefined);

        // Speaking detection
        try {
          const AudioCtor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
          const ctx = new AudioCtor();
          audioCtxRef.current = ctx;
          const source = ctx.createMediaStreamSource(stream);
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 512;
          source.connect(analyser);
          const buf = new Uint8Array(analyser.frequencyBinCount);
          speakTimerRef.current = window.setInterval(() => {
            analyser.getByteTimeDomainData(buf);
            let sum = 0;
            for (let i = 0; i < buf.length; i++) {
              const v = (buf[i] - 128) / 128;
              sum += v * v;
            }
            const rms = Math.sqrt(sum / buf.length);
            const next = !mutedRef.current && rms > 0.035;
            if (next !== speakingRef.current) {
              speakingRef.current = next;
              setSpeaking(next);
              const lid = joinedRef.current;
              if (lid) socket.send({ type: "voice:speaking", lobbyId: lid, speaking: next });
            }
          }, 130);
        } catch {
          /* speaking detection optional */
        }
      } catch (err) {
        const msg =
          err instanceof DOMException && (err.name === "NotAllowedError" || err.name === "PermissionDeniedError")
            ? "Microphone access was denied. Allow microphone access in your system or browser settings and try again."
            : err instanceof Error
              ? err.message
              : "Could not start voice chat.";
        setError(msg);
        toast({ kind: "error", title: "Voice chat unavailable", text: msg });
        stopLocal();
        joinedRef.current = null;
        setJoinedLobbyId(null);
      } finally {
        connectingRef.current = false;
        setConnecting(false);
      }
    },
    [leave, stopLocal, toast],
  );

  const toggleMute = useCallback(() => {
    const next = !mutedRef.current;
    mutedRef.current = next;
    setMuted(next);
    localStreamRef.current?.getAudioTracks().forEach((t) => {
      t.enabled = !next;
    });
    const lobbyId = joinedRef.current;
    if (lobbyId) {
      socket.send({ type: "voice:speaking", lobbyId, speaking: next ? false : speakingRef.current });
      apiClient.voiceLobby(lobbyId, { inVoice: true, muted: next, deafened: deafenedRef.current }).catch(() => undefined);
    }
    if (next && speakingRef.current) {
      speakingRef.current = false;
      setSpeaking(false);
    }
  }, []);

  const toggleDeafen = useCallback(() => {
    const next = !deafenedRef.current;
    deafenedRef.current = next;
    setDeafened(next);
    const lobbyId = joinedRef.current;
    if (lobbyId) {
      apiClient.voiceLobby(lobbyId, { inVoice: true, muted: mutedRef.current, deafened: next }).catch(() => undefined);
    }
  }, []);

  // Socket wiring
  useEffect(() => {
    const offs: Array<() => void> = [];
    offs.push(
      socket.onStatus((status) => {
        const lobbyId = joinedRef.current;
        if (status === "open" && lobbyId && localStreamRef.current) {
          socket.send({ type: "voice:join", lobbyId });
          apiClient
            .voiceLobby(lobbyId, { inVoice: true, muted: mutedRef.current, deafened: deafenedRef.current })
            .catch(() => undefined);
        }
      }),
    );
    offs.push(
      socket.on<{ lobbyId: string }>("lobby:closed", ({ lobbyId }) => {
        if (joinedRef.current && joinedRef.current === lobbyId) {
          stopLocal();
          joinedRef.current = null;
          setJoinedLobbyId(null);
          setMuted(false);
          setDeafened(false);
          mutedRef.current = false;
          deafenedRef.current = false;
        }
      }),
    );
    offs.push(
      socket.on<{ lobbyId: string; peers: string[] }>("voice:peers", ({ lobbyId, peers: list }) => {
        if (joinedRef.current !== lobbyId) return;
        const me = profileIdRef.current;
        const nextPeers = (list || []).filter((p) => p !== me);
        setPeers(nextPeers);
        for (const id of [...pcsRef.current.keys()]) {
          if (!nextPeers.includes(id)) closePeer(id);
        }
        for (const peerId of nextPeers) {
          const pc = ensurePeer(peerId);
          if (!pc) continue;
          if (me && me < peerId && pc.signalingState === "stable" && !pc.remoteDescription) {
            void createOffer(peerId);
          }
        }
      }),
    );
    offs.push(
      socket.on<{ from: string; to: string; data: unknown }>("voice:signal", ({ from, to, data }) => {
        if (to !== profileIdRef.current) return;
        if (joinedRef.current) void handleSignal(from, data);
      }),
    );
    offs.push(
      socket.on<{ lobbyId: string; playerId: string; speaking: boolean; muted: boolean; deafened: boolean; inVoice: boolean }>(
        "voice:state",
        (msg) => {
          if (joinedRef.current && msg.lobbyId !== joinedRef.current) return;
          setPeerStates((prev) => ({
            ...prev,
            [msg.playerId]: { speaking: msg.speaking, muted: msg.muted, deafened: msg.deafened, inVoice: msg.inVoice },
          }));
        },
      ),
    );
    return () => {
      for (const off of offs) off();
    };
  }, [closePeer, createOffer, ensurePeer, handleSignal, stopLocal]);

  // Leave voice when profile changes or unmounts
  useEffect(() => {
    return () => {
      stopLocal();
      joinedRef.current = null;
      setJoinedLobbyId(null);
      setMuted(false);
      setDeafened(false);
      mutedRef.current = false;
      deafenedRef.current = false;
    };
  }, [profile?.id, stopLocal]);

  const value = useMemo<VoiceContextValue>(
    () => ({
      joinedLobbyId,
      connecting,
      muted,
      deafened,
      speaking,
      peers,
      peerStates,
      remoteStreams,
      error,
      join,
      leave,
      toggleMute,
      toggleDeafen,
      clearError: () => setError(null),
    }),
    [connecting, deafened, error, join, joinedLobbyId, leave, muted, peerStates, peers, remoteStreams, speaking, toggleDeafen, toggleMute],
  );

  return (
    <VoiceContext.Provider value={value}>
      {children}
      <div style={{ display: "none" }} aria-hidden="true">
        {Object.entries(remoteStreams).map(([id, stream]) => (
          <RemoteAudio key={id} stream={stream} muted={deafened} sinkId={settings.voiceOutput} />
        ))}
      </div>
    </VoiceContext.Provider>
  );
}

export function useVoice(): VoiceContextValue {
  const ctx = useContext(VoiceContext);
  if (!ctx) throw new Error("useVoice must be used inside VoiceProvider");
  return ctx;
}
