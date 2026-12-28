import { useState } from "react";
import { NavLink, useNavigate } from "react-router-dom";
import {
  Bot,
  ChevronDown,
  ChevronRight,
  ClipboardCopy,
  Compass,
  Gamepad2,
  GitMerge,
  Layers,
  LibraryBig,
  Package,
  Sparkles,
  RadioTower,
  UploadCloud,
  Users,
  Settings as SettingsIcon,
  PanelLeftClose,
  PanelLeftOpen,
  ArrowUpRight,
} from "lucide-react";
import { useApp } from "../state/AppContext";
import { Avatar, MashForgeWordmark, MashForgeMark } from "./Brand";
import { classNames } from "../lib/format";

const CORE_NAV = [
  { to: "/discover", label: "Discover", icon: Compass },
  { to: "/games", label: "My Games", icon: Gamepad2 },
  { to: "/library", label: "My Mashups", icon: LibraryBig },
  { to: "/create", label: "Create", icon: Sparkles },
  { to: "/net", label: "Play Together", icon: RadioTower },
  { to: "/friends", label: "Friends", icon: Users },
];

const ADVANCED_NAV = [
  { to: "/upload", label: "Upload a mod", icon: UploadCloud },
  { to: "/mods", label: "Mod Manager", icon: Layers },
  { to: "/mod-catalog", label: "Mod Catalog", icon: Package },
  { to: "/multi-agent", label: "Multi-Agent", icon: GitMerge },
  { to: "/agent-bridge", label: "Copy to Agent", icon: ClipboardCopy },
  { to: "/agents", label: "AI Agents", icon: Bot },
];

const SETTINGS_NAV = { to: "/settings", label: "Settings", icon: SettingsIcon };

export function Sidebar() {
  const navigate = useNavigate();
  const {
    profile,
    settings,
    updateSettings,
    installs,
    lobbies,
    requests,
    dmUnread,
    onlineCount,
    wsStatus,
  } = useApp();
  const collapsed = Boolean(settings.sidebarCollapsed);
  const [showAdvanced, setShowAdvanced] = useState(() => {
    try {
      return localStorage.getItem("mashforge.sidebarAdvanced") === "1";
    } catch {
      return false;
    }
  });
  const friendBadge = requests.length + Object.values(dmUnread).reduce((a, b) => a + b, 0);
  const liveCount = onlineCount || lobbies.reduce((sum, l) => sum + l.playerCount, 0);

  const toggleAdvanced = () => {
    setShowAdvanced((value) => {
      const next = !value;
      try {
        localStorage.setItem("mashforge.sidebarAdvanced", next ? "1" : "0");
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  const renderNavItem = (item: (typeof CORE_NAV)[number]) => {
    const Icon = item.icon;
    let badge: string | number | null = null;
    let badgeClass = "";
    if (item.to === "/library" && installs.length > 0) {
      badge = installs.length;
      badgeClass = "soft";
    }
    if (item.to === "/net" && lobbies.length > 0) {
      badge = lobbies.length;
      badgeClass = "blue";
    }
    if (item.to === "/friends" && friendBadge > 0) {
      badge = friendBadge;
    }
    return (
      <NavLink
        key={item.to}
        to={item.to}
        className={({ isActive }) => classNames("sidebar-link", isActive && "active")}
        title={collapsed ? item.label : undefined}
      >
        <Icon />
        <span className="sidebar-label">{item.label}</span>
        {badge !== null && <span className={classNames("sidebar-count", badgeClass)}>{badge}</span>}
      </NavLink>
    );
  };

  return (
    <aside className={classNames("sidebar", collapsed && "collapsed")}>
      <button className="sidebar-brand" onClick={() => navigate("/discover")} title="MashForge">
        {collapsed ? <MashForgeMark size={34} /> : <MashForgeWordmark height={25} />}
      </button>
      <nav className="sidebar-nav" aria-label="Main navigation">
        {CORE_NAV.map(renderNavItem)}
        {showAdvanced && (
          <>
            <div className="sidebar-section-label">More tools</div>
            {ADVANCED_NAV.map(renderNavItem)}
          </>
        )}
        <button
          type="button"
          className="sidebar-more-btn"
          onClick={toggleAdvanced}
          title={collapsed ? "More tools" : undefined}
          aria-expanded={showAdvanced}
        >
          {showAdvanced ? <ChevronDown /> : <ChevronRight />}
          {!collapsed && <span>{showAdvanced ? "Fewer tools" : "More tools"}</span>}
        </button>
        {renderNavItem(SETTINGS_NAV)}
      </nav>
      <div className="sidebar-spacer" />
      {!collapsed && (
        <div className="sidebar-net-card">
          <div className="net-card-title">
            <span className="live-dot" style={{ background: wsStatus === "open" ? undefined : "#77777d" }} />
            Play Together
          </div>
          <p>Invite friends with a link. No port forwarding.</p>
          <div className="net-card-row">
            <span>{liveCount} online</span>
            <span>{lobbies.length} public {lobbies.length === 1 ? "lobby" : "lobbies"}</span>
          </div>
          <button className="btn btn-secondary btn-sm btn-wide" onClick={() => navigate("/net")}>
            Open Play Together <ArrowUpRight size={14} />
          </button>
        </div>
      )}
      {profile && (
        <button className="sidebar-user" onClick={() => navigate("/settings")} title="Profile & settings">
          <Avatar profile={profile} size="md" presence={wsStatus === "open" ? "online" : "offline"} />
          <span className="sidebar-user-info">
            <span className="sidebar-user-name">{profile.name}</span>
            <span className="sidebar-user-handle">@{profile.handle}</span>
          </span>
        </button>
      )}
      <button
        className="sidebar-collapse-btn"
        onClick={() => updateSettings({ sidebarCollapsed: !collapsed })}
        title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
      >
        {collapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
        {!collapsed && <span>Collapse</span>}
      </button>
    </aside>
  );
}
