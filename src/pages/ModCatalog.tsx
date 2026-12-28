import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  Download,
  ExternalLink,
  Heart,
  Package,
  RefreshCw,
  Search,
  ShieldCheck,
  Star,
  Trash2,
  UploadCloud,
} from "lucide-react";
import type { ModCatalogResponse, ModListing, ModProject } from "../../shared/types";
import { apiClient } from "../lib/api";
import { useApp } from "../state/AppContext";
import { EmptyState } from "../components/EmptyState";
import { Modal } from "../components/Modal";
import { classNames, formatBytes, timeAgo } from "../lib/format";

function visibilityClass(visibility: string): string {
  if (visibility === "public") return "pill-green";
  if (visibility === "unlisted") return "pill-gold";
  return "pill-muted";
}

export function ModCatalog() {
  const navigate = useNavigate();
  const { profile, toast } = useApp();
  const [searchParams, setSearchParams] = useSearchParams();
  const [data, setData] = useState<ModCatalogResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [search, setSearch] = useState(searchParams.get("search") || "");
  const [game, setGame] = useState(searchParams.get("game") || "");
  const [loader, setLoader] = useState(searchParams.get("loader") || "");
  const [sort, setSort] = useState<"trending" | "recently-updated" | "recently-published" | "name" | "downloads">("trending");
  const [selected, setSelected] = useState<ModListing | null>(null);
  const [publishOpen, setPublishOpen] = useState(false);
  const [projects, setProjects] = useState<ModProject[]>([]);
  const [publishForm, setPublishForm] = useState({
    projectId: "",
    name: "",
    description: "",
    changelog: "",
    modVersion: "1.0.0",
    visibility: "public" as "public" | "unlisted" | "private",
    tags: "",
    categories: "",
    sourceUrl: "",
    license: "",
    releaseNotes: "",
  });
  const [verification, setVerification] = useState<{ slug: string; ok: boolean; expectedSha256: string; actualSha256: string; fileCount: number; warnings: string[]; checkedAt: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiClient.modCatalog({ search: search.trim() || undefined, game: game || undefined, loader: loader || undefined, sort });
      setData(res);
    } catch (err) {
      toast({ kind: "error", title: "Could not load Mod Catalog", text: err instanceof Error ? err.message : undefined });
    } finally {
      setLoading(false);
    }
  }, [game, loader, search, sort, toast]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 180);
    return () => window.clearTimeout(timer);
  }, [load]);

  useEffect(() => {
    const next = new URLSearchParams(searchParams);
    if (search.trim()) next.set("search", search.trim());
    else next.delete("search");
    if (game) next.set("game", game);
    else next.delete("game");
    if (loader) next.set("loader", loader);
    else next.delete("loader");
    setSearchParams(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [game, loader, search]);

  const loadProjects = useCallback(async () => {
    try {
      const res = await apiClient.projects();
      setProjects(res.projects);
      setPublishForm((prev) => ({ ...prev, projectId: prev.projectId || res.projects[0]?.id || "" }));
    } catch {
      setProjects([]);
    }
  }, []);

  const openPublish = () => {
    setPublishOpen(true);
    void loadProjects();
  };

  const publish = async () => {
    if (!publishForm.projectId) {
      toast({ kind: "warn", title: "Choose a project to publish" });
      return;
    }
    setBusy("publish");
    try {
      const res = await apiClient.publishModCatalog({
        projectId: publishForm.projectId,
        name: publishForm.name.trim() || undefined,
        description: publishForm.description.trim() || undefined,
        changelog: publishForm.changelog.trim() || undefined,
        modVersion: publishForm.modVersion.trim() || undefined,
        visibility: publishForm.visibility,
        tags: publishForm.tags.split(",").map((item) => item.trim()).filter(Boolean),
        categories: publishForm.categories.split(",").map((item) => item.trim()).filter(Boolean),
        sourceUrl: publishForm.sourceUrl.trim() || undefined,
        license: publishForm.license.trim() || undefined,
        releaseNotes: publishForm.releaseNotes.trim() || undefined,
      });
      setPublishOpen(false);
      setSelected(res.listing);
      await load();
      toast({ kind: "success", title: "Published to Mod Catalog", text: `${res.listing.name} · v${res.listing.modVersion}` });
    } catch (err) {
      toast({ kind: "error", title: "Could not publish", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const download = async (listing: ModListing) => {
    setBusy(`download-${listing.id}`);
    try {
      const file = await apiClient.downloadModCatalog(listing.slug);
      const url = URL.createObjectURL(file.blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = file.fileName;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      toast({
        kind: "success",
        title: "Download started",
        text: `${file.fileName}${file.version ? ` · v${file.version}` : ""}${file.files ? ` · ${file.files} files` : ""}${file.executables && file.executables !== "0" ? ` · ${file.executables} executable/script` : ""} · SHA-256 verified`,
      });
      await load();
    } catch (err) {
      toast({ kind: "error", title: "Download failed", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const install = async (listing: ModListing) => {
    setBusy(`install-${listing.id}`);
    try {
      const res = await apiClient.installModCatalog(listing.slug);
      toast({ kind: "success", title: "Imported from catalog", text: `${res.project.name} is ready in your projects` });
      navigate(`/projects/${res.project.id}`);
    } catch (err) {
      toast({ kind: "error", title: "Could not install listing", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const favorite = async (listing: ModListing) => {
    setBusy(`favorite-${listing.id}`);
    try {
      const res = await apiClient.favoriteModCatalog(listing.slug);
      setData((prev) => (prev ? { ...prev, listings: prev.listings.map((item) => (item.id === listing.id ? res.listing : item)) } : prev));
      setSelected((prev) => (prev && prev.id === listing.id ? res.listing : prev));
    } catch (err) {
      toast({ kind: "error", title: "Could not update favorite", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const unpublish = async (listing: ModListing) => {
    setBusy(`unpublish-${listing.id}`);
    try {
      const res = await apiClient.unpublishModCatalog(listing.slug);
      setSelected((prev) => (prev && prev.id === listing.id ? res.listing : prev));
      await load();
      toast({ kind: "success", title: "Listing unpublished", text: listing.name });
    } catch (err) {
      toast({ kind: "error", title: "Could not unpublish", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const remove = async (listing: ModListing) => {
    if (!window.confirm(`Delete the catalog listing "${listing.name}" and its stored archive?`)) return;
    setBusy(`delete-${listing.id}`);
    try {
      await apiClient.deleteModCatalogListing(listing.slug);
      setSelected(null);
      await load();
      toast({ kind: "success", title: "Listing deleted", text: listing.name });
    } catch (err) {
      toast({ kind: "error", title: "Could not delete listing", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const verifyListing = async (listing: ModListing) => {
    setBusy(`verify-${listing.id}`);
    try {
      const res = await apiClient.verifyModCatalog(listing.slug);
      setVerification({ slug: listing.slug, ...res.verification });
      toast({
        kind: res.verification.ok ? "success" : "error",
        title: res.verification.ok ? "Archive hash verified" : "Archive verification failed",
        text: res.verification.ok ? `${res.verification.fileCount} files · SHA-256 matches` : res.verification.warnings[0] || "Hash mismatch",
      });
    } catch (err) {
      toast({ kind: "error", title: "Could not verify archive", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const listings = data?.listings ?? [];
  const filters = data?.filters;
  const selectedProject = useMemo(() => projects.find((project) => project.id === publishForm.projectId) || null, [projects, publishForm.projectId]);

  return (
    <div className="page mod-catalog-page fade-in">
      <div className="page-head">
        <div className="page-head-left">
          <h1 className="page-title">Mod Catalog</h1>
          <p className="page-sub">Browse, download, and install mods published on this MashForge server. Archives are SHA-256 verified; executables are never run automatically.</p>
        </div>
        <div className="page-actions">
          <button className="btn btn-secondary" onClick={() => void load()} disabled={loading}>
            <RefreshCw size={15} className={loading ? "spin" : undefined} /> Refresh
          </button>
          <button className="btn btn-primary" onClick={openPublish}>
            <UploadCloud size={15} /> Publish a project
          </button>
        </div>
      </div>

      <div className="panel v12-filter-bar">
        <div className="library-search">
          <Search size={15} />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search mods, authors, games, tags…" />
        </div>
        <label className="field v12-inline-field">
          <span>Game</span>
          <select value={game} onChange={(e) => setGame(e.target.value)}>
            <option value="">All games</option>
            {(filters?.games || []).map((item) => <option key={item.slug} value={item.slug}>{item.name} ({item.count})</option>)}
          </select>
        </label>
        <label className="field v12-inline-field">
          <span>Loader</span>
          <select value={loader} onChange={(e) => setLoader(e.target.value)}>
            <option value="">All loaders</option>
            {(filters?.loaders || []).map((item) => <option key={item.id} value={item.id}>{item.id} ({item.count})</option>)}
          </select>
        </label>
        <label className="field v12-inline-field">
          <span>Sort</span>
          <select value={sort} onChange={(e) => setSort(e.target.value as typeof sort)}>
            <option value="trending">Trending</option>
            <option value="downloads">Most downloaded</option>
            <option value="recently-updated">Recently updated</option>
            <option value="recently-published">Recently published</option>
            <option value="name">Name</option>
          </select>
        </label>
      </div>

      {loading && !data ? (
        <div className="v12-skeleton-grid">{Array.from({ length: 6 }).map((_, index) => <div className="skeleton-card" key={index} />)}</div>
      ) : listings.length === 0 ? (
        <EmptyState
          icon={<Package size={36} />}
          title="No catalog listings match"
          text="Publish one of your mod projects to share it on this server, or clear the search and filters."
          actions={<button className="btn btn-primary" onClick={openPublish}><UploadCloud size={15} /> Publish a project</button>}
        />
      ) : (
        <div className="v12-catalog-grid">
          {listings.map((listing) => {
            const isOwner = listing.authorId === profile?.id;
            return (
              <article className="panel v12-catalog-card" key={listing.id}>
                <div className="v12-catalog-head">
                  <div className="v12-catalog-title">
                    <h2>{listing.name}</h2>
                    <div className="v12-chip-row">
                      <span className="pill pill-blue">{listing.gameName}</span>
                      <span className="pill pill-muted">v{listing.modVersion}</span>
                      <span className={classNames("pill", visibilityClass(listing.visibility))}>{listing.visibility}</span>
                      {listing.verified && <span className="pill pill-green"><ShieldCheck size={12} /> verified</span>}
                      {listing.license && <span className="pill pill-muted">{listing.license}</span>}
                      {listing.status === "unpublished" && <span className="pill pill-red">unpublished</span>}
                    </div>
                  </div>
                  <button className="btn btn-ghost btn-sm btn-icon" onClick={() => void favorite(listing)} disabled={busy !== null} title={listing.isFavorite ? "Remove favorite" : "Favorite"} aria-label={listing.isFavorite ? "Remove favorite" : "Favorite"}>
                    {listing.isFavorite ? <Star size={16} fill="currentColor" /> : <Heart size={16} />}
                  </button>
                </div>
                <p className="v12-catalog-desc">{listing.description || "No description provided."}</p>
                <div className="v12-catalog-meta">
                  <span>by {listing.authorName}</span>
                  <span>{listing.downloads} downloads</span>
                  <span>{listing.favorites} favorites</span>
                  <span>{listing.manifest.fileCount} files · {formatBytes(listing.manifest.totalBytes)}</span>
                </div>
                <div className="v12-chip-row">
                  {listing.tags.slice(0, 4).map((tag) => <span className="format-chip" key={tag}>{tag}</span>)}
                  {listing.manifest.executableCount > 0 && <span className="pill pill-gold">{listing.manifest.executableCount} executable/script</span>}
                </div>
                <div className="v12-catalog-actions">
                  <button className="btn btn-primary btn-sm" onClick={() => void install(listing)} disabled={busy !== null}>
                    <Download size={14} /> Install
                  </button>
                  <button className="btn btn-secondary btn-sm" onClick={() => void download(listing)} disabled={busy !== null}>
                    <Download size={14} /> Download zip
                  </button>
                  <button className="btn btn-secondary btn-sm" onClick={() => setSelected(listing)}>
                    Details
                  </button>
                  {isOwner && listing.status === "published" && (
                    <button className="btn btn-ghost btn-sm" onClick={() => void unpublish(listing)} disabled={busy !== null}>Unpublish</button>
                  )}
                  {isOwner && (
                    <button className="btn btn-ghost btn-sm" onClick={() => void remove(listing)} disabled={busy !== null}><Trash2 size={13} /> Delete</button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      <Modal
        open={Boolean(selected)}
        onClose={() => setSelected(null)}
        title={<><Package size={20} /> {selected?.name}</>}
        subtitle={selected ? `${selected.gameName} · v${selected.modVersion} · by ${selected.authorName}` : undefined}
        footer={
          selected ? (
            <>
              <button className="btn btn-secondary" onClick={() => setSelected(null)}>Close</button>
              <button className="btn btn-secondary" onClick={() => void favorite(selected)} disabled={busy !== null}>
                {selected.isFavorite ? <Star size={15} fill="currentColor" /> : <Heart size={15} />} {selected.isFavorite ? "Favorited" : "Favorite"}
              </button>
              <button className="btn btn-secondary" onClick={() => void download(selected)} disabled={busy !== null}><Download size={15} /> Download</button>
              <button className="btn btn-primary" onClick={() => void install(selected)} disabled={busy !== null}><Download size={15} /> Install</button>
            </>
          ) : undefined
        }
      >
        {selected && (
          <div className="v12-detail-stack">
            <p>{selected.description || "No description provided."}</p>
            <div className="v12-chip-row">
              <span className="pill pill-blue">{selected.adapterId}</span>
              {selected.loader && <span className="pill pill-muted">{selected.loader}</span>}
              {selected.gameVersion && <span className="pill pill-muted">game {selected.gameVersion}</span>}
              {selected.license && <span className="pill pill-muted">{selected.license}</span>}
              {selected.verified ? <span className="pill pill-green"><ShieldCheck size={12} /> archive verified</span> : <span className="pill pill-gold">not yet verified</span>}
              <button className="btn btn-secondary btn-sm" onClick={() => void verifyListing(selected)} disabled={busy !== null}>
                {busy === `verify-${selected.id}` ? <span className="btn-spinner" /> : <ShieldCheck size={13} />} Verify archive hash
              </button>
            </div>
            {verification?.slug === selected.slug && (
              <div className={classNames("v13-note", !verification.ok && "v13-note-danger")}>
                <ShieldCheck size={15} />
                <div>
                  <strong>{verification.ok ? "Archive matches the published SHA-256" : "Archive verification failed"}</strong>
                  <div className="small">Expected {verification.expectedSha256.slice(0, 16)}… · actual {verification.actualSha256.slice(0, 16)}… · {verification.fileCount} files · {timeAgo(verification.checkedAt)}</div>
                  {verification.warnings.map((warning) => <div className="small" key={warning}>{warning}</div>)}
                </div>
              </div>
            )}
            {selected.sourceUrl && (
              <div>
                <div className="muted small" style={{ marginBottom: 4 }}>Source</div>
                <a className="link-button" href={selected.sourceUrl} target="_blank" rel="noreferrer">{selected.sourceUrl}</a>
              </div>
            )}
            {selected.releaseNotes && (
              <div>
                <div className="muted small" style={{ marginBottom: 4 }}>Release notes</div>
                <div className="v12-note"><ShieldCheck size={15} /><div>{selected.releaseNotes}</div></div>
              </div>
            )}
            <div className="v12-detail-grid">
              <div><span className="muted small">Downloads</span><strong>{selected.downloads}</strong></div>
              <div><span className="muted small">Favorites</span><strong>{selected.favorites}</strong></div>
              <div><span className="muted small">Archive size</span><strong>{formatBytes(selected.archiveSize)}</strong></div>
              <div><span className="muted small">Files</span><strong>{selected.manifest.fileCount}</strong></div>
              <div><span className="muted small">Executables/scripts</span><strong>{selected.manifest.executableCount}</strong></div>
              <div><span className="muted small">Updated</span><strong>{timeAgo(selected.updatedAt)}</strong></div>
            </div>
            <div>
              <div className="muted small" style={{ marginBottom: 4 }}>SHA-256</div>
              <code className="v12-code-block">{selected.sha256}</code>
            </div>
            <div>
              <div className="muted small" style={{ marginBottom: 4 }}>Install instructions</div>
              <div className="v12-note"><ShieldCheck size={15} /><div>{selected.installInstructions}</div></div>
            </div>
            {selected.compatibility.length > 0 && (
              <div>
                <div className="muted small" style={{ marginBottom: 4 }}>Compatibility notes</div>
                <div className="v12-list">
                  {selected.compatibility.map((line) => <div className="muted small" key={line}>· {line}</div>)}
                </div>
              </div>
            )}
            {selected.dependencies.length > 0 && (
              <div>
                <div className="muted small" style={{ marginBottom: 4 }}>Dependencies</div>
                <div className="v12-chip-row">
                  {selected.dependencies.map((dep) => <span className="pill pill-muted" key={dep.id}>{dep.name || dep.id}{dep.version ? ` ${dep.version}` : ""}</span>)}
                </div>
              </div>
            )}
            <div>
              <div className="muted small" style={{ marginBottom: 4 }}>Version history</div>
              <div className="v12-list">
                {[...selected.versionHistory].reverse().map((version) => (
                  <div className="v12-row-card" key={`${version.version}-${version.publishedAt}`}>
                    <div className="v12-row-main">
                      <div className="v12-row-title">
                        v{version.version} <span className="muted small">{timeAgo(version.publishedAt)}</span>
                        {version.loader && <span className="pill pill-muted">{version.loader}</span>}
                        {version.gameVersion && <span className="pill pill-muted">game {version.gameVersion}</span>}
                        {version.license && <span className="pill pill-muted">{version.license}</span>}
                      </div>
                      <div className="muted small">{version.changelog || "No changelog."}</div>
                      {version.releaseNotes && <div className="muted small">Release notes: {version.releaseNotes}</div>}
                      {version.releaseFile && <code className="v12-code-inline">{version.releaseFile}</code>}
                      {version.manifest && (
                        <div className="muted small">{version.manifest.fileCount} files · {formatBytes(version.manifest.totalBytes)} · {version.manifest.executableCount} executable/script</div>
                      )}
                      {version.sourceUrl && <a className="link-button small" href={version.sourceUrl} target="_blank" rel="noreferrer">{version.sourceUrl}</a>}
                    </div>
                    <span className="muted small">{formatBytes(version.archiveSize)}</span>
                  </div>
                ))}
              </div>
            </div>
            {selected.authorId === profile?.id && (
              <div className="v12-section-actions">
                {selected.status === "published" && <button className="btn btn-secondary btn-sm" onClick={() => void unpublish(selected)} disabled={busy !== null}>Unpublish</button>}
                <button className="btn btn-ghost btn-sm" onClick={() => void remove(selected)} disabled={busy !== null}><Trash2 size={13} /> Delete listing</button>
              </div>
            )}
          </div>
        )}
      </Modal>

      <Modal
        open={publishOpen}
        onClose={() => setPublishOpen(false)}
        title={<><UploadCloud size={20} /> Publish a project</>}
        subtitle="MashForge validates and builds the project, exports a zip, inspects it for safety, and stores it with a SHA-256 hash. Nothing is uploaded to a third-party service."
        footer={
          <>
            <button className="btn btn-secondary" onClick={() => setPublishOpen(false)}>Cancel</button>
            <button className="btn btn-primary" onClick={() => void publish()} disabled={busy === "publish" || !publishForm.projectId}>
              {busy === "publish" ? <span className="btn-spinner" /> : <UploadCloud size={15} />} Publish
            </button>
          </>
        }
      >
        <div className="form-grid">
          <label className="field">
            <span>Project</span>
            <select value={publishForm.projectId} onChange={(e) => setPublishForm({ ...publishForm, projectId: e.target.value })}>
              {projects.length === 0 && <option value="">No projects yet</option>}
              {projects.map((project) => <option key={project.id} value={project.id}>{project.name} · {project.gameSlug}</option>)}
            </select>
          </label>
          {selectedProject && (
            <div className="v12-note">
              <ShieldCheck size={15} />
              <div>{selectedProject.name} uses <strong>{selectedProject.adapterId}</strong> and is version {selectedProject.version}. Publishing again updates the same listing.</div>
            </div>
          )}
          <div className="form-grid two-col">
            <label className="field"><span>Listing name</span><input value={publishForm.name} onChange={(e) => setPublishForm({ ...publishForm, name: e.target.value })} placeholder={selectedProject?.name || "Mod name"} /></label>
            <label className="field"><span>Mod version</span><input value={publishForm.modVersion} onChange={(e) => setPublishForm({ ...publishForm, modVersion: e.target.value })} placeholder="1.0.0" /></label>
          </div>
          <label className="field"><span>Description</span><textarea rows={3} value={publishForm.description} onChange={(e) => setPublishForm({ ...publishForm, description: e.target.value })} placeholder="What does this mod change?" /></label>
          <label className="field"><span>Changelog</span><textarea rows={2} value={publishForm.changelog} onChange={(e) => setPublishForm({ ...publishForm, changelog: e.target.value })} placeholder="What changed in this version?" /></label>
          <label className="field"><span>Release notes</span><textarea rows={2} value={publishForm.releaseNotes} onChange={(e) => setPublishForm({ ...publishForm, releaseNotes: e.target.value })} placeholder="Notes for this release (included in version history)" /></label>
          <div className="form-grid two-col">
            <label className="field"><span>License</span><input value={publishForm.license} onChange={(e) => setPublishForm({ ...publishForm, license: e.target.value })} placeholder="MIT" /></label>
            <label className="field"><span>Source URL</span><input value={publishForm.sourceUrl} onChange={(e) => setPublishForm({ ...publishForm, sourceUrl: e.target.value })} placeholder="https://example.com/my-mod" /></label>
          </div>
          <div className="form-grid two-col">
            <label className="field"><span>Visibility</span><select value={publishForm.visibility} onChange={(e) => setPublishForm({ ...publishForm, visibility: e.target.value as typeof publishForm.visibility })}><option value="public">Public</option><option value="unlisted">Unlisted</option><option value="private">Private</option></select></label>
            <label className="field"><span>Tags (comma separated)</span><input value={publishForm.tags} onChange={(e) => setPublishForm({ ...publishForm, tags: e.target.value })} placeholder="gameplay, textures" /></label>
          </div>
          <label className="field"><span>Categories (comma separated)</span><input value={publishForm.categories} onChange={(e) => setPublishForm({ ...publishForm, categories: e.target.value })} placeholder="game-slug, resourcepacks" /></label>
          {projects.length === 0 && (
            <div className="v12-note"><ExternalLink size={15} /><div>No projects yet. Create or import a mod project first.</div></div>
          )}
        </div>
      </Modal>
    </div>
  );
}
