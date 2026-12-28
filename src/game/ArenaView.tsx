import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Clock,
  Crown,
  Gamepad2,
  LoaderCircle,
  LogOut,
  Play,
  RotateCcw,
  Trophy,
  Users,
  Wifi,
  WifiOff,
  Zap,
} from "lucide-react";
import type { ArenaInput, ArenaLeaderboardEntry, ArenaState, Mashup } from "../../shared/types";
import { ArenaRenderer } from "./arenaRenderer";
import {
  avatarGradient,
  clamp01,
  formatTime,
  initials,
  normalizeHex,
  rankPlayers,
  shade,
} from "./arenaMath";
import "./arena.css";

export interface ArenaChatMessage {
  id: string;
  name: string;
  text: string;
  avatarColor: string;
  avatarEmoji: string;
  createdAt: string;
}

export interface ArenaViewProps {
  state: ArenaState | null;
  profileId: string;
  mashup: Mashup;
  connected: boolean;
  onInput: (input: ArenaInput) => void;
  onLeave: () => void;
  onRestart?: () => void;
  chat?: ArenaChatMessage[];
}

const DIRECTION_CODES = new Set([
  "KeyW",
  "KeyA",
  "KeyS",
  "KeyD",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
]);

const ZERO_INPUT: ArenaInput = { up: false, down: false, left: false, right: false, dash: false };
const CHAT_VISIBLE_MS = 14000;
const CHAT_FADE_MS = 9500;

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (target.isContentEditable) return true;
  return Boolean(target.closest("[contenteditable='true'], [contenteditable=''], [role='textbox']"));
}

function isInteractiveTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return Boolean(
    target.closest("button, a, input, textarea, select, [role='button'], [contenteditable='true']"),
  );
}

function CoverThumb({ src, alt }: { src: string; alt: string }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
  }, [src]);
  return (
    <span className="arena-cover">
      {!failed && src ? (
        <img src={src} alt="" draggable={false} onError={() => setFailed(true)} />
      ) : (
        <span className="arena-cover-fallback">{initials(alt)}</span>
      )}
    </span>
  );
}

function PlayerAvatar({
  name,
  color,
  emoji,
  size = 28,
}: {
  name: string;
  color: string;
  emoji?: string;
  size?: number;
}) {
  const emojiText = (emoji ?? "").trim();
  return (
    <span
      className="arena-avatar"
      style={{
        width: size,
        height: size,
        background: avatarGradient(color || "#008cfd"),
        fontSize: Math.round(size * 0.5),
      }}
      aria-hidden="true"
    >
      {emojiText ? (
        <span className="arena-avatar-emoji">{emojiText}</span>
      ) : (
        <span className="arena-avatar-initials">{initials(name)}</span>
      )}
    </span>
  );
}

