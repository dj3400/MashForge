import { Component, useEffect, type ErrorInfo, type ReactNode } from "react";
import { BrowserRouter, Navigate, Outlet, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { AppProvider, useApp } from "./state/AppContext";
import { PlayFlowProvider } from "./state/PlayFlowContext";
import { VoiceProvider } from "./state/VoiceContext";
import { Shell } from "./components/Shell";
import { MashForgeMark } from "./components/Brand";
import { Onboarding } from "./pages/Onboarding";
import { Discover } from "./pages/Discover";
import { MashupDetail } from "./pages/MashupDetail";
import { Library } from "./pages/Library";
import { GameLibrary } from "./pages/GameLibrary";
import { Upload } from "./pages/Upload";
import { Agents } from "./pages/Agents";
import { ModManager } from "./pages/ModManager";
import { ModCatalog } from "./pages/ModCatalog";
import { MultiAgent } from "./pages/MultiAgent";
import { AgentBridge } from "./pages/AgentBridge";
import { GameWorkspace } from "./pages/GameWorkspace";
import { Create } from "./pages/Create";
import { Project } from "./pages/Project";
import { MashForgeNet } from "./pages/MashForgeNet";
import { Lobby } from "./pages/Lobby";
import { Play } from "./pages/Play";
import { Friends } from "./pages/Friends";
import { Settings } from "./pages/Settings";
import { Invite } from "./pages/Invite";
import { NotFound } from "./pages/NotFound";

class AppErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[mashforge] Unhandled UI error:", error, info);
  }

  render() {
    if (this.state.error) {
      return (
        <div className="loading-screen">
          <div className="loading-brand" style={{ maxWidth: 460, textAlign: "center", gap: 14 }}>
            <MashForgeMark size={48} />
            <strong>Something went wrong in MashForge</strong>
            <span className="muted small">{this.state.error.message || "Unexpected rendering error."}</span>
            <div className="row" style={{ gap: 10, justifyContent: "center" }}>
              <button
                className="btn btn-primary"
                onClick={() => {
                  this.setState({ error: null });
                  window.location.href = "/discover";
                }}
              >
                Reload app
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

function DeepLinkListener() {
  const navigate = useNavigate();
  useEffect(() => {
    const off = window.mashforge?.onDeepLink?.((path) => {
      if (path && path.startsWith("/")) navigate(path);
    });
    window.mashforge?.readyForDeepLinks?.();
    return () => off?.();
  }, [navigate]);
  return null;
}

function Protected() {
  const { booting, profile } = useApp();
  const location = useLocation();
  if (booting) {
    return (
      <div className="loading-screen">
        <div className="loading-brand">
          <MashForgeMark size={48} />
          <span>Loading MashForge…</span>
        </div>
      </div>
    );
  }
  if (!profile) {
    return <Navigate to="/onboarding" replace state={{ from: `${location.pathname}${location.search}` }} />;
  }
  return <Outlet />;
}

export default function App() {
  return (
    <AppErrorBoundary>
      <BrowserRouter>
        <DeepLinkListener />
        <AppProvider>
        <PlayFlowProvider>
          <VoiceProvider>
            <Routes>
              <Route path="/onboarding" element={<Onboarding />} />
              <Route element={<Protected />}>
                <Route element={<Shell />}>
                  <Route path="/" element={<Navigate to="/discover" replace />} />
                  <Route path="/discover" element={<Discover />} />
                  <Route path="/m/:slug" element={<MashupDetail />} />
                  <Route path="/library" element={<Library />} />
                  <Route path="/games" element={<GameLibrary />} />
                  <Route path="/upload" element={<Upload />} />
                  <Route path="/agents" element={<Agents />} />
                  <Route path="/mods" element={<ModManager />} />
                  <Route path="/mod-catalog" element={<ModCatalog />} />
                  <Route path="/multi-agent" element={<MultiAgent />} />
                  <Route path="/agent-bridge" element={<AgentBridge />} />
                  <Route path="/games/:slug" element={<GameWorkspace />} />
                  <Route path="/create" element={<Create />} />
                  <Route path="/projects/:id" element={<Project />} />
                  <Route path="/net" element={<MashForgeNet />} />
                  <Route path="/net/lobby/:id" element={<Lobby />} />
                  <Route path="/play/:slug" element={<Play />} />
                  <Route path="/friends" element={<Friends />} />
                  <Route path="/settings" element={<Settings />} />
                  <Route path="/j/:code" element={<Invite />} />
                  <Route path="*" element={<NotFound />} />
                </Route>
              </Route>
            </Routes>
          </VoiceProvider>
        </PlayFlowProvider>
        </AppProvider>
      </BrowserRouter>
    </AppErrorBoundary>
  );
}
