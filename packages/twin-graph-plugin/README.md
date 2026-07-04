# Graph Explorer plugin (`twin-graph`)

Embeds the **pic-designer twin explorer** — a cytoscape.js graph of a photonic-
design "twin" (system / subsystem / parameter / requirement / operator nodes;
`CONTAINS` / `CONNECTS` edges) — as a first-class full-page app inside
pi-dashboard.

## What it claims

| Slot | Component | Where it shows |
|---|---|---|
| `shell-overlay-route` (`path: /twin-graph`, `depth: 2`) | `TwinGraphView` | Full-page app at the global route `/twin-graph`. |
| `sidebar-folder-section` | `TwinGraphFolderSection` | A "Graph Explorer →" button under each pinned folder that opens the app. |

## How it embeds (reuse-first)

The explorer is a self-contained vanilla-JS SPA copied **byte-for-byte** from the
pic-designer repo's `design/viz/` into this dashboard's `public/twin-graph/`
(`index.html` + `app/*` + `config.json` + `data/*`). Its entire UI is driven by
one global entry point, `ExplorerApp.mount(config, data)`, and `index.html`
already falls back to the static bundle (`config.json` + `data/twin.json`) when
no `/api/bundle` server answers — so it needs **neither neo4j nor Flask** at
runtime.

`TwinGraphView` hosts that SPA in a **same-origin `<iframe>`** pointed at
`/twin-graph/index.html`. The iframe is the correct isolation boundary between a
vanilla-JS SPA (its own global CSS, `ExplorerApp` global, CDN `<script>` tags)
and the React shell — the cytoscape rendering logic is reused untouched; the only
new code is the pi-dashboard glue (the manifest claim, the asset path, and a
best-effort theme hand-off in `client.tsx`).

## Extension mechanism used

Discovered by `viteDashboardPluginsPlugin`
(`packages/dashboard-plugin-runtime/src/vite-plugin/index.ts`), which scans every
`packages/*/package.json` for a `pi-dashboard-plugin` manifest and codegens
`packages/client/src/generated/plugin-registry.tsx`. No shell/core files are
edited.

## Static assets

The explorer bundle lives at `public/twin-graph/` (served at `/twin-graph/…` in
dev via Vite `publicDir`, and copied into `dist/` on `npm run build`). It is not
part of this package's `src/` because it is a standalone site, not a module.
