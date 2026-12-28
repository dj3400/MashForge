import { useNavigate } from "react-router-dom";
import { Compass, Gamepad2 } from "lucide-react";
import { EmptyState } from "../components/EmptyState";

export function NotFound() {
  const navigate = useNavigate();
  return (
    <div className="page">
      <EmptyState
        icon={<Gamepad2 size={36} />}
        title="This page doesn't exist"
        text="The link may be old, or the mashup was removed. Head back to Discover to keep playing."
        actions={
          <>
            <button className="btn btn-primary" onClick={() => navigate("/discover")}>
              <Compass size={16} /> Back to Discover
            </button>
            <button className="btn btn-secondary" onClick={() => navigate("/net")}>
              Open MashForge Net
            </button>
          </>
        }
      />
    </div>
  );
}
