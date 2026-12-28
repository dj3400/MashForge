import { NavLink, useNavigate } from "react-router-dom";
import {
  Bot,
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

const NAV = [
  { to: "/discover", label: "Discover", icon: Compass },
  { to: "/games", label: "Game Library", icon: Gamepad2 },
  { to: "/library", label: "Library", icon: LibraryBig },
  { to: "/upload", label: "Upload", icon: UploadCloud },
  { to: "/create", label: "Create", icon: Sparkles },
  { to: "/mods", label: "Mod Manager", icon: Layers },
  { to: "/mod-catalog", label: "Mod Catalog", icon: Package },
  { to: "/multi-agent", label: "Multi-Agent", icon: GitMerge },
  { to: "/agent-bridge", label: "Copy to Agent", icon: ClipboardCopy },
  { to: "/agents", label: "Agents", icon: Bot },
  { to: "/net", label: "MashForge Net", icon: RadioTower },
  { to: "/friends", label: "Friends", icon: Users },
  { to: "/settings", label: "Settings", icon: SettingsIcon },
];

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
  const friendBadge = requests.length + Object.values(dmUnread).reduce((a, b) => a + b, 0);
  const liveCount = onlineCount || lobbies.reduce((sum, l) => sum + l.playerCount, 0);

  return (
    <aside className={classNames("sidebar", collapsed && "collapsed")}>
      <button className="sidebar-brand" onClick={() => navigate("/discover")} title="MashForge">
        {collapsed ? <MashForgeMark size={34} /> : <MashForgeWordmark height={25} />}
      </button>
      <nav className="sidebar-nav" aria-label="Main navigation">
        {NAV.map((item) => {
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
        })}
      </nav>
      <div className="sidebar-spacer" />
      {!collapsed && (
        <div className="sidebar-net-card">
          <div className="net-card-title">
            <span className="live-dot" style={{ background: wsStatus === "open" ? undefined : "#77777d" }} />
            MashForge Net
          </div>
          <p>Up to 256 players in one shared lobby. Invite friends with a link.</p>
          <div className="net-card-row">
            <span>{liveCount} online</span>
            <span>{lobbies.length} public {lobbies.length === 1 ? "lobby" : "lobbies"}</span>
          </div>
          <button className="btn btn-secondary btn-sm btn-wide" onClick={() => navigate("/net")}>
            Open MashForge Net <ArrowUpRight size={14} />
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
