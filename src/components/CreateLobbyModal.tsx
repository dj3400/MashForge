import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Globe2, Lock, Mic, Plus, RadioTower, Users } from "lucide-react";
import type { Lobby, Mashup } from "../../shared/types";
import { apiClient } from "../lib/api";
import { Modal } from "./Modal";
import { REGIONS } from "../lib/constants";
import { classNames } from "../lib/format";
import { GamePair } from "./Brand";
import { useApp } from "../state/AppContext";

export function CreateLobbyModal({
  open,
  onClose,
  mashups,
  defaultMashupSlug,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  mashups?: Mashup[];
  defaultMashupSlug?: string;
  onCreated: (lobby: Lobby) => void;
}) {
  const navigate = useNavigate();
  const { settings } = useApp();
  const [options, setOptions] = useState<Mashup[]>(mashups || []);
  const [loaded, setLoaded] = useState(false);
  const [slug, setSlug] = useState(defaultMashupSlug || "");
  const [name, setName] = useState("");
  const [visibility, setVisibility] = useState<"private" | "public">("private");
  const [maxPlayers, setMaxPlayers] = useState(settings.defaultMaxPlayers || 16);
  const [region, setRegion] = useState(settings.region || "auto");
  const [voice, setVoice] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setSlug(defaultMashupSlug || "");
    setName("");
    setVisibility("private");
    setVoice(true);
    setMaxPlayers(settings.defaultMaxPlayers || 16);
    setRegion(settings.region || "auto");
    setLoaded(false);
    if (mashups?.length) {
      setOptions(mashups);
      setLoaded(true);
    } else {
      apiClient
        .catalog({ multiplayer: true, sort: "popular", limit: 60 })
        .then((res) => setOptions((res.items || []).filter((m) => m.multiplayer)))
        .catch(() => undefined)
        .finally(() => setLoaded(true));
    }
  }, [defaultMashupSlug, mashups, open]);

  const selected = useMemo(() => options.find((m) => m.slug === slug) || null, [options, slug]);
  const cap = selected?.multiplayer?.maxPlayers || 256;

  useEffect(() => {
    if (!selected) return;
    setMaxPlayers((v) => Math.min(Math.max(2, v), cap));
  }, [cap, selected]);

  useEffect(() => {
    if (open && !slug && options.length) {
      setSlug(options[0].slug);
    }
  }, [open, options, slug]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!slug) {
      setError("Pick a multiplayer mashup first.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await apiClient.createLobby({
        mashupSlug: slug,
        name: name.trim() || undefined,
        visibility,
        maxPlayers: Math.min(cap, Math.max(2, Number(maxPlayers) || 2)),
        region,
        voiceEnabled: voice,
      });
      onCreated(res.lobby);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the lobby.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={
        <>
          <RadioTower size={21} style={{ color: "var(--brand)" }} /> Create a MashForge Net lobby
        </>
      }
      subtitle="Host a multiplayer mashup. Share the invite link or open it to the public lobby browser."
      size="wide"
      footer={
        <>
          <button className="btn btn-secondary" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={submit} disabled={busy || !slug}>
            {busy ? <span className="btn-spinner" /> : <RadioTower size={16} />}
            {busy ? "Opening lobby…" : "Create lobby"}
          </button>
        </>
      }
    >
      <form onSubmit={submit} className="create-lobby-form">
        <div className="field">
          <label className="label" htmlFor="lobby-mashup">
            Multiplayer mashup
          </label>
          <select id="lobby-mashup" className="select" value={slug} onChange={(e) => setSlug(e.target.value)}>
            {options.length === 0 && <option value="">{loaded ? "No multiplayer mashups yet" : "Loading multiplayer mashups…"}</option>}
            {options.map((m) => (
              <option key={m.slug} value={m.slug}>
                {m.title} · up to {m.multiplayer?.maxPlayers || 2} players
              </option>
            ))}
          </select>
          {loaded && options.length === 0 && (
            <div className="hint" style={{ marginTop: 8 }}>
              No multiplayer mashups yet. Create a mashup with multiplayer enabled first.{" "}
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                style={{ marginLeft: 8 }}
                onClick={() => {
                  onClose();
                  navigate("/create");
                }}
              >
                <Plus size={14} /> Create a mashup
              </button>
            </div>
          )}
        </div>
        {selected && (
          <div className="create-lobby-preview">
            <img src={selected.cover} alt="" />
            <div className="grow">
              <div className="create-lobby-preview-title">{selected.title}</div>
              <div className="row" style={{ gap: 8, marginTop: 4 }}>
                <GamePair games={selected.games} size={22} />
                <span className="muted small">{selected.games.map((g) => g.shortName || g.name).join(" + ")}</span>
              </div>
            </div>
            <span className="pill pill-blue">
              <Users size={12} /> max {selected.multiplayer?.maxPlayers}
            </span>
          </div>
        )}
        <div className="field">
          <label className="label" htmlFor="lobby-name">
            Lobby name
          </label>
          <input
            id="lobby-name"
            className="input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={selected ? `${selected.title} with friends` : "Friday night mashup"}
            maxLength={48}
          />
        </div>
        <div className="field">
          <span className="label">Who can join?</span>
          <div className="visibility-options">
            <button
              type="button"
              className={classNames("visibility-option", visibility === "private" && "active")}
              onClick={() => setVisibility("private")}
            >
              <span className="visibility-icon">
                <Lock size={17} />
              </span>
              <span>
                <strong>Private invite link</strong>
                <small>Only people with the link can join. Great for friends.</small>
              </span>
            </button>
            <button
              type="button"
              className={classNames("visibility-option", visibility === "public" && "active")}
              onClick={() => setVisibility("public")}
            >
              <span className="visibility-icon">
                <Globe2 size={17} />
              </span>
              <span>
                <strong>Public lobby</strong>
                <small>Listed in MashForge Net so anyone can join until it fills up.</small>
              </span>
            </button>
          </div>
        </div>
        <div className="form-grid-2">
          <div className="field">
            <label className="label" htmlFor="lobby-max">
              Max players <span className="muted">({maxPlayers})</span>
            </label>
            <input
              id="lobby-max"
              type="range"
              min={2}
              max={Math.max(2, cap)}
              value={Math.min(maxPlayers, cap)}
              onChange={(e) => setMaxPlayers(Number(e.target.value))}
              className="range"
            />
            <div className="row-between small muted">
              <span>2</span>
              <span>{cap} max for this mashup</span>
            </div>
          </div>
          <div className="field">
            <label className="label" htmlFor="lobby-region">
              Region
            </label>
            <select id="lobby-region" className="select" value={region} onChange={(e) => setRegion(e.target.value)}>
              {REGIONS.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.label}
                </option>
              ))}
            </select>
          </div>
        </div>
        <label className="toggle-row">
          <input type="checkbox" checked={voice} onChange={(e) => setVoice(e.target.checked)} />
          <span className="toggle-ui" />
          <span className="toggle-text">
            <strong>
              <Mic size={14} /> Voice chat
            </strong>
            <small>Open-mic voice through MashForge Net. You can mute any time in the lobby.</small>
          </span>
        </label>
        {error && <div className="form-error">{error}</div>}
      </form>
    </Modal>
  );
}
