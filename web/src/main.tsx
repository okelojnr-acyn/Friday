import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import App from "./App";
import "./ui/tokens.css";
import "./ui/components.css";

// After a deploy the old file names are gone: a tab opened before it fails
// on the next page it lazy-loads ("Failed to fetch dynamically imported
// module"). Reload once to pick up the new build; the 30 s guard stops a
// reload loop if the file is really missing.
if (typeof window !== "undefined") {
  window.addEventListener("vite:preloadError", (e) => {
    try {
      const last = Number(sessionStorage.getItem("preload-reload") ?? 0);
      if (Date.now() - last < 30_000) return;
      sessionStorage.setItem("preload-reload", String(Date.now()));
    } catch {
      return;
    }
    e.preventDefault();
    window.location.reload();
  });
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>,
);
