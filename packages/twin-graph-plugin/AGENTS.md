# twin-graph-plugin

Dashboard plugin. Embeds pic-designer twin explorer (cytoscape.js photonic-design
twin graph) as first-class full-page app. Discovered by `viteDashboardPluginsPlugin`
via `package.json` `pi-dashboard-plugin` manifest.

| File | Purpose |
|------|---------|
| `README.md` | Plugin overview; reuse-via-iframe rationale; extension mechanism used. |
| `package.json` | `pi-dashboard-plugin` manifest. id `twin-graph`. Claims: `shell-overlay-route` (`/twin-graph`, depth 2) → `TwinGraphView`; `sidebar-folder-section` → `TwinGraphFolderSection`. exports `.`/`./client` → `src/client.tsx`. |
| `src/client.tsx` | Client entry. `TwinGraphView` (shell-overlay-route: full-page same-origin `<iframe src="/twin-graph/index.html">` + back/pop-out header + best-effort theme hand-off). `TwinGraphFolderSection` (sidebar-folder-section: "Graph Explorer →" button, `navigate("/twin-graph")` via wouter). |
| `tsconfig.json` | Extends root `tsconfig.base.json`; jsx react-jsx; noEmit. |

Static explorer bundle (the embedded SPA, unchanged from pic-designer `design/viz/`)
lives at repo `public/twin-graph/` — served at `/twin-graph/…` (Vite `publicDir` in
dev, copied to `dist/` on build). Renders offline from `config.json` + `data/twin.json`
(no neo4j/Flask; `/api/bundle` fails → explorer static fallback).
