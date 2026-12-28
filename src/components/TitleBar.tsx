import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {
  Bell,
  ChevronLeft,
  ChevronRight,
  Copy,
  Minus,
  Search,
  Square,
  X,
  BellRing,
  CheckCheck,
  ExternalLink,
} from "lucide-react";
import { useApp } from "../state/AppContext";
import { Avatar, MashForgeMark } from "./Brand";
import { classNames, timeAgo } from "../lib/format";

export function TitleBar({ onOpenSearch }: { onOpenSearch: () => void }) {
  const navigate = useNavigate();
  const location = useLocation();
  const { profile, notifications, unreadNotifications, markNotificationsRead, onlineCount, lobbies, wsStatus } = useApp();
  const [notifOpen, setNotifOpen] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const notifRef = useRef<HTMLDivElement>(null);
  const isElectron = Boolean(window.mashforge?.isElectron);

  useEffect(() => {
    if (!isElectron) return;
    let off: (() => void) | undefined;
    window.mashforge?.isMaximized().then(setMaximized).catch(() => undefined);
    off = window.mashforge?.onMaximizeChange(setMaximized);
    return () => off?.();
  }, [isElectron]);

  useEffect(() => {
    if (!notifOpen) return;
    const onDown = (e: MouseEvent) => {
      if (notifRef.current && !notifRef.current.contains(e.target as Node)) setNotifOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [notifOpen]);

  const liveCount = onlineCount || 0;

  return (
    <header className="titlebar">
      <button className="titlebar-brand" onClick={() => navigate("/discover")} title="MashForge home">
        <span className="titlebar-brand-mark">M</span>
        <span style={{ letterSpacing: "0.06em" }}>MASHFORGE</span>
      </button>
      <div className="titlebar-nav">
        <button className="titlebar-icon-btn" onClick={() => navigate(-1)} title="Back" aria-label="Back">
          <ChevronLeft size={17} />
        </button>
        <button className="titlebar-icon-btn" onClick={() => navigate(1)} title="Forward" aria-label="Forward">
          <ChevronRight size={17} />
        </button>
      </div>
      <button className="titlebar-search" onClick={onOpenSearch} aria-label="Search MashForge">
        <Search size={14} />
        <span>Search mashups, games, lobbies…</span>
        <kbd>Ctrl K</kbd>
      </button>
      <div className="titlebar-right">
        <button
          className="titlebar-live"
          onClick={() => navigate("/net")}
          title={wsStatus === "open" ? "Connected to MashForge Net" : "Reconnecting to MashForge Net"}
          style={{ border: 0 }}
        >
          <span className="live-dot" style={{ background: wsStatus === "open" ? undefined : "#77777d" }} />
          {liveCount > 0 ? `${liveCount} online` : `${lobbies.length} live`}
        </button>
        <div style={{ position: "relative" }} ref={notifRef}>
          <button
            className="titlebar-icon-btn"
            onClick={() => setNotifOpen((v) => !v)}
            title="Notifications"
            aria-label="Notifications"
            style={{ position: "relative" }}
          >
            {unreadNotifications > 0 ? <BellRing size={16} /> : <Bell size={16} />}
            {unreadNotifications > 0 && (
              <span
                style={{
                  position: "absolute",
                  top: 2,
                  right: 2,
                  minWidth: 14,
                  height: 14,
                  borderRadius: 999,
                  background: "#e5484d",
                  color: "#fff",
                  fontSize: 9,
                  fontWeight: 800,
                  lineHeight: "14px",
                  padding: "0 3px",
                }}
              >
                {unreadNotifications > 9 ? "9+" : unreadNotifications}
              </span>
            )}
          </button>
          {notifOpen && (
            <div className="notif-popover">
              <div className="notif-head">
                <div>
                  <div className="notif-title">Notifications</div>
                  <div className="notif-sub">{unreadNotifications ? `${unreadNotifications} unread` : "You're all caught up"}</div>
                </div>
                {unreadNotifications > 0 && (
                  <button className="btn btn-ghost btn-sm" onClick={() => markNotificationsRead()}>
                    <CheckCheck size={14} /> Mark all read
                  </button>
                )}
              </div>
              <div className="notif-list">
                {notifications.length === 0 && (
                  <div className="notif-empty">
                    <Bell size={22} />
                    <span>No notifications yet</span>
                  </div>
                )}
                {notifications.slice(0, 20).map((n) => (
                  <button
                    key={n.id}
                    className={classNames("notif-item", !n.read && "unread")}
                    onClick={() => {
                      if (!n.read) markNotificationsRead([n.id]);
                      if (n.link) {
                        setNotifOpen(false);
                        navigate(n.link);
                      }
                    }}
                  >
                    <span className={classNames("notif-dot", n.type)} />
                    <span className="notif-body">
                      <span className="notif-item-title">{n.title}</span>
                      <span className="notif-item-text">{n.body}</span>
                      <span className="notif-time">{timeAgo(n.createdAt)}</span>
                    </span>
                    {n.link && <ExternalLink size={13} style={{ color: "var(--muted-2)", flex: "none" }} />}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
        {profile && (
          <button
            className="titlebar-profile no-drag"
            onClick={() => navigate("/settings")}
            title={`${profile.name} · Settings`}
            style={{ border: 0, background: "transparent", padding: 2, marginLeft: 2, borderRadius: "50%" }}
          >
            <Avatar profile={profile} size="sm" />
          </button>
        )}
        {isElectron && (
          <div className="window-controls">
            <button className="window-btn" onClick={() => window.mashforge?.minimize()} aria-label="Minimize">
              <Minus size={15} />
            </button>
            <button className="window-btn" onClick={() => window.mashforge?.maximize()} aria-label={maximized ? "Restore" : "Maximize"}>
              {maximized ? <Copy size={13} style={{ transform: "scaleX(-1)" }} /> : <Square size={12} />}
            </button>
            <button className="window-btn close" onClick={() => window.mashforge?.close()} aria-label="Close">
              <X size={16} />
            </button>
          </div>
        )}
      </div>
    </header>
  );
}
