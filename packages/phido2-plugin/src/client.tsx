/**
 * PIC Designer (phido2) plugin — client entry.
 *
 * A first-class dashboard app (same seam as `twin-graph`) that lets a user
 * trigger a REAL phido2 run and see its actual stdout. The heavy lifting is on
 * the server hook (`src/server/index.ts`), which shells out to the uv-isolated
 * `pic-designer` CLI; this UI just picks an allow-listed subcommand, POSTs to
 * `/api/phido2/run`, and renders the returned stdout/stderr verbatim.
 *
 * Claims (see package.json `pi-dashboard-plugin`):
 *   - `shell-overlay-route` at global path `/phido2`  → Phido2View
 *   - `sidebar-folder-section` (discoverable entry)    → Phido2FolderSection
 */
import React, { useEffect, useState } from "react";
import { useLocation } from "wouter";
import type { FolderDescriptor } from "@blackbelt-technology/pi-dashboard-shared/dashboard-plugin/slot-props.js";
import { CollabRoom } from "./CollabRoom.js";

interface RunResult {
  ok: boolean;
  command?: string;
  argv?: string[];
  cwd?: string;
  code?: number | null;
  signal?: string | null;
  durationMs?: number;
  stdout?: string;
  stderr?: string;
  error?: string;
}

const DEFAULT_COMMANDS = ["technologies", "help", "status", "coverage", "tree"];

/**
 * Phido2View — the `shell-overlay-route` claim for `/phido2`. Renders a thin
 * control bar (command picker + Run) over a monospace output panel.
 */
