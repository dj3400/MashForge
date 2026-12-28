import { Link } from "react-router-dom";
import { Lock, Mic, RadioTower, Users } from "lucide-react";
import type { LobbySummary } from "../../shared/types";
import { classNames, formatNumber } from "../lib/format";

export function LobbyCard({ lobby, compact = false }: { lobby: LobbySummary; compact?: boolean }) {
  const full = lobby.playerCount >= lobby.maxPlayers;
  return (
    <Link to={`/net/lobby/${lobby.id}`} className={classNames("lobby-card", compact && "compact")}>
      <div className="lobby-card-art">
        {lobby.mashupCover ? <img src={lobby.mashupCover} alt="" loading="lazy" /> : <div className="lobby-card-art-fallback" />}
        <div className="lobby-card-shade" />
        <div className="lobby-card-top">
          <span className={classNames("pill", lobby.status === "playing" ? "pill-gold" : "pill-green")}>
            <span className="live-dot" style={{ background: lobby.status === "playing" ? "var(--gold)" : undefined }} />
            {lobby.status === "playing" ? "In session" : "Waiting"}
          </span>
          <span className="pill pill-glass">
            {lobby.visibility === "public" ? <RadioTower size={12} /> : <Lock size={12} />}
            {lobby.visibility === "public" ? "Public" : "Invite only"}
          </span>
        </div>
        <div className="lobby-card-title-wrap">
          <div className="lobby-card-mashup">{lobby.mashupTitle || "Mashup lobby"}</div>
          <div className="lobby-card-name">{lobby.name}</div>
        </div>
      </div>
      <div className="lobby-card-body">
        <div className="lobby-card-meta">
          <span>
            <Users size={13} /> {lobby.playerCount}/{lobby.maxPlayers}
          </span>
          <span className="dot">·</span>
          <span>Host {lobby.hostName || "MashForge player"}</span>
          {lobby.voiceEnabled && (
            <>
              <span className="dot">·</span>
              <span>
                <Mic size={12} /> Voice
              </span>
            </>
          )}
        </div>
        <div className="lobby-card-foot">
          <span className="lobby-region">{lobby.region || "auto"}</span>
          <span className={classNames("btn btn-sm", full ? "btn-secondary" : "btn-primary")}>
            {full ? "Full" : lobby.status === "playing" ? "Spectate" : "Join lobby"}
          </span>
        </div>
      </div>
    </Link>
  );
}
