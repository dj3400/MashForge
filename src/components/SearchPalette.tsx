import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  Compass,
  Gamepad2,
  LibraryBig,
  RadioTower,
  Search,
  Settings as SettingsIcon,
  Sparkles,
  Users,
  X,
  CornerDownLeft,
} from "lucide-react";
import type { Game, LobbySummary, Mashup } from "../../shared/types";
import { apiClient } from "../lib/api";
import { classNames } from "../lib/format";

type Result =
  | { kind: "mashup"; id: string; title: string; sub: string; image?: string; to: string }
  | { kind: "game"; id: string; title: string; sub: string; image?: string; to: string }
  | { kind: "lobby"; id: string; title: string; sub: string; image?: string; to: string }
  | { kind: "action"; id: string; title: string; sub: string; to: string; icon: "compass" | "library" | "create" | "net" | "friends" | "settings" };

const ACTIONS: Result[] = [
  { kind: "action", id: "a-discover", title: "Discover mashups", sub: "Browse the catalog", to: "/discover", icon: "compass" },
  { kind: "action", id: "a-library", title: "Open Library", sub: "Installed mashups & downloads", to: "/library", icon: "library" },
  { kind: "action", id: "a-create", title: "Create with AI", sub: "Mod or mash any game you own", to: "/create", icon: "create" },
  { kind: "action", id: "a-net", title: "MashForge Net", sub: "Public lobbies & invite links", to: "/net", icon: "net" },
  { kind: "action", id: "a-friends", title: "Friends", sub: "Friends, requests & messages", to: "/friends", icon: "friends" },
  { kind: "action", id: "a-settings", title: "Settings", sub: "Profile, games, voice & downloads", to: "/settings", icon: "settings" },
];

export function SearchPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [mashups, setMashups] = useState<Mashup[]>([]);
  const [games, setGames] = useState<Game[]>([]);
  const [lobbies, setLobbies] = useState<LobbySummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const reqRef = useRef(0);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActive(0);
    window.setTimeout(() => inputRef.current?.focus(), 30);
    Promise.allSettled([apiClient.games(), apiClient.lobbies({ visibility: "public" })]).then(([g, l]) => {
      if (g.status === "fulfilled") setGames(g.value.games || []);
      if (l.status === "fulfilled") setLobbies(l.value.lobbies || []);
    });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const q = query.trim();
    const req = ++reqRef.current;
    if (!q) {
      setMashups([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    const t = window.setTimeout(async () => {
      try {
        const res = await apiClient.catalog({ search: q, limit: 8 });
        if (req === reqRef.current) setMashups(res.items || []);
      } catch {
        if (req === reqRef.current) setMashups([]);
      } finally {
        if (req === reqRef.current) setLoading(false);
      }
    }, 160);
    return () => window.clearTimeout(t);
  }, [open, query]);

  const results = useMemo<Result[]>(() => {
    const q = query.trim().toLowerCase();
    const out: Result[] = [];
    if (q) {
      for (const m of mashups) {
        out.push({
          kind: "mashup",
          id: `m-${m.id}`,
          title: m.title,
          sub: `${m.games.map((g) => g.shortName || g.name).join(" + ")} · by ${m.creator?.name || "creator"}`,
          image: m.cover,
          to: `/m/${m.slug}`,
        });
      }
      for (const g of games.filter((g) => `${g.name} ${g.shortName}`.toLowerCase().includes(q)).slice(0, 4)) {
        out.push({
          kind: "game",
          id: `g-${g.slug}`,
          title: g.name,
          sub: g.installed ? "In your library · browse mashups" : "Browse mashups for this game",
          image: g.cover,
          to: `/discover?game=${encodeURIComponent(g.slug)}`,
        });
      }
      for (const l of lobbies.filter((l) => `${l.name} ${l.mashupTitle} ${l.code}`.toLowerCase().includes(q)).slice(0, 4)) {
        out.push({
          kind: "lobby",
          id: `l-${l.id}`,
          title: l.name,
          sub: `${l.mashupTitle || "Lobby"} · ${l.playerCount}/${l.maxPlayers} players · ${l.code}`,
          image: l.mashupCover,
          to: `/net/lobby/${l.id}`,
        });
      }
      for (const a of ACTIONS.filter((a) => `${a.title} ${a.sub}`.toLowerCase().includes(q))) out.push(a);
    } else {
      out.push(...ACTIONS);
    }
    return out;
  }, [games, lobbies, mashups, query]);

  useEffect(() => {
    setActive((i) => Math.min(i, Math.max(0, results.length - 1)));
  }, [results.length]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        setActive((i) => Math.min(results.length - 1, i + 1));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setActive((i) => Math.max(0, i - 1));
      } else if (e.key === "Enter") {
        e.preventDefault();
        const r = results[active];
        if (r) {
          onClose();
          navigate(r.to);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, navigate, onClose, open, results]);

  if (!open) return null;

  const actionIcon = (icon: string) => {
    const map = {
      compass: Compass,
      library: LibraryBig,
      create: Sparkles,
      net: RadioTower,
      friends: Users,
      settings: SettingsIcon,
    } as const;
    const Icon = map[icon as keyof typeof map] || Compass;
    return <Icon size={17} />;
  };

  return (
    <div className="palette-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="palette" role="dialog" aria-modal="true" aria-label="Search MashForge">
        <div className="palette-input-row">
          <Search size={18} />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search mashups, games, lobbies…"
            aria-label="Search"
          />
          {loading && <span className="spinner" />}
          <button className="palette-esc" onClick={onClose}>
            <X size={14} /> Esc
          </button>
        </div>
        <div className="palette-results">
          {results.length === 0 && (
            <div className="palette-empty">
              <Search size={22} />
              <span>No results for “{query}”</span>
              <span className="muted small">Try a game name like Minecraft, Skyrim, or Elden Ring.</span>
            </div>
          )}
          {results.map((r, i) => (
            <button
              key={r.id}
              className={classNames("palette-item", i === active && "active")}
              onMouseEnter={() => setActive(i)}
              onClick={() => {
                onClose();
                navigate(r.to);
              }}
            >
              <span className="palette-item-icon">
                {r.kind === "action" ? (
                  actionIcon(r.icon)
                ) : r.image ? (
                  <img src={r.image} alt="" />
                ) : r.kind === "game" ? (
                  <Gamepad2 size={17} />
                ) : (
                  <RadioTower size={17} />
                )}
              </span>
              <span className="palette-item-text">
                <span className="palette-item-title">{r.title}</span>
                <span className="palette-item-sub">{r.sub}</span>
              </span>
              <span className="palette-item-kind">
                {r.kind === "action" ? "Go" : r.kind}
                {i === active && <CornerDownLeft size={12} />}
              </span>
            </button>
          ))}
        </div>
        <div className="palette-foot">
          <span>
            <kbd>↑</kbd>
            <kbd>↓</kbd> navigate
          </span>
          <span>
            <kbd>↵</kbd> open
          </span>
          <span>
            <kbd>esc</kbd> close
          </span>
        </div>
      </div>
    </div>
  );
}
