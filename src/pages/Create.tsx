import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  ArrowRight,
  Bot,
  Check,
  CheckCircle2,
  ChevronRight,
  Clipboard,
  ClipboardCheck,
  Code2,
  Copy,
  FileCode2,
  FolderOpen,
  FolderPlus,
  Gamepad2,
  LoaderCircle,
  PackagePlus,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Rocket,
  Search,
  Send,
  ShieldCheck,
  Sparkles,
  Terminal,
  Trash2,
  UploadCloud,
  Wand2,
  X,
} from "lucide-react";
import type { AdapterCompatibility, AdapterInfo, CreateInstructions, Game, Mashup, ModProject, ModTemplate } from "../../shared/types";
import { apiClient } from "../lib/api";
import { useApp } from "../state/AppContext";
import { Avatar, GameCover, GamePair } from "../components/Brand";
import { Modal } from "../components/Modal";
import { EmptyState } from "../components/EmptyState";
import { CREATE_AGENT_TABS } from "../lib/constants";
import { classNames, copyText, formatDate, slugify, timeAgo } from "../lib/format";

type Tab = "new" | "mine" | "projects";
type AgentTab = "claude" | "codex" | "cursor";

export function Create() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { profile, toast, refreshLibrary } = useApp();
  const remixSlug = searchParams.get("remix") || "";

  const [tab, setTab] = useState<Tab>("new");
  const [games, setGames] = useState<Game[]>([]);
  const [gamesLoading, setGamesLoading] = useState(true);
  const [gameSearch, setGameSearch] = useState("");
  const [showAllGames, setShowAllGames] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [remixSource, setRemixSource] = useState<Mashup | null>(null);
  const [myMashups, setMyMashups] = useState<Mashup[]>([]);
  const [myLoading, setMyLoading] = useState(true);
  const [projects, setProjects] = useState<ModProject[]>([]);
  const [projectsLoading, setProjectsLoading] = useState(true);
  const [compat, setCompat] = useState<AdapterCompatibility | null>(null);
  const [adapters, setAdapters] = useState<AdapterInfo[]>([]);
  const [templates, setTemplates] = useState<ModTemplate[]>([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState("");
  const [creatingProject, setCreatingProject] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [importName, setImportName] = useState("");
  const [importGameSlug, setImportGameSlug] = useState("");
  const [importPath, setImportPath] = useState("");
  const [importRoot, setImportRoot] = useState("");
  const [importing, setImporting] = useState(false);

  const [addGameOpen, setAddGameOpen] = useState(false);
  const [addGameSearch, setAddGameSearch] = useState("");
  const [manualName, setManualName] = useState("");
  const [manualPath, setManualPath] = useState("");
  const [addingGame, setAddingGame] = useState(false);

  const [flowOpen, setFlowOpen] = useState(false);
  const [flowMode, setFlowMode] = useState<"mod" | "mash">("mash");
  const [flowGames, setFlowGames] = useState<Game[]>([]);
  const [title, setTitle] = useState("");
  const [tagline, setTagline] = useState("");
  const [brief, setBrief] = useState("");
  const [instructions, setInstructions] = useState<CreateInstructions | null>(null);
  const [instructionsLoading, setInstructionsLoading] = useState(false);
  const [instructionsError, setInstructionsError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);

  const [agentOpen, setAgentOpen] = useState(false);
  const [agentTab, setAgentTab] = useState<AgentTab>("claude");
  const [agentRunning, setAgentRunning] = useState(false);
  const [agentStep, setAgentStep] = useState(0);
  const [agentDone, setAgentDone] = useState(false);
  const agentTimers = useRef<number[]>([]);

  const [publishTarget, setPublishTarget] = useState<Mashup | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Mashup | null>(null);

  const loadGames = useCallback(async () => {
    setGamesLoading(true);
    try {
      const res = await apiClient.games();
      setGames(res.games || []);
    } catch (err) {
      toast({ kind: "error", title: "Could not load your games", text: err instanceof Error ? err.message : undefined });
    } finally {
      setGamesLoading(false);
    }
  }, [toast]);

  const loadMyMashups = useCallback(async () => {
    setMyLoading(true);
    try {
      const res = await apiClient.myMashups();
      setMyMashups(res.items || []);
    } catch {
      setMyMashups([]);
    } finally {
      setMyLoading(false);
    }
  }, []);

  const loadProjects = useCallback(async () => {
    setProjectsLoading(true);
    try {
      const res = await apiClient.projects();
      setProjects(res.projects || []);
    } catch {
      setProjects([]);
    } finally {
      setProjectsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadGames();
    void loadMyMashups();
    void loadProjects();
    apiClient
      .adapters()
      .then((res) => setAdapters(res.adapters || []))
      .catch(() => setAdapters([]));
  }, [loadGames, loadMyMashups, loadProjects]);

  useEffect(() => {
    if (!remixSlug) {
      setRemixSource(null);
      return;
    }
    apiClient
      .mashup(remixSlug)
      .then((res) => {
        setRemixSource(res.mashup);
        setTab("new");
        const slugs = res.mashup.games.map((g) => g.slug).slice(0, 2);
        setSelected(slugs);
        setBrief(
          `Remix ${res.mashup.title}: keep what makes it fun, then add one new twist from ${res.mashup.games
            .map((g) => g.shortName || g.name)
            .join(" + ")}.`,
        );
      })
      .catch(() => setRemixSource(null));
  }, [remixSlug]);

  useEffect(() => {
    return () => {
      for (const t of agentTimers.current) window.clearTimeout(t);
    };
  }, []);

  const installedGames = useMemo(() => games.filter((g) => g.installed), [games]);
  const catalogGames = useMemo(() => games.filter((g) => !g.installed), [games]);
  const myGames = useMemo(() => {
    const base = showAllGames ? games : installedGames;
    const q = gameSearch.trim().toLowerCase();
    return q ? base.filter((g) => `${g.name} ${g.shortName}`.toLowerCase().includes(q)) : base;
  }, [gameSearch, games, installedGames, showAllGames]);

  const selectedGames = useMemo(
    () => selected.map((slug) => games.find((g) => g.slug === slug)).filter((g): g is Game => Boolean(g)),
    [games, selected],
  );

  const toggleGame = (g: Game) => {
    setSelected((prev) => {
      if (prev.includes(g.slug)) return prev.filter((s) => s !== g.slug);
      if (prev.length >= 2) return [prev[1], g.slug];
      return [...prev, g.slug];
    });
  };

  const openFlow = useCallback(
    (mode: "mod" | "mash", picked: Game[]) => {
      setFlowMode(mode);
      setFlowGames(picked);
      const names = picked.map((g) => g.shortName || g.name);
      const defaultTitle = mode === "mash" ? `${names[0]} x ${names[1]}` : `${names[0]} Remixed`;
      setTitle(remixSource && mode === "mash" ? `${remixSource.title} Remix` : defaultTitle);
      setTagline(
        remixSource
          ? `A remix of ${remixSource.title} built with your AI agent.`
          : mode === "mash"
            ? `${names[0]} meets ${names[1]} in a new mashup.`
            : `A new mod for ${names[0]}.`,
      );
      if (!brief) {
        setBrief(
          mode === "mash"
            ? `Make ${names[0]} play like ${names[1]}: bring one signature mechanic, movement style, or world element into ${names[0]}. Keep the first test small and explain feasibility before changing files.`
            : `Add one new mechanic to ${names[0]} that fits the game. Keep the first test small and explain feasibility before changing files.`,
        );
      }
      setInstructions(null);
      setInstructionsError(null);
      setCopied(false);
      setFlowOpen(true);
    },
    [brief, remixSource],
  );

  const surpriseMe = () => {
    const pool = installedGames.length ? installedGames : games;
    if (!pool.length) {
      toast({ kind: "error", title: "No games yet", text: "Add a game first, then let MashForge pick for you." });
      return;
    }
    const shuffled = [...pool].sort(() => Math.random() - 0.5);
    const picked = shuffled.slice(0, Math.min(2, shuffled.length));
    setSelected(picked.map((g) => g.slug));
    openFlow(picked.length === 2 ? "mash" : "mod", picked);
  };

  const loadInstructions = useCallback(async () => {
    if (!flowGames.length) return;
    setInstructionsLoading(true);
    setInstructionsError(null);
    try {
      const res = await apiClient.createInstructions({
        gameSlugs: flowGames.map((g) => g.slug),
        mode: flowMode,
        brief,
        remixOf: remixSource?.slug || null,
      });
      setInstructions(res);
    } catch (err) {
      setInstructionsError(err instanceof Error ? err.message : "Could not generate instructions");
    } finally {
      setInstructionsLoading(false);
    }
  }, [brief, flowGames, flowMode, remixSource]);

  useEffect(() => {
    if (!flowOpen) return;
    const t = window.setTimeout(() => void loadInstructions(), 350);
    return () => window.clearTimeout(t);
  }, [flowOpen, loadInstructions]);

  useEffect(() => {
    if (!flowOpen || !flowGames[0]) {
      setCompat(null);
      setTemplates([]);
      setSelectedTemplateId("");
      return;
    }
    let cancelled = false;
    apiClient
      .adapterCompatibility(flowGames[0].slug)
      .then((res) => {
        if (!cancelled) setCompat(res.compatibility);
      })
      .catch(() => {
        if (!cancelled) setCompat(null);
      });
    return () => {
      cancelled = true;
    };
  }, [flowOpen, flowGames]);

  useEffect(() => {
    if (!flowOpen || !flowGames[0]) return;
    const adapter = adapters.find((item) => item.gameSlugs.includes(flowGames[0].slug));
    const list = adapter?.templates || [];
    setTemplates(list);
    setSelectedTemplateId((prev) => (list.some((template) => template.id === prev) ? prev : list.find((template) => template.default)?.id || list[0]?.id || ""));
  }, [adapters, flowGames, flowOpen]);

  const copyInstructions = async () => {
    if (!instructions?.text) return;
    const ok = await copyText(instructions.text);
    setCopied(ok);
    toast({ kind: ok ? "success" : "error", title: ok ? "Instructions copied" : "Could not copy instructions" });
    window.setTimeout(() => setCopied(false), 2200);
  };

  const createDraft = useCallback(async (): Promise<Mashup | null> => {
    if (!flowGames.length) return null;
    setSavingDraft(true);
    try {
      const res = await apiClient.createDraft({
        title: title.trim() || `${flowGames.map((g) => g.shortName || g.name).join(" x ")}`,
        tagline: tagline.trim() || "A new mashup built with MashForge Create.",
        brief: brief.trim(),
        gameSlugs: flowGames.map((g) => g.slug),
        remixOf: remixSource?.slug || null,
      });
      await loadMyMashups();
      return res.mashup;
    } catch (err) {
      toast({ kind: "error", title: "Could not save draft", text: err instanceof Error ? err.message : undefined });
      return null;
    } finally {
      setSavingDraft(false);
    }
  }, [brief, flowGames, loadMyMashups, remixSource, tagline, title, toast]);

  const saveDraft = async () => {
    const draft = await createDraft();
    if (!draft) return;
    setFlowOpen(false);
    setTab("mine");
    toast({ kind: "success", title: "Draft saved", text: `${draft.title} is in My mashups. Publish it when you're ready.` });
  };

  const importProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!importGameSlug || !importPath.trim()) return;
    setImporting(true);
    try {
      const res = await apiClient.importProject({
        name: importName.trim() || undefined,
        gameSlug: importGameSlug,
        archivePath: importPath.trim(),
        installRoot: importRoot.trim() || undefined,
      });
      setImportOpen(false);
      setImportName("");
      setImportPath("");
      setImportRoot("");
      await loadProjects();
      navigate(`/projects/${res.project.id}`);
    } catch (err) {
      toast({ kind: "error", title: "Could not import mod", text: err instanceof Error ? err.message : undefined });
    } finally {
      setImporting(false);
    }
  };

  const createRealProject = async () => {
    if (!flowGames[0]) return;
    setCreatingProject(true);
    try {
      const res = await apiClient.createProject({
        name: title.trim() || `${flowGames[0].shortName || flowGames[0].name} Mod`,
        gameSlug: flowGames[0].slug,
        description: brief.trim() || tagline.trim(),
        brief: brief.trim(),
        templateId: selectedTemplateId || undefined,
      });
      setFlowOpen(false);
      await loadProjects();
      navigate(`/projects/${res.project.id}`);
    } catch (err) {
      toast({ kind: "error", title: "Could not create project", text: err instanceof Error ? err.message : undefined });
    } finally {
      setCreatingProject(false);
    }
  };

  const openAgent = async () => {
    if (instructions?.text) await copyText(instructions.text);
    setAgentOpen(true);
    setAgentRunning(false);
    setAgentDone(false);
    setAgentStep(0);
  };

  const runAgent = () => {
    for (const t of agentTimers.current) window.clearTimeout(t);
    agentTimers.current = [];
    setAgentRunning(true);
    setAgentDone(false);
    setAgentStep(0);
    const steps = [1, 2, 3, 4];
    steps.forEach((s, i) => {
      const t = window.setTimeout(() => {
        setAgentStep(s);
        if (s === 4) {
          setAgentRunning(false);
          setAgentDone(true);
        }
      }, 900 * (i + 1));
      agentTimers.current.push(t);
    });
  };

  const buildFromAgent = async () => {
    const draft = await createDraft();
    if (!draft) return;
    setAgentOpen(false);
    setFlowOpen(false);
    setTab("mine");
    toast({ kind: "success", title: "Agent built a draft", text: `${draft.title} is ready to review and publish.` });
  };

  const publish = async () => {
    if (!publishTarget) return;
    setPublishing(true);
    try {
      const res = await apiClient.publishMashup(publishTarget.slug);
      setMyMashups((prev) => prev.map((m) => (m.slug === res.mashup.slug ? res.mashup : m)));
      setPublishTarget(null);
      toast({ kind: "success", title: `${res.mashup.title} is live`, text: "It's now in Discover and playable from your Library." });
    } catch (err) {
      toast({ kind: "error", title: "Publish failed", text: err instanceof Error ? err.message : undefined });
    } finally {
      setPublishing(false);
    }
  };

  const removeDraft = async () => {
    if (!deleteTarget) return;
    try {
      await apiClient.deleteMashup(deleteTarget.slug);
      setMyMashups((prev) => prev.filter((m) => m.slug !== deleteTarget.slug));
      setDeleteTarget(null);
      toast({ kind: "success", title: "Deleted", text: `${deleteTarget.title} was removed from My mashups.` });
    } catch (err) {
      toast({ kind: "error", title: "Could not delete", text: err instanceof Error ? err.message : undefined });
    }
  };

  const addGame = async (g: Game) => {
    setAddingGame(true);
    try {
      await apiClient.addGame({ slug: g.slug });
      await loadGames();
      await refreshLibrary();
      toast({ kind: "success", title: `${g.shortName || g.name} added to My games` });
    } catch (err) {
      toast({ kind: "error", title: "Could not add game", text: err instanceof Error ? err.message : undefined });
    } finally {
      setAddingGame(false);
    }
  };

  const addManualGame = async (e: React.FormEvent) => {
    e.preventDefault();
    if (manualName.trim().length < 2) return;
    setAddingGame(true);
    try {
      await apiClient.addGame({ name: manualName.trim(), path: manualPath.trim() || undefined });
      setManualName("");
      setManualPath("");
      await loadGames();
      toast({ kind: "success", title: "Game added to My games" });
    } catch (err) {
      toast({ kind: "error", title: "Could not add game", text: err instanceof Error ? err.message : undefined });
    } finally {
      setAddingGame(false);
    }
  };

  const clearRemix = () => {
    const next = new URLSearchParams(searchParams);
    next.delete("remix");
    setSearchParams(next, { replace: true });
    setRemixSource(null);
    setSelected([]);
    setBrief("");
  };

  const agentTabInfo = CREATE_AGENT_TABS.find((t) => t.id === agentTab) || CREATE_AGENT_TABS[0];
  const agentSteps = [
    "Reading MashForge instructions and game paths",
    "Checking both game installs and recipe requirements",
    "Writing the mashup recipe and middleware files",
    "Running a local smoke test — ready to publish",
  ];

  return (
    <div className="page create-page fade-in">
      <div className="page-head">
        <div className="page-head-left">
          <h1 className="page-title">
            Create
            <span className="pill pill-blue" style={{ fontSize: 12, height: 26 }}>
              <Sparkles size={13} /> Real mod projects + AI agent
            </span>
          </h1>
          <p className="page-sub">
            Pick a supported game to scaffold a real project you can edit, validate, build, install, and launch — or send the instructions
            to Claude Code, Codex, Cursor, or any coding agent.
          </p>
        </div>
        <div className="page-actions">
          <button className="btn btn-primary" onClick={surpriseMe}>
            <Wand2 size={16} /> Surprise me
          </button>
          <button className="btn btn-secondary" onClick={() => navigate("/upload")}>
            <UploadCloud size={16} /> Upload files
          </button>
          <button className="btn btn-secondary" onClick={() => navigate("/games")}>
            <Gamepad2 size={16} /> Game Library
          </button>
          <button className="btn btn-secondary" onClick={() => setAddGameOpen(true)}>
            <FolderPlus size={16} /> Add a game
          </button>
          <button className="btn btn-secondary" onClick={() => setTab("mine")}>
            <PackagePlus size={16} /> My mashups
            {myMashups.length > 0 && (
              <span className="pill pill-blue" style={{ height: 20, padding: "0 7px" }}>
                {myMashups.length}
              </span>
            )}
          </button>
        </div>
      </div>

      {remixSource && (
        <div className="remix-banner">
          <img src={remixSource.cover} alt="" />
          <div className="grow">
            <div className="remix-banner-eyebrow">
              <Wand2 size={14} /> Remixing with AI
            </div>
            <div className="remix-banner-title">{remixSource.title}</div>
            <div className="muted small">
              by {remixSource.creator?.name} · {remixSource.games.map((g) => g.shortName || g.name).join(" + ")} · v{remixSource.version}
            </div>
          </div>
          <button className="btn btn-secondary btn-sm" onClick={() => navigate(`/m/${remixSource.slug}`)}>
            View original
          </button>
          <button className="btn btn-ghost btn-sm btn-icon" onClick={clearRemix} aria-label="Cancel remix">
            <X size={16} />
          </button>
        </div>
      )}

      <div className="tabs">
        <button className={classNames("tab", tab === "new" && "active")} onClick={() => setTab("new")}>
          <Sparkles size={17} /> New creation
        </button>
        <button className={classNames("tab", tab === "mine" && "active")} onClick={() => setTab("mine")}>
          <PackagePlus size={17} /> My mashups <span className="tab-count">{myMashups.length}</span>
        </button>
        <button className={classNames("tab", tab === "projects" && "active")} onClick={() => setTab("projects")}>
          <FolderOpen size={17} /> Mod projects <span className="tab-count">{projects.length}</span>
        </button>
      </div>

      {tab === "new" ? (
        <>
          <section className="section">
            <div className="section-head create-games-head">
              <div>
                <h2 className="section-title">
                  My games
                  <span className="count">{installedGames.length} installed</span>
                </h2>
                <p className="page-sub" style={{ marginTop: 4 }}>
                  Select up to two games. One game makes a mod; two games make a mashup.
                </p>
              </div>
              <div className="row wrap" style={{ gap: 8 }}>
                <div className="input-wrap" style={{ width: 220 }}>
                  <Search size={15} />
                  <input
                    className="input"
                    value={gameSearch}
                    onChange={(e) => setGameSearch(e.target.value)}
                    placeholder="Find a game…"
                    aria-label="Find a game"
                  />
                </div>
                <button className={classNames("chip", showAllGames && "active")} onClick={() => setShowAllGames((v) => !v)}>
                  {showAllGames ? "Showing all games" : "Show all games"}
                </button>
              </div>
            </div>

            {gamesLoading ? (
              <div className="create-games-grid">
                {Array.from({ length: 8 }).map((_, i) => (
                  <div key={i} className="create-game-card">
                    <div className="create-game-art skeleton" />
                    <div className="skeleton" style={{ height: 14, width: "70%", borderRadius: 6 }} />
                  </div>
                ))}
              </div>
            ) : myGames.length === 0 ? (
              <EmptyState
                icon={<Gamepad2 size={36} />}
                title={gameSearch ? "No games match that search" : "No games in your library yet"}
                text={
                  gameSearch
                    ? "Try a different name, or turn on Show all games to add from the catalog."
                    : "Add a game from the catalog or point MashForge at an install folder. Demo library games are available in Settings."
                }
                actions={
                  <button className="btn btn-primary" onClick={() => setAddGameOpen(true)}>
                    <FolderPlus size={16} /> Add a game
                  </button>
                }
              />
            ) : (
              <div className="create-games-grid">
                {myGames.map((g) => {
                  const idx = selected.indexOf(g.slug);
                  const isSelected = idx >= 0;
                  return (
                    <div
                      key={g.slug}
                      className={classNames("create-game-card", isSelected && "selected")}
                      onClick={() => toggleGame(g)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          toggleGame(g);
                        }
                      }}
                    >
                      <div className="create-game-art">
                        <GameCover game={g} className="create-game-cover" />
                        <div className="create-game-shade" />
                        {isSelected && (
                          <span className="create-game-check">
                            <Check size={16} />
                          </span>
                        )}
                        {isSelected && <span className="create-game-order">{idx + 1}</span>}
                        <span className="create-game-source">{g.source === "demo" ? "Demo library" : g.source === "manual" ? "Manual" : "Installed"}</span>
                        <button
                          className="btn btn-sm create-game-mod-btn"
                          onClick={(e) => {
                            e.stopPropagation();
                            openFlow("mod", [g]);
                          }}
                        >
                          <Sparkles size={13} /> Mod with AI
                        </button>
                      </div>
                      <div className="create-game-info">
                        <div className="create-game-name">{g.shortName || g.name}</div>
                        <div className="create-game-full">{g.name}</div>
                      </div>
                    </div>
                  );
                })}
                <button className="create-game-add" onClick={() => setAddGameOpen(true)}>
                  <span className="create-game-add-icon">
                    <Plus size={24} />
                  </span>
                  <span>Add a game</span>
                  <small>From catalog or folder</small>
                </button>
              </div>
            )}
          </section>

          <section className="create-how">
            {[
              {
                icon: Gamepad2,
                title: "1. Pick your games",
                body: "Choose one game to mod, or two to mash together. MashForge reads your installed library and passes the paths along.",
              },
              {
                icon: Terminal,
                title: "2. Send instructions to your agent",
                body: "Copy MashForge's instructions into Claude Code, Codex, or Cursor. Add a short brief describing the mechanic you want.",
              },
              {
                icon: Rocket,
                title: "3. Test, then publish",
                body: "Your agent builds and tests locally. Save it as a draft in MashForge, then publish it to Discover and MashForge Net.",
              },
            ].map((s) => {
              const Icon = s.icon;
              return (
                <div className="create-how-card" key={s.title}>
                  <span className="create-how-icon">
                    <Icon size={19} />
                  </span>
                  <div>
                    <div className="create-how-title">{s.title}</div>
                    <p>{s.body}</p>
                  </div>
                </div>
              );
            })}
          </section>

          {selectedGames.length > 0 && (
            <div className="create-dock">
              <div className="create-dock-games">
                {selectedGames.map((g, i) => (
                  <div className="create-dock-game" key={g.slug}>
                    <GameCover game={g} className="create-dock-cover" />
                    <div>
                      <strong>{g.shortName || g.name}</strong>
                      <span>{i === 0 && selectedGames.length === 2 ? "World" : selectedGames.length === 2 ? "Mechanic" : "Base game"}</span>
                    </div>
                    <button
                      className="btn btn-ghost btn-sm btn-icon"
                      onClick={() => setSelected((prev) => prev.filter((s) => s !== g.slug))}
                      aria-label={`Remove ${g.name}`}
                    >
                      <X size={14} />
                    </button>
                  </div>
                ))}
                {selectedGames.length === 1 && (
                  <div className="create-dock-hint">
                    <Plus size={15} /> Pick 1 more game to mash, or mod {selectedGames[0].shortName || selectedGames[0].name} now.
                  </div>
                )}
              </div>
              <div className="create-dock-actions">
                <button className="btn btn-ghost btn-sm" onClick={() => setSelected([])}>
                  Clear
                </button>
                <button
                  className="btn btn-primary btn-lg"
                  onClick={() => openFlow(selectedGames.length === 2 ? "mash" : "mod", selectedGames)}
                >
                  {selectedGames.length === 2 ? (
                    <>
                      <Sparkles size={18} /> Mash with AI
                    </>
                  ) : (
                    <>
                      <Wand2 size={18} /> Mod with AI
                    </>
                  )}
                </button>
              </div>
            </div>
          )}
        </>
      ) : tab === "mine" ? (
        <section className="section">
          {myLoading ? (
            <div className="my-mashups-list">
              {Array.from({ length: 3 }).map((_, i) => (
                <div key={i} className="my-mashup-row skeleton" style={{ height: 112 }} />
              ))}
            </div>
          ) : myMashups.length === 0 ? (
            <EmptyState
              icon={<PackagePlus size={36} />}
              title="Nothing built yet"
              text="Pick a game or two, send MashForge's instructions to your coding agent, and save your first mashup as a draft. It will show up here."
              actions={
                <button className="btn btn-primary btn-lg" onClick={() => setTab("new")}>
                  <Sparkles size={17} /> Start creating
                </button>
              }
            />
          ) : (
            <div className="my-mashups-list">
              {myMashups.map((m) => (
                <div className="my-mashup-row" key={m.slug}>
                  <img src={m.cover} alt="" className="my-mashup-cover" />
                  <div className="grow">
                    <div className="row wrap" style={{ gap: 8 }}>
                      <div className="my-mashup-title">{m.title}</div>
                      <span className={classNames("pill", m.status === "live" ? "pill-green" : "pill-warn")}>
                        {m.status === "live" ? (
                          <>
                            <CheckCircle2 size={12} /> Published
                          </>
                        ) : (
                          "Draft"
                        )}
                      </span>
                      <span className="pill">v{m.version}</span>
                    </div>
                    <div className="my-mashup-tagline">{m.tagline}</div>
                    <div className="my-mashup-meta">
                      <GamePair games={m.games} size={20} />
                      <span>{m.games.map((g) => g.shortName || g.name).join(" + ")}</span>
                      <span className="dot">·</span>
                      <span>Updated {timeAgo(m.updatedAt)}</span>
                      {m.remixOf && (
                        <>
                          <span className="dot">·</span>
                          <span>
                            <Wand2 size={12} /> Remix
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="my-mashup-actions">
                    {m.status === "live" ? (
                      <button className="btn btn-secondary btn-sm" onClick={() => navigate(`/m/${m.slug}`)}>
                        <ArrowRight size={14} /> View page
                      </button>
                    ) : (
                      <button className="btn btn-primary btn-sm" onClick={() => setPublishTarget(m)}>
                        <UploadCloud size={14} /> Publish
                      </button>
                    )}
                    <button
                      className="btn btn-ghost btn-sm btn-icon"
                      onClick={() => setDeleteTarget(m)}
                      title="Delete"
                      aria-label={`Delete ${m.title}`}
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      ) : (
        <section className="section">
          <div className="section-head">
            <div>
              <h2 className="section-title">
                Mod projects <span className="count">{projects.length}</span>
              </h2>
              <p className="page-sub" style={{ marginTop: 4 }}>
                Real project folders on disk. Edit files, run the AI agent, validate, build, install into your game, and launch it.
              </p>
            </div>
            <div className="row" style={{ gap: 8 }}>
              <button className="btn btn-secondary btn-sm" onClick={() => setImportOpen(true)}>
                <FolderOpen size={14} /> Import mod archive
              </button>
              <button className="btn btn-secondary btn-sm" onClick={() => void loadProjects()}>
                <RefreshCw size={14} /> Refresh
              </button>
            </div>
          </div>
          {projectsLoading ? (
            <div className="my-mashups-list">
              {Array.from({ length: 3 }).map((_, i) => (
                <div key={i} className="my-mashup-row skeleton" style={{ height: 112 }} />
              ))}
            </div>
          ) : projects.length === 0 ? (
            <EmptyState
              icon={<FolderOpen size={36} />}
              title="No mod projects yet"
              text="Pick a supported game in New creation and choose Create real project. MashForge scaffolds real files you can edit, build, install, and launch."
              actions={
                <button className="btn btn-primary btn-lg" onClick={() => setTab("new")}>
                  <Sparkles size={17} /> Start a project
                </button>
              }
            />
          ) : (
            <div className="my-mashups-list">
              {projects.map((p) => {
                const game = games.find((g) => g.slug === p.gameSlug);
                return (
                  <div className="my-mashup-row" key={p.id}>
                    <div className="my-mashup-cover" style={{ display: "grid", placeItems: "center", background: "var(--panel-2)" }}>
                      <FolderOpen size={28} />
                    </div>
                    <div className="grow">
                      <div className="row wrap" style={{ gap: 8 }}>
                        <div className="my-mashup-title">{p.name}</div>
                        <span className={classNames("pill", p.status === "published" ? "pill-green" : p.status === "installed" ? "pill-blue" : p.status === "error" ? "pill-red" : "pill-warn")}>
                          {p.status}
                        </span>
                        <span className="pill">v{p.version}</span>
                      </div>
                      <div className="my-mashup-tagline">{p.description || "No description yet."}</div>
                      <div className="my-mashup-meta">
                        <Gamepad2 size={14} />
                        <span>{game?.name || p.gameSlug}</span>
                        <span className="dot">·</span>
                        <span>{p.adapterId}</span>
                        <span className="dot">·</span>
                        <span>{p.files.length} files</span>
                        <span className="dot">·</span>
                        <span>Updated {timeAgo(p.updatedAt)}</span>
                      </div>
                      <div className="v12-chip-row" style={{ marginTop: 4 }}>
                        {p.templateId && <span className="pill pill-blue">template: {p.templateId}</span>}
                        {p.modType && <span className="pill pill-muted">type: {p.modType}</span>}
                        {p.creationLevel && <span className="pill pill-muted">creation: {p.creationLevel}</span>}
                        {p.lastVerification && (
                          <span className={classNames("pill", p.lastVerification.status === "verified" ? "pill-green" : p.lastVerification.status === "failed" ? "pill-red" : "pill-gold")}>
                            verification: {p.lastVerification.status}
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="my-mashup-actions">
                      <button className="btn btn-primary btn-sm" onClick={() => navigate(`/projects/${p.id}`)}>
                        <Play size={14} /> Open project
                      </button>
                      <button className="btn btn-secondary btn-sm" onClick={() => navigate(`/agent-bridge?project=${encodeURIComponent(p.id)}`)}>
                        <Clipboard size={14} /> Copy to Agent
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* Instructions modal */}
      <Modal
        open={flowOpen}
        onClose={() => setFlowOpen(false)}
        size="xwide"
        title={
          <>
            <Sparkles size={21} style={{ color: "var(--brand)" }} /> {flowMode === "mash" ? "Mash with AI" : "Mod with AI"}
          </>
        }
        subtitle={`${flowGames.map((g) => g.name).join(" + ")} · ${flowMode === "mash" ? "two games, one new experience" : "one game, one new mechanic"}`}
        footer={
          <>
            <button className="btn btn-ghost" onClick={() => setFlowOpen(false)}>
              Cancel
            </button>
            <button className="btn btn-secondary" onClick={() => void saveDraft()} disabled={savingDraft}>
              {savingDraft ? <span className="btn-spinner" /> : <PackagePlus size={16} />} Save as draft
            </button>
            <button className="btn btn-secondary" onClick={() => void openAgent()} disabled={!instructions?.text}>
              <Send size={16} /> Send instructions to coding agent
            </button>
            <button
              className="btn btn-primary"
              onClick={() => void createRealProject()}
              disabled={creatingProject || !compat?.canCreate}
              title={compat?.canCreate ? "Create real project files and open the project workspace" : "This game has no creation adapter yet"}
            >
              {creatingProject ? <span className="btn-spinner" /> : <FolderOpen size={16} />} Create real project
            </button>
          </>
        }
      >
        <div className="flow-games-row">
          {flowGames.map((g, i) => (
            <div className="flow-game-chip" key={g.slug}>
              <GameCover game={g} className="flow-game-cover" />
              <div>
                <strong>{g.shortName || g.name}</strong>
                <span>{g.installPath || "Detected install"}</span>
              </div>
              {flowMode === "mash" && <span className="flow-game-role">{i === 0 ? "World" : "Mechanic"}</span>}
            </div>
          ))}
          {remixSource && (
            <div className="flow-remix-chip">
              <Wand2 size={14} /> Remixing {remixSource.title}
            </div>
          )}
        </div>

        {compat && (
          <div className="panel" style={{ padding: 12, marginBottom: 14 }}>
            <div className="row wrap" style={{ gap: 8, marginBottom: 6 }}>
              <span className={classNames("pill", compat.canCreate ? "pill-green" : "pill-warn")}>
                {compat.canCreate ? <ShieldCheck size={12} /> : null} {compat.canCreate ? "Real mod adapter ready" : "No creation adapter yet"}
              </span>
              <span className="muted small">{compat.adapterId}</span>
              {compat.gamePath && <span className="muted small">· {compat.gamePath}</span>}
            </div>
            {compat.issues.map((issue) => (
              <div key={issue} className="muted small" style={{ color: "var(--warn)" }}>
                {issue}
              </div>
            ))}
            {compat.warnings.map((warning) => (
              <div key={warning} className="muted small">
                {warning}
              </div>
            ))}
            {!compat.canCreate && (
              <div className="muted small">
                You can still save a draft or send the instructions to an external coding agent. Imported mod archives can be installed from a project.
              </div>
            )}
          </div>
        )}

        {templates.length > 0 && (
          <div className="v13-template-section">
            <div className="row-between" style={{ marginBottom: 6 }}>
              <strong style={{ fontSize: 13 }}>Project template</strong>
              <span className="muted small">Choose what kind of mod MashForge should scaffold</span>
            </div>
            <div className="v13-template-grid">
              {templates.map((template) => (
                <button
                  key={template.id}
                  type="button"
                  className={classNames("v13-template-card", selectedTemplateId === template.id && "active")}
                  onClick={() => setSelectedTemplateId(template.id)}
                >
                  <div className="v13-template-head">
                    <strong>{template.name}</strong>
                    <span className={classNames("pill", template.creationLevel === "native" ? "pill-green" : template.creationLevel === "source-project" ? "pill-gold" : "pill-blue")}>
                      {template.creationLevel}
                    </span>
                  </div>
                  <p>{template.description}</p>
                  <div className="v12-chip-row">
                    <span className="pill pill-muted">{template.modType}</span>
                    {template.default && <span className="pill pill-blue">default</span>}
                  </div>
                </button>
              ))}
            </div>
            {(() => {
              const template = templates.find((item) => item.id === selectedTemplateId);
              if (!template) return null;
              return (
                <div className="v13-template-detail">
                  <div><span className="muted small">Files</span><div className="v12-chip-row">{template.files.map((file) => <span className="pill pill-muted mono" key={file}>{file}</span>)}</div></div>
                  <div><span className="muted small">Build requirements</span>{template.buildRequirements.map((line) => <div className="muted small" key={line}>· {line}</div>)}</div>
                  <div><span className="muted small">Install method</span><div className="muted small">{template.installMethod}</div></div>
                  <div><span className="muted small">Validation</span>{template.validation.map((line) => <div className="muted small" key={line}>· {line}</div>)}</div>
                  <div><span className="muted small">Limitations</span>{template.limitations.map((line) => <div className="muted small" key={line}>· {line}</div>)}</div>
                  {template.requiresTools.length > 0 && (
                    <div><span className="muted small">Requires tools</span><div className="v12-chip-row">{template.requiresTools.map((tool) => <span className="pill pill-gold" key={tool}>{tool}</span>)}</div></div>
                  )}
                </div>
              );
            })()}
          </div>
        )}

        <div className="form-grid-2">
          <div className="field">
            <label className="label" htmlFor="create-title">
              Mashup name
            </label>
            <input id="create-title" className="input" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={48} />
          </div>
          <div className="field">
            <label className="label" htmlFor="create-tagline">
              Tagline
            </label>
            <input id="create-tagline" className="input" value={tagline} onChange={(e) => setTagline(e.target.value)} maxLength={120} />
          </div>
        </div>

        <div className="field">
          <label className="label" htmlFor="create-brief">
            Your brief <span className="muted">(what should work in the first five minutes?)</span>
          </label>
          <textarea
            id="create-brief"
            className="textarea"
            value={brief}
            onChange={(e) => setBrief(e.target.value)}
            placeholder="Example: Make Skyrim play like Minecraft — break and place blocks, craft a diamond sword, and bring Steve's movement into Whiterun."
          />
        </div>

        <div className="instructions-panel">
          <div className="instructions-head">
            <div className="row" style={{ gap: 8 }}>
              <FileCode2 size={16} />
              <strong>Instructions for your coding agent</strong>
              {instructionsLoading && <span className="spinner" />}
            </div>
            <div className="row" style={{ gap: 6 }}>
              <button className="btn btn-ghost btn-sm" onClick={() => void loadInstructions()} disabled={instructionsLoading}>
                <LoaderCircle size={14} className={instructionsLoading ? "spin" : ""} /> Regenerate
              </button>
              <button className="btn btn-secondary btn-sm" onClick={() => void copyInstructions()} disabled={!instructions?.text}>
                {copied ? <ClipboardCheck size={14} /> : <Clipboard size={14} />} {copied ? "Copied" : "Copy"}
              </button>
            </div>
          </div>
          {instructionsError ? (
            <div className="form-error" style={{ padding: 16 }}>
              {instructionsError}{" "}
              <button className="btn btn-secondary btn-sm" onClick={() => void loadInstructions()}>
                Retry
              </button>
            </div>
          ) : (
            <pre className="instructions-code">{instructions?.text || (instructionsLoading ? "Generating instructions…" : "")}</pre>
          )}
        </div>
      </Modal>

      {/* Agent terminal modal */}
      <Modal
        open={agentOpen}
        onClose={() => {
          setAgentOpen(false);
          setAgentRunning(false);
        }}
        size="wide"
        title={
          <>
            <Terminal size={21} style={{ color: "var(--brand)" }} /> Send to your coding agent
          </>
        }
        subtitle="Instructions copied to your clipboard. Open your agent in the game's workspace, paste, and add your brief."
        footer={
          <>
            <button className="btn btn-secondary" onClick={() => void copyInstructions()}>
              <Copy size={15} /> Copy instructions again
            </button>
            {agentDone ? (
              <button className="btn btn-primary" onClick={() => void buildFromAgent()} disabled={savingDraft}>
                {savingDraft ? <span className="btn-spinner" /> : <PackagePlus size={16} />} Save agent result as draft
              </button>
            ) : (
              <button className="btn btn-primary" onClick={runAgent} disabled={agentRunning}>
                {agentRunning ? <span className="btn-spinner" /> : <Bot size={16} />}
                {agentRunning ? "Agent is working…" : "Simulate agent run"}
              </button>
            )}
          </>
        }
      >
        <div className="agent-tabs">
          {CREATE_AGENT_TABS.map((t) => (
            <button
              key={t.id}
              className={classNames("agent-tab", agentTab === t.id && "active")}
              onClick={() => {
                setAgentTab(t.id as AgentTab);
                setAgentDone(false);
                setAgentRunning(false);
                setAgentStep(0);
              }}
            >
              <Code2 size={15} /> {t.label}
            </button>
          ))}
        </div>
        <div className="agent-terminal">
          <div className="agent-terminal-bar">
            <span className="terminal-dot red" />
            <span className="terminal-dot yellow" />
            <span className="terminal-dot green" />
            <span className="agent-terminal-title">
              {agentTabInfo.label} — {slugify(title || "mashforge-mashup")}
            </span>
          </div>
          <div className="agent-terminal-body">
            <div className="agent-line">
              <span className="agent-prompt">$</span> {agentTabInfo.command}
            </div>
            <div className="agent-line muted">
              <span className="agent-prompt">›</span> Paste MashForge's instructions, then describe your brief.
            </div>
            {agentRunning || agentDone ? (
              <>
                {agentSteps.slice(0, agentDone ? 4 : Math.max(1, agentStep)).map((s, i) => (
                  <div className="agent-line agent-step" key={s}>
                    <span className={classNames("agent-step-icon", i < agentStep || agentDone ? "done" : "active")}>
                      {i < agentStep || agentDone ? <Check size={12} /> : <LoaderCircle size={12} className="spin" />}
                    </span>
                    {s}
                  </div>
                ))}
                {agentDone && (
                  <div className="agent-line agent-success">
                    <CheckCircle2 size={14} /> Draft ready: {title || "Untitled mashup"} · recipe + middleware staged
                  </div>
                )}
              </>
            ) : (
              <div className="agent-line muted">
                <span className="agent-prompt">›</span> Waiting for instructions. Click “Simulate agent run” to preview the flow.
              </div>
            )}
            <div className="agent-cursor" />
          </div>
        </div>
        <div className="agent-note">
          <Bot size={15} />
          <span>
            This is a local simulation of the agent handoff. In real use, paste the copied instructions into Claude Code, Codex, or
            Cursor; your agent builds the recipe and tests it on your PC before you publish.
          </span>
        </div>
      </Modal>

      {/* Publish modal */}
      <Modal
        open={Boolean(publishTarget)}
        onClose={() => setPublishTarget(null)}
        title={
          <>
            <UploadCloud size={21} style={{ color: "var(--brand)" }} /> Publish {publishTarget?.title}
          </>
        }
        subtitle="Publishing adds your mashup to Discover and makes it playable from Library and MashForge Net on this PC."
        footer={
          <>
            <button className="btn btn-secondary" onClick={() => setPublishTarget(null)} disabled={publishing}>
              Not yet
            </button>
            <button className="btn btn-primary" onClick={() => void publish()} disabled={publishing}>
              {publishing ? <span className="btn-spinner" /> : <Rocket size={16} />} {publishing ? "Publishing…" : "Publish mashup"}
            </button>
          </>
        }
      >
        {publishTarget && (
          <>
            <div className="publish-preview">
              <img src={publishTarget.cover} alt="" />
              <div>
                <div className="publish-preview-title">{publishTarget.title}</div>
                <div className="muted small">{publishTarget.tagline}</div>
                <div className="row" style={{ gap: 8, marginTop: 8 }}>
                  <GamePair games={publishTarget.games} size={22} />
                  <span className="muted small">{publishTarget.games.map((g) => g.shortName || g.name).join(" + ")}</span>
                </div>
              </div>
            </div>
            <div className="publish-checklist">
              <div>
                <CheckCircle2 size={16} /> Recipe and files staged locally
              </div>
              <div>
                <CheckCircle2 size={16} /> Tested in the built-in MashForge Arena preview
              </div>
              <div>
                <CheckCircle2 size={16} /> No game files are redistributed — players use their own copies
              </div>
              <div>
                <CheckCircle2 size={16} /> You can delete it from My mashups at any time
              </div>
            </div>
          </>
        )}
      </Modal>

      {/* Delete modal */}
      <Modal
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        title={
          <>
            <Trash2 size={20} /> Delete {deleteTarget?.title}?
          </>
        }
        subtitle="This removes the mashup from My mashups and from Discover if it was published."
        footer={
          <>
            <button className="btn btn-secondary" onClick={() => setDeleteTarget(null)}>
              Keep it
            </button>
            <button className="btn btn-danger-solid" onClick={() => void removeDraft()}>
              <Trash2 size={15} /> Delete mashup
            </button>
          </>
        }
      >
        <p className="muted">This cannot be undone. Any installed copy stays in your Library until you uninstall it.</p>
      </Modal>

      {/* Add game modal */}
      <Modal
        open={addGameOpen}
        onClose={() => setAddGameOpen(false)}
        size="wide"
        title={
          <>
            <FolderPlus size={21} style={{ color: "var(--brand)" }} /> Add a game to My games
          </>
        }
        subtitle="Pick a game from the catalog to mark it available, or add a custom install folder."
      >
        <div className="field">
          <label className="label" htmlFor="add-game-search">
            From the catalog
          </label>
          <div className="input-wrap">
            <Search size={16} />
            <input
              id="add-game-search"
              className="input"
              value={addGameSearch}
              onChange={(e) => setAddGameSearch(e.target.value)}
              placeholder="Search games…"
            />
          </div>
        </div>
        <div className="add-game-list">
          {catalogGames
            .filter((g) => {
              const q = addGameSearch.trim().toLowerCase();
              return !q || `${g.name} ${g.shortName}`.toLowerCase().includes(q);
            })
            .slice(0, 30)
            .map((g) => (
              <div className="add-game-row" key={g.slug}>
                <GameCover game={g} className="add-game-cover" />
                <div className="grow">
                  <div className="add-game-name">{g.name}</div>
                  <div className="muted small">{g.steamAppId ? `Steam app ${g.steamAppId}` : "Catalog game"}</div>
                </div>
                <button className="btn btn-secondary btn-sm" onClick={() => void addGame(g)} disabled={addingGame}>
                  <Plus size={14} /> Add
                </button>
              </div>
            ))}
          {catalogGames.length === 0 && <div className="muted small">Every catalog game is already in My games.</div>}
        </div>
        <div className="divider" />
        <form className="manual-game-form" onSubmit={addManualGame}>
          <div className="field">
            <label className="label" htmlFor="manual-name">
              Or add a custom game
            </label>
            <input
              id="manual-name"
              className="input"
              value={manualName}
              onChange={(e) => setManualName(e.target.value)}
              placeholder="Game name (e.g. My Indie Game)"
            />
          </div>
          <div className="field">
            <label className="label" htmlFor="manual-path">
              Install folder <span className="muted">(optional)</span>
            </label>
            <input
              id="manual-path"
              className="input"
              value={manualPath}
              onChange={(e) => setManualPath(e.target.value)}
              placeholder="C:\\Games\\My Indie Game"
            />
          </div>
          <button className="btn btn-secondary" type="submit" disabled={addingGame || manualName.trim().length < 2}>
            <Plus size={15} /> Add custom game
          </button>
        </form>
      </Modal>

      <Modal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        title={
          <>
            <FolderOpen size={20} /> Import an existing mod archive
          </>
        }
        subtitle="Point MashForge at a local .zip mod archive. If it contains mashforge.mod.json, its adapter and install root are used; otherwise it is imported as a generic overlay mod."
        footer={
          <>
            <button className="btn btn-secondary" onClick={() => setImportOpen(false)} disabled={importing}>
              Cancel
            </button>
            <button className="btn btn-primary" type="submit" form="import-mod-form" disabled={importing || !importGameSlug || !importPath.trim()}>
              {importing ? <span className="btn-spinner" /> : <FolderOpen size={15} />} Import archive
            </button>
          </>
        }
      >
        <form id="import-mod-form" onSubmit={importProject}>
          <div className="field">
            <label className="label" htmlFor="import-game">
              Target game
            </label>
            <select id="import-game" className="select" value={importGameSlug} onChange={(e) => setImportGameSlug(e.target.value)}>
              <option value="">Choose a game…</option>
              {games.map((g) => (
                <option key={g.slug} value={g.slug}>
                  {g.name} {g.installed ? "" : "(not installed)"}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label className="label" htmlFor="import-name">
              Project name <span className="muted">(optional)</span>
            </label>
            <input id="import-name" className="input" value={importName} onChange={(e) => setImportName(e.target.value)} placeholder="Imported Mod" />
          </div>
          <div className="field">
            <label className="label" htmlFor="import-path">
              Archive path on this PC
            </label>
            <input
              id="import-path"
              className="input"
              value={importPath}
              onChange={(e) => setImportPath(e.target.value)}
              placeholder="C:\Users\you\Downloads\my-mod.zip"
            />
          </div>
          <div className="field">
            <label className="label" htmlFor="import-root">
              Install folder <span className="muted">(optional, for generic imports)</span>
            </label>
            <input
              id="import-root"
              className="input"
              value={importRoot}
              onChange={(e) => setImportRoot(e.target.value)}
              placeholder="Mods, Data, resourcepacks, archive/pc/mod…"
            />
          </div>
        </form>
      </Modal>
    </div>
  );
}
