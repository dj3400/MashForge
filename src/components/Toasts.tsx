import { useNavigate } from "react-router-dom";
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from "lucide-react";
import { useApp } from "../state/AppContext";

export function Toasts() {
  const { toasts, dismissToast } = useApp();
  const navigate = useNavigate();
  if (!toasts.length) return null;
  return (
    <div className="toast-stack" aria-live="polite">
      {toasts.map((t) => {
        const Icon = t.kind === "success" ? CheckCircle2 : t.kind === "error" ? XCircle : t.kind === "warn" ? AlertTriangle : Info;
        return (
          <div key={t.id} className={`toast ${t.kind}`}>
            <span className="toast-icon">
              <Icon size={16} />
            </span>
            <div className="toast-body">
              <div className="toast-title">{t.title}</div>
              {t.text && <div className="toast-text">{t.text}</div>}
              {t.link && (
                <button
                  className="toast-link"
                  onClick={() => {
                    dismissToast(t.id);
                    navigate(t.link!);
                  }}
                >
                  {t.linkLabel || "Open"}
                </button>
              )}
            </div>
            <button className="toast-close" onClick={() => dismissToast(t.id)} aria-label="Dismiss">
              <X size={14} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
