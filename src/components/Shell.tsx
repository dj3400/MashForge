import { useEffect, useState } from "react";
import { Outlet, useLocation, useNavigate } from "react-router-dom";
import { TitleBar } from "./TitleBar";
import { Sidebar } from "./Sidebar";
import { SearchPalette } from "./SearchPalette";
import { Toasts } from "./Toasts";

export function Shell() {
  const [searchOpen, setSearchOpen] = useState(false);
  const navigate = useNavigate();
  const location = useLocation();
  const immersive = location.pathname.startsWith("/play/");

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSearchOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    const off = window.mashforge?.onDeepLink?.((path) => {
      if (path && path.startsWith("/")) navigate(path);
    });
    return () => off?.();
  }, [navigate]);

  return (
    <div className="app-frame">
      <TitleBar onOpenSearch={() => setSearchOpen(true)} />
      <div className={immersive ? "app-body immersive" : "app-body"}>
        {!immersive && <Sidebar />}
        <main className={immersive ? "main immersive-main" : "main"} id="main-scroll">
          <Outlet />
        </main>
      </div>
      <SearchPalette open={searchOpen} onClose={() => setSearchOpen(false)} />
      <Toasts />
    </div>
  );
}
