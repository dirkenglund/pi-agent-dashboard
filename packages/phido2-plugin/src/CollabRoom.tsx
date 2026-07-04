/**
 * Design Room — the collaborative authoring surface for the phido2 plugin.
 *
 * Multiple designers (each browser = one identity) co-edit ONE transceiver spec
 * and share an activity feed; anyone can pull the phido2 AGENT into the room to
 * run a real `pic-designer` command whose output posts back to everyone. State
 * lives on the server (`/api/phido2/room/*`); clients poll to stay in sync.
 *
 * This directly answers the usability finding "there is no authoring path": the
 * room is where a team turns a goal ("4-ch PAM4 40 Gb/s ITU-grid transceiver")
 * into a shared, editable spec with the agent participating.
 */
import React, { useCallback, useEffect, useRef, useState } from "react";

interface DesignSpec {
  title: string;
  channels: number;
  modulation: string;
  lineRateGbps: number;
  grid: string;
  pdk: string;
  notes: string;
}
interface FeedItem {
  id: number;
  ts: number;
  role: "user" | "agent" | "system";
  author: string;
  color?: string;
  text: string;
}
interface Presence {
  id: string;
  name: string;
  color: string;
  ts: number;
}
interface RoomState {
  spec: DesignSpec;
  feed: FeedItem[];
  presence: Presence[];
  seq: number;
}

const PALETTE = ["#4dabf7", "#3bc9db", "#ff922b", "#9775fa", "#40c463", "#f0555f", "#f0b84c", "#e94560"];
const ADJECTIVES = ["swift", "keen", "lucid", "amber", "cobalt", "ionic", "photon", "raman"];
const NOUNS = ["fabry", "bragg", "mach", "kerr", "airy", "bloch", "gauss", "nyquist"];

/** Stable per-browser identity (persisted). */
function useIdentity() {
  const [ident] = useState(() => {
    const KEY = "phido2-room-identity";
    try {
      const raw = localStorage.getItem(KEY);
      if (raw) return JSON.parse(raw) as { id: string; name: string; color: string };
    } catch { /* ignore */ }
    // No Math.random restriction in the browser; derive a short id.
    const rnd = (n: number) => Math.floor(Math.random() * n);
    const id = Math.random().toString(36).slice(2, 8);
    const ident = {
      id,
      name: `${ADJECTIVES[rnd(ADJECTIVES.length)]}-${NOUNS[rnd(NOUNS.length)]}`,
      color: PALETTE[rnd(PALETTE.length)],
    };
    try { localStorage.setItem(KEY, JSON.stringify(ident)); } catch { /* ignore */ }
    return ident;
  });
  return ident;
}

const AGENT_COMMANDS = ["technologies", "status", "coverage", "tree", "help"];

