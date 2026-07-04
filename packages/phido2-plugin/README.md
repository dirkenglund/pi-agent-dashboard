# PIC Designer plugin (`phido2`)

Runs **phido2** — the spec-driven photonic designer (`pic-designer` Typer CLI at
`~/Projects/phido2-pic-designer`) — from pi-dashboard and shows its **real
stdout**. Same plugin seam as `twin-graph`, plus a server hook that shells out.

## What it claims

| Slot | Component | Where it shows |
|---|---|---|
| `shell-overlay-route` (`path: /phido2`, `depth: 2`) | `Phido2View` | Full-page app: command picker + Run button + monospace output panel. |
| `sidebar-folder-section` | `Phido2FolderSection` | A "PIC Designer →" button under each pinned folder. |

## Server hook (how it runs commands)

`src/server/index.ts` exports `registerPlugin(ctx)` (loaded by the dashboard
server after Fastify boots) and registers:

- `GET  /api/phido2/commands` — the allow-listed subcommands + phido2 cwd.
- `POST /api/phido2/run` — body `{ command }`; runs it and returns real
  `{ ok, code, durationMs, stdout, stderr, argv, cwd }`.

### Isolation (non-negotiable)

phido2 is **never imported** into the Node process. Each run spawns
`uv run pic-designer <cmd>` with `cwd = ~/Projects/phido2-pic-designer` (override
with `PHIDO2_DIR`), so it uses phido2's **own** uv venv/interpreter. The server
only spawns it and relays output.

### Safety

The subcommand comes from a **fail-closed allow-list** in the server
(`help`, `technologies`, `status`, `coverage`, `tree` — all cheap, read-only, no
`ANTHROPIC_API_KEY` needed) — never a free-form string from the client. Spawn
uses an argv array (no shell), so there is no command-injection surface. A
180 s timeout and 512 KB output cap bound each run.

## First slice

Proves the dashboard invokes phido2 for real: the default command `technologies`
prints the live PDK table (gdsfactory.generic installed, cspdk/lnoi variants) —
genuine CLI output, no mocks. Wiring a paid `design`/`run` (needs the LLM
pipeline) is a later slice; extend the server allow-list, not the client.

## Requires the dashboard server

The server hook only runs under the pi-dashboard Fastify server (`pi-dashboard`
on the reserved port; Vite proxies `/api` → it). Vite-only (client) mode serves
the UI but `/api/phido2/*` needs the server process.
