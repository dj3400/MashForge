import { useNavigate, useSearchParams } from "react-router-dom";
import { Bot, ClipboardCopy, FolderOpen, Settings2, ShieldCheck } from "lucide-react";
import { CopyToAgentPanel } from "../components/CopyToAgentPanel";

export function AgentBridge() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const projectId = searchParams.get("project") || undefined;
  const taskId = searchParams.get("task") || undefined;

  return (
    <div className="page agent-bridge-page fade-in">
      <div className="page-head">
        <div className="page-head-left">
          <h1 className="page-title">
            Copy to Agent
            <span className="pill pill-blue" style={{ fontSize: 12, height: 26 }}>
              <ClipboardCopy size={13} /> Works with any agent
            </span>
          </h1>
          <p className="page-sub">
            Create a portable task package, hand it to any coding agent or chat assistant, then import the returned files for review. No MashForge plugin, MCP
            server, account, API key, or special agent installation is required.
          </p>
        </div>
        <div className="page-actions">
          <button className="btn btn-secondary" onClick={() => navigate("/agents")}>
            <Bot size={15} /> Agent Manager
          </button>
          <button className="btn btn-secondary" onClick={() => navigate("/settings?tab=ai")}>
            <Settings2 size={15} /> AI settings
          </button>
          <button className="btn btn-secondary" onClick={() => navigate("/create")}>
            <FolderOpen size={15} /> Projects
          </button>
        </div>
      </div>

      <div className="v13-bridge-steps">
        <div className="panel v13-step-card">
          <span className="v13-step-num">1</span>
          <div>
            <strong>Create a package</strong>
            <p>Pick a role, mode, and project. MashForge writes instructions, context, and project files into a zip.</p>
          </div>
        </div>
        <div className="panel v13-step-card">
          <span className="v13-step-num">2</span>
          <div>
            <strong>Give it to any agent</strong>
            <p>Use Codex, Claude Code, OpenCode, Aider, Cursor, a local model, or a chat assistant. The instructions are plain Markdown.</p>
          </div>
        </div>
        <div className="panel v13-step-card">
          <span className="v13-step-num">3</span>
          <div>
            <strong>Import and review</strong>
            <p>MashForge compares returned files with the task baseline, flags conflicts and executables, and lets you accept selectively or roll back.</p>
          </div>
        </div>
      </div>

      <div className="v13-bridge-banner">
        <ShieldCheck size={17} />
        <div>
          MashForge owns project state, snapshots, and review. Imported files are never executed automatically; executables and suspicious scripts are flagged
          and excluded from default selection. Direct provider connections remain optional and independent from Copy to Agent.
        </div>
      </div>

      <CopyToAgentPanel fixedProjectId={projectId} initialTaskId={taskId} />
    </div>
  );
}
