import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  FileArchive,
  FileImage,
  FileJson,
  FileText,
  FolderOpen,
  FolderUp,
  Info,
  LoaderCircle,
  ShieldAlert,
  Trash2,
  UploadCloud,
  XCircle,
} from "lucide-react";
import type { AdapterInfo, Game, ModProject, UploadInspection } from "../../shared/types";
import { apiClient } from "../lib/api";
import { useApp } from "../state/AppContext";
import { classNames, formatBytes } from "../lib/format";

interface PendingInspection {
  inspection: UploadInspection;
  progress: number;
  uploading: boolean;
}

function kindIcon(kind: UploadInspection["kind"]) {
  if (kind === "texture") return <FileImage size={18} />;
  if (kind === "config" || kind === "localization") return <FileJson size={18} />;
  if (kind === "archive" || kind === "project-archive" || kind === "folder") return <FileArchive size={18} />;
  if (kind === "mod-file") return <Archive size={18} />;
  return <FileText size={18} />;
}

function kindLabel(kind: UploadInspection["kind"]): string {
  switch (kind) {
    case "project-archive":
      return "MashForge project archive";
    case "archive":
      return "Mod archive";
    case "folder":
      return "Project folder";
    case "mod-file":
      return "Mod file";
    case "texture":
      return "Texture / image";
    case "config":
      return "Configuration file";
    case "localization":
      return "Localization file";
    default:
      return "Unsupported file";
  }
}

async function readEntry(entry: FileSystemEntry, prefix = ""): Promise<{ path: string; file: File }[]> {
  if (entry.isFile) {
    const fileEntry = entry as FileSystemFileEntry;
    const file = await new Promise<File>((resolve, reject) => fileEntry.file(resolve, reject));
    return [{ path: `${prefix}${file.name}`, file }];
  }
  if (entry.isDirectory) {
    const dir = entry as FileSystemDirectoryEntry;
    const reader = dir.createReader();
    const out: { path: string; file: File }[] = [];
    const readBatch = (): Promise<FileSystemEntry[]> =>
      new Promise((resolve, reject) => reader.readEntries(resolve, reject));
    let batch: FileSystemEntry[];
    do {
      batch = await readBatch();
      for (const child of batch) {
        out.push(...(await readEntry(child, `${prefix}${dir.name}/`)));
      }
    } while (batch.length > 0);
    return out;
  }
  return [];
}

