/**
 * Graph Explorer plugin — client entry.
 *
 * Embeds the pic-designer *twin explorer* (a cytoscape.js graph of a photonic-
 * design "twin") as a first-class full-page dashboard app, and pairs it with an
 * "Ask the twin" chat: a Claude conversation grounded in THIS twin's graph. The
 * two are linked — click a node and it drops into the prompt as focus.
 *
 * The explorer itself is a self-contained vanilla-JS SPA under `public/twin-graph/`
 * (copied byte-for-byte from the pic-designer repo), hosted in a same-origin
 * <iframe>. It exposes `window.__twin.cy` (the live cytoscape instance), which we
 * hook from the parent to wire node clicks into the chat — no edit to the
 * explorer's code.
 *
 * Claims (see package.json `pi-dashboard-plugin`):
 *   - `shell-overlay-route` at `/twin-graph`  → TwinGraphView   (+ server: /api/twin-graph/ask)
 *   - `sidebar-folder-section`                → TwinGraphFolderSection
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import { useLocation } from "wouter";
import type { FolderDescriptor } from "@blackbelt-technology/pi-dashboard-shared/dashboard-plugin/slot-props.js";
import { applyHighlight, openNodeInspector } from "./twin-highlight.js";
import { twinKey, loadConversation, saveConversation, clearConversation } from "./conversation-store.js";

const EXPLORER_URL = "/twin-graph/index.html";

function shellTheme(): "dark" | "light" {
  const el = document.documentElement;
  const attr = el.getAttribute("data-theme");
  if (attr === "dark" || attr === "light") return attr;
  if (el.classList.contains("dark")) return "dark";
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

interface FocusNode { id: string; label: string; type: string }
interface Ref { id: string; label: string }
interface ChatMsg { role: "user" | "twin"; text: string; focus?: string; refs?: Ref[] }

const CHAT_CSS = `
.twinchat{--bg:#14161f;--bg2:#1a1d2b;--panel:#171b28;--chrome:#10121a;--line:#28304a;--line2:#333d5c;
  --ink:#e6eaf3;--muted:#8a94ad;--faint:#586178;--sub:#3bc9db;--param:#ff922b;--twin:#9775fa;
  --mono:ui-monospace,"SF Mono",Menlo,monospace;--sans:system-ui,-apple-system,"Segoe UI",sans-serif;
  width:400px;display:flex;flex-direction:column;overflow:hidden;background:var(--bg);color:var(--ink);
  border-left:1px solid var(--line);font-family:var(--sans);}
.twinchat *{box-sizing:border-box;}
.twinchat .hd{padding:10px 13px;border-bottom:1px solid var(--line);background:var(--chrome);
  font-family:var(--mono);font-size:10.5px;letter-spacing:.08em;text-transform:uppercase;color:var(--faint);
  display:flex;align-items:center;gap:7px;}
.twinchat .hd .dot{width:7px;height:7px;border-radius:50%;background:var(--twin);
  box-shadow:0 0 0 3px color-mix(in srgb,var(--twin) 24%,transparent);}
.twinchat .hd b{color:var(--ink);font-family:var(--sans);font-weight:600;text-transform:none;letter-spacing:0;font-size:12.5px;}
.twinchat .hd .clearbtn{font-family:var(--mono);font-size:9.5px;text-transform:uppercase;letter-spacing:.06em;
  color:var(--muted);background:transparent;border:1px solid var(--line2);border-radius:5px;padding:2px 7px;cursor:pointer;margin-right:8px;}
.twinchat .hd .clearbtn:hover{color:var(--sub);border-color:var(--sub);}
.twinchat .feed{flex:1;overflow:auto;padding:13px;display:flex;flex-direction:column;gap:11px;}
.twinchat .empty{color:var(--faint);font-size:12.5px;line-height:1.6;}
.twinchat .empty code{font-family:var(--mono);color:var(--sub);}
.twinchat .m{font-size:13px;line-height:1.55;}
.twinchat .m.user{align-self:flex-end;max-width:88%;background:color-mix(in srgb,var(--sub) 15%,transparent);
  border:1px solid color-mix(in srgb,var(--sub) 35%,var(--line));border-radius:9px 9px 3px 9px;padding:7px 10px;}
.twinchat .m.twin{align-self:flex-start;max-width:92%;background:var(--panel);border:1px solid var(--line2);
  border-radius:9px 9px 9px 3px;padding:8px 11px;}
.twinchat .m .who{font-family:var(--mono);font-size:9px;letter-spacing:.06em;text-transform:uppercase;margin-bottom:3px;}
.twinchat .m.twin .who{color:var(--twin);}
.twinchat .m.user .who{color:var(--sub);text-align:right;}
.twinchat .m .foc{font-family:var(--mono);font-size:10px;color:var(--faint);margin-bottom:2px;}
.twinchat .refs{display:flex;flex-wrap:wrap;gap:5px;margin-top:8px;}
.twinchat .refchip{font-family:var(--mono);font-size:10px;color:var(--twin);cursor:pointer;
  background:color-mix(in srgb,var(--twin) 12%,transparent);border:1px solid color-mix(in srgb,var(--twin) 40%,var(--line));
  border-radius:999px;padding:2px 8px;}
.twinchat .refchip:hover{background:color-mix(in srgb,var(--twin) 22%,transparent);}
.twinchat .composer{border-top:1px solid var(--line);padding:10px;background:var(--chrome);}
.twinchat .focchip{display:inline-flex;align-items:center;gap:6px;font-family:var(--mono);font-size:10.5px;
  color:var(--ink);background:var(--panel);border:1px solid var(--line2);border-radius:999px;padding:2px 4px 2px 8px;margin-bottom:7px;}
.twinchat .focchip .x{cursor:pointer;color:var(--faint);border:none;background:transparent;font-size:13px;line-height:1;padding:0 3px;}
.twinchat .focchip .kd{width:7px;height:7px;border-radius:2px;}
.twinchat .row{display:flex;gap:8px;align-items:flex-end;}
.twinchat textarea{flex:1;background:var(--bg);color:var(--ink);border:1px solid var(--line);border-radius:7px;
  padding:7px 9px;font-size:12.5px;font-family:var(--sans);resize:none;min-height:38px;max-height:120px;}
.twinchat textarea:focus{outline:none;border-color:var(--sub);box-shadow:0 0 0 3px color-mix(in srgb,var(--sub) 20%,transparent);}
.twinchat .send{background:var(--twin);color:#0e0a1f;border:1px solid var(--twin);border-radius:7px;
  padding:8px 13px;font-size:12px;font-weight:600;cursor:pointer;white-space:nowrap;}
.twinchat .send:disabled{background:var(--panel);color:var(--faint);border-color:var(--line2);cursor:default;}
.twinchat .hint{font-family:var(--mono);font-size:9.5px;color:var(--faint);margin-top:6px;}
`;

const TYPE_COLOR: Record<string, string> = {
  system: "#4dabf7", subsystem: "#3bc9db", parameter: "#ff922b", model_run: "#9775fa",
  requirement: "#9aa4bd", artifact: "#f59f00", test: "#9aa4bd", vvuq: "#9aa4bd",
  literature: "#f06595", design_exercise: "#4dabf7",
};

function TwinChat({ focus, onClearFocus, onRefs, onInspect }: { focus: FocusNode | null; onClearFocus: () => void; onRefs: (ids: string[]) => void; onInspect: (id: string) => void }): React.ReactElement {
  const [msgs, setMsgs] = useState<ChatMsg[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const feedRef = useRef<HTMLDivElement>(null);
  // Feature (c): per-twin conversation persistence.
  const [storeKey, setStoreKey] = useState<string | null>(null);
  const loadedRef = useRef(false);

  // On mount, learn which twin this is (its title) and restore its conversation.
  useEffect(() => {
    let alive = true;
    fetch("/api/twin-graph/context")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!alive) return;
        const key = twinKey({ meta: { title: d?.title } });
        setStoreKey(key);
        setMsgs(loadConversation<ChatMsg>(window.localStorage, key));
        loadedRef.current = true;
      })
      .catch(() => {
        if (!alive) return;
        setStoreKey("default");
        loadedRef.current = true;
      });
    return () => { alive = false; };
  }, []);

  // Persist on every change, once the initial restore has run (don't clobber a
  // saved conversation with the empty pre-load state).
  useEffect(() => {
    if (!loadedRef.current || !storeKey) return;
    saveConversation(window.localStorage, storeKey, msgs);
  }, [msgs, storeKey]);

  useEffect(() => {
    if (feedRef.current) feedRef.current.scrollTop = feedRef.current.scrollHeight;
  }, [msgs.length, busy]);

  const clearChat = useCallback(() => {
    setMsgs([]);
    if (storeKey) clearConversation(window.localStorage, storeKey);
  }, [storeKey]);

  const ask = useCallback(async () => {
    const q = input.trim();
    if (!q || busy) return;
    const focusLabel = focus?.label;
    setInput("");
    setMsgs((m) => [...m, { role: "user", text: q, focus: focusLabel }]);
    setBusy(true);
    try {
      const res = await fetch("/api/twin-graph/ask", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ question: q, focus: focusLabel }),
      });
      const data = (await res.json()) as { ok: boolean; answer?: string; error?: string; refs?: Ref[] };
      const refs = data.refs ?? [];
      setMsgs((m) => [...m, { role: "twin", text: data.ok ? (data.answer || "(no answer)") : `⚠ ${data.error || "request failed"}`, refs }]);
      // Living Graph: activate the nodes the answer referenced.
      if (data.ok && refs.length) onRefs(refs.map((r) => r.id));
    } catch (e) {
      setMsgs((m) => [...m, { role: "twin", text: `⚠ ${e instanceof Error ? e.message : String(e)}` }]);
    } finally {
      setBusy(false);
    }
  }, [input, busy, focus, onRefs]);

  return (
    <div className="twinchat" data-testid="twin-chat">
      <style>{CHAT_CSS}</style>
      <div className="hd">
        <span className="dot" /><b>Ask the twin</b>
        <span style={{ flex: 1 }} />
        {msgs.length > 0 && (
          <button className="clearbtn" data-testid="twin-chat-clear" title="Clear this twin's conversation" onClick={clearChat}>clear</button>
        )}
        <span>grounded in the graph</span>
      </div>
      <div className="feed" ref={feedRef}>
        {msgs.length === 0 && (
          <div className="empty">
            Ask about this photonic-design twin — its cavity, the loaded-Q failure, requirements, or any node.
            <br /><br />Tip: click a node in the graph to <b>focus</b> it, then ask “why does this fail?”.
          </div>
        )}
        {msgs.map((m, i) => (
          <div key={i} className={`m ${m.role}`} data-testid={`twin-msg-${m.role}`}>
            <div className="who">{m.role === "twin" ? "🤖 twin" : "you"}</div>
            {m.focus && <div className="foc">◈ {m.focus}</div>}
            <div>{m.text}</div>
            {m.refs && m.refs.length > 0 && (
              <div className="refs" data-testid="twin-refs">
                {m.refs.map((r) => (
                  <button
                    key={r.id}
                    className="refchip"
                    data-testid="twin-refchip"
                    title={`open ${r.label} in the graph inspector`}
                    onClick={() => { onInspect(r.id); onRefs([r.id]); }}
                  >
                    ◈ {r.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        ))}
        {busy && <div className="m twin"><div className="who">🤖 twin</div><div style={{ color: "var(--muted)" }}>thinking…</div></div>}
      </div>
      <div className="composer">
        {focus && (
          <span className="focchip" data-testid="twin-focus">
            <span className="kd" style={{ background: TYPE_COLOR[focus.type] || "#8a94ad" }} />
            {focus.label}
            <button className="x" title="clear focus" onClick={onClearFocus}>×</button>
          </span>
        )}
        <div className="row">
          <textarea
            data-testid="twin-chat-input"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); ask(); } }}
            placeholder={focus ? `Ask about ${focus.label}…` : "Ask about the twin…"}
          />
          <button className="send" data-testid="twin-chat-send" onClick={ask} disabled={busy}>{busy ? "…" : "Ask"}</button>
        </div>
        <div className="hint">Enter to send · Claude, grounded in the twin graph</div>
      </div>
    </div>
  );
}

export function TwinGraphView({
  onBack,
}: {
  params?: Record<string, string>;
  onBack?: () => void;
}): React.ReactElement {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [chatOpen, setChatOpen] = useState(true);
  const [focus, setFocus] = useState<FocusNode | null>(null);
  const boundRef = useRef(false);
  const styleInstalledRef = useRef(false);

  /**
   * Living Graph: activate the nodes an answer referenced. Reaches into the
   * same-origin iframe's exposed cytoscape instance, adds a highlight class
   * (installing its style once), and pans/zooms to the activated set.
   */
  const highlightRefs = useCallback((ids: string[]) => {
    const iframe = iframeRef.current;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const cy: any = (iframe?.contentWindow as any)?.__twin?.cy;
    if (!cy) return;
    try {
      if (!styleInstalledRef.current) {
        cy.style()
          // persistent highlight
          .selector("node.twinref").style({
            "border-width": 4, "border-color": "#9775fa", "border-opacity": 1, "background-blacken": -0.15,
          })
          .selector("edge.twinref").style({ "line-color": "#9775fa", "width": 3, "opacity": 1 })
          // transient pulse — a brighter halo that fades after ~900ms
          .selector("node.twinflash").style({
            "border-width": 10, "border-color": "#c9b6ff",
            "overlay-color": "#9775fa", "overlay-opacity": 0.25, "overlay-padding": 10,
          })
          .selector("edge.twinflash").style({ "line-color": "#c9b6ff", "width": 5 })
          .update();
        styleInstalledRef.current = true;
      }
      // Feature (a): flash the referenced nodes in place — no fit/zoom/pan, so
      // the user keeps their current view. (applyHighlight is unit-tested.)
      applyHighlight(cy, ids, { flashMs: 900 });
    } catch {
      /* explorer not ready / cy changed — no-op */
    }
  }, []);

  /** Feature (b): open a node's inspector in the explorer (via focusEntity). */
  const inspectNode = useCallback((id: string) => {
    const iframe = iframeRef.current;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const twin = (iframe?.contentWindow as any)?.__twin;
    openNodeInspector(twin, id);
  }, []);

  // Theme hand-off + node-click bridge. The iframe is same-origin and exposes
  // `window.__twin.cy`; we poll for it (mount is async) then bind node taps so a
  // click in the graph focuses that node in the chat. No edit to the explorer.
  useEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;
    let timer: ReturnType<typeof setInterval> | null = null;

    const onLoad = () => {
      boundRef.current = false;
      try {
        const win = iframe.contentWindow as (Window & { __twin?: { cy?: unknown } }) | null;
        const doc = iframe.contentDocument;
        if (win && doc) {
          const theme = shellTheme();
          win.localStorage.setItem("theme", theme);
          if (doc.documentElement.dataset.theme !== theme) doc.documentElement.dataset.theme = theme;
        }
      } catch { /* not ready */ }
      // poll for cytoscape and bind
      let tries = 0;
      timer = setInterval(() => {
        tries++;
        try {
          const win = iframe.contentWindow as (Window & { __twin?: { cy?: any } }) | null;
          const cy = win?.__twin?.cy;
          if (cy && !boundRef.current) {
            boundRef.current = true;
            cy.on("tap", "node", (evt: any) => {
              const d = evt.target?.data?.() ?? {};
              setFocus({ id: String(d.id ?? ""), label: String(d.label ?? d.id ?? "node"), type: String(d.type ?? "node") });
              setChatOpen(true);
            });
            if (timer) { clearInterval(timer); timer = null; }
          }
        } catch { /* keep polling */ }
        if (tries > 40 && timer) { clearInterval(timer); timer = null; }
      }, 300);
    };

    iframe.addEventListener("load", onLoad);
    return () => { iframe.removeEventListener("load", onLoad); if (timer) clearInterval(timer); };
  }, []);

  return (
    <div className="flex flex-col h-full overflow-hidden" data-testid="twin-graph-page">
      <div
        className="px-3 py-2 border-b flex items-center gap-2 flex-shrink-0"
        style={{ borderColor: "var(--border-primary)", background: "var(--bg-primary)" }}
      >
        {onBack && (
          <button onClick={onBack} title="Back" data-testid="twin-graph-back"
            style={{ color: "var(--text-tertiary)", fontSize: 18, lineHeight: 1, background: "transparent", border: "none", cursor: "pointer" }}>←</button>
        )}
        <span className="text-sm font-medium flex-1 truncate" style={{ color: "var(--text-primary)" }}>
          Graph Explorer · photonic-design twin
        </span>
        <button
          data-testid="twin-graph-chat-toggle"
          onClick={() => setChatOpen((v) => !v)}
          style={{
            fontSize: 12, padding: "3px 11px", borderRadius: 6, cursor: "pointer",
            border: `1px solid ${chatOpen ? "#9775fa" : "var(--border-primary)"}`,
            background: chatOpen ? "color-mix(in srgb, #9775fa 20%, transparent)" : "transparent",
            color: chatOpen ? "var(--text-primary)" : "var(--text-tertiary)",
          }}
        >
          🤖 Ask the twin
        </button>
        <a href={EXPLORER_URL} target="_blank" rel="noreferrer" title="Open in a new tab"
          data-testid="twin-graph-popout" style={{ color: "var(--text-tertiary)", fontSize: 12 }}>↗ open</a>
      </div>
      <div className="flex-1 flex overflow-hidden">
        <iframe
          ref={iframeRef}
          src={EXPLORER_URL}
          title="Twin graph explorer"
          data-testid="twin-graph-iframe"
          style={{ flex: 1, minWidth: 0, height: "100%", border: "none" }}
        />
        {chatOpen && <TwinChat focus={focus} onClearFocus={() => setFocus(null)} onRefs={highlightRefs} onInspect={inspectNode} />}
      </div>
    </div>
  );
}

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
        onClick={(e) => { e.stopPropagation(); navigate("/twin-graph"); }}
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
