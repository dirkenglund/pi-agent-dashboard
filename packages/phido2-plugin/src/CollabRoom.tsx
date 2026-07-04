/**
 * Design Room — the collaborative authoring surface for the phido2 plugin.
 *
 * Multiple designers (each browser = one identity) co-edit ONE transceiver spec
 * and share an activity feed; anyone can pull the phido2 AGENT into the room to
 * run a real `pic-designer` command whose output posts back to everyone. State
 * lives on the server (`/api/phido2/room/*`); clients poll to stay in sync.
 *
 * Styling is a self-contained dark "twin console" (the twin-explorer / Living
 * Graph palette — node-type accents, glass panels, mono labels) so it reads the
 * same whether the host dashboard is in light or dark mode.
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

const CSS = `
.phroom{--bg:#14161f;--bg2:#1a1d2b;--panel:#171b28;--chrome:#10121a;--line:#28304a;--line2:#333d5c;
  --ink:#e6eaf3;--muted:#8a94ad;--faint:#586178;--sub:#3bc9db;--param:#ff922b;--agent:#9775fa;--code:#40c463;
  --mono:ui-monospace,"SF Mono",Menlo,"Cascadia Code",monospace;--sans:system-ui,-apple-system,"Segoe UI",sans-serif;
  display:flex;height:100%;overflow:hidden;background:var(--bg);color:var(--ink);font-family:var(--sans);}
.phroom *{box-sizing:border-box;}
.phroom .col-spec{width:372px;border-right:1px solid var(--line);overflow:auto;background:var(--bg2);}
.phroom .col-live{flex:1;display:flex;flex-direction:column;overflow:hidden;min-width:0;}
.phroom .hd{font-family:var(--mono);font-size:10px;letter-spacing:.11em;text-transform:uppercase;color:var(--faint);}
.phroom .lbl{font-family:var(--mono);font-size:10px;letter-spacing:.06em;text-transform:uppercase;color:var(--muted);margin-bottom:4px;}
.phroom input,.phroom select,.phroom textarea{width:100%;background:var(--bg);color:var(--ink);
  border:1px solid var(--line);border-radius:6px;padding:6px 8px;font-size:12.5px;font-family:var(--sans);}
.phroom textarea{font-family:var(--mono);font-size:11.5px;resize:vertical;}
.phroom input:focus,.phroom select:focus,.phroom textarea:focus{outline:none;border-color:var(--sub);
  box-shadow:0 0 0 3px color-mix(in srgb,var(--sub) 20%,transparent);}
.phroom .agg{font-size:11.5px;color:var(--muted);}
.phroom .agg b{color:var(--sub);font-family:var(--mono);}
.phroom .roster{padding:10px 14px;border-bottom:1px solid var(--line);display:flex;align-items:center;gap:10px;flex-wrap:wrap;background:var(--chrome);}
.phroom .who{display:inline-flex;align-items:center;gap:6px;font-size:11.5px;color:var(--ink);}
.phroom .who .d{width:9px;height:9px;border-radius:50%;}
.phroom .feed{flex:1;overflow:auto;padding:14px;display:flex;flex-direction:column;gap:10px;}
.phroom .sys{color:var(--faint);font-style:italic;font-size:12px;}
.phroom .msg{font-size:13px;line-height:1.5;}
.phroom .msg .au{font-weight:600;}
.phroom .agentcard{margin-top:5px;border:1px solid var(--line2);border-radius:8px;overflow:hidden;
  background:var(--panel);box-shadow:0 6px 22px rgba(4,7,14,.4);}
.phroom .agentcard .ah{display:flex;align-items:center;gap:7px;padding:6px 10px;border-bottom:1px solid var(--line);
  font-family:var(--mono);font-size:10px;letter-spacing:.05em;text-transform:uppercase;color:var(--agent);}
.phroom .agentcard pre{margin:0;padding:9px 11px;white-space:pre-wrap;word-break:break-word;
  font-family:var(--mono);font-size:11px;line-height:1.45;color:var(--ink);}
.phroom .composer{border-top:1px solid var(--line);padding:10px;display:flex;gap:8px;align-items:center;background:var(--chrome);}
.phroom .composer .msgin{flex:1;}
.phroom button{font-family:var(--sans);cursor:pointer;border-radius:6px;font-size:12px;}
.phroom .btn{background:var(--bg);color:var(--ink);border:1px solid var(--line2);padding:6px 11px;}
.phroom .btn:hover{border-color:var(--sub);color:var(--sub);}
.phroom .btn-agent{background:var(--agent);color:#0e0a1f;border:1px solid var(--agent);padding:6px 13px;font-weight:600;white-space:nowrap;}
.phroom .btn-agent:disabled{background:var(--panel);color:var(--faint);border-color:var(--line2);cursor:default;}
.phroom .cmdsel{width:auto;}
.phroom .sep{width:1px;height:24px;background:var(--line2);}
`;

export function CollabRoom(): React.ReactElement {
  const me = useIdentity();
  const [room, setRoom] = useState<RoomState | null>(null);
  const [draftSpec, setDraftSpec] = useState<DesignSpec | null>(null);
  const [message, setMessage] = useState("");
  const [agentCmd, setAgentCmd] = useState("technologies");
  const [agentBusy, setAgentBusy] = useState(false);
  const focusedField = useRef<string | null>(null);
  const feedRef = useRef<HTMLDivElement>(null);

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

  const coerce = (field: keyof DesignSpec, raw: string) =>
    field === "channels" || field === "lineRateGbps" ? Number(raw) : raw;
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

  const spec = draftSpec;

  return (
    <div className="phroom" data-testid="phido2-room">
      <style>{CSS}</style>

      {/* Left: the shared spec */}
      <div className="col-spec" style={{ padding: 16 }}>
        <div className="hd" style={{ marginBottom: 12 }}>Shared transceiver spec · co-edited live</div>
        {spec && (
          <div style={{ display: "grid", gap: 12 }}>
            <div>
              <div className="lbl">title</div>
              <input data-testid="room-title" value={spec.title} {...bind("title")} />
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <div>
                <div className="lbl">channels</div>
                <input data-testid="room-channels" type="number" min={1} value={spec.channels} {...bind("channels")} />
              </div>
              <div>
                <div className="lbl">line rate (Gb/s)</div>
                <input type="number" min={1} value={spec.lineRateGbps} {...bind("lineRateGbps")} />
              </div>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <div>
                <div className="lbl">modulation</div>
                <select data-testid="room-modulation" value={spec.modulation} {...bindSelect("modulation")}>
                  {["PAM4", "PAM8", "NRZ", "16-QAM", "DP-QPSK"].map((m) => <option key={m}>{m}</option>)}
                </select>
              </div>
              <div>
                <div className="lbl">PDK</div>
                <select data-testid="room-pdk" value={spec.pdk} {...bindSelect("pdk")}>
                  {["", "gdsfactory.generic", "cspdk.si220", "cspdk.si500", "cspdk.sin300", "lnoi400"].map((m) => <option key={m} value={m}>{m || "— choose —"}</option>)}
                </select>
              </div>
            </div>
            <div>
              <div className="lbl">wavelength grid</div>
              <input value={spec.grid} {...bind("grid")} />
            </div>
            <div>
              <div className="lbl">notes</div>
              <textarea data-testid="room-notes" rows={4} value={spec.notes} {...bind("notes")} />
            </div>
            <div className="agg">
              aggregate <b>{spec.channels} × {spec.lineRateGbps} Gb/s = {spec.channels * spec.lineRateGbps} Gb/s</b> · {spec.modulation}
              {spec.pdk ? <> · <b>{spec.pdk}</b></> : null}
            </div>
          </div>
        )}
      </div>

      {/* Right: presence + feed + agent */}
      <div className="col-live">
        <div className="roster">
          <span className="hd">in the room</span>
          {(room?.presence ?? []).map((p) => (
            <span key={p.id} className="who" data-testid="room-presence" title={p.name}>
              <span className="d" style={{ background: p.color, boxShadow: `0 0 0 3px color-mix(in srgb, ${p.color} 26%, transparent)` }} />
              {p.name}{p.id === me.id ? " (you)" : ""}
            </span>
          ))}
          {(room?.presence?.length ?? 0) === 0 && <span className="sys">connecting…</span>}
        </div>

        <div className="feed" ref={feedRef}>
          {(room?.feed ?? []).map((f) => (
            <div key={f.id} data-testid={`feed-${f.role}`}>
              {f.role === "system" ? (
                <div className="sys">— {f.text}</div>
              ) : f.role === "agent" ? (
                <div className="msg">
                  <div className="agentcard">
                    <div className="ah">🤖 {f.author}</div>
                    <pre>{f.text}</pre>
                  </div>
                </div>
              ) : (
                <div className="msg">
                  <span className="au" style={{ color: f.color || "var(--ink)" }}>{f.author}</span>
                  <span style={{ color: "var(--muted)" }}> {f.text}</span>
                </div>
              )}
            </div>
          ))}
          {(room?.feed?.length ?? 0) === 0 && <div className="sys">No activity yet. Edit the spec or ask the agent.</div>}
        </div>

        <div className="composer">
          <input
            className="msgin"
            data-testid="room-message"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") send(); }}
            placeholder={`message as ${me.name}…`}
          />
          <button className="btn" data-testid="room-send" onClick={send}>Send</button>
          <span className="sep" />
          <select className="cmdsel" value={agentCmd} onChange={(e) => setAgentCmd(e.target.value)}>
            {AGENT_COMMANDS.map((c) => <option key={c} value={c}>{c === "help" ? "--help" : c}</option>)}
          </select>
          <button className="btn-agent" data-testid="room-ask-agent" onClick={askAgent} disabled={agentBusy}>
            {agentBusy ? "agent…" : "🤖 Ask agent"}
          </button>
        </div>
      </div>
    </div>
  );
}
