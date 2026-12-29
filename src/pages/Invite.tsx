import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, Link2, LoaderCircle, RadioTower } from "lucide-react";
import { apiClient } from "../lib/api";
import { useApp } from "../state/AppContext";
import { EmptyState } from "../components/EmptyState";
import { MashForgeMark } from "../components/Brand";

export function Invite() {
  const { code = "" } = useParams();
  const navigate = useNavigate();
  const { profile, toast } = useApp();
  const [error, setError] = useState<string | null>(null);
  const startedCodeRef = useRef<string | null>(null);

  useEffect(() => {
    if (!profile || !code || startedCodeRef.current === code) return;
    startedCodeRef.current = code;
    setError(null);
    apiClient
      .joinLobby({ code })
      .then((res) => {
        toast({ kind: "success", title: `Joined ${res.lobby.name}`, text: "Welcome to the lobby." });
        navigate(`/net/lobby/${res.lobby.id}`, { replace: true });
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : "This invite link is invalid or the lobby has closed.");
      });
  }, [code, navigate, profile, toast]);

  if (error) {
    return (
      <div className="page invite-page">
        <EmptyState
          icon={<Link2 size={36} />}
          title="Could not join that lobby"
          text={error}
          actions={
            <>
              <button className="btn btn-primary" onClick={() => navigate("/net")}>
                <RadioTower size={16} /> Browse MashForge Net
              </button>
              <button className="btn btn-secondary" onClick={() => navigate("/discover")}>
                <ArrowLeft size={16} /> Back to Discover
              </button>
            </>
          }
        />
      </div>
    );
  }

  return (
    <div className="invite-loading">
      <div className="invite-loading-card">
        <MashForgeMark size={48} />
        <LoaderCircle size={22} className="spin" style={{ color: "var(--brand)" }} />
        <div className="invite-loading-title">Joining lobby…</div>
        <div className="muted small">
          Invite code <code className="mono">{code}</code>
        </div>
      </div>
    </div>
  );
}
