import React from "react";
import ReactDOM from "react-dom/client";
import { Root } from "./Root";
import "./styles/tokens.css";
import "./styles/app.css";
import "./styles/tree.css";
import "./styles/search.css";
import "./styles/toc.css";
import "./styles/editor.css";
import "./styles/overlay.css";
import "./styles/onboarding.css";
import "./styles/settings.css";

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <Root />
  </React.StrictMode>,
);
