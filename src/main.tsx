import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/inter";
import "@fontsource-variable/nunito";
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/pages.css";
import "./styles/pages-more.css";
import "./styles/v11.css";
import "./styles/v12.css";
import "./styles/v13.css";
import App from "./App";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
