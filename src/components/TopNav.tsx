import { useEffect, useRef, useState } from "react";
import { NavLink, useNavigate } from "react-router-dom";
import {
  Bot,
  ChevronDown,
  ClipboardCopy,
  Compass,
  Gamepad2,
  GitMerge,
  Layers,
  LibraryBig,
  Package,
  Play,
  RadioTower,
  Settings as SettingsIcon,
  Sparkles,
  UploadCloud,
  Users,
  Wrench,
} from "lucide-react";
import { useApp } from "../state/AppContext";
import { usePlayFlow } from "../state/PlayFlowContext";
import { apiClient } from "../lib/api";
import { classNames } from "../lib/format";

const CORE_NAV = [
  { to: "/discover", label: "Discover", icon: Compass },
  { to: "/games", label: "My Games", icon: Gamepad2 },
  { to: "/library", label: "My Mashups", icon: LibraryBig },
  { to: "/create", label: "Create", icon: Sparkles, accent: true },
  { to: "/net", label: "Play Together", icon: RadioTower },
  { to: "/friends", label: "Friends", icon: Users },
];

const TOOLS_NAV = [
  { to: "/upload", label: "Upload a mod", description: "Import a mod archive", icon: UploadCloud },
  { to: "/mods", label: "Mod Manager", description: "Load order and conflicts", icon: Layers },
  { to: "/mod-catalog", label: "Mod Catalog", description: "Browse community mods", icon: Package },
  { to: "/multi-agent", label: "Multi-Agent", description: "Run several agents", icon: GitMerge },
  { to: "/agent-bridge", label: "Copy to Agent", description: "No installation required", icon: ClipboardCopy },
  { to: "/agents", label: "AI Agents", description: "Connect providers", icon: Bot },
];

export function TopNav() {
  const navigate = useNavigate();
  const { startPlay } = usePlayFlow();
  const { installs, lobbies, requests, dmUnread, toast } = useApp();
  const [toolsOpen, setToolsOpen] = useState(false);
  const [quickBusy, setQuickBusy] = useState(false);
  const toolsRef = useRef<HTMLDivElement>(null);
  const friendBadge = requests.length + Object.values(dmUnread).reduce((a, b) => a + b, 0);

  const quickPlay = async () => {
    if (quickBusy) return;
    setQuickBusy(true);
    try {
      const res = await apiClient.catalog({ sort: "popular", limit: 60 });
      const pool = (res.items || []).filter((m) => m.status !== "draft");
      if (!pool.length) {
        toast({ kind: "info", title: "No mashups yet", text: "Create your first mashup to start playing." });
        navigate("/create");
        return;
      }
      startPlay(pool[Math.floor(Math.random() * pool.length)]);
    } catch (err) {
      toast({ kind: "error", title: "Quick Play unavailable", text: err instanceof Error ? err.message : undefined });
    } finally {
      setQuickBusy(false);
    }
  };

  useEffect(() => {
    if (!toolsOpen) return;
    const onDown = (e: MouseEvent) => {
      if (toolsRef.current && !toolsRef.current.contains(e.target as Node)) setToolsOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setToolsOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [toolsOpen]);

  const badgeFor = (to: string) => {
    if (to === "/library" && installs.length > 0) return { value: installs.length, className: "soft" };
    if (to === "/net" && lobbies.length > 0) return { value: lobbies.length, className: "blue" };
    if (to === "/friends" && friendBadge > 0) return { value: friendBadge, className: "" };
    return null;
  };

  return (
    <nav className="topnav" aria-label="Main navigation">
      <div className="topnav-links">
        {CORE_NAV.map((item) => {
          const Icon = item.icon;
          const badge = badgeFor(item.to);
          return (
            <NavLink
              key={item.to}
              to={item.to}
              className={({ isActive }) => classNames("topnav-link", item.accent && "accent", isActive && "active")}
            >
              <Icon />
              <span>{item.label}</span>
              {badge && <span className={classNames("topnav-count", badge.className)}>{badge.value}</span>}
            </NavLink>
          );
        })}
        <div className="topnav-tools" ref={toolsRef}>
          <button
            type="button"
            className={classNames("topnav-link topnav-tools-btn", toolsOpen && "active")}
            onClick={() => setToolsOpen((value) => !value)}
            aria-expanded={toolsOpen}
          >
            <Wrench />
            <span>Tools</span>
            <ChevronDown className="topnav-chevron" />
          </button>
          {toolsOpen && (
            <div className="topnav-menu" role="menu">
              <div className="topnav-menu-label">More tools</div>
              {TOOLS_NAV.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.to}
                    type="button"
                    className="topnav-menu-item"
                    role="menuitem"
                    onClick={() => {
                      setToolsOpen(false);
                      navigate(item.to);
                    }}
                  >
                    <span className="topnav-menu-icon">
                      <Icon />
                    </span>
                    <span className="topnav-menu-copy">
                      <strong>{item.label}</strong>
                      <small>{item.description}</small>
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
      <div className="topnav-right">
        <button
          type="button"
          className="topnav-quick"
          onClick={() => void quickPlay()}
          disabled={quickBusy}
          title="Play a random mashup instantly"
        >
          {quickBusy ? <span className="btn-spinner" /> : <Play size={15} fill="currentColor" />}
          <span>Quick Play</span>
        </button>
        <NavLink to="/settings" className={({ isActive }) => classNames("topnav-link topnav-settings", isActive && "active")}>
          <SettingsIcon />
          <span>Settings</span>
        </NavLink>
      </div>
    </nav>
  );
}