export function CollabRoom(): React.ReactElement {
  const me = useIdentity();
  const [room, setRoom] = useState<RoomState | null>(null);
  const [draftSpec, setDraftSpec] = useState<DesignSpec | null>(null);
  const [message, setMessage] = useState("");
  const [agentCmd, setAgentCmd] = useState("technologies");
  const [agentBusy, setAgentBusy] = useState(false);
  const focusedField = useRef<string | null>(null);
  const feedRef = useRef<HTMLDivElement>(null);

  // Poll shared room state; don't clobber a field the user is editing.
  useEffect(() => {
    let alive = true;
    const pull = async () => {
      try {
        const r = await fetch("/api/phido2/room");
        if (!r.ok || !alive) return;
        const data = (await r.json()) as RoomState;
        setRoom(data);
        setDraftSpec((prev) => {
          if (!prev) return data.spec;
          const next = { ...prev };
          for (const k of Object.keys(data.spec) as (keyof DesignSpec)[]) {
            if (focusedField.current !== k) (next as Record<string, unknown>)[k] = data.spec[k];
          }
          return next;
        });
      } catch { /* backend down — keep last state */ }
    };
    pull();
    const t = setInterval(pull, 1500);
    return () => { alive = false; clearInterval(t); };
  }, []);

  // Presence heartbeat.
  useEffect(() => {
    let alive = true;
    const beat = () => {
      if (!alive) return;
      fetch("/api/phido2/room/presence", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: me.id, name: me.name, color: me.color }),
      }).catch(() => { /* ignore */ });
    };
    beat();
    const t = setInterval(beat, 4000);
    return () => { alive = false; clearInterval(t); };
  }, [me]);

  // Auto-scroll feed to bottom on new items.
  useEffect(() => {
    if (feedRef.current) feedRef.current.scrollTop = feedRef.current.scrollHeight;
  }, [room?.feed.length]);

  const commitField = useCallback(
    (field: keyof DesignSpec, value: string | number) => {
      focusedField.current = null;
      fetch("/api/phido2/room/spec", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ patch: { [field]: value }, author: me.name, color: me.color }),
      }).catch(() => { /* ignore */ });
    },
    [me],
  );

  const send = useCallback(() => {
    const text = message.trim();
    if (!text) return;
    setMessage("");
    fetch("/api/phido2/room/message", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text, author: me.name, color: me.color }),
    }).catch(() => { /* ignore */ });
  }, [message, me]);

  const askAgent = useCallback(() => {
    setAgentBusy(true);
    fetch("/api/phido2/room/agent", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ command: agentCmd, author: me.name }),
    })
      .catch(() => { /* ignore */ })
      .finally(() => setAgentBusy(false));
  }, [agentCmd, me]);

  const spec = draftSpec;
  const label = { color: "var(--text-tertiary)", fontSize: 11, textTransform: "uppercase" as const, letterSpacing: "0.04em" };
  const input = {
    background: "var(--bg-secondary)", color: "var(--text-primary)", border: "1px solid var(--border-primary)",
    borderRadius: 5, padding: "5px 7px", fontSize: 12, width: "100%",
  };
  const coerce = (field: keyof DesignSpec, raw: string) =>
    field === "channels" || field === "lineRateGbps" ? Number(raw) : raw;
  // Text inputs: commit on blur (avoid a POST per keystroke). Selects: commit on
  // change (a select has no meaningful "typing" state).
  const bind = (field: keyof DesignSpec) => ({
    onFocus: () => { focusedField.current = field; },
    onBlur: (e: React.FocusEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
      commitField(field, coerce(field, e.target.value));
    },
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
      setDraftSpec((p) => (p ? { ...p, [field]: coerce(field, e.target.value) } : p)),
  });
  const bindSelect = (field: keyof DesignSpec) => ({
    onChange: (e: React.ChangeEvent<HTMLSelectElement>) => {
      setDraftSpec((p) => (p ? { ...p, [field]: coerce(field, e.target.value) } : p));
      commitField(field, coerce(field, e.target.value));
    },
  });

  return (
    <div className="flex h-full overflow-hidden" data-testid="phido2-room" style={{ background: "var(--bg-primary)" }}>
      {/* Left: the shared spec */}
      <div className="overflow-auto" style={{ width: 360, borderRight: "1px solid var(--border-primary)", padding: 14 }}>
        <div style={{ ...label, marginBottom: 8 }}>Shared transceiver spec — co-edited live</div>
        {spec && (
          <div style={{ display: "grid", gap: 10 }}>
            <div>
              <div style={label}>title</div>
              <input data-testid="room-title" style={input} value={spec.title} {...bind("title")} />
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
              <div>
                <div style={label}>channels</div>
                <input data-testid="room-channels" type="number" min={1} style={input} value={spec.channels} {...bind("channels")} />
              </div>
              <div>
                <div style={label}>line rate (Gb/s)</div>
                <input type="number" min={1} style={input} value={spec.lineRateGbps} {...bind("lineRateGbps")} />
              </div>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
              <div>
                <div style={label}>modulation</div>
                <select data-testid="room-modulation" style={input} value={spec.modulation} {...bindSelect("modulation")}>
                  {["PAM4", "PAM8", "NRZ", "16-QAM", "DP-QPSK"].map((m) => <option key={m}>{m}</option>)}
                </select>
              </div>
              <div>
                <div style={label}>PDK</div>
                <select data-testid="room-pdk" style={input} value={spec.pdk} {...bindSelect("pdk")}>
                  {["", "gdsfactory.generic", "cspdk.si220", "cspdk.si500", "cspdk.sin300", "lnoi400"].map((m) => <option key={m} value={m}>{m || "— choose —"}</option>)}
                </select>
              </div>
            </div>
            <div>
              <div style={label}>wavelength grid</div>
              <input style={input} value={spec.grid} {...bind("grid")} />
            </div>
            <div>
              <div style={label}>notes</div>
              <textarea data-testid="room-notes" rows={4} style={{ ...input, resize: "vertical", fontFamily: "ui-monospace, Menlo, monospace" }} value={spec.notes} {...bind("notes")} />
            </div>
            <div style={{ fontSize: 11, color: "var(--text-tertiary)" }}>
              Aggregate: <b style={{ color: "var(--text-primary)" }}>{spec.channels} × {spec.lineRateGbps} Gb/s = {spec.channels * spec.lineRateGbps} Gb/s</b> ({spec.modulation})
            </div>
          </div>
        )}
      </div>

      {/* Right: presence + activity feed + agent */}
      <div className="flex flex-col flex-1 overflow-hidden">
        <div style={{ padding: "10px 14px", borderBottom: "1px solid var(--border-primary)", display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <span style={label}>in the room</span>
          {(room?.presence ?? []).map((p) => (
            <span key={p.id} data-testid="room-presence" title={p.name}
              style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 11, color: "var(--text-secondary)" }}>
              <span style={{ width: 9, height: 9, borderRadius: "50%", background: p.color, boxShadow: `0 0 0 3px color-mix(in srgb, ${p.color} 25%, transparent)` }} />
              {p.name}{p.id === me.id ? " (you)" : ""}
            </span>
          ))}
          {(room?.presence?.length ?? 0) === 0 && <span style={{ fontSize: 11, color: "var(--text-tertiary)" }}>connecting…</span>}
        </div>

        <div ref={feedRef} className="flex-1 overflow-auto" style={{ padding: 12, display: "flex", flexDirection: "column", gap: 8 }}>
          {(room?.feed ?? []).map((f) => (
            <div key={f.id} data-testid={`feed-${f.role}`} style={{ fontSize: 12.5 }}>
              {f.role === "system" ? (
                <div style={{ color: "var(--text-tertiary)", fontStyle: "italic" }}>— {f.text}</div>
              ) : (
                <div>
                  <span style={{ fontWeight: 600, color: f.role === "agent" ? "#9775fa" : (f.color || "var(--text-primary)") }}>
                    {f.role === "agent" ? "🤖 " : ""}{f.author}
                  </span>
                  {f.role === "agent" ? (
                    <pre style={{ margin: "3px 0 0", padding: 8, whiteSpace: "pre-wrap", wordBreak: "break-word",
                      fontFamily: "ui-monospace, Menlo, monospace", fontSize: 11, lineHeight: 1.4,
                      color: "var(--text-primary)", background: "var(--bg-secondary)",
                      border: "1px solid var(--border-primary)", borderRadius: 6 }}>{f.text}</pre>
                  ) : (
                    <span style={{ color: "var(--text-secondary)" }}> {f.text}</span>
                  )}
                </div>
              )}
            </div>
          ))}
          {(room?.feed?.length ?? 0) === 0 && <div style={{ color: "var(--text-tertiary)", fontSize: 12 }}>No activity yet. Edit the spec or ask the agent.</div>}
        </div>

        <div style={{ borderTop: "1px solid var(--border-primary)", padding: 10, display: "flex", gap: 8, alignItems: "center" }}>
          <input
            data-testid="room-message"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") send(); }}
            placeholder={`message as ${me.name}…`}
            style={{ ...input, flex: 1 }}
          />
          <button data-testid="room-send" onClick={send} style={{ fontSize: 12, padding: "5px 10px", borderRadius: 5, border: "1px solid var(--border-primary)", background: "var(--bg-secondary)", color: "var(--text-primary)" }}>Send</button>
          <span style={{ width: 1, height: 22, background: "var(--border-primary)" }} />
          <select value={agentCmd} onChange={(e) => setAgentCmd(e.target.value)} style={{ ...input, width: "auto" }}>
            {AGENT_COMMANDS.map((c) => <option key={c} value={c}>{c === "help" ? "--help" : c}</option>)}
          </select>
          <button data-testid="room-ask-agent" onClick={askAgent} disabled={agentBusy}
            style={{ fontSize: 12, padding: "5px 12px", borderRadius: 5, border: "1px solid #9775fa",
              background: agentBusy ? "var(--bg-secondary)" : "#9775fa", color: agentBusy ? "var(--text-tertiary)" : "#fff", whiteSpace: "nowrap" }}>
            {agentBusy ? "agent…" : "🤖 Ask agent"}
          </button>
        </div>
      </div>
    </div>
  );
}
