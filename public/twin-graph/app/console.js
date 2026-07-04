/* opencode console + graph-object selection bridge.

   Dormant on the static Cloud Run mirror; activates ONLY when the local Flask
   workbench is present (probes /api/state, like workbench.js). When active it:

   1. Docks a resizable opencode terminal (served by ttyd) at the bottom of the
      page, started on demand via POST /api/console/start.
   2. Bridges UI selections to the agent: clicking a NODE, an inspector PROPERTY
      row, or an EDGE injects a reference token into the running prompt
      ([node#id] / [property#id.key] / [edge#src__tgt__label]) via
      POST /api/console/inject -> opencode /tui/append-prompt — the same idea as
      pasting an image becoming [image#4] in Claude Code.

   Keeps explorer.js pure-render functions untouched: all wiring (extra cy
   listeners, delegated inspector clicks, the bottom dock DOM) lives here. */
(function (global) {
  "use strict";
  const API = "/api";
  // Never-throwing JSON read (#208): an empty/204 body or non-JSON error page must not raise
  // "Unexpected end of JSON input" and break the dock. Returns null instead.
  const safeJson = async (r) => { try { const t = await r.text(); return t ? JSON.parse(t) : null; } catch (_) { return null; } };

  function el(tag, attrs, html) {
    const e = document.createElement(tag);
    for (const k in (attrs || {})) e.setAttribute(k, attrs[k]);
    if (html != null) e.innerHTML = html;
    return e;
  }

  function twin() { return global.__twin; }
  function toast(m) { const t = twin() && twin().toast; if (t) t(m); }
  function config() { return (twin() && twin().config) || {}; }
  function nodeById(id) {
    const g = twin() && twin().data && twin().data.graph;
    return (g && (g.nodes || []).find((n) => n.id === id)) || null;
  }

  // ---- color + shape visual cues -----------------------------------------
  // One visual language shared by the popup header and the #console-refs chips:
  // a color dot (per node-type color) + a tiny shape glyph (per cytoscape shape).
  function nodeTypeColor(type) {
    return ((config().nodeTypes || {})[type] || {}).color || "#888";
  }
  function nodeTypeShape(type) {
    return ((config().nodeTypes || {})[type] || {}).shape || "ellipse";
  }
  // cytoscape shape name -> CSS-glyph class. Anything unmapped falls back to a circle.
  function glyphClass(cyShape) {
    switch (String(cyShape || "").toLowerCase()) {
      case "round-rectangle":
      case "roundrectangle":
      case "rectangle":      return "glyph-square";
      case "diamond":        return "glyph-diamond";
      case "hexagon":        return "glyph-hexagon";
      case "tag":            return "glyph-tag";
      case "ellipse":
      default:               return "glyph-circle";
    }
  }
  // build a 12px inline shape glyph element tinted with the given color
  function shapeGlyph(cyShape, color) {
    const g = el("span", { class: "glyph " + glyphClass(cyShape) });
    g.style.background = color;
    return g;
  }
  function colorDot(color) {
    const d = el("span", { class: "color-dot" });
    d.style.background = color;
    return d;
  }
  // edge color: exact label match in edgeStyles, else the base label (strip "(…)" suffix)
  function edgeColor(label) {
    const styles = config().edgeStyles || {};
    const st = styles[label] || styles[String(label).split(" (")[0]] || {};
    return st["line-color"] || st["target-arrow-color"] || "#3a4150";
  }

  // ---- token builders (compact token + short human label) ----------------
  // Compact tokens (the id IS readable; the agent expands the rest via the MCP resolver).
  // No verbose "(id · type)" suffix — it just repeats the id and bloats the prompt.
  function nodeToken(id) { return `[node#${id}]`; }
  function edgeToken(eid) { return `[edge#${eid}]`; }       // eid is source__target__label
  function propToken(nodeId, key) { return `[property#${nodeId}.${key}]`; }

  // Render assistant text with node#/edge#/property# tokens (bracketed OR bare) as CLICKABLE spans.
  // Pure (text -> html). Click is wired (delegated) to focusEntity, so an object in the chat reply
  // identifies itself in the graph — the cross-origin ttyd terminal can't do this, this same-origin
  // render can. property#<id>.<key> focuses the owning node. Unknown ids still render (focusEntity
  // toasts if it can't locate them), so freshly-PROPOSED edges are clickable too.
  function linkifyRefs(text) {
    const re = /\[?(node|edge|property)#([^\]\s)]+)\]?/g;   // id chars: not ] whitespace or )
    let out = "", last = 0, m;
    while ((m = re.exec(text)) !== null) {
      out += escHtml(text.slice(last, m.index));
      const kind = m[1];
      const id = kind === "property" ? m[2].split(".")[0] : m[2];   // property#node.key -> node
      const shown = m[0].replace(/^\[|\]$/g, "");                   // drop surrounding brackets in display
      out += `<span class="chat-ref chat-ref-${kind}" data-id="${escHtml(id)}" data-kind="${escHtml(kind)}"` +
             ` title="click to identify ${escHtml(id)} in the graph">${escHtml(shown)}</span>`;
      last = re.lastIndex;
    }
    return out + escHtml(text.slice(last));
  }

  // ---- inject into the running opencode prompt ---------------------------
  let _last = null;
  async function inject(token) {
    _last = token;
    try {
      const r = await fetch(API + "/console/inject", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: token + " " }),
      });
      if (r.ok) toast("→ console: " + token);
      else toast(token + " — start the console first");
    } catch (e) {
      toast("console inject failed: " + e.message);
    }
  }

  // ---- viewer-state reporting ---------------------------------------------
  // The mirror of the agent's get_viewer_state() MCP tool: whenever the user
  // changes selection or switches view, POST a small snapshot to the console
  // backend so the agent can "see what the user is looking at". Enabled whenever a
  // console backend answers /api/state (the local workbench AND the deployed
  // orchestrator both store it + serve it back to get_viewer_state); the pure
  // static explorer (no /api/state) stays dormant and never posts.
  let _vsTimer = null, _vsReport = false, _lastTapId = null;
  async function _detectBackend() {
    try { _vsReport = (await fetch(API + "/state")).ok; } catch (_) { _vsReport = false; }
  }
  function _viewerSnapshot() {
    const t = twin(), cy = t && t.cy;
    if (!cy) return null;
    let sel = null;
    // prefer cytoscape's real selection; in the harness $(":selected") finds nothing,
    // so fall back to the id of the most recently tapped node.
    try { const s = cy.$ ? cy.$(":selected") : null; if (s && s.length) sel = { kind: "node", id: s[0].id() }; } catch (_) {}
    if (!sel && _lastTapId) sel = { kind: "node", id: _lastTapId };
    const tab = document.querySelector(".view-tab.active");
    const view = (tab && tab.dataset && tab.dataset.view) || "graph";
    const insp = document.getElementById("inspector");
    return { current_view: view, selected: sel,
             inspector_open_id: insp ? (insp.dataset.current || null) : null };
  }
  function _reportViewerState() {
    if (!_vsReport) return;
    if (_vsTimer) clearTimeout(_vsTimer);
    _vsTimer = setTimeout(() => {
      const snap = _viewerSnapshot();
      if (!snap) return;
      fetch(API + "/console/viewer-state", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(snap),
      }).catch(() => {});
    }, 400);  // debounce rapid clicks / tab switches
  }

  // ---- bottom dock -------------------------------------------------------
  function buildDock() {
    const dock = el("div", { id: "console-dock" });
    dock.innerHTML =
      `<div id="console-bar">
         <span id="console-grip" title="drag to resize"></span>
         <span class="console-title">⌨ opencode console</span>
         <span id="console-status" class="console-dot down" title="stopped"></span>
         <span class="console-hint">click a node · property · edge to send it →</span>
         <span class="spacer"></span>
         <button id="console-copy" title="copy the agent's last reply to the clipboard" style="display:none">📋 copy reply</button>
         <button id="console-start">Start</button>
         <a id="console-open" href="#" target="_blank" style="display:none">open ↗</a>
         <button id="console-collapse" title="collapse">▾</button>
       </div>
       <div id="console-refs-row" style="display:none">
         <span class="refs-row-label">↳ chat referenced — click to focus in the graph:</span>
         <span id="console-refs" title="entities the last reply referenced — click to focus"></span>
       </div>
       <!-- same-origin render of the latest assistant reply: the node#/edge#/property# tokens are
            CLICKABLE here (the cross-origin ttyd terminal below cannot wire them to the graph) -->
       <div id="console-reply" style="display:none" title="latest reply — click any node#/edge# to identify it in the graph"></div>
       <div id="console-body">
         <div id="console-placeholder">
           Console not started. <b>Start</b> launches a local opencode terminal here.
           Selecting a graph object injects a <code>[node#…]</code> token into its prompt.
         </div>
       </div>`;
    return dock;
  }

  function mountDock() {
    const view = document.getElementById("view-graph");
    if (!view || document.getElementById("console-dock")) return;
    // IMPORTANT: do NOT reparent #cy or flip #view-graph's flex direction — doing so
    // breaks cytoscape's on-screen canvas render (graph goes blank in real browsers).
    // Instead, mirror the existing What-If/3D-Scene/Feedback overlays: append the dock
    // as an absolute-positioned bottom panel and reserve its height via CSS padding-bottom
    // on #view-graph. cytoscape then only sees a routine resize, which it handles fine.
    const dock = buildDock();
    view.appendChild(dock);
    view.classList.add("has-dock");
    // #cy's available height shrank (padding) — let cytoscape pick up the new size + re-fit.
    // Defer past the reflow and the explorer's ~500ms layout animation.
    try {
      const cy = twin() && twin().cy;
      if (cy) {
        // use the explorer's CANONICAL refit (visible elements, the layout padding) so the
        // post-dock camera matches every later view fit — a private fit(45) here made the
        // boot camera differ from each return (boot-parity e2e A4).
        const refit = () => { try { cy.resize(); (twin().refit || (() => cy.fit(undefined, 45)))(); } catch (_) {} };
        requestAnimationFrame(refit);
        setTimeout(refit, 800);
      }
    } catch (_) {}
    wireDock(dock);
  }

  function wireDock(dock) {
    const body = dock.querySelector("#console-body");
    const grip = dock.querySelector("#console-grip");
    const startBtn = dock.querySelector("#console-start");
    const openLink = dock.querySelector("#console-open");
    const collapse = dock.querySelector("#console-collapse");
    const statusDot = dock.querySelector("#console-status");
    const root = document.documentElement;

    grip.addEventListener("mousedown", (e) => {                 // resize (reuse --insp-w idea)
      e.preventDefault();
      // A full-viewport transparent shield captures the mouse for the WHOLE drag. Without it,
      // the ttyd <iframe> in #console-body swallows mousemove/mouseup the moment the cursor
      // crosses into it — which happens when SHRINKING (cursor moves down, toward the terminal),
      // so the drag froze and the console could only ever grow. Expanding worked only because the
      // cursor moved UP over the graph (parent DOM). The shield keeps every event on the parent.
      const shield = el("div", { id: "console-drag-shield" });
      shield.style.cssText = "position:fixed;inset:0;z-index:9999;cursor:ns-resize;";
      document.body.appendChild(shield);
      const move = (ev) => {
        const h = Math.min(640, Math.max(120, window.innerHeight - ev.clientY));
        root.style.setProperty("--console-h", h + "px");
        try { twin().cy.resize(); } catch (_) {}
      };
      const up = () => {
        document.removeEventListener("mousemove", move);
        document.removeEventListener("mouseup", up);
        try { shield.remove(); } catch (_) {}
        // settle the camera to the final size (parity with collapse's refit)
        try { twin().cy.resize(); (twin().refit || (() => twin().cy.fit(undefined, 45)))(); } catch (_) {}
      };
      document.addEventListener("mousemove", move);
      document.addEventListener("mouseup", up);
    });

    collapse.onclick = () => {
      const collapsed = dock.classList.toggle("collapsed");
      // keep #view-graph's reserved padding in sync so the graph reclaims the space
      const view = document.getElementById("view-graph");
      if (view) view.classList.toggle("console-collapsed", collapsed);
      collapse.textContent = collapsed ? "▴" : "▾";
      try { twin().cy.resize(); (twin().refit || (() => twin().cy.fit(undefined, 45)))(); } catch (_) {}
    };

    // #9: expose an open-dock hook so the Fleet panel's per-session "⌨ terminal" button can
    // jump to the console (expands it if collapsed, scrolls it into view).
    global.__console = global.__console || {};
    global.__console.open = () => {
      if (dock.classList.contains("collapsed")) collapse.onclick();
      try { dock.scrollIntoView({ block: "end", behavior: "smooth" }); } catch (_) {}
    };

    function setRunning(state, opts) {
      // Two backends, two shapes. Multi-user orchestrator: a per-user `term_url` (already
      // login-gated + routed to THIS user's sandbox). Single-user workbench: opencode/ttyd
      // booleans + a direct `ttyd_url`. Prefer term_url. `logged_in:false` (orchestrator
      // only — the workbench never sets it) gates the dock behind sign-in.
      opts = opts || {};
      if (state.logged_in === false) {
        statusDot.className = "console-dot down";
        statusDot.title = "sign in";
        startBtn.style.display = "none";
        openLink.style.display = "none";
        if (!body.querySelector("#console-signin")) {
          body.innerHTML =
            `<div id="console-signin" class="console-placeholder">Sign in to use your ` +
            `private console. <a href="/auth/google/login">Sign in with Google</a></div>`;
        }
        return;
      }
      const termUrl = state.term_url || state.ttyd_url;
      const up = state.term_url ? true : !!(state.opencode && state.ttyd);
      const hasFrame = !!body.querySelector("iframe");
      // Two attach policies, keyed on the backend shape:
      //  • single-user workbench (opencode/ttyd booleans + ttyd_url, no term_url): the terminal
      //    is always-on, so a status poll that reports up AUTO-MOUNTS the iframe.
      //  • multi-user orchestrator (per-user `term_url`): the private sandbox ATTACHES on an
      //    explicit Start (opts.mount) and then STAYS attached. A background poll reports `up`
      //    (so the dot stays green and a started dock never reverts to 'stopped') but must NOT
      //    auto-mount a returning user's live sandbox without a click — that keeps Start
      //    clickable on load and avoids a surprise cross-origin iframe. Once a frame exists the
      //    poll keeps it running and can never tear it down.
      const isOrchestrator = !!state.term_url;
      const attached = up && !!termUrl && (opts.mount || hasFrame || !isOrchestrator);
      statusDot.className = "console-dot " + (up ? "up" : "down");
      statusDot.title = up ? "running" : "stopped";
      startBtn.style.display = attached ? "none" : "";
      openLink.style.display = attached ? "" : "none";
      if (attached) {
        openLink.href = termUrl;
        if (!hasFrame) {
          // #85: delegate clipboard Permissions-Policy to the cross-origin ttyd iframe, else
          // xterm.js's copy-on-select calls navigator.clipboard.writeText() which is BLOCKED in
          // a cross-origin frame without this — the terminal flashes "copied" but the system
          // clipboard stays empty. clipboard-read enables paste too.
          body.innerHTML =
            `<iframe id="console-iframe" src="${termUrl}" title="opencode console"` +
            ` allow="clipboard-read; clipboard-write"></iframe>`;
        }
      }
    }

    async function poll() {
      try { const r = await fetch(API + "/console/status"); if (r.ok) { const j = await safeJson(r); if (j) setRunning(j); } }
      catch (_) {}
    }

    startBtn.onclick = async () => {
      startBtn.disabled = true; startBtn.textContent = "starting…";
      try {
        const r = await fetch(API + "/console/start", { method: "POST" });
        const j = (await safeJson(r)) || {};
        if (!r.ok) {
          body.innerHTML =
            `<div id="console-placeholder">${(j.error || "failed to start")}` +
            (j.hint ? `<br><code>${j.hint}</code>` : "") + `</div>`;
        } else { setRunning(j, { mount: true }); }   // explicit Start -> attach the terminal now
      } catch (e) {
        body.innerHTML = `<div id="console-placeholder">start failed: ${e.message}</div>`;
      } finally { startBtn.disabled = false; startBtn.textContent = "Start"; }
    };

    poll();
    setInterval(poll, 4000);
  }

  // ---- popup field-picker ------------------------------------------------
  // Left-clicking a node/edge no longer auto-injects; it opens a small floating
  // card anchored near the clicked element, listing the entity's fields. Each
  // field row injects [property#id.key]; a footer button references the whole
  // node/edge. The right inspector (explorer.js show()) still updates in parallel
  // — this popup is ADDITIVE.
  let _popup = null;

  function closePopup() {
    if (_popup) { try { _popup.remove(); } catch (_) {} _popup = null; }
    document.removeEventListener("mousedown", _onDocDown, true);
    document.removeEventListener("keydown", _onKey, true);
  }
  function _onDocDown(e) {
    if (_popup && !_popup.contains(e.target)) closePopup();
  }
  function _onKey(e) {
    if (e.key === "Escape") closePopup();
  }

  // place the popup near (rx, ry) — coordinates relative to the #cy box — clamped
  // to the viewport so it never spills off-screen.
  function positionPopup(card, rx, ry) {
    const cyBox = document.getElementById("cy");
    const base = cyBox ? cyBox.getBoundingClientRect() : { left: 0, top: 0 };
    let x = base.left + rx + 14;     // a touch to the right of the element
    let y = base.top + ry + 14;
    card.style.left = "0px"; card.style.top = "0px";
    document.body.appendChild(card);
    const w = card.offsetWidth || 240, h = card.offsetHeight || 200;
    const maxX = window.innerWidth - w - 8, maxY = window.innerHeight - h - 8;
    x = Math.max(8, Math.min(x, maxX));
    y = Math.max(8, Math.min(y, maxY));
    card.style.left = x + "px";
    card.style.top = y + "px";
  }

  function openPopup(card, rx, ry) {
    closePopup();
    _popup = card;
    positionPopup(card, rx, ry);
    // defer listener install so THIS opening tap doesn't immediately close it
    setTimeout(() => {
      document.addEventListener("mousedown", _onDocDown, true);
      document.addEventListener("keydown", _onKey, true);
    }, 0);
  }

  function popupHeader(glyphEl, dotEl, titleHtml) {
    const head = el("div", { class: "popup-head" });
    if (dotEl) head.appendChild(dotEl);
    if (glyphEl) head.appendChild(glyphEl);
    const t = el("span", { class: "popup-title" }, titleHtml);
    head.appendChild(t);
    const x = el("button", { class: "popup-x", type: "button", title: "close" }, "✕");
    x.addEventListener("click", closePopup);
    head.appendChild(x);
    return head;
  }

  function escHtml(s) {
    return String(s).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
  }

  // ---- quick graph actions (one-click, context-dependent) — issue #7 ----------
  // Surfaces the same things the agent can do (focus/highlight/filter) as one-click
  // affordances at the point of click, PLUS an "ask agent" that injects a context
  // prompt so the opencode session can propose+apply actions via its graph-control tools.
  function _isolateNeighborhood(id) {
    const cy = twin() && twin().cy; if (!cy) return;
    const n = cy.$("#" + CSS.escape(id)); if (!n.nonempty()) return;
    const keep = n.closedNeighborhood();
    cy.batch(() => { cy.elements().hide(); keep.show(); });
    try { cy.animate({ fit: { eles: keep, padding: 50 }, duration: 350 }); } catch (_) {}
  }
  function _resetView() {
    const cy = twin() && twin().cy; if (!cy) return;
    clearReferenced(cy);
    cy.batch(() => cy.elements().show());
    try { cy.animate({ fit: { eles: cy.elements(), padding: 45 }, duration: 350 }); } catch (_) {}
  }
  function actBtn(label, title, fn) {
    const b = el("button", { class: "popup-act", type: "button", title }, label);
    b.addEventListener("click", fn);
    return b;
  }
  // Build the quick-actions strip. kind: 'node' (entity = node data) | 'edge' (entity = cy edge).
  function quickActions(kind, entity) {
    const cy = twin() && twin().cy;
    const wrap = el("div", { class: "popup-actions" });
    if (!cy) return wrap;
    if (kind === "node") {
      const id = entity.id, type = entity.type || "";
      wrap.appendChild(actBtn("⊙ focus", "center + zoom to this node",
        () => { focusEntity(id); closePopup(); }));
      wrap.appendChild(actBtn("✷ highlight", "halo this node + its neighbours", () => {
        clearReferenced(cy);
        cy.$("#" + CSS.escape(id)).closedNeighborhood().addClass("referenced");
        closePopup(); toast("highlighted " + id + " + neighbours");
      }));
      wrap.appendChild(actBtn("⛶ isolate", "show only this node + its neighbours",
        () => { _isolateNeighborhood(id); closePopup(); toast("isolated " + id); }));
      // context-dependent: a requirement → halo what verifies / decomposes it
      if (type === "requirement") {
        wrap.appendChild(actBtn("✔ tests", "halo what verifies / owns this requirement", () => {
          clearReferenced(cy);
          const n = cy.$("#" + CSS.escape(id));
          n.connectedEdges().connectedNodes().addClass("referenced");
          n.addClass("referenced");
          closePopup(); toast("highlighted verifiers of " + id);
        }));
      }
      wrap.appendChild(actBtn("✦ ask agent", "ask the chat to suggest + apply actions for this node",
        () => { inject(`Suggest and apply useful graph actions for ${nodeToken(id)}.`); closePopup(); }));
    } else {  // edge
      wrap.appendChild(actBtn("⛶ isolate", "show only this relationship", () => {
        clearReferenced(cy);
        cy.batch(() => { cy.elements().hide(); entity.show(); entity.connectedNodes().show(); });
        try { cy.animate({ fit: { eles: entity.connectedNodes(), padding: 60 }, duration: 350 }); } catch (_) {}
        closePopup();
      }));
      wrap.appendChild(actBtn("✷ highlight", "halo this relationship", () => {
        clearReferenced(cy);
        entity.addClass("referenced"); entity.connectedNodes().addClass("referenced");
        closePopup();
      }));
    }
    wrap.appendChild(actBtn("↺ reset", "show all + clear highlights",
      () => { _resetView(); closePopup(); }));
    return wrap;
  }

  function openNodePopup(node, rx, ry) {
    const id = node.id, type = node.type || "";
    const card = el("div", { class: "graph-popup" });
    const dot = colorDot(nodeTypeColor(type));
    const glyph = shapeGlyph(nodeTypeShape(type), nodeTypeColor(type));
    card.appendChild(popupHeader(glyph, dot,
      `${escHtml(id)} <span class="popup-sub">· ${escHtml(type)}</span>`));

    const list = el("div", { class: "popup-body" });
    const props = node.props || [];
    if (props.length) {
      props.forEach(([k, v]) => {
        const row = el("div", { class: "popup-row", role: "button", tabindex: "0" });
        row.innerHTML =
          `<span class="popup-k">${escHtml(k)}</span>` +
          `<span class="popup-v">${escHtml(v)}</span><span class="popup-chevron">›</span>`;
        row.addEventListener("click", () => {
          inject(propToken(id, k));
          closePopup();
          toast("→ field " + k);
        });
        list.appendChild(row);
      });
    } else {
      list.appendChild(el("div", { class: "popup-empty" }, "no fields"));
    }
    card.appendChild(list);
    card.appendChild(quickActions("node", node));

    const foot = el("div", { class: "popup-foot" });
    const refBtn = el("button", { class: "popup-ref", type: "button" }, "＋ reference node");
    refBtn.addEventListener("click", () => { inject(nodeToken(id)); closePopup(); });
    foot.appendChild(refBtn);
    card.appendChild(foot);

    openPopup(card, rx, ry);
  }

  function openEdgePopup(edge, rx, ry) {
    const eid = edge.id();
    const src = edge.source().id(), tgt = edge.target().id();
    const label = edge.data("label") || "";
    const card = el("div", { class: "graph-popup" });
    const col = edgeColor(label);
    const glyph = el("span", { class: "glyph glyph-line" });
    glyph.style.background = col;
    card.appendChild(popupHeader(glyph, colorDot(col),
      `${escHtml(src)} <span class="popup-sub">—${escHtml(label)}→</span> ${escHtml(tgt)}`));

    const list = el("div", { class: "popup-body" });
    // optional: reference the endpoint nodes too
    [["reference source node", src], ["reference target node", tgt]].forEach(([txt, nid]) => {
      if (!nodeById(nid)) return;
      const row = el("div", { class: "popup-row", role: "button", tabindex: "0" });
      row.innerHTML = `<span class="popup-k">${escHtml(txt)}</span>` +
                      `<span class="popup-v">${escHtml(nid)}</span><span class="popup-chevron">›</span>`;
      row.addEventListener("click", () => { inject(nodeToken(nid)); closePopup(); });
      list.appendChild(row);
    });
    card.appendChild(list);
    card.appendChild(quickActions("edge", edge));

    const foot = el("div", { class: "popup-foot" });
    const refBtn = el("button", { class: "popup-ref", type: "button" }, "＋ reference edge");
    refBtn.addEventListener("click", () => { inject(edgeToken(eid)); closePopup(); });
    foot.appendChild(refBtn);
    card.appendChild(foot);

    openPopup(card, rx, ry);
  }

  // ---- selection bridge --------------------------------------------------
  function wireBridge() {
    const cy = twin().cy;
    // viewer-state: report selection + view changes to the orchestrator (deployed
    // console only). This delegated tap fires on any node/edge tap; capture the
    // tapped element id so the snapshot's `selected` is correct even before
    // cy.$(":selected") updates. Registered FIRST so the snapshot is taken on
    // every tap independent of the popup handlers below. (3-arg delegated form so
    // it both matches real cytoscape and the minimal headless test harness.)
    cy.on("tap", "node, edge", (e) => {
      try { const tgt = e && e.target; if (tgt && tgt.id) _lastTapId = tgt.id(); } catch (_) {}
      _reportViewerState();
    });
    // a deselect (e.g. background tap clearing the selection) -> drop `selected`
    // and re-report. `unselect` lives in its own bucket, so it never collides with
    // the flattened `tap` dispatch in the headless harness.
    cy.on("unselect", "node, edge", () => { _lastTapId = null; _reportViewerState(); });

    // NODE / EDGE taps open a popup field-picker (was: immediate auto-inject).
    // Bodies are wrapped so a handler can never throw out of cytoscape's event
    // dispatch (which would stall the tap pipeline / break later listeners).
    cy.on("tap", "node", (e) => {
      try {
        try { _lastTapId = e.target.id(); } catch (_) {}
        const node = nodeById(e.target.id());
        if (!node) return;
        const rp = e.target.renderedPosition();
        openNodePopup(node, rp.x, rp.y);
      } catch (err) { console.warn("[console] node tap failed:", err); }
    });
    cy.on("tap", "edge", (e) => {
      try {
        const rp = e.target.renderedMidpoint ? e.target.renderedMidpoint() : e.target.renderedPosition();
        openEdgePopup(e.target, rp.x, rp.y);
      } catch (err) { console.warn("[console] edge tap failed:", err); }
    });

    // property rows: delegated click on the inspector (survives show() re-renders)
    const insp = document.getElementById("inspector");
    if (insp && !insp.__consoleWired) {
      insp.__consoleWired = true;
      insp.addEventListener("click", (e) => {
        const tr = e.target.closest && e.target.closest("table.props tr");
        if (!tr) return;
        const kEl = tr.querySelector("td.k");
        const nodeId = insp.dataset.current;
        if (!kEl || !nodeId) return;
        const key = kEl.textContent.trim();
        // Only inject for a row that is a REAL prop of this node — many inspector
        // rows reuse table.props for computed/derived/header cells (literature
        // "our Q", sensitivity headers) that resolve to {error}. Gate on node.props
        // so a click on those is ignored rather than sending a dead token.
        const node = twin() && twin().data.graph.nodes.find((n) => n.id === nodeId);
        const prop = node && (node.props || []).find((p) => p[0] === key);
        if (!prop) return;
        inject(propToken(nodeId, key, prop[1]));
      });
    }

    // a view-tab switch changes current_view -> re-report after the .active flips
    document.querySelectorAll(".view-tab").forEach((b) =>
      b.addEventListener("click", () => setTimeout(_reportViewerState, 50)));
  }

  // ---- highlight-on-response ---------------------------------------------
  // After each agent reply, poll /api/console/referenced and pulse exactly the
  // nodes/edges that reply touched — closing the loop the selection bridge opened
  // (click sends in; reply highlights back). Additive to the dormant-on-mirror
  // behavior: it only runs once the dock has mounted (i.e. the backend is present).
  let _lastMsgId = undefined;     // undefined = never polled; null = polled, no reply yet

  function installRefStyle(cy) {
    // Append (don't replace) a cytoscape style rule for the .referenced class: a
    // bright amber halo on nodes and a thick amber stroke on edges. cy.style() here
    // EXTENDS the existing stylesheet — explorer.js's rules stay intact.
    if (cy.__refStyleInstalled) return;
    cy.__refStyleInstalled = true;
    try {
      cy.style()
        .selector("node.referenced").style({
          "border-width": 4, "border-color": "#fab005",
          "border-opacity": 1, "overlay-color": "#fab005",
          "overlay-opacity": 0.18, "overlay-padding": 6,
        })
        .selector("edge.referenced").style({
          "line-color": "#fab005", "target-arrow-color": "#fab005",
          "source-arrow-color": "#fab005", "width": 4, "opacity": 1, "z-index": 99,
        })
        .update();
    } catch (e) { console.warn("[console] referenced style install failed:", e); }
  }

  function clearReferenced(cy) {
    try { cy.elements(".referenced").removeClass("referenced"); } catch (_) {}
  }

  function focusEntity(id) {
    // bidirectional: chip → inspector + center the element in the graph.
    try { twin().show(id); } catch (_) {}
    const cy = twin() && twin().cy;
    if (!cy) return;
    try {
      // The object is almost always present but FOLDED inside a collapsed type-group box
      // (the boot view groups, it doesn't hide). reveal() expands JUST that box in place so the
      // node becomes addressable — without it the old code got an empty selection and the pan
      // silently no-op'd / drifted to blank. Mirrors the agent focus_node path (resolveTarget).
      let ele = cy.$("#" + CSS.escape(id));
      if (ele.empty() && twin().reveal) ele = twin().reveal(id);
      if (ele && ele.nonempty()) {
        cy.elements().unselect();
        ele.select();
        cy.animate({ center: { eles: ele }, zoom: Math.max(cy.zoom(), 1.1) }, { duration: 350 });
      } else {
        toast("can't locate " + id + " in this view");   // never pan to empty space
      }
    } catch (_) {}
  }

  function renderRefChips(refs) {
    const strip = document.getElementById("console-refs");
    if (!strip) return;
    strip.innerHTML = "";
    // the whole prominent row (label + chips) is shown ONLY when the last reply referenced
    // something — otherwise it collapses so the dock doesn't carry a dead empty bar.
    const row = document.getElementById("console-refs-row");
    if (row) row.style.display = (refs && refs.length) ? "" : "none";
    if (!refs || !refs.length) return;
    refs.forEach((r) => {
      const isEdge = r.kind === "edge";
      const labelTxt = isEdge ? (r.id.split("__")[2] || r.id) : r.id;
      const chip = el("button", { class: "ref-chip", "data-id": r.id,
                                  title: "focus " + r.kind + " " + r.id, type: "button" });
      // color/shape glyph so chip + graph share one visual language
      if (isEdge) {
        const col = edgeColor(r.id.split("__")[2] || "");
        const g = el("span", { class: "glyph glyph-line" });
        g.style.background = col;
        chip.appendChild(g);
        chip.style.borderColor = col; chip.style.color = col;
      } else {
        const node = nodeById(r.id);
        const type = node ? node.type : "";
        chip.appendChild(colorDot(nodeTypeColor(type)));
        chip.appendChild(shapeGlyph(nodeTypeShape(type), nodeTypeColor(type)));
      }
      chip.appendChild(el("span", { class: "ref-chip-label" }, escHtml(labelTxt)));
      chip.addEventListener("click", () => { focusEntity(r.id); toast("focus " + r.id); });
      strip.appendChild(chip);
    });
  }

  function applyReferenced(cy, refs) {
    clearReferenced(cy);
    (refs || []).forEach((r) => {
      // a chat-mentioned node may be folded inside a collapsed group — reveal it in place
      const el = resolveTarget(cy, r.id);
      if (el && el.nonempty()) el.addClass("referenced");
    });
    renderRefChips(refs);
    if (refs && refs.length) toast("↳ highlighted " + refs.length + " referenced");
  }

  // ---- agent graph-control (the mirror of the selection bridge) ----------
  // The agent's MCP tools (highlight_nodes/focus_node/filter_node_types/set_layout/…)
  // POST commands to /api/console/control; we poll + drain them and apply each to the
  // SAME cytoscape instance, reusing the .referenced halo so an agent highlight looks
  // identical to a highlight-on-response one. Additive: no explorer.js function changes.

  // Minimal layout opts mirroring explorer.js layoutOpts (which is closure-scoped and
  // not reachable from here). Covers the same five names the toolbar offers.
  function controlLayoutOpts(name, cy) {
    const o = { name: name, animate: true, animationDuration: 500, padding: 50 };
    if (name === "breadthfirst") {
      o.directed = true; o.spacingFactor = 1.3;
      try { const root = cy.nodes('[ntype="system"]')[0]; if (root) o.roots = [root.id()]; } catch (_) {}
    }
    if (name === "cose") Object.assign(o,
      { idealEdgeLength: 110, nodeRepulsion: 16000, gravity: 0.25, numIter: 2000, nodeOverlap: 24 });
    if (name === "concentric") {
      o.concentric = (e) => ({ system: 6, subsystem: 5, requirement: 4, model_run: 3,
                               vvuq: 2, test: 2, artifact: 1 }[e.data("ntype")] || 1);
      o.levelWidth = () => 1;
    }
    return o;
  }

  // undo any agent type-filter: show every node + edge again, re-check the legend boxes
  function clearTypeFilter(cy) {
    try { cy.nodes().style("display", "element"); cy.edges().style("display", "element"); } catch (_) {}
    try { document.querySelectorAll("#legend input[data-t]").forEach((cb) => { cb.checked = true; }); } catch (_) {}
  }

  function applyTypeFilter(cy, types) {
    const set = new Set((types || []).map(String));
    if (!set.size) { clearTypeFilter(cy); toast("filter cleared — all node types shown"); return; }
    try {
      cy.nodes().forEach((n) => {
        n.style("display", set.has(String(n.data("ntype"))) ? "element" : "none");
      });
      // hide edges that touch a hidden node; show the rest
      cy.edges().forEach((e) => {
        const vis = e.source().style("display") !== "none" && e.target().style("display") !== "none";
        e.style("display", vis ? "element" : "none");
      });
      // keep the left-rail legend checkboxes consistent (optional, best-effort)
      document.querySelectorAll("#legend input[data-t]").forEach((cb) => {
        cb.checked = set.has(cb.dataset.t);
      });
    } catch (_) {}
    toast("agent filtered to: " + [...set].join(", "));
  }

  // a target may be folded inside a collapsed group box — reveal expands JUST that box, in place
  // (fixed geographic anchors: no global relayout), so agent commands never silently no-op.
  function resolveTarget(cy, id) {
    if (!id) return null;
    try {
      let el = cy.$("#" + CSS.escape(id));
      if (el.empty() && twin() && twin().reveal) el = twin().reveal(id);
      return el;
    } catch (_) { return null; }
  }

  // open_link resolution: accept ANY node id and find the matching node — that carries a `link`
  // prop — in the FULL graph data (props live there, not on the cytoscape element). Fully generic:
  // no node-type gate, no hardcoded id/url map. The open target is the node's own `link` prop.
  function resolveLinkNode(ref) {
    if (!ref) return null;
    const want = String(ref).trim();
    const g = twin() && twin().data && twin().data.graph;
    const nodes = (g && g.nodes) || [];
    const hasLink = (n) => (n.props || []).some((p) => p[0] === "link" && p[1]);
    // exact id, then case-insensitive id — gated only to nodes that actually carry a link
    return nodes.find((n) => hasLink(n) && n.id === want)
        || nodes.find((n) => hasLink(n) && n.id.toUpperCase() === want.toUpperCase())
        || null;
  }

  function nodeProp(node, key) {
    const p = (node && node.props || []).find((x) => x[0] === key);
    return p ? p[1] : "";
  }

  // Focus a node in cytoscape AND open its `link` in the browser. Generic: works for ANY node
  // that carries a `link` prop (a worked-design deep-link, an external page, …) — the open target
  // is read from the node's own `link` prop, so there is no hardcoded mapping here.
  function openNodeLink(cy, args) {
    const node = resolveLinkNode(args.id || args.name || args.ref);
    if (!node) { toast("agent: no linkable node '" + (args.id || args.name || args.ref || "") + "'"); return; }
    // (a) focus/select the node (same path focus_node uses)
    const el = resolveTarget(cy, node.id);
    if (el && el.nonempty()) {
      try { twin().show(node.id); } catch (_) {}
      cy.elements().unselect(); el.select();
      const hood = el.closedNeighborhood().not("[?isGroup]").not(".cy-expand-collapse-meta-edge");
      cy.fit(hood.nonempty() ? hood : el, 80);
      if (cy.zoom() > 2.5) cy.zoom({ level: 2.5, position: el.position() });
    }
    // (b) open the node's link (data-driven, no hardcoded url)
    const link = nodeProp(node, "link");
    if (!link) { toast("agent focused " + node.id + " (no link)"); return; }
    // default: new tab (keeps the graph view alive); same_tab navigates in place.
    if (args.same_tab) { global.location.href = link; }
    else { try { global.open(link, "_blank", "noopener"); } catch (_) { global.location.href = link; } }
    toast("agent opened link for " + node.id);
  }

  function applyControlCommand(cy, cmd) {
    const a = cmd && cmd.action, args = (cmd && cmd.args) || {};
    if (!a) return;
    try {
      if (a === "highlight_nodes" || a === "highlight_edges") {
        const ids = args.ids || [];
        let n = 0;
        ids.forEach((id) => {
          const el = resolveTarget(cy, id);
          if (el && el.nonempty()) { el.addClass("referenced"); n++; }
        });
        toast("agent highlighted " + n);
      } else if (a === "focus_node") {
        const id = args.id;
        const el = resolveTarget(cy, id);
        if (el && el.nonempty()) {
          try { twin().show(id); } catch (_) {}
          cy.elements().unselect(); el.select();
          // synchronous fit — cy.animate drives the camera via requestAnimationFrame,
          // which doesn't tick in headless/background tabs (the camera would never move
          // there). Instant fit is robust everywhere and deterministic to test.
          // GROUPED graph: the raw neighborhood reaches far-away collapsed GROUP BOXES via
          // meta-edges — fitting those pans/zooms to a huge wrong region. Fit only the REAL
          // local neighborhood, and clamp the single-node overshoot to a readable zoom.
          const hood = el.closedNeighborhood().not("[?isGroup]").not(".cy-expand-collapse-meta-edge");
          cy.fit(hood.nonempty() ? hood : el, 80);
          if (cy.zoom() > 2.5) cy.zoom({ level: 2.5, position: el.position() });
          toast("agent focused " + id);
        }
      } else if (a === "clear_highlights") {
        clearReferenced(cy); clearTypeFilter(cy); renderRefChips([]);
        toast("agent cleared highlights");
      } else if (a === "filter_node_types") {
        applyTypeFilter(cy, args.types || []);
      } else if (a === "set_layout") {
        const name = args.name || "cose";
        try { cy.layout(controlLayoutOpts(name, cy)).run(); toast("agent set layout: " + name); } catch (_) {}
      } else if (a === "open_link" || a === "open_exercise" || a === "launch_exercise") {
        // Generic: focus the node AND open its `link` prop in the browser. (open_exercise /
        // launch_exercise are kept as backward-compatible aliases for older drained commands.)
        openNodeLink(cy, args);
      }
    } catch (e) { console.warn("[console] control apply failed:", a, e); }
  }

  async function pollControl(cy) {
    try {
      const r = await fetch(API + "/console/control");
      if (!r.ok) return;
      const j = (await safeJson(r)) || {};
      (j.commands || []).forEach((cmd) => applyControlCommand(cy, cmd));
    } catch (_) { /* workbench down → no-op */ }
  }

  function startResponsePolling() {
    const cy = twin() && twin().cy;
    if (!cy) return;
    installRefStyle(cy);
    // #89: ttyd's in-terminal copy is unreliable; offer a "copy reply" button that copies the
    // agent's latest reply via the PARENT page's clipboard (top-level, same-origin, secure → works).
    let _lastReply = "";
    const copyBtn = document.getElementById("console-copy");
    if (copyBtn && !copyBtn.__wired) {
      copyBtn.__wired = true;
      copyBtn.addEventListener("click", async () => {
        if (!_lastReply) return;
        try { await navigator.clipboard.writeText(_lastReply); toast("copied reply to clipboard"); }
        catch (e) { toast("copy failed: " + (e && e.name || "error")); }
      });
    }

    // A node#/edge#/property# token clicked in the same-origin reply IDENTIFIES that object in the
    // graph (focusEntity centers + selects it — nodes and edges both). This is what the cross-origin
    // ttyd terminal cannot do; the same-origin reply render can.
    const _replyEl = document.getElementById("console-reply");
    if (_replyEl && !_replyEl.__refWired) {
      _replyEl.__refWired = true;
      _replyEl.addEventListener("click", (ev) => {
        const ref = ev.target.closest(".chat-ref");
        if (!ref) return;
        const id = ref.getAttribute("data-id");
        focusEntity(id);
        toast("identify " + id + " in the graph");
      });
    }

    let inFlight = false;
    async function poll() {
      if (inFlight) return;
      inFlight = true;
      try {
        const r = await fetch(API + "/console/referenced");
        if (r.ok) {
          const j = (await safeJson(r)) || {};
          if (typeof j.reply_text === "string" && j.reply_text) {
            _lastReply = j.reply_text;                 // keep the latest reply for the copy button
            if (copyBtn) copyBtn.style.display = "";
            // FALLBACK render of the latest reply — only while the WC-32 SSE stream isn't active
            // (once /api/console/events streams, it owns #console-reply with the FULL conversation).
            const rp = document.getElementById("console-reply");
            if (rp && !window.__consoleES_active) { rp.innerHTML = linkifyRefs(j.reply_text); rp.style.display = ""; }
          }
          // react only when the assistant message CHANGES (a new reply landed)
          if (j.message_id !== _lastMsgId) {
            const catchUp = _lastMsgId === undefined;   // first poll: that reply is HISTORY
            _lastMsgId = j.message_id;
            if (j.message_id) {
              // A stale last reply must not RESTRUCTURE the boot view (reveal/halo/toast) —
              // it used to expand chat-mentioned group boxes so the first System Diagram
              // differed from every return. Catch-up keeps the chip strip informative only.
              if (catchUp) renderRefChips(j.referenced);
              else applyReferenced(cy, j.referenced);
            }
          }
        }
      } catch (_) { /* opencode down → leave current highlight as-is */ }
      // drain + apply any agent graph-control commands (highlight/focus/filter/layout)
      await pollControl(cy);
      inFlight = false;
    }
    poll();
    setInterval(poll, 2000);

    // WC-32: stream the FULL conversation same-origin via opencode's SSE relay (/api/console/events).
    // Each `chat` frame renders with clickable node#/edge#/property# tokens → focusEntity — the
    // cross-origin ttyd terminal can't wire its tokens to the graph, this same-origin render can.
    function startEventStream() {
      if (window.__consoleES) return;                            // one stream per dock
      let es;
      try { es = new EventSource(API + "/console/events"); } catch (_) { return; }
      window.__consoleES = es;
      const panel = document.getElementById("console-reply");
      es.addEventListener("chat", (ev) => {
        let m;
        try { m = JSON.parse(ev.data); } catch (_) { return; }
        if (!m || !m.text || !panel) return;
        if (!window.__consoleES_active) { panel.innerHTML = ""; window.__consoleES_active = true; }
        const div = document.createElement("div");
        div.className = "chat-msg chat-msg-" + (m.role || "");
        div.innerHTML = linkifyRefs(m.text);
        panel.appendChild(div);
        panel.style.display = "";
        panel.scrollTop = panel.scrollHeight;
      });
      es.onerror = () => {};                                     // EventSource auto-reconnects on close
    }
    startEventStream();
  }

  // ---- init --------------------------------------------------------------
  async function init() {
    // Gate: mount the dock whenever a console backend EXISTS. Distinguish a genuinely
    // absent endpoint (the static Cloud Run mirror returns 404 -> stay dormant) from one
    // that is present but auth-gated (the deployed orchestrator 302-redirects /api/state to
    // login when the session has expired). `redirect:"manual"` surfaces that 302 as an
    // opaqueredirect we can SEE, instead of following it cross-origin to Google — which
    // rejects the fetch and would wrongly look like "no backend", so the whole dock vanished.
    // On an auth-gated response we still mount, so the dock renders its built-in sign-in
    // prompt (setRunning's logged_in:false branch) rather than disappearing.
    let r;
    try { r = await fetch(API + "/state", { redirect: "manual" }); }
    catch (e) { return; }                                  // network/CORS -> no backend -> dormant
    const present = r.status === 200                       // 200: logged-in user or local workbench
      || r.type === "opaqueredirect"                       // 302 -> login (orchestrator, logged-out)
      || r.status === 401 || r.status === 403;             // explicit auth-gate
    // NB: a 204 (static-mirror /api stub) is deliberately NOT "present" — `r.ok` would be true for
    // 204, which used to mount the dock on the backendless mirror; gate on status===200 instead.
    if (!present) return;                                  // 404/204 (static mirror) -> stay dormant

    await new Promise((res) => {
      (function tick() { if (twin() && twin().cy) res(); else setTimeout(tick, 150); })();
    });

    // is a console backend present? (gates viewer-state reporting: workbench or deployed)
    try { await _detectBackend(); } catch (e) { console.warn("[console] backend detect failed:", e); }

    try { mountDock(); } catch (e) { console.warn("[console] dock mount failed:", e); }
    try { wireBridge(); } catch (e) { console.warn("[console] bridge wiring failed:", e); }
    try { startResponsePolling(); } catch (e) { console.warn("[console] response polling failed:", e); }
    try { _reportViewerState(); } catch (e) { console.warn("[console] viewer-state report failed:", e); }

    global.__console = {
      inject, selected: () => _last,
      focusEntity, applyReferenced: (refs) => applyReferenced(twin().cy, refs),
      applyControl: (cmd) => applyControlCommand(twin().cy, cmd),
      resolveLinkNode,                           // exposed for tests: node id -> node carrying a `link` prop

      closePopup, popup: () => _popup,
    };
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})(window);
