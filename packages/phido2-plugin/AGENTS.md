# phido2-plugin

Dashboard plugin. Runs phido2 (`pic-designer` uv-isolated CLI at
`~/Projects/phido2-pic-designer`) via a server shell-out; shows real stdout.
Same seam as `twin-graph` (`pi-dashboard-plugin` manifest) plus a `server` entry.

| File | Purpose |
|------|---------|
| `README.md` | Overview; server-hook API; isolation + safety rules; first-slice scope. |
| `package.json` | `pi-dashboard-plugin` manifest. id `phido2`. client `src/client.tsx`, server `src/server/index.ts`. Claims: `shell-overlay-route` (`/phido2`, depth 2) → `Phido2View`; `sidebar-folder-section` → `Phido2FolderSection`. |
| `src/client.tsx` | `Phido2View` (shell-overlay-route: command picker + Run → POST `/api/phido2/run` → renders real stdout/stderr in `<pre>`). `Phido2FolderSection` (sidebar button → `navigate("/phido2")`). |
| `src/server/index.ts` | `registerPlugin(ctx)`. `GET /api/phido2/commands` + `POST /api/phido2/run`. Spawns `uv run pic-designer <cmd>` (argv, no shell) in phido2 dir; NEVER imports phido2. Fail-closed ALLOWED map (help/technologies/status/coverage/tree). 180s timeout, 512KB cap. `PHIDO2_DIR` env override. |
| `tsconfig.json` | Extends root `tsconfig.base.json`; jsx react-jsx; noEmit. |

Server hook needs the pi-dashboard Fastify server running (Vite proxies `/api` → it).
