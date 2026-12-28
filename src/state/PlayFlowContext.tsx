import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { Check, Gamepad2, LoaderCircle, Play, RadioTower, ShieldCheck, X } from "lucide-react";
import type { LaunchResult, Mashup } from "../../shared/types";
import { useApp } from "./AppContext";
import { classNames, formatBytes } from "../lib/format";
import { GamePair } from "../components/Brand";

interface PlayJob {
  mashup: Mashup;
  lobbyId?: string | null;
  phase: "checking" | "installing" | "launching" | "launched" | "error";
  error?: string;
  launch?: LaunchResult;
  startedAt: number;
}

interface PlayFlowValue {
  startPlay: (mashup: Mashup, opts?: { lobbyId?: string | null }) => void;
  activeJob: PlayJob | null;
  close: () => void;
}

const PlayFlowContext = createContext<PlayFlowValue | null>(null);

const STEP_ORDER = ["check", "download", "apply", "verify", "launch"];

export function PlayFlowProvider({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const { installs, installProgress, installMashup, launchMashup, toast } = useApp();
  const [job, setJob] = useState<PlayJob | null>(null);
  const jobRef = useRef<PlayJob | null>(null);
  const launchingRef = useRef(false);
  const installRequestedRef = useRef<string | null>(null);

  useEffect(() => {
    jobRef.current = job;
  }, [job]);

  const close = useCallback(() => {
    setJob(null);
    launchingRef.current = false;
    installRequestedRef.current = null;
  }, []);

  const doLaunch = useCallback(
    async (current: PlayJob) => {
      if (launchingRef.current) return;
      launchingRef.current = true;
      setJob({ ...current, phase: "launching" });
      try {
        const res = await launchMashup(current.mashup.slug, current.lobbyId);
        if (res.mode === "game" && res.launch?.ok) {
          launchingRef.current = false;
          setJob({ ...current, phase: "launched", launch: res.launch });
          return;
        }
        if (res.mode === "blocked") {
          launchingRef.current = false;
          setJob({ ...current, phase: "error", error: res.reason || res.launch?.message || "This game integration is not ready." });
          return;
        }
        if (!res.arenaId) {
          launchingRef.current = false;
          setJob({ ...current, phase: "error", error: "The server did not return an arena session." });
          return;
        }
        const params = new URLSearchParams();
        params.set("arena", res.arenaId);
        if (current.lobbyId) params.set("lobby", current.lobbyId);
        navigate(`/play/${current.mashup.slug}?${params.toString()}`);
        window.setTimeout(() => {
          setJob(null);
          launchingRef.current = false;
          installRequestedRef.current = null;
        }, 350);
      } catch (err) {
        launchingRef.current = false;
        setJob({ ...current, phase: "error", error: err instanceof Error ? err.message : "Could not start the session" });
      }
    },
    [launchMashup, navigate],
  );

  const startPlay = useCallback(
    (mashup: Mashup, opts?: { lobbyId?: string | null }) => {
      if (mashup.status === "draft") {
        toast({ kind: "warn", title: "This mashup is still a draft", text: "Publish it from Create before playing." });
        return;
      }
      launchingRef.current = false;
      installRequestedRef.current = null;
      const current: PlayJob = {
        mashup,
        lobbyId: opts?.lobbyId ?? null,
        phase: "checking",
        startedAt: Date.now(),
      };
      setJob(current);
      const installed = installs.find((i) => i.slug === mashup.slug && i.status === "installed" && i.version === mashup.version);
      if (installed) {
        window.setTimeout(() => {
          const j = jobRef.current;
          if (j && j.mashup.slug === mashup.slug) void doLaunch(j);
        }, 650);
        return;
      }
      installRequestedRef.current = mashup.slug;
      setJob({ ...current, phase: "installing" });
      installMashup(mashup.slug).catch((err) => {
        setJob({
          ...current,
          phase: "error",
          error: err instanceof Error ? err.message : "Install failed",
        });
      });
    },
    [doLaunch, installMashup, installs, toast],
  );

  // React to install completion
  useEffect(() => {
    const current = job;
    if (!current || current.phase !== "installing") return;
    const slug = current.mashup.slug;
    const installed = installs.find((i) => i.slug === slug && i.status === "installed" && i.version === current.mashup.version);
    if (installed) {
      const t = window.setTimeout(() => {
        const j = jobRef.current;
        if (j && j.mashup.slug === slug && j.phase === "installing") void doLaunch(j);
      }, 550);
      return () => window.clearTimeout(t);
    }
    const prog = installProgress[slug];
    if (prog?.status === "failed") {
      setJob({ ...current, phase: "error", error: prog.error || "Install failed" });
    }
  }, [doLaunch, installProgress, installs, job]);

  const value = useMemo(() => ({ startPlay, activeJob: job, close }), [startPlay, job, close]);

  const progress = job ? installProgress[job.mashup.slug] : undefined;
  const installed = job ? installs.find((i) => i.slug === job.mashup.slug) : undefined;
  const pct =
    job?.phase === "launching" || job?.phase === "launched"
      ? 100
      : job?.phase === "checking"
        ? 6
        : progress?.progress ?? (installed ? 100 : 4);
  const stepLabel =
    job?.phase === "launched"
      ? "Game launched"
      : job?.phase === "launching"
        ? job.mashup.modProjectId
          ? "Launching your game"
          : "Starting your session"
        : job?.phase === "checking"
          ? "Checking game files"
          : progress?.step || "Checking game files";
  const stepIndex = (() => {
    if (job?.phase === "launching") return 4;
    const label = stepLabel.toLowerCase();
    if (label.includes("ready") || label.includes("launch")) return 4;
    if (label.includes("setting") || label.includes("verif")) return 3;
    if (label.includes("apply") || label.includes("recipe")) return 2;
    if (label.includes("grab") || label.includes("download") || label.includes("file")) return 1;
    return 0;
  })();

  const steps = [
    { id: "check", label: "Checking game files", detail: job ? job.mashup.games.map((g) => g.shortName || g.name).join(" + ") : "" },
    { id: "download", label: "Grabbing files", detail: job ? formatBytes(job.mashup.recipe?.sizeBytes || 0) : "" },
    { id: "apply", label: "Applying recipe", detail: "Backed up & reversible" },
    { id: "verify", label: "Setting things up", detail: "MashForge Net session ready" },
    { id: "launch", label: job?.mashup.modProjectId ? "Launching game" : "Playing", detail: job?.mashup.modProjectId ? "Real game launch" : "Built-in MashForge Arena preview" },
  ];

  return (
    <PlayFlowContext.Provider value={value}>
      {children}
      {job && (
        <div className="playflow-backdrop" role="dialog" aria-modal="true" aria-label={`Playing ${job.mashup.title}`}>
          <div className="playflow-card">
            <div className="playflow-art">
              <img src={job.mashup.cover} alt="" />
              <div className="playflow-art-shade" />
              <button className="playflow-close" onClick={close} aria-label="Close">
                <X size={18} />
              </button>
              <div className="playflow-art-copy">
                <div className="row wrap" style={{ gap: 8 }}>
                  {job.mashup.multiplayer ? (
                    <span className="pill pill-glass">
                      <RadioTower size={12} /> MashForge Net · up to {job.mashup.multiplayer.maxPlayers}
                    </span>
                  ) : (
                    <span className="pill pill-glass">
                      <Gamepad2 size={12} /> Single-player session
                    </span>
                  )}
                  <span className="pill pill-glass">v{job.mashup.version}</span>
                </div>
                <h2>{job.mashup.title}</h2>
                <div className="playflow-games">
                  <GamePair games={job.mashup.games} size={26} />
                  <span>{job.mashup.games.map((g) => g.shortName || g.name).join(" + ")}</span>
                </div>
              </div>
            </div>
            <div className="playflow-body">
              {job.phase === "launched" ? (
                <div className="playflow-error" style={{ borderColor: "var(--green, #22c55e)" }}>
                  <div className="playflow-error-title" style={{ color: "var(--green, #22c55e)" }}>
                    {job.mashup.games.map((g) => g.shortName || g.name).join(" + ")} launched
                  </div>
                  <p>{job.launch?.message || "The game was launched with your installed mod."}</p>
                  <p className="muted small">
                    Method: {job.launch?.method || "direct"} · The mod stays installed until you disable or uninstall it in the project workspace.
                  </p>
                  <div className="row" style={{ gap: 10, marginTop: 8 }}>
                    <button className="btn btn-primary" onClick={close}>
                      Done
                    </button>
                  </div>
                </div>
              ) : job.phase === "error" ? (
                <div className="playflow-error">
                  <div className="playflow-error-title">Could not start {job.mashup.title}</div>
                  <p>{job.error || "Something went wrong while preparing the session."}</p>
                  <div className="row" style={{ gap: 10, marginTop: 8 }}>
                    <button className="btn btn-primary" onClick={() => startPlay(job.mashup, { lobbyId: job.lobbyId })}>
                      Try again
                    </button>
                    <button className="btn btn-secondary" onClick={close}>
                      Close
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <div className="playflow-status">
                    <div className="playflow-status-left">
                      {job.phase === "launching" ? (
                        <span className="playflow-pulse">
                          <Play size={16} fill="currentColor" />
                        </span>
                      ) : (
                        <span className="playflow-pulse">
                          <LoaderCircle size={17} className="spin" />
                        </span>
                      )}
                      <div>
                        <div className="playflow-step-label">{stepLabel}</div>
                        <div className="playflow-step-sub">
                          {job.phase === "launching"
                            ? job.mashup.modProjectId
                              ? "Launching the real game with your installed mod…"
                              : "Opening the built-in MashForge Arena preview…"
                            : "MashForge is handling the setup for you."}
                        </div>
                      </div>
                    </div>
                    <div className="playflow-pct">{Math.round(pct)}%</div>
                  </div>
                  <div className="playflow-bar">
                    <span style={{ width: `${Math.max(3, Math.min(100, pct))}%` }} />
                  </div>
                  <div className="playflow-steps">
                    {steps.map((s, i) => {
                      const done = i < stepIndex || job.phase === "launching";
                      const active = i === stepIndex && job.phase !== "launching";
                      return (
                        <div key={s.id} className={classNames("playflow-step", done && "done", active && "active")}>
                          <span className="playflow-step-icon">
                            {done ? <Check size={13} /> : active ? <LoaderCircle size={13} className="spin" /> : <span>{i + 1}</span>}
                          </span>
                          <span className="playflow-step-text">
                            <span className="playflow-step-name">{s.label}</span>
                            <span className="playflow-step-detail">{s.detail}</span>
                          </span>
                        </div>
                      );
                    })}
                  </div>
                  <div className="playflow-note">
                    <ShieldCheck size={15} />
                    <span>
                      {job.mashup.modProjectId ? (
                        <>
                          <strong>Real game launch</strong> — MashForge installs the mod into your game folder with a backup and launches the
                          actual game. Disable or uninstall it from the project workspace at any time.
                        </>
                      ) : (
                        <>
                          Built-in <strong>MashForge Arena preview</strong> — a playable MashForge Net session themed around this mashup. It is
                          not the real game; real game execution requires a game adapter and a real mod project.
                        </>
                      )}
                    </span>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </PlayFlowContext.Provider>
  );
}

export function usePlayFlow(): PlayFlowValue {
  const ctx = useContext(PlayFlowContext);
  if (!ctx) throw new Error("usePlayFlow must be used inside PlayFlowProvider");
  return ctx;
}
