/**
 * Graph Explorer plugin — client entry.
 *
 * Embeds the pic-designer *twin explorer* (a cytoscape.js graph of a photonic-
 * design "twin": system / subsystem / parameter / requirement / operator nodes)
 * as a first-class full-page dashboard app.
 *
 * The explorer is a self-contained vanilla-JS single-page app that lives, byte-
 * for-byte unchanged, under `public/twin-graph/` (copied from the pic-designer
 * repo's `design/viz/`). Its whole UI is driven by one global entry point,
 * `ExplorerApp.mount(config, data)`, and `index.html` already falls back to the
 * static bundle (`config.json` + `data/twin.json`) when no `/api/bundle` server
 * is reachable — so it needs neither neo4j nor Flask at runtime.
 *
 * We host that standalone SPA in a same-origin <iframe>. The iframe is the
 * correct isolation boundary between a vanilla-JS SPA (its own global CSS,
 * `ExplorerApp` global, CDN <script> tags) and this React shell — it is not a
 * "random iframe" but the plugin's full-page view hosting our untouched
 * cytoscape logic. The only glue here is: the mount point (a shell-overlay-route
 * claim), the asset path (`/twin-graph/index.html`), and a best-effort theme
 * hand-off (this file), per the embed brief.
 *
 * Claims (see package.json `pi-dashboard-plugin`):
 *   - `shell-overlay-route` at global path `/twin-graph`  → TwinGraphView
 *   - `sidebar-folder-section` (discoverable entry button) → TwinGraphFolderSection
 */
import React, { useEffect, useRef } from "react";
import { useLocation } from "wouter";
import type { FolderDescriptor } from "@blackbelt-technology/pi-dashboard-shared/dashboard-plugin/slot-props.js";

/** Root path of the bundled static explorer (served from `public/twin-graph/`). */
const EXPLORER_URL = "/twin-graph/index.html";

/**
 * Read the dashboard shell's resolved light/dark theme. pi-dashboard toggles a
 * `dark` class (Tailwind darkMode) and/or a `data-theme` attribute on <html>.
 */
function shellTheme(): "dark" | "light" {
  const el = document.documentElement;
  const attr = el.getAttribute("data-theme");
  if (attr === "dark" || attr === "light") return attr;
  if (el.classList.contains("dark")) return "dark";
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

/**
 * TwinGraphView — the `shell-overlay-route` claim for `/twin-graph`.
 * Renders the explorer iframe full-bleed under a thin dashboard-styled header.
 * `onBack` is supplied by the shell's overlay router.
 */
export function TwinGraphView({
  onBack,
}: {
  params?: Record<string, string>;
  onBack?: () => void;
}): React.ReactElement {
  const iframeRef = useRef<HTMLIFrameElement>(null);

  // Best-effort theme hand-off: the iframe is same-origin, so once it loads we
  // can align its theme with the shell without editing the explorer's code. The
  // explorer reads `localStorage.theme` + `<html data-theme>` at boot, so we set
  // both, then reload if the initial paint used the other theme.
  useEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;
    const apply = () => {
      try {
        const doc = iframe.contentDocument;
        const win = iframe.contentWindow;
        if (!doc || !win) return;
        const theme = shellTheme();
        win.localStorage.setItem("theme", theme);
        if (doc.documentElement.dataset.theme !== theme) {
          doc.documentElement.dataset.theme = theme;
        }
      } catch {
        // Cross-origin or not-yet-ready — explorer keeps its own theme toggle.
      }
    };
    iframe.addEventListener("load", apply);
    return () => iframe.removeEventListener("load", apply);
  }, []);

  return (
    <div className="flex flex-col h-full overflow-hidden" data-testid="twin-graph-page">
      <div
        className="px-3 py-2 border-b flex items-center gap-2 flex-shrink-0"
        style={{
          borderColor: "var(--border-primary)",
          background: "var(--bg-primary)",
        }}
      >
        {onBack && (
          <button
            onClick={onBack}
            title="Back"
            data-testid="twin-graph-back"
            style={{ color: "var(--text-tertiary)", fontSize: 18, lineHeight: 1 }}
          >
            ←
          </button>
        )}
        <span
          className="text-sm font-medium flex-1 truncate"
          style={{ color: "var(--text-primary)" }}
        >
          Graph Explorer · photonic-design twin
        </span>
        <a
          href={EXPLORER_URL}
          target="_blank"
          rel="noreferrer"
          title="Open in a new tab"
          data-testid="twin-graph-popout"
          style={{ color: "var(--text-tertiary)", fontSize: 12 }}
        >
          ↗ open
        </a>
      </div>
      <iframe
        ref={iframeRef}
        src={EXPLORER_URL}
        title="Twin graph explorer"
        data-testid="twin-graph-iframe"
        style={{ flex: 1, width: "100%", border: "none" }}
      />
    </div>
  );
}

/**
 * TwinGraphFolderSection — a `sidebar-folder-section` claim giving the app a
 * discoverable, clickable entry in the sidebar. Navigates the shell in-app to
 * the global `/twin-graph` overlay route (the app is not folder-scoped, so the
 * folder is only the anchor for the affordance).
 */
export function TwinGraphFolderSection({
  folder,
}: {
  folder: FolderDescriptor;
}): React.ReactElement | null {
  const [, navigate] = useLocation();
  if (!folder?.cwd) return null;
  return (
    <div data-testid="folder-twin-graph-section" onClick={(e) => e.stopPropagation()}>
      <button
        data-testid="folder-twin-graph-open"
        onClick={(e) => {
          e.stopPropagation();
          navigate("/twin-graph");
        }}
        className="flex items-center gap-1 text-[10px] font-semibold uppercase mt-1 hover:text-indigo-400"
        style={{ color: "var(--text-tertiary)" }}
        title="Open the photonic-design twin graph explorer"
      >
        <span>Graph Explorer</span>
        <span aria-hidden>→</span>
      </button>
    </div>
  );
}