export function Phido2View({
  onBack,
}: {
  params?: Record<string, string>;
  onBack?: () => void;
}): React.ReactElement {
  const [mode, setMode] = useState<"room" | "runner">("room");
  const [commands, setCommands] = useState<string[]>(DEFAULT_COMMANDS);
  const [command, setCommand] = useState<string>("technologies");
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<RunResult | null>(null);
  const [cwd, setCwd] = useState<string>("");

  // Discover the server's allow-list (keeps the picker honest with the backend).
  useEffect(() => {
    let alive = true;
    fetch("/api/phido2/commands")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!alive || !d) return;
        if (Array.isArray(d.commands) && d.commands.length) setCommands(d.commands);
        if (typeof d.cwd === "string") setCwd(d.cwd);
      })
      .catch(() => {
        /* backend not up yet — keep defaults, Run surfaces the real error */
      });
    return () => {
      alive = false;
    };
  }, []);

  const run = async () => {
    setRunning(true);
    setResult(null);
    try {
      const res = await fetch("/api/phido2/run", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ command }),
      });
      const data = (await res.json()) as RunResult;
      setResult(data);
    } catch (e) {
      setResult({ ok: false, error: e instanceof Error ? e.message : String(e) });
    } finally {
      setRunning(false);
    }
  };

  const output =
    result &&
    [
      result.error ? `error: ${result.error}` : "",
      result.stdout ?? "",
      result.stderr ? `\n[stderr]\n${result.stderr}` : "",
    ]
      .filter(Boolean)
      .join("");

  // Self-contained "twin console" palette so the app looks the same regardless
  // of the host dashboard's light/dark theme (matches the Design Room + report).
  const T = {
    bg: "#14161f", chrome: "#10121a", line: "#28304a", line2: "#333d5c",
    ink: "#e6eaf3", muted: "#8a94ad", faint: "#586178", agent: "#9775fa",
    mono: "ui-monospace, 'SF Mono', Menlo, monospace",
  };

  return (
    <div className="flex flex-col h-full overflow-hidden" data-testid="phido2-page" style={{ background: T.bg, color: T.ink }}>
      <div
        className="px-3 py-2 border-b flex items-center gap-2 flex-shrink-0"
        style={{ borderColor: T.line, background: T.chrome }}
      >
        {onBack && (
          <button
            onClick={onBack}
            title="Back"
            data-testid="phido2-back"
            style={{ color: T.muted, fontSize: 18, lineHeight: 1, background: "transparent", border: "none", cursor: "pointer" }}
          >
            ←
          </button>
        )}
        <span style={{ fontFamily: T.mono, fontSize: 12.5, color: T.ink }}>
          <span style={{ color: T.faint }}>◇ </span>PIC Designer <span style={{ color: T.faint }}>· phido2</span>
        </span>
        {(["room", "runner"] as const).map((m) => (
          <button
            key={m}
            data-testid={`phido2-tab-${m}`}
            onClick={() => setMode(m)}
            style={{
              fontSize: 12, padding: "3px 10px", borderRadius: 5, cursor: "pointer",
              border: `1px solid ${mode === m ? T.agent : T.line2}`,
              background: mode === m ? "color-mix(in srgb, #9775fa 22%, transparent)" : "transparent",
              color: mode === m ? T.ink : T.muted,
            }}
          >
            {m === "room" ? "Design Room" : "Runner"}
          </button>
        ))}
        <span className="flex-1" />
        {mode === "runner" && (
          <>
            <label className="text-xs flex items-center gap-1" style={{ color: "var(--text-tertiary)" }}>
              <span>uv run pic-designer</span>
              <select
                data-testid="phido2-command"
                value={command}
                onChange={(e) => setCommand(e.target.value)}
                style={{
                  background: "var(--bg-secondary)",
                  color: "var(--text-primary)",
                  border: "1px solid var(--border-primary)",
                  borderRadius: 4,
                  padding: "2px 4px",
                  fontSize: 12,
                }}
              >
                {commands.map((c) => (
                  <option key={c} value={c}>
                    {c === "help" ? "--help" : c}
                  </option>
                ))}
              </select>
            </label>
            <button
              onClick={run}
              disabled={running}
              data-testid="phido2-run"
              style={{
                fontSize: 12,
                padding: "3px 12px",
                borderRadius: 4,
                border: "1px solid var(--border-primary)",
                background: running ? "var(--bg-secondary)" : "#b52a1e",
                color: running ? "var(--text-tertiary)" : "#fff",
                cursor: running ? "default" : "pointer",
              }}
            >
              {running ? "Running…" : "▶ Run phido2"}
            </button>
          </>
        )}
      </div>

      {mode === "room" && (
        <div className="flex-1 overflow-hidden">
          <CollabRoom />
        </div>
      )}

      <div className="flex-1 overflow-auto" style={{ background: T.bg, color: T.ink, display: mode === "runner" ? undefined : "none" }}>
        {!result && !running && (
          <div className="p-4 text-sm" style={{ color: T.muted }}>
            Pick a command and press <b>Run phido2</b>. It shells out to the uv-isolated
            <code style={{ margin: "0 4px" }}>pic-designer</code> CLI
            {cwd ? (
              <>
                {" "}in <code>{cwd}</code>
              </>
            ) : null}
            {" "}and shows the real output.
          </div>
        )}
        {result && (
          <div className="p-3">
            <div className="text-xs mb-2" style={{ color: "var(--text-tertiary)" }} data-testid="phido2-meta">
              {result.argv ? <code>uv {result.argv.join(" ")}</code> : null}
              {typeof result.code === "number" ? ` · exit ${result.code}` : ""}
              {typeof result.durationMs === "number" ? ` · ${result.durationMs} ms` : ""}
              {" · "}
              <span style={{ color: result.ok ? "#2f9e44" : "#e03131" }}>
                {result.ok ? "OK" : "FAILED"}
              </span>
            </div>
            <pre
              data-testid="phido2-output"
              style={{
                margin: 0,
                padding: 12,
                whiteSpace: "pre-wrap",
                wordBreak: "break-word",
                fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                fontSize: 12,
                lineHeight: 1.45,
                color: "var(--text-primary)",
                background: "var(--bg-secondary)",
                border: "1px solid var(--border-primary)",
                borderRadius: 6,
              }}
            >
              {output || "(no output)"}
            </pre>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Phido2FolderSection — `sidebar-folder-section` claim giving the app a
 * discoverable, clickable entry. Navigates in-app to the global `/phido2` route.
 */
export function Phido2FolderSection({
  folder,
}: {
  folder: FolderDescriptor;
}): React.ReactElement | null {
  const [, navigate] = useLocation();
  if (!folder?.cwd) return null;
  return (
    <div data-testid="folder-phido2-section" onClick={(e) => e.stopPropagation()}>
      <button
        data-testid="folder-phido2-open"
        onClick={(e) => {
          e.stopPropagation();
          navigate("/phido2");
        }}
        className="flex items-center gap-1 text-[10px] font-semibold uppercase mt-1 hover:text-indigo-400"
        style={{ color: "var(--text-tertiary)" }}
        title="Open the phido2 PIC Designer runner"
      >
        <span>PIC Designer</span>
        <span aria-hidden>→</span>
      </button>
    </div>
  );
}