export function ArenaView({
  state,
  profileId,
  mashup,
  connected,
  onInput,
  onLeave,
  onRestart,
  chat,
}: ArenaViewProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rendererRef = useRef<ArenaRenderer | null>(null);
  const stateRef = useRef<ArenaState | null>(state);
  stateRef.current = state;
  const onInputRef = useRef(onInput);
  onInputRef.current = onInput;
  const inputRef = useRef<ArenaInput>(ZERO_INPUT);
  const pressedRef = useRef<Set<string>>(new Set());
  const dashQueuedRef = useRef(false);
  const lastSentRef = useRef("00000");
  const restartTimerRef = useRef<number | null>(null);

  const [now, setNow] = useState(() => Date.now());
  const [restarting, setRestarting] = useState(false);

  const coverUrl = mashup.cover || "";
  const accentColor = normalizeHex(mashup.creator?.avatarColor, "#008cfd");

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 200);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let renderer: ArenaRenderer;
    try {
      renderer = new ArenaRenderer({ canvas, coverUrl, accentColor, profileId });
    } catch {
      return;
    }
    rendererRef.current = renderer;
    renderer.setInput(inputRef.current);
    renderer.setState(stateRef.current);
    renderer.start();

    const applySize = () => {
      const rect = canvas.getBoundingClientRect();
      const width = rect.width || canvas.clientWidth || window.innerWidth;
      const height = rect.height || canvas.clientHeight || window.innerHeight;
      renderer.resize(width, height, window.devicePixelRatio || 1);
    };
    applySize();

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver((entries) => {
        const entry = entries[0];
        if (entry) {
          renderer.resize(entry.contentRect.width, entry.contentRect.height, window.devicePixelRatio || 1);
        } else {
          applySize();
        }
      });
      observer.observe(canvas);
    }
    window.addEventListener("resize", applySize);

    return () => {
      window.removeEventListener("resize", applySize);
      observer?.disconnect();
      renderer.destroy();
      if (rendererRef.current === renderer) rendererRef.current = null;
    };
    // Mount once; prop changes are forwarded through the setters below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    rendererRef.current?.setState(state);
  }, [state]);

  useEffect(() => {
    rendererRef.current?.setCover(coverUrl);
  }, [coverUrl]);

  useEffect(() => {
    rendererRef.current?.setAccent(accentColor);
  }, [accentColor]);

  useEffect(() => {
    rendererRef.current?.setProfileId(profileId);
  }, [profileId]);

  useEffect(() => {
    if (state?.status !== "ended") return;
    pressedRef.current.clear();
    dashQueuedRef.current = false;
    lastSentRef.current = "00000";
    inputRef.current = ZERO_INPUT;
    rendererRef.current?.setInput(ZERO_INPUT);
  }, [state?.status]);

  useEffect(() => {
    const zeroInput = (): ArenaInput => ({ up: false, down: false, left: false, right: false, dash: false });

    const buildInput = (): ArenaInput => {
      const pressed = pressedRef.current;
      return {
        up: pressed.has("KeyW") || pressed.has("ArrowUp"),
        down: pressed.has("KeyS") || pressed.has("ArrowDown"),
        left: pressed.has("KeyA") || pressed.has("ArrowLeft"),
        right: pressed.has("KeyD") || pressed.has("ArrowRight"),
        dash: dashQueuedRef.current,
      };
    };

    const send = (force: boolean) => {
      const current = stateRef.current;
      if (!current || current.status === "ended") return;
      const input = buildInput();
      const base = `${input.up ? 1 : 0}${input.down ? 1 : 0}${input.left ? 1 : 0}${input.right ? 1 : 0}`;
      const key = `${base}${input.dash ? 1 : 0}`;
      if (!force && key === lastSentRef.current) return;
      lastSentRef.current = base;
      dashQueuedRef.current = false;
      inputRef.current = input;
      rendererRef.current?.setInput(input);
      onInputRef.current(input);
    };

    const releaseAll = () => {
      pressedRef.current.clear();
      dashQueuedRef.current = false;
      if (lastSentRef.current === "00000") return;
      lastSentRef.current = "00000";
      const zero = zeroInput();
      inputRef.current = zero;
      rendererRef.current?.setInput(zero);
      const current = stateRef.current;
      if (current && current.status !== "ended") onInputRef.current(zero);
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (isTypingTarget(event.target) || isTypingTarget(document.activeElement)) return;
      const code = event.code;
      const isDirection = DIRECTION_CODES.has(code);
      const isDash = code === "Space";
      if (!isDirection && !isDash) return;
      const current = stateRef.current;
      if (!current || current.status === "ended") return;
      if (isDash && isInteractiveTarget(event.target)) return;
      event.preventDefault();
      if (isDirection) {
        if (!pressedRef.current.has(code)) {
          pressedRef.current.add(code);
          send(false);
        }
        return;
      }
      if (!event.repeat) {
        dashQueuedRef.current = true;
        send(false);
      }
    };

    const onKeyUp = (event: KeyboardEvent) => {
      const code = event.code;
      if (!DIRECTION_CODES.has(code)) return;
      if (!pressedRef.current.has(code)) return;
      pressedRef.current.delete(code);
      event.preventDefault();
      send(false);
    };

    const onBlur = () => releaseAll();
    const onVisibility = () => {
      if (document.hidden) releaseAll();
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    document.addEventListener("visibilitychange", onVisibility);

    const timer = window.setInterval(() => {
      if (pressedRef.current.size > 0 || dashQueuedRef.current) send(true);
      else if (lastSentRef.current !== "00000") send(false);
    }, 100);

    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("visibilitychange", onVisibility);
      window.clearInterval(timer);
      pressedRef.current.clear();
      dashQueuedRef.current = false;
      if (lastSentRef.current !== "00000") {
        const current = stateRef.current;
        if (current && current.status !== "ended") onInputRef.current(zeroInput());
      }
    };
  }, []);

  const handleRestart = useCallback(() => {
    if (!onRestart || restarting) return;
    setRestarting(true);
    onRestart();
    if (restartTimerRef.current) window.clearTimeout(restartTimerRef.current);
    restartTimerRef.current = window.setTimeout(() => {
      setRestarting(false);
      restartTimerRef.current = null;
    }, 4000);
  }, [onRestart, restarting]);

  useEffect(() => {
    if (state?.status === "ended") return;
    setRestarting(false);
    if (restartTimerRef.current) {
      window.clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }
  }, [state?.status]);

  useEffect(
    () => () => {
      if (restartTimerRef.current) window.clearTimeout(restartTimerRef.current);
    },
    [],
  );

  const status = state?.status ?? "waiting";
  const players = state?.players ?? [];
  const localPlayer = players.find((player) => player.id === profileId) ?? null;

  const leaderboard = useMemo<ArenaLeaderboardEntry[]>(() => {
    if (!state) return [];
    const source: ArenaLeaderboardEntry[] =
      state.leaderboard && state.leaderboard.length > 0
        ? state.leaderboard
        : (state.players ?? []).map((player) => ({
            id: player.id,
            name: player.name,
            score: player.score,
            avatarColor: player.avatarColor,
            avatarEmoji: player.avatarEmoji,
            isBot: player.isBot,
          }));
    return rankPlayers(source);
  }, [state]);

  const localEntry = leaderboard.find((entry) => entry.id === profileId) ?? null;
  const localRank = localEntry ? leaderboard.indexOf(localEntry) + 1 : null;
  const winner = leaderboard.find((entry) => entry.id === state?.winnerId) ?? leaderboard[0] ?? null;
  const maxScore = leaderboard.reduce((max, entry) => Math.max(max, entry.score || 0), 0);

  const podium = useMemo(() => {
    const top = leaderboard.slice(0, 3).map((entry, index) => ({ entry, rank: index + 1 }));
    if (top.length >= 3) return [top[1], top[0], top[2]];
    if (top.length === 2) return [top[1], top[0]];
    return top;
  }, [leaderboard]);

  const durationMs = state?.durationMs ?? 180000;
  const remainingMs =
    status === "playing"
      ? Math.max(0, (state?.endsAt ?? 0) - now)
      : status === "countdown"
        ? durationMs
        : 0;
  const timeLabel = state ? formatTime(remainingMs) : "--:--";
  const timeFrac =
    status === "playing" && durationMs > 0
      ? clamp01(remainingMs / durationMs)
      : status === "countdown"
        ? 1
        : 0;
  const timerToneClass =
    status === "playing" && remainingMs <= 10000
      ? " is-danger"
      : status === "playing" && remainingMs <= 30000
        ? " is-warn"
        : status === "countdown"
          ? " is-countdown"
          : "";
  const statusLabel =
    status === "playing"
      ? "Playing"
      : status === "countdown"
        ? "Get ready"
        : status === "ended"
          ? "Finished"
          : "Waiting";

  const pingValue =
    localPlayer && Number.isFinite(localPlayer.ping) ? Math.max(0, Math.round(localPlayer.ping)) : null;
  const pingTone = !connected
    ? "bad"
    : pingValue === null
      ? "ok"
      : pingValue < 80
        ? "good"
        : pingValue < 160
          ? "ok"
          : "bad";
  const connectionLabel = !connected
    ? "Reconnecting"
    : pingValue === null
      ? "Online"
      : `${pingValue} ms`;
  const dashingNow = localPlayer ? localPlayer.dashUntil > now : false;

  const chatItems = useMemo(() => {
    const list = (chat ?? []).filter(
      (message) => message && typeof message.text === "string" && message.text.trim().length > 0,
    );
    return list.slice(-6);
  }, [chat]);

  const visibleChat = chatItems
    .map((message) => {
      const created = Date.parse(message.createdAt);
      const age = Number.isFinite(created) ? now - created : 0;
      return { message, age };
    })
    .filter((item) => item.age < CHAT_VISIBLE_MS)
    .slice(-3);

  return (
    <div
      className={`arena-stage arena-status-${status}`}
      role="region"
      aria-label={`MashForge Arena — ${mashup.title}`}
    >
      <canvas ref={canvasRef} className="arena-canvas" aria-hidden="true" />

      <div className="arena-hud">
        <div className="arena-topleft">
          <div className="arena-idcard arena-glass">
            <CoverThumb key={coverUrl} src={coverUrl} alt={mashup.title} />
            <div className="arena-idcopy">
              <div className="arena-idtitle" title={mashup.title}>
                {mashup.title}
              </div>
              <div className="arena-idmeta">
                <span className="arena-badge">
                  <Zap size={11} strokeWidth={2.6} aria-hidden="true" />
                  MashForge Arena
                </span>
                <span className="arena-playercount">
                  <span className="arena-live-dot" aria-hidden="true" />
                  <Users size={12} aria-hidden="true" />
                  {players.length} {players.length === 1 ? "player" : "players"}
                </span>
              </div>
            </div>
          </div>
        </div>

        <div className="arena-topcenter">
          <div className={`arena-timer arena-glass${timerToneClass}`}>
            <span className="arena-timer-icon">
              <Clock size={19} strokeWidth={2.4} aria-hidden="true" />
            </span>
            <span className="arena-timer-time">{timeLabel}</span>
            <span className="arena-timer-divider" aria-hidden="true" />
            <span className="arena-timer-label">{statusLabel}</span>
            <span className="arena-timer-progress" aria-hidden="true">
              <span style={{ width: `${Math.round(timeFrac * 100)}%` }} />
            </span>
          </div>
          {status === "countdown" && (
            <div className="arena-countdown-banner">
              <Play size={12} fill="currentColor" aria-hidden="true" />
              <strong>Get ready</strong>
              <span className="arena-banner-dot" aria-hidden="true" />
              <span>Collect the most orbs to win</span>
            </div>
          )}
        </div>

        <div className="arena-topright">
          <div
            className={`arena-ping arena-glass ${pingTone}`}
            title={connected ? "Connected to MashForge Net" : "Connection lost — reconnecting"}
          >
            {connected ? (
              <Wifi size={15} strokeWidth={2.4} aria-hidden="true" />
            ) : (
              <WifiOff size={15} strokeWidth={2.4} aria-hidden="true" />
            )}
            <span>{connectionLabel}</span>
            <span className="arena-ping-dot" aria-hidden="true" />
          </div>
          <button type="button" className="arena-leave-btn" onClick={onLeave}>
            <LogOut size={15} strokeWidth={2.4} aria-hidden="true" />
            Leave
          </button>
        </div>

        <aside className="arena-leaderboard arena-glass" aria-label="Leaderboard">
          <div className="arena-lb-head">
            <Trophy size={14} strokeWidth={2.4} aria-hidden="true" />
            <span className="arena-lb-title">Leaderboard</span>
            <span className="arena-lb-count">{leaderboard.length}</span>
          </div>
          {leaderboard.length === 0 ? (
            <div className="arena-lb-empty">Waiting for players…</div>
          ) : (
            <div className="arena-lb-rows">
              {leaderboard.slice(0, 8).map((entry, index) => {
                const rank = index + 1;
                const isLocal = entry.id === profileId;
                return (
                  <div
                    key={entry.id}
                    className={`arena-lb-row rank-${rank}${isLocal ? " is-local" : ""}`}
                  >
                    <span className="arena-lb-rank">{rank}</span>
                    <PlayerAvatar
                      name={entry.name}
                      color={entry.avatarColor}
                      emoji={entry.avatarEmoji}
                      size={28}
                    />
                    <span className="arena-lb-name">
                      <span className="arena-lb-name-text">{entry.name}</span>
                      {isLocal && <span className="arena-you">You</span>}
                    </span>
                    <span className="arena-lb-score">{entry.score}</span>
                  </div>
                );
              })}
              {leaderboard.length > 8 && (
                <div className="arena-lb-more">+{leaderboard.length - 8} more players</div>
              )}
            </div>
          )}
        </aside>

        {status !== "ended" && (
          <div
            className="arena-controls arena-glass"
            aria-label="Controls: WASD or arrow keys to move, Space to dash"
          >
            <span className="arena-keys" aria-hidden="true">
              <kbd className="arena-key">W</kbd>
              <kbd className="arena-key">A</kbd>
              <kbd className="arena-key">S</kbd>
              <kbd className="arena-key">D</kbd>
            </span>
            <span className="arena-hint-sep" aria-hidden="true">
              /
            </span>
            <span className="arena-keys" aria-hidden="true">
              <kbd className="arena-key">↑</kbd>
              <kbd className="arena-key">←</kbd>
              <kbd className="arena-key">↓</kbd>
              <kbd className="arena-key">→</kbd>
            </span>
            <span className="arena-hint-text">move</span>
            <span className="arena-hint-sep" aria-hidden="true">
              ·
            </span>
            <kbd className={`arena-key is-wide${dashingNow ? " is-active" : ""}`}>Space</kbd>
            <span className="arena-hint-text">dash</span>
          </div>
        )}

        {visibleChat.length > 0 && status !== "ended" && (
          <div className="arena-chat" aria-live="polite">
            {visibleChat.map(({ message, age }) => (
              <div
                key={message.id}
                className={`arena-chat-msg${age > CHAT_FADE_MS ? " is-fading" : ""}`}
              >
                <PlayerAvatar
                  name={message.name}
                  color={message.avatarColor}
                  emoji={message.avatarEmoji}
                  size={24}
                />
                <div className="arena-chat-body">
                  <span
                    className="arena-chat-name"
                    style={{ color: shade(normalizeHex(message.avatarColor), 0.45) }}
                  >
                    {message.name}
                  </span>
                  <span className="arena-chat-text">{message.text}</span>
                </div>
              </div>
            ))}
          </div>
        )}

        <div className="arena-preview-tag">
          <Gamepad2 size={12} aria-hidden="true" />
          Built-in preview session
        </div>
      </div>

      {!state && (
        <div className="arena-waiting">
          <div className="arena-waiting-card arena-glass">
            <span className="arena-waiting-icon">
              <LoaderCircle size={22} className="arena-spin" aria-hidden="true" />
            </span>
            <div className="arena-waiting-title">Joining the arena…</div>
            <div className="arena-waiting-sub">Syncing with your MashForge Net session</div>
          </div>
        </div>
      )}

      {status === "ended" && state && (
        <div className="arena-results" role="dialog" aria-modal="true" aria-label="Match results">
          <div className="arena-results-card">
            <div className="arena-results-head">
              <div className="arena-results-badge">
                <Trophy size={24} strokeWidth={2.4} aria-hidden="true" />
              </div>
              <div className="arena-results-kicker">Match complete</div>
              <h2 className="arena-results-title">
                {winner ? (
                  <>
                    <Crown size={26} className="arena-crown" aria-hidden="true" />
                    <span>{winner.id === profileId ? "You win!" : `${winner.name} wins!`}</span>
                  </>
                ) : (
                  <span>Round over</span>
                )}
              </h2>
              <p className="arena-results-sub">
                {mashup.title} · {formatTime(state.durationMs)} match · {leaderboard.length}{" "}
                {leaderboard.length === 1 ? "player" : "players"}
              </p>
              {localEntry && localRank !== null && (
                <div className="arena-results-you">
                  <span className="arena-results-you-rank">#{localRank}</span>
                  <span>
                    You scored <strong>{localEntry.score}</strong>{" "}
                    {localEntry.score === 1 ? "point" : "points"}
                  </span>
                </div>
              )}
            </div>

            {podium.length > 0 && (
              <div className="arena-podium" aria-label="Top players">
                {podium.map(({ entry, rank }) => {
                  const isLocal = entry.id === profileId;
                  const emoji = (entry.avatarEmoji ?? "").trim();
                  return (
                    <div
                      key={entry.id}
                      className={`arena-podium-slot place-${rank}${isLocal ? " is-local" : ""}`}
                    >
                      {rank === 1 && (
                        <Crown size={24} className="arena-podium-crown" aria-hidden="true" />
                      )}
                      <div
                        className={`arena-podium-avatar${emoji ? "" : " is-initials"}`}
                        style={{ background: avatarGradient(entry.avatarColor) }}
                      >
                        <span>{emoji || initials(entry.name)}</span>
                        <span className="arena-podium-medal">{rank}</span>
                      </div>
                      <div className="arena-podium-name">
                        <span className="arena-podium-name-text">{entry.name}</span>
                        {isLocal && <span className="arena-you">You</span>}
                      </div>
                      <div className="arena-podium-score">
                        {entry.score}
                        <span>pts</span>
                      </div>
                      <div className="arena-podium-bar">
                        {rank === 1 ? "1st" : rank === 2 ? "2nd" : "3rd"}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="arena-results-list" aria-label="Full leaderboard">
              {leaderboard.length === 0 ? (
                <div className="arena-results-empty">No players were recorded in this match.</div>
              ) : (
                leaderboard.map((entry, index) => {
                  const rank = index + 1;
                  const isLocal = entry.id === profileId;
                  const fill = maxScore > 0 ? Math.max(4, (entry.score / maxScore) * 100) : 0;
                  return (
                    <div
                      key={entry.id}
                      className={`arena-result-row rank-${rank}${isLocal ? " is-local" : ""}`}
                    >
                      <span
                        className="arena-result-row-fill"
                        style={{ width: `${fill}%` }}
                        aria-hidden="true"
                      />
                      <span className="arena-result-rank">{rank}</span>
                      <PlayerAvatar
                        name={entry.name}
                        color={entry.avatarColor}
                        emoji={entry.avatarEmoji}
                        size={30}
                      />
                      <span className="arena-result-name">
                        <span className="arena-result-name-text">{entry.name}</span>
                        {entry.isBot && <span className="arena-bot">Bot</span>}
                        {isLocal && <span className="arena-you">You</span>}
                      </span>
                      <span className="arena-result-score">
                        {entry.score}
                        <span>pts</span>
                      </span>
                    </div>
                  );
                })
              )}
            </div>

            <div className="arena-results-actions">
              {onRestart && (
                <button
                  type="button"
                  className="arena-btn arena-btn-primary"
                  onClick={handleRestart}
                  disabled={restarting}
                >
                  {restarting ? (
                    <LoaderCircle size={17} className="arena-spin" aria-hidden="true" />
                  ) : (
                    <RotateCcw size={17} strokeWidth={2.5} aria-hidden="true" />
                  )}
                  {restarting ? "Restarting…" : "Play again"}
                </button>
              )}
              <button type="button" className="arena-btn arena-btn-secondary" onClick={onLeave}>
                <LogOut size={17} strokeWidth={2.4} aria-hidden="true" />
                {state.lobbyId ? "Back to lobby" : "Leave"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default ArenaView;