export function Upload() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { toast } = useApp();
  const isLoopbackHost = ["localhost", "127.0.0.1", "::1", "[::1]"].includes(window.location.hostname);
  const isRemoteServer = window.mashforge ? window.mashforge.isRemoteServer : !isLoopbackHost;
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const [games, setGames] = useState<Game[]>([]);
  const [adapters, setAdapters] = useState<AdapterInfo[]>([]);
  const [projects, setProjects] = useState<ModProject[]>([]);
  const [pending, setPending] = useState<PendingInspection[]>([]);
  const [uploadProgress, setUploadProgress] = useState<{ name: string; percent: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [gameSlug, setGameSlug] = useState(searchParams.get("game") || "");
  const [adapterId, setAdapterId] = useState("");
  const [name, setName] = useState("");
  const [installRoot, setInstallRoot] = useState("");
  const [mode, setMode] = useState<"new-project" | "add-to-project">(searchParams.get("project") ? "add-to-project" : "new-project");
  const [projectId, setProjectId] = useState(searchParams.get("project") || "");
  const [committing, setCommitting] = useState(false);

  useEffect(() => {
    if (folderInputRef.current) {
      folderInputRef.current.setAttribute("webkitdirectory", "");
      folderInputRef.current.setAttribute("directory", "");
    }
  }, []);

  const load = useCallback(async () => {
    try {
      const [gamesRes, adaptersRes, projectsRes] = await Promise.all([
        apiClient.games(),
        apiClient.adapters(),
        apiClient.projects(),
      ]);
      setGames(gamesRes.games || []);
      setAdapters(adaptersRes.adapters || []);
      setProjects(projectsRes.projects || []);
    } catch (err) {
      toast({ kind: "error", title: "Could not load upload targets", text: err instanceof Error ? err.message : undefined });
    }
  }, [toast]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const projectParam = searchParams.get("project");
    if (!projectParam) return;
    apiClient
      .project(projectParam)
      .then((res) => {
        setMode("add-to-project");
        setProjectId(res.project.id);
        setGameSlug(res.project.gameSlug);
        setAdapterId(res.project.adapterId);
      })
      .catch(() => undefined);
  }, [searchParams]);

  const selected = useMemo(() => pending.find((item) => item.inspection.id === selectedId) ?? pending[0] ?? null, [pending, selectedId]);

  useEffect(() => {
    if (!selected) return;
    const inspection = selected.inspection;
    if (inspection.suggestedGameSlug) setGameSlug(inspection.suggestedGameSlug);
    else if (mode !== "add-to-project") setGameSlug("");
    if (inspection.detectedAdapterId) setAdapterId(inspection.detectedAdapterId);
    else if (mode !== "add-to-project") setAdapterId("");
    setName(inspection.suggestedName || "");
    if (inspection.suggestedInstallRoot) setInstallRoot(inspection.suggestedInstallRoot);
    else if (mode !== "add-to-project") setInstallRoot("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.inspection.id]);

  const addInspection = (inspection: UploadInspection) => {
    setPending((prev) => [{ inspection, progress: 100, uploading: false }, ...prev.filter((item) => item.inspection.id !== inspection.id)]);
    setSelectedId(inspection.id);
  };

  const cancelUpload = () => {
    abortRef.current?.abort();
    abortRef.current = null;
  };

  const inspectFiles = async (files: File[]) => {
    if (files.length === 0) return;
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy(true);
    try {
      for (const file of files) {
        if (controller.signal.aborted) break;
        setUploadProgress({ name: file.name, percent: 0 });
        try {
          const res = await apiClient.inspectUpload(
            file,
            { gameSlug: gameSlug || undefined, adapterId: adapterId || undefined, installRoot: installRoot || undefined, projectId: mode === "add-to-project" ? projectId : undefined },
            (percent) => setUploadProgress({ name: file.name, percent }),
            controller.signal,
          );
          addInspection(res.inspection);
        } catch (err) {
          if (controller.signal.aborted) {
            toast({ kind: "info", title: "Upload cancelled", text: file.name });
            break;
          }
          toast({ kind: "error", title: `Could not inspect ${file.name}`, text: err instanceof Error ? err.message : undefined });
        }
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setBusy(false);
      setUploadProgress(null);
    }
  };

  const inspectFolderFiles = async (folderName: string, files: { path: string; file: File }[]) => {
    if (files.length === 0) return;
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy(true);
    setUploadProgress({ name: folderName, percent: 0 });
    try {
      const res = await apiClient.inspectFolder(
        folderName,
        files,
        {
          gameSlug: gameSlug || undefined,
          adapterId: adapterId || undefined,
          installRoot: installRoot || undefined,
          projectId: mode === "add-to-project" ? projectId : undefined,
        },
        (percent) => setUploadProgress({ name: folderName, percent }),
        controller.signal,
      );
      addInspection(res.inspection);
    } catch (err) {
      if (controller.signal.aborted) {
        toast({ kind: "info", title: "Upload cancelled", text: folderName });
      } else {
        toast({ kind: "error", title: "Could not inspect folder", text: err instanceof Error ? err.message : undefined });
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setBusy(false);
      setUploadProgress(null);
    }
  };

  const onDrop = async (event: React.DragEvent) => {
    event.preventDefault();
    setDragging(false);
    const items = Array.from(event.dataTransfer.items || []);
    const entries = items
      .map((item) => (typeof item.webkitGetAsEntry === "function" ? item.webkitGetAsEntry() : null))
      .filter((entry): entry is FileSystemEntry => Boolean(entry));
    if (entries.length > 0 && entries.some((entry) => entry.isDirectory)) {
      const collected: { path: string; file: File }[] = [];
      for (const entry of entries) collected.push(...(await readEntry(entry)));
      if (collected.length > 0) {
        const first = collected[0].path.split("/")[0] || "Imported Folder";
        await inspectFolderFiles(first, collected);
      }
      return;
    }
    const files = Array.from(event.dataTransfer.files || []);
    if (files.length > 0) await inspectFiles(files);
  };

  const onFolderPicked = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files || []);
    event.target.value = "";
    if (files.length === 0) return;
    const mapped = files.map((file) => ({ path: (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name, file }));
    const folderName = mapped[0].path.split("/")[0] || "Imported Folder";
    await inspectFolderFiles(folderName, mapped);
  };

  const discard = async (id: string) => {
    try {
      await apiClient.discardUpload(id);
    } catch {
      // ignore
    }
    setPending((prev) => prev.filter((item) => item.inspection.id !== id));
    if (selectedId === id) setSelectedId(null);
  };

  const commit = async () => {
    if (!selected) return;
    const inspection = selected.inspection;
    if (!inspection.canImport) return;
    if (!gameSlug) {
      toast({ kind: "warn", title: "Choose a game", text: "Select the game this upload belongs to before importing." });
      return;
    }
    if (mode === "add-to-project" && !projectId) {
      toast({ kind: "warn", title: "Choose a project", text: "Select an existing project to add these files to." });
      return;
    }
    setCommitting(true);
    try {
      const res = await apiClient.commitUpload(inspection.id, {
        gameSlug,
        adapterId: adapterId || inspection.detectedAdapterId || undefined,
        name: name.trim() || inspection.suggestedName,
        installRoot: installRoot.trim() || undefined,
        projectId: mode === "add-to-project" ? projectId : undefined,
        mode,
      });
      toast({
        kind: "success",
        title: mode === "add-to-project" ? "Files added to project" : "Mod imported",
        text: res.project.name,
      });
      navigate(`/projects/${res.project.id}`);
    } catch (err) {
      toast({ kind: "error", title: "Import failed", text: err instanceof Error ? err.message : undefined });
    } finally {
      setCommitting(false);
    }
  };

  const activeGame = games.find((game) => game.slug === gameSlug);
  const selectedProject = projects.find((project) => project.id === projectId);

  return (
    <div className="page upload-page fade-in">
      <div className="page-head">
        <div className="page-head-left">
          <h1 className="page-title">Upload & Import</h1>
          <p className="page-sub">
            {isRemoteServer
              ? "Bring in mod archives, ZIPs, project folders, textures, configuration, and localization files. Large uploads transfer in 4 MB chunks with automatic retry and are inspected on your shared MashForge server before import. Uploaded files are never executed automatically."
              : "Bring in mod archives, ZIPs, project folders, textures, configuration, and localization files. Everything is inspected locally before you commit it — uploaded files are never executed automatically."}
          </p>
        </div>
        <div className="page-actions">
          <button className="btn btn-secondary" onClick={() => navigate("/games")}>
            <FolderOpen size={15} /> Game Library
          </button>
          <button className="btn btn-primary" onClick={() => fileInputRef.current?.click()} disabled={busy}>
            {busy ? <span className="btn-spinner" /> : <UploadCloud size={15} />} Choose files
          </button>
        </div>
      </div>

      <input
        ref={fileInputRef}
        type="file"
        multiple
        hidden
        onChange={(event) => {
          const files = Array.from(event.target.files || []);
          event.target.value = "";
          void inspectFiles(files);
        }}
      />
      <input ref={folderInputRef} type="file" multiple hidden onChange={(event) => void onFolderPicked(event)} />

      <div
        className={classNames("upload-dropzone", dragging && "dragging")}
        onDragOver={(event) => { event.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => void onDrop(event)}
      >
        <div className="upload-dropzone-icon"><UploadCloud size={34} /></div>
        <div className="upload-dropzone-title">Drop mod archives, ZIPs, files, or a project folder here</div>
        <div className="upload-dropzone-sub">You can also choose files or a folder. MashForge inspects the archive, detects the adapter, checks for duplicates, and shows a preview before importing.</div>
        <div className="upload-dropzone-actions">
          <button className="btn btn-primary" onClick={() => fileInputRef.current?.click()} disabled={busy}>
            <UploadCloud size={15} /> Choose files
          </button>
          <button className="btn btn-secondary" onClick={() => folderInputRef.current?.click()} disabled={busy}>
            <FolderUp size={15} /> Choose folder
          </button>
        </div>
        <div className="upload-dropzone-note"><Info size={13} /> {isRemoteServer ? "Sent to your shared MashForge server in safe chunks." : "Local only."} Do not upload a complete commercial game installation; import mods and project files instead.</div>
      </div>

      {uploadProgress && (
        <div className="panel upload-progress-panel">
          <div className="row-between">
            <strong><LoaderCircle size={15} className="spin" /> Inspecting {uploadProgress.name}</strong>
            <div className="row" style={{ gap: 10 }}>
              <span className="muted small">{uploadProgress.percent}%</span>
              <button type="button" className="btn btn-secondary btn-sm" onClick={cancelUpload}>
                Cancel
              </button>
            </div>
          </div>
          <div className="detail-progress-bar" style={{ marginTop: 8 }}>
            <span style={{ width: `${Math.max(3, uploadProgress.percent)}%` }} />
          </div>
        </div>
      )}

      {pending.length > 0 && (
        <div className="upload-layout">
          <aside className="upload-queue panel">
            <div className="panel-head"><h2 className="panel-title"><FileArchive size={17} /> Inspected uploads</h2><span className="pill pill-blue">{pending.length}</span></div>
            <div className="upload-queue-list">
              {pending.map((item) => {
                const inspection = item.inspection;
                if (!inspection) return null;
                return (
                  <button
                    key={inspection.id}
                    className={classNames("upload-queue-item", selected?.inspection.id === inspection.id && "active")}
                    onClick={() => setSelectedId(inspection.id)}
                  >
                    <span className="upload-queue-icon">{kindIcon(inspection.kind)}</span>
                    <span className="grow">
                      <strong>{inspection.fileName}</strong>
                      <span className="muted small">{kindLabel(inspection.kind)} · {formatBytes(inspection.sizeBytes)}</span>
                    </span>
                    {inspection.canImport ? <CheckCircle2 size={16} className="ok-icon" /> : <XCircle size={16} className="bad-icon" />}
                  </button>
                );
              })}
            </div>
          </aside>

          {selected && (
            <section className="upload-preview panel">
              <div className="panel-head">
                <h2 className="panel-title">{kindIcon(selected.inspection.kind)} {selected.inspection.fileName}</h2>
                <div className="upload-preview-badges">
                  <span className={classNames("pill", selected.inspection.supported ? "pill-green" : "pill-red")}>{selected.inspection.supported ? "Supported" : "Unsupported"}</span>
                  {selected.inspection.executable && <span className="pill pill-gold"><ShieldAlert size={12} /> Contains executable/script</span>}
                  {selected.inspection.duplicates.length > 0 && <span className="pill pill-gold"><AlertTriangle size={12} /> Possible duplicate</span>}
                </div>
              </div>

              <div className="upload-preview-meta">
                <span><strong>Type:</strong> {kindLabel(selected.inspection.kind)}</span>
                <span><strong>Size:</strong> {formatBytes(selected.inspection.sizeBytes)}</span>
                <span><strong>SHA-256:</strong> <code>{selected.inspection.sha256.slice(0, 16)}…</code></span>
                {selected.inspection.archive && <span><strong>Entries:</strong> {selected.inspection.archive.entryCount}</span>}
                {selected.inspection.archive?.root && <span><strong>Root folder:</strong> {selected.inspection.archive.root}</span>}
              </div>

              {selected.inspection.errors.length > 0 && (
                <div className="upload-alert error">
                  <XCircle size={16} />
                  <div>{selected.inspection.errors.map((error) => <div key={error}>{error}</div>)}</div>
                </div>
              )}
              {selected.inspection.safeFallback && (
                <div className="upload-alert warn">
                  <ShieldAlert size={16} />
                  <div><strong>Safe fallback:</strong> {selected.inspection.safeFallback}</div>
                </div>
              )}
              {selected.inspection.warnings.length > 0 && (
                <div className="upload-alert warn">
                  <AlertTriangle size={16} />
                  <div>{selected.inspection.warnings.map((warning) => <div key={warning}>{warning}</div>)}</div>
                </div>
              )}
              {selected.inspection.duplicates.length > 0 && (
                <div className="upload-alert warn">
                  <AlertTriangle size={16} />
                  <div>
                    <strong>Duplicate detection:</strong>{" "}
                    {selected.inspection.duplicates.map((duplicate) => (
                      <button key={duplicate.projectId} className="link-button" onClick={() => navigate(`/projects/${duplicate.projectId}`)}>
                        {duplicate.name} ({duplicate.reason === "hash" ? "same file hash" : "same name"})
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {selected.inspection.archive && selected.inspection.archive.entries.length > 0 && (
                <div className="upload-entries">
                  <div className="upload-entries-head">
                    <strong>Archive inspection preview</strong>
                    <span className="muted small">Showing {Math.min(20, selected.inspection.archive.entries.length)} of {selected.inspection.archive.entryCount} entries</span>
                  </div>
                  <div className="upload-entry-list">
                    {selected.inspection.archive.entries.slice(0, 20).map((entry) => (
                      <div className="upload-entry-row" key={entry.path}>
                        <span className="upload-entry-path">{entry.path}</span>
                        <span className="muted small">{formatBytes(entry.sizeBytes)}</span>
                        {entry.executable && <span className="pill pill-gold">executable/script</span>}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {selected.inspection.canImport ? (
                <div className="upload-commit">
                  <div className="upload-commit-head"><strong>Import preview</strong><span className="muted small">Nothing is committed until you press Import.</span></div>
                  <div className="form-grid two-col">
                    <label className="field">
                      <span>Game association</span>
                      <select value={gameSlug} onChange={(e) => setGameSlug(e.target.value)}>
                        <option value="">Choose a game…</option>
                        {games.map((game) => (
                          <option key={game.slug} value={game.slug}>{game.name}{game.installed ? "" : " (not installed)"}</option>
                        ))}
                      </select>
                    </label>
                    <label className="field">
                      <span>Adapter</span>
                      <select value={adapterId} onChange={(e) => setAdapterId(e.target.value)}>
                        <option value="">Auto ({selected.inspection.detectedAdapterId || "generic-overlay"})</option>
                        {adapters.map((adapter) => <option key={adapter.id} value={adapter.id}>{adapter.name}</option>)}
                      </select>
                    </label>
                    <label className="field">
                      <span>Project name</span>
                      <input value={name} onChange={(e) => setName(e.target.value)} placeholder={selected.inspection.suggestedName} />
                    </label>
                    <label className="field">
                      <span>Install folder (relative to game)</span>
                      <input value={installRoot} onChange={(e) => setInstallRoot(e.target.value)} placeholder={selected.inspection.suggestedInstallRoot || "mods"} />
                    </label>
                    <label className="field">
                      <span>Import mode</span>
                      <select value={mode} onChange={(e) => setMode(e.target.value as "new-project" | "add-to-project")}>
                        <option value="new-project">Create a new mod project</option>
                        <option value="add-to-project">Add files to an existing project</option>
                      </select>
                    </label>
                    {mode === "add-to-project" && (
                      <label className="field">
                        <span>Existing project</span>
                        <select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
                          <option value="">Choose a project…</option>
                          {projects.map((project) => <option key={project.id} value={project.id}>{project.name} ({project.gameSlug})</option>)}
                        </select>
                      </label>
                    )}
                  </div>
                  {mode === "add-to-project" && selectedProject && (
                    <div className="upload-target-note"><Info size={14} /> Files will be added to <strong>{selectedProject.name}</strong> after a snapshot, so you can roll back from History.</div>
                  )}
                  {activeGame && (
                    <div className="upload-target-note"><Info size={14} /> Target game: <strong>{activeGame.name}</strong> · {activeGame.installPath || "no install path configured"}</div>
                  )}
                  <div className="upload-commit-actions">
                    <button className="btn btn-secondary" onClick={() => void discard(selected.inspection.id)}>
                      <Trash2 size={15} /> Discard
                    </button>
                    <button className="btn btn-primary" onClick={() => void commit()} disabled={committing || !gameSlug || (mode === "add-to-project" && !projectId)}>
                      {committing ? <span className="btn-spinner" /> : <CheckCircle2 size={15} />}
                      {mode === "add-to-project" ? "Add files to project" : "Import as mod project"}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="upload-commit-actions">
                  <button className="btn btn-secondary" onClick={() => void discard(selected.inspection.id)}>
                    <Trash2 size={15} /> Discard
                  </button>
                </div>
              )}
            </section>
          )}
        </div>
      )}

      {pending.length === 0 && (
        <div className="upload-help-grid">
          <div className="panel upload-help-card">
            <FileArchive size={20} />
            <h3>Mod archives & ZIPs</h3>
            <p>MashForge inspects the archive locally, detects MashForge projects, Minecraft resource packs, SMAPI mods, and generic overlays, and shows the file tree before import.</p>
          </div>
          <div className="panel upload-help-card">
            <FileImage size={20} />
            <h3>Textures, configs & localization</h3>
            <p>Single files are classified and placed in the right project folder. For Minecraft, textures go under assets/minecraft/textures/imported and language files under assets/minecraft/lang.</p>
          </div>
          <div className="panel upload-help-card">
            <ShieldAlert size={20} />
            <h3>Safe by default</h3>
            <p>Uploaded executables and scripts are stored as project files and never run automatically. Unsupported formats get a clear explanation and a safe fallback instead of a broken import.</p>
          </div>
        </div>
      )}
    </div>
  );
}
