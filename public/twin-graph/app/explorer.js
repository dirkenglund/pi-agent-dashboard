/* Generic engineering-twin explorer — pure render functions + mount(config, data).
   No project specifics live here; everything comes from the data layer — config.json + data/twin.json
   for the default project, or the per-project /api/bundle (live) / data/bundles/<id>.json + data/domains.json
   (static mirror) for any other project. Requires cytoscape on window. */
(function (global) {
  "use strict";

  // ---------- pure helpers ----------
  const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
  const escAttr = (s) => esc(s).replace(/"/g, "&quot;");   // esc() + quote-escape for HTML attribute context
  // friendly labels for the top-right layout selector (cytoscape names -> human)
  const LAYOUT_LABEL = { cose: "force", breadthfirst: "hierarchical", circle: "circle", concentric: "concentric", grid: "grid" };
  const badge = (s) => `<span class="badge ${esc(String(s).toLowerCase())}">${esc(s)}</span>`;
  // Never-throwing JSON read (#208): a 204/empty body or an HTML error page must NOT raise
  // "Failed to execute 'json' on 'Response': Unexpected end of JSON input". Returns null instead.
  const safeJson = async (r) => { try { const t = await r.text(); return t ? JSON.parse(t) : null; } catch (_) { return null; } };

  // ---------- pure: write-surface classification (persona-mod audit 2026-07-02) ----------
  // The public Cloud Run mirror answers every /api/* with 204 (static nginx fallback), so a bare
  // `r.ok` probe read the mirror as an editable backend and the write affordances silently
  // DISCARDED every edit while appearing to succeed. Classify honestly: ONLY a real backend
  // answer (200 + non-empty body) is 'live'; everything else — 204/empty body (the nginx
  // mirror), 404 (a plain static server), network errors (callers encode a thrown fetch as
  // status 0), redirects, 5xx — is 'readonly'. workbench.js probes GET /api/state ONCE at boot,
  // stores the verdict on window.__writeMode, and the affordances render DISABLED + READONLY_TIP.
  function writeSurface(status, bodyLen) {
    return status === 200 && bodyLen > 0 ? "live" : "readonly";
  }
  const READONLY_TIP = "read-only mirror — edits persist only via the workbench/console";
  // exported at parse time (top-level, unlike the mount-scoped exports below) so workbench.js's
  // DOMContentLoaded probe can never race an un-set classifier.
  global.__functorWrite = { writeSurface, READONLY_TIP };

  // ---------- pure: design-graph node editor (WC-43 Layer 3) ----------
  // A wire's COLOUR is the data type it carries (its functional signature) — mirrors the approved
  // wireframe legend AND the backend operators.WIRE_TYPES (the SSOT). Unknown/typeless -> neutral grey.
  const WIRE_COLORS = {
    scalar: "#f0b429",      // nm / dB / µm
    settings: "#7d8894",    // a component/settings dict
    GDS: "#4c8dff",         // a layout
    netlist: "#c9a0ff",     // an extracted netlist
    spectrum: "#39c6c0",    // a spectrum / band
    "S-matrix": "#a371f7",  // an S-matrix
    bool: "#2fbf71",        // a pass / clean flag
  };
  const wireColor = (t) => WIRE_COLORS[t] || "#7d8894";
  // A wire is legal IFF the producer's output type equals the consumer input port's type — the
  // functional-composition rule; the JS mirror of operators.wire_type_ok (backend SSOT). Falsy on
  // either side is never OK (you cannot compose an untyped edge).
  function wireTypeOk(producerOutType, consumerInType) {
    return !!producerOutType && !!consumerInType && producerOutType === consumerInType;
  }
  // A catalog entry (id -> {solver, fn, in_types:{port:type}, out_type}) -> a node PORT MODEL
  // {id, solver, fn, inPorts:[{name,type}], outType}. Pure lookup; no DOM. Returns null for an
  // unknown operator id (a malformed palette must not crash the editor).
  function portModelFor(opId, catalog) {
    const e = (catalog || {})[opId];
    if (!e) return null;
    const it = e.in_types || {};
    return { id: opId, solver: e.solver, fn: e.fn,
             inPorts: Object.keys(it).map((name) => ({ name, type: it[name] })),
             outType: e.out_type || null };
  }
  // The typed `compute` spec persisted on a dropped operator node (what POST /api/twin/node stores
  // and run_dag type-checks). Pure: catalog entry -> {solver, fn, in_types, out_type}.
  function computeSpecFor(opId, catalog) {
    const e = (catalog || {})[opId];
    if (!e) return null;
    const spec = { solver: e.solver, fn: e.fn, in_types: e.in_types || {}, out_type: e.out_type || null };
    if (e.out_field) spec.out_field = e.out_field;   // WC-44: wireDecision reads this to set the wire's `from`
    if (e.fixed) spec.fixed = e.fixed;               // WC-44: non-wired kwargs run_dag merges (e.g. component)
    return spec;
  }
  // Pick the first consumer input port whose declared type matches the producer's output type
  // (a single producer feeds ONE compatible port). null when no port accepts the producer's type.
  function chooseInputPort(producerOutType, consumerInTypes) {
    for (const name of Object.keys(consumerInTypes || {}))
      if (wireTypeOk(producerOutType, consumerInTypes[name])) return name;
    return null;
  }
  // Decide a drawn wire producer -> consumer from the two nodes' compute specs. Returns
  // {ok, port, reason}: ok when the producer's out_type matches a consumer input port; the reason
  // is a short human string shown inline (accepted colour-coded, or WHY it was rejected). This is
  // the CLIENT-SIDE type check the editor runs on `ehcomplete` before it persists the edge.
  function wireDecision(producerCompute, consumerCompute) {
    const outT = (producerCompute || {}).out_type;
    const inTypes = (consumerCompute || {}).in_types || {};
    if (!outT) return { ok: false, port: null, reason: "producer emits no typed output" };
    if (!Object.keys(inTypes).length)
      return { ok: false, port: null, reason: "target takes no typed input" };
    const port = chooseInputPort(outT, inTypes);
    if (!port) return { ok: false, port: null, from: null,
      reason: `type mismatch: ${outT} → expects ${[...new Set(Object.values(inTypes))].join(" / ")}` };
    // WC-44: `from` names which field of the producer's artifact this wire extracts (out_field);
    // null for a clean-name match where run_dag reads the whole value.
    const from = (producerCompute || {}).out_field || null;
    return { ok: true, port, from, reason: `${from ? from + " " : ""}${outT} → ${port}` };
  }
  // Group the catalog into the palette rail sections (Inputs / Operators / Outputs), each item
  // carrying its display swatch colour (the out_type colour). PURE: catalog -> [{section, items}].
  // "Inputs" = the seed sources the user drops to feed the graph; every catalog entry is an
  // Operator; the terminal bool/spectrum operators double as the readable "Outputs".
  function paletteGroups(catalog) {
    const ops = Object.keys(catalog || {}).sort().map((id) => {
      const e = catalog[id];
      return { id, solver: e.solver, outType: e.out_type || null, color: wireColor(e.out_type),
               inPorts: Object.keys(e.in_types || {}).length,
               runnable: e.runnable !== false };   // false => wire/type-check only, Run would reject
    });
    return [
      { section: "Inputs", items: [
        { id: "parameter", solver: "seed", outType: "scalar", color: wireColor("scalar"),
          inPorts: 0, seed: true, note: "free var" },
        { id: "settings", solver: "seed", outType: "settings", color: wireColor("settings"),
          inPorts: 0, seed: true, note: "component" },
      ] },
      { section: "Operators", items: ops },
    ];
  }
  global.__functorEditor = { WIRE_COLORS, wireColor, wireTypeOk, portModelFor, computeSpecFor,
                             chooseInputPort, wireDecision, paletteGroups };

  const nodeColor = (n, cfg) =>
    n.status && cfg.statusColors[n.status] ? cfg.statusColors[n.status]
      : (cfg.nodeTypes[n.type] || {}).color || "#888";

  // Roll up the statuses of the requirement nodes that decompose from a part's node.
  // fail if any fail, else pending if any pending/unknown, else pass. Used to color/badge 3D parts.
  function partStatus(nodeId, graph) {
    const kids = (graph.edges || [])
      .filter((e) => e.source === nodeId && ["REQUIRES", "DECOMPOSES", "CONTAINS"].includes(e.label))
      .map((e) => e.target);
    const reqs = (graph.nodes || []).filter((n) => kids.includes(n.id) && n.type === "requirement");
    if (!reqs.length) return null;
    if (reqs.some((r) => r.status === "fail")) return "fail";
    if (reqs.some((r) => r.status !== "pass")) return "pending";
    return "pass";
  }

  // Build a compact, state-aware context block for the per-node Ask agent.
  // Reads the node's LIVE props so edits (target/operator/status) are reflected.
  function nodeAskContext(node) {
    const props = Object.fromEntries((node.props || []).map((p) => [p[0], p[1]]));
    const lines = [`node: ${node.id} (${node.type}) — ${node.label || ""}`];
    if (node.type === "requirement") {
      lines.push(`operator ${props.operator || "?"}  target ${props.target ?? "?"}  ` +
                 `measured ${props.measured ?? "?"}  status ${props.status || node.status || "?"}`);
    }
    return lines.join("\n");
  }

  // lazy cache for the per-node source index (data/code.json) — fetched on first inspect
  let _codeIdx = null;
  async function _loadCode() {
    if (_codeIdx) return _codeIdx;
    try { _codeIdx = await (await fetch("data/code.json")).json(); }
    catch (e) { console.warn("[explorer] code.json load failed:", e); _codeIdx = {}; }
    return _codeIdx;
  }

  // ---------- pure: cytoscape style + elements ----------
  // The stylesheet IS data: config.style (cytoscape selector/style rules, with data() mappings +
  // theme colors) + per-edge-label overrides from config.edgeStyles. This generic code carries NO
  // theme literals — it only hydrates config. (Contrast is contract-checked: tests/test_graph_contrast.)
  function cyStyle(cfg) {
    return (cfg.style || []).concat(
      Object.entries(cfg.edgeStyles || {}).map(([label, st]) => ({ selector: `edge[label="${label}"]`, style: st })),
      // runnable (:op) nodes: an accent halo so "run a simulation" is discoverable at a glance
      [{ selector: "node[?runnable]", style: {
        "border-width": 3, "border-color": "#C73C1F", "border-opacity": 1,
        "font-weight": "bold", "text-outline-width": 2 } }]);
  }

  // ---------- pure: theme-aware graph overrides (#139) ----------
  // config.style colors are tuned for the DARK canvas, but the on-screen canvas follows the
  // page theme — in bright mode the default gray edges + light label text washed out (the
  // user-visible "contrast still not visible" bug). The theme SSOT is the CSS palette
  // (:root / [data-theme=dark] custom properties), so labels/outlines/default strokes hydrate
  // from the SAME vars the WCAG-pinned CSS uses. PURE: (vars) -> style rules; the caller
  // resolves getComputedStyle. Type-colored edgeStyles keep their data colors.
  function themeGraphStyle(vars) {
    const fg = vars.fg, bg = vars.bg, mut = vars.mut;
    if (!fg || !bg) return [];
    return [
      { selector: "node", style: { color: fg, "text-outline-color": bg } },
      // super-node (condensed community box): bump contrast — a saturated SOLID type-colored border +
      // stronger fill so it reads clearly in both themes (was a faint 0.12 fill + thin dashed gray).
      { selector: "node[?isGroup]", style: { color: fg, "text-outline-color": bg,
        "background-opacity": 0.22, "border-width": 2.5, "border-color": "data(color)",
        "border-opacity": 1, "border-style": "solid" } },
      { selector: "edge", style: { color: fg, "text-outline-color": bg,
                                   "line-color": mut, "target-arrow-color": mut } },
    ];
  }
  function cssThemeVars() {
    const cs = getComputedStyle(document.documentElement);
    const v = (n) => (cs.getPropertyValue(n) || "").trim();
    return { fg: v("--fg"), bg: v("--bg"), mut: v("--mut") };
  }
  function applyThemeToGraph(cy, cfg) {
    // config.style first (data SSOT), then the theme overrides, then edge-type colors
    // re-asserted so VERIFIES/TESTS/... keep their semantic colors over the default stroke.
    const typed = Object.entries(cfg.edgeStyles || {}).map(
      ([label, st]) => ({ selector: `edge[label="${label}"]`, style: st }));
    cy.style().fromJson(cyStyle(cfg).concat(themeGraphStyle(cssThemeVars())).concat(typed)).update();
  }

  // ---------- pure: hierarchical node grouping (declutter; "system diagram on open") ----------
  // cfg.grouping = { maxVisible, by, anchorTypes } | falsy. The group key is a PURE fn of a node
  // PROPERTY (default `type`), never a hardcoded id: `anchorTypes` stay top-level (the system
  // architecture), the rest collapse into per-key group boxes so the FIRST view an engineer sees
  // is a clean system diagram of <= maxVisible objects, with drill-down by expanding a group.
  function groupKeyOf(node, cfg) {
    const g = cfg && cfg.grouping;
    if (!g) return null;
    if ((g.anchorTypes || []).includes(node.type)) return null;
    return "grp:" + ((g.by && node[g.by]) || node.type || "other");
  }
  function groupLabelFor(key, cfg) {
    // use the legend label verbatim (the "(n)" count already implies plural — avoids "Literatures")
    const leg = ((cfg || {}).legend || []).find((l) => l.key === key);
    return leg ? leg.label : (String(key).charAt(0).toUpperCase() + String(key).slice(1));
  }
  // PURE: assign each node to a SUPER-NODE (the condensed representative of a community of same-key nodes,
  // in GDS community-detection terms) — or none. Active when count > maxVisible (whole graph condenses),
  // OR for any type in `alwaysGroupTypes` (those always condense into a super-node even in a small graph —
  // e.g. the 4 MMI parameter nodes collapse into one "Parameters" super-node you click to drill into),
  // OR for any same-key community of >= groupMinCount nodes (see below).
  // Returns {parentOf:{id->superNodeId}, groups[], active}.
  function computeGrouping(nodes, cfg) {
    const g = cfg && cfg.grouping;
    if (!g || !Array.isArray(nodes)) return { parentOf: {}, groups: [], active: false };
    const max = g.maxVisible || 16;
    // DEFAULT: always condense the generic `parameter` type into a super-node (even in small graphs) so
    // knobs like width_taper/length_mmi never scatter — applies to every project (static bundle + live)
    // without regenerating configs. An explicit `alwaysGroupTypes: []` opts out. ("parameter" is a node
    // TYPE, not project data, so this generic default respects the no-hardcoded-project-data rule.)
    const always = g.alwaysGroupTypes != null ? g.alwaysGroupTypes : ["parameter"];
    // Below maxVisible, ALSO condense any same-key community of >= groupMinCount nodes (recurring
    // user report: "bundle similar nodes together unless someone wants to click into them" — small
    // twins sat under maxVisible so everything but parameters scattered flat). Default 3: pairs stay
    // flat (a bundle of 2 hides more than it tidies). `groupMinCount: 0` opts out.
    const minCount = g.groupMinCount != null ? g.groupMinCount : 3;
    const over = nodes.length > max;
    const keyCount = {};
    if (!over && minCount > 0) {
      for (const n of nodes) { const k = groupKeyOf(n, cfg); if (k) keyCount[k] = (keyCount[k] || 0) + 1; }
    }
    const countRuleHits = Object.values(keyCount).some((c) => c >= minCount);
    if (!over && always.length === 0 && !countRuleHits) return { parentOf: {}, groups: [], active: false };
    const parentOf = {}, counts = {}, keyOf = {}, runCounts = {};
    for (const n of nodes) {
      const k = groupKeyOf(n, cfg);
      if (!k) continue;
      // below maxVisible, condense only the always-group types + the >=groupMinCount communities
      // (minCount <= 0 disables the count rule entirely — guard so 0 doesn't group everything)
      if (!over && !always.includes(n.type) && !(minCount > 0 && (keyCount[k] || 0) >= minCount)) continue;
      parentOf[n.id] = k; counts[k] = (counts[k] || 0) + 1;
      if (n.op) runCounts[k] = (runCounts[k] || 0) + 1;         // runnable children — surfaced on the box
      keyOf[k] = (g.by && n[g.by]) || n.type || "other";
    }
    const groups = Object.keys(counts).map((k) => ({
      id: k, key: keyOf[k], count: counts[k],
      // runnable children must stay discoverable through the box (user report: "not clear where
      // to run a sim" — the ▶ marks were hidden inside collapsed groups): prefix + count.
      runnable: runCounts[k] || 0,
      label: ((runCounts[k] || 0) > 0 ? "▶ " : "") + groupLabelFor(keyOf[k], cfg) + " (" + counts[k] + ")" }));
    return { parentOf, groups, active: groups.length > 0 };
  }

  // PURE: model-space label font (px) that renders ~`t.target` px ON SCREEN at the given zoom,
  // clamped to [t.min, t.max]. Cytoscape font is model-space (scales with zoom); this keeps the
  // ON-SCREEN size ~constant so labels stay readable at any zoom (the conventional behaviour).
  function fontForZoom(zoom, t) {
    return Math.max(t.min, Math.min(t.max, t.target / (zoom || 1)));
  }

  // PURE: model-space text-max-width giving ~`t.wrapPx` px ON SCREEN at the billboard font, so long
  // labels wrap consistently at any zoom instead of sprawling and piling up (issue #24).
  function labelMaxWidth(fontPx, t) {
    return Math.round(fontPx * (t.wrapPx || 140) / t.target);
  }

  // PURE: semantic-zoom decisions (the maps-style drill-down). A COLLAPSED box whose shape renders
  // big on screen AND is inside the viewport => the user zoomed into it => EXPAND to its next
  // hierarchy layer. An EXPANDED box rendering small => zoomed back out => COLLAPSE to one node.
  // groups: [{id, collapsed, x1,y1,x2,y2 (rendered px)}]; t = {expandPx, collapsePx} with
  // expandPx > collapsePx (hysteresis so a box never flaps at the boundary).
  function semanticZoomActions(groups, viewport, t) {
    const acts = { expand: [], collapse: [] };
    if (!t) return acts;
    for (const g of groups) {
      const inView = g.x2 > 0 && g.x1 < viewport.w && g.y2 > 0 && g.y1 < viewport.h;
      const px = Math.max(g.x2 - g.x1, g.y2 - g.y1);
      if (g.collapsed && inView && px >= t.expandPx) acts.expand.push(g.id);
      else if (!g.collapsed && px <= t.collapsePx) acts.collapse.push(g.id);
    }
    return acts;
  }

  function cyElements(graph, cfg) {
    const grp = computeGrouping(graph.nodes, cfg);
    const nodes = graph.nodes.map((n) => {
      // runnable: nodes carrying an `op` binding can RUN a simulation from the inspector — mark them
      // visually (▶ label + a node[?runnable] style rule) so the capability is discoverable on the graph.
      const isRun = n.op ? 1 : 0;
      const d = { id: n.id, label: (isRun ? "▶ " : "") + n.label, ntype: n.type, status: n.status || "",
        runnable: isRun,
        color: nodeColor(n, cfg), shape: (cfg.nodeTypes[n.type] || {}).shape || "ellipse",
        size: (cfg.nodeTypes[n.type] || {}).size || 18 };
      const sc = (cfg.statusColors || {})[n.status];
      if (sc) d.statusColor = sc;                              // drives the single node[statusColor] rule
      if (grp.parentOf[n.id]) { d.parent = grp.parentOf[n.id]; d._grp = grp.parentOf[n.id]; }   // compound child -> group box (_grp = the box, kept so we can re-parent after flattening for sliced cose views)
      return { data: d };
    });
    for (const gr of grp.groups)                               // the group (compound parent) boxes
      nodes.push({ data: { id: gr.id, label: gr.label, ntype: "group", isGroup: 1, grpKey: gr.key,
        runnable: gr.runnable ? 1 : 0,                         // inherit the run halo (node[?runnable])
        color: (cfg.nodeTypes[gr.key] || {}).color } });       // group tinted by its type's color
    const edges = graph.edges.map((e) => {
      const d = { id: `${e.source}__${e.target}__${e.label}`,
        source: e.source, target: e.target, label: e.label };
      if (e.port) d.port = e.port;                       // dataflow port survives into cy → the Run payload
      if (e.from) d.from = e.from;                       // WC-44: which upstream field the wire extracts
      return { data: d };
    });
    return { nodes, edges };
  }

  // ---------- sceneForNode: per-node 3D scene config — PURE lookup over config.json `scenes` ----------
  // The project's per-node scene data lives in config.json `scenes` (keyed by node id), NOT
  // hardcoded here, so this generic explorer carries no project specifics. Pure: (nodeId, cfg) ->
  // {focus, layers, field, highlightCoupler, label, glb?} or null.
  function sceneForNode(nodeId, data) {
    if (!nodeId || !data || !data.graph) return null;
    const n = data.graph.nodes.find((x) => x.id === nodeId);
    return (n && n.scene) || null;   // render config hydrated FROM THE GRAPH node (node.scene)
  }
  // PURE: the graph's system-root node id (type 'system') — so we never hardcode a node id.
  function systemNodeId(data) {
    const n = ((data && data.graph && data.graph.nodes) || []).find((x) => x.type === "system");
    return n ? n.id : null;
  }

  // ---------- pure: runnable-operator panel ----------
  // A node carrying an `op` binding (a computational :Operator — a solver/route + inputs + a cost) is
  // RUNNABLE from the inspector. This returns the Run/Optimize control HTML; bindOperatorRun() wires the
  // click to the real /demo endpoint. DATA-DRIVEN: the route, label, params and cost all come from
  // node.op — nothing project-specific is hardcoded here. Returns "" for any node without an op binding.
  function operatorPanel(node) {
    if (!node || !node.op) return "";
    const op = node.op;
    const params = Array.isArray(op.params) ? op.params : [];
    const inputs = params.map((p) => {
      const min = p.min != null ? ` min="${escAttr(p.min)}"` : "";
      const max = p.max != null ? ` max="${escAttr(p.max)}"` : "";
      const step = p.step != null ? ` step="${escAttr(p.step)}"` : ' step="any"';
      return `<label class="op-param">
          <span class="op-param-label">${esc(p.label || p.name)}</span>
          <input class="op-input" data-name="${escAttr(p.name)}" type="number" value="${escAttr(p.default == null ? "" : p.default)}"${min}${max}${step}>
        </label>`;
    }).join("");
    const costRow = op.cost ? `<div class="op-cost">minimize ${esc(op.cost)}</div>` : "";
    // op.fixed: non-tunable inputs (e.g. the parameterized gfsweep route's {component}) — shown
    // read-only and appended to the /demo query by bindOperatorRun (kept in sync, never editable).
    const fixed = op.fixed && typeof op.fixed === "object" ? op.fixed : null;
    const fixedRows = fixed ? Object.keys(fixed).map((k) =>
      `<div class="op-fixed" data-name="${escAttr(k)}"><span class="op-param-label">${esc(k)}</span>` +
      `<span class="op-fixed-val">${esc(String(fixed[k]))}</span></div>`).join("") : "";
    return `<details open class="insp-sec" id="node-op"><summary>Run simulation</summary>
        <div class="op-label">${esc(op.label || op.route)}</div>
        ${costRow}
        ${fixedRows}
        ${inputs}
        <button class="op-run" data-route="${escAttr(op.route)}" data-service="${escAttr(op.service || "")}"><span aria-hidden="true">▶</span> ${esc(op.action || "Optimize")}</button>
        <div class="op-status" role="status" aria-live="polite"></div>
        <div class="op-result"></div>
      </details>`;
  }

  // ---------- pure: render a /demo operator response (optimum + transfer-curve sparkline) ----------
  function _sparkline(xs, ys, xMark) {
    const W = 220, H = 56, pad = 4;
    // drop non-finite pairs (a null/NaN/Infinity in a /demo curve must not corrupt the plot) — web-ui-critic #6
    const fin = xs.map((x, i) => [x, ys[i]]).filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y));
    if (fin.length < 2) return "";
    xs = fin.map((p) => p[0]); ys = fin.map((p) => p[1]);
    const xmin = Math.min.apply(null, xs), xmax = Math.max.apply(null, xs);
    const ymin = Math.min.apply(null, ys), ymax = Math.max.apply(null, ys);
    const sx = (x) => pad + (xmax === xmin ? 0 : (x - xmin) / (xmax - xmin)) * (W - 2 * pad);
    const sy = (y) => H - pad - (ymax === ymin ? 0 : (y - ymin) / (ymax - ymin)) * (H - 2 * pad);
    const pts = xs.map((x, i) => `${sx(x).toFixed(1)},${sy(ys[i]).toFixed(1)}`).join(" ");
    const mark = (xMark != null && xMark >= xmin && xMark <= xmax)
      ? `<line class="op-mark" x1="${sx(xMark).toFixed(1)}" y1="${pad}" x2="${sx(xMark).toFixed(1)}" y2="${H - pad}" />` : "";
    return `<svg class="op-spark" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="transfer curve">
        <polyline class="op-curve" points="${pts}" fill="none" />${mark}</svg>`;
  }

  // Renders the optimum + a transfer-curve sparkline from a real /demo response. PURE: no DOM, no fetch.
  // Generic across routes — reads x_opt (the optimised design variable) + the first two curve_* arrays.
  function operatorResultHtml(op, d) {
    if (!d || typeof d !== "object") return "";
    op = op || {};
    // a solver error in a 200 body must be SHOWN, not silently dropped — web-ui-critic #6
    if (d.error) return `<div class="op-empty">solver error: ${esc(String(d.error))}</div>`;
    const head = d.x_opt != null
      ? `<div class="op-opt">optimum: <b>${esc(String(d.x_opt))}</b> ${esc(op.unit || "")}</div>` : "";
    const ck = Object.keys(d).filter((k) => k.indexOf("curve_") === 0 && Array.isArray(d[k]));
    const spark = (ck.length >= 2 && d[ck[0]].length === d[ck[1]].length && d[ck[0]].length >= 2)
      ? _sparkline(d[ck[0]], d[ck[1]], d.x_opt) : "";
    // a recognizable-shape result renders head+spark; a 200 with NOTHING recognizable gets an explicit
    // empty-state so a succeeded-but-empty run is never an invisible no-op — web-ui-critic #6
    return (head || spark) ? head + spark : `<div class="op-empty">no optimum returned</div>`;
  }

  // ---------- pure: type-aware rich inspector ----------
  function renderInspector(node, data, cy) {
    if (!node) return `<div class="ph">Select a node to inspect its code, output, and subgraph.</div>`;
    const graph = data ? data.graph : { nodes: [], edges: [] };
    const st = node.status ? badge(node.status) : "";
    // `link` renders as a generic "open ↗" button below (not as a raw text row).
    const rows = (node.props || []).filter((p) => p[0] !== "link").map((p) => `<tr><td class="k">${esc(p[0])}</td><td>${esc(p[1])}</td></tr>`).join("");
    const inc = cy.edges(`[target="${node.id}"]`).map((e) => [e.data("source"), e.data("label")]);
    const out = cy.edges(`[source="${node.id}"]`).map((e) => [e.data("target"), e.data("label")]);
    const rel = [...inc.map((x) => `<a data-goto="${escAttr(x[0])}">↤ ${esc(x[1])} · ${esc(x[0])}</a>`),
                 ...out.map((x) => `<a data-goto="${escAttr(x[0])}">${esc(x[1])} ↦ ${esc(x[0])}</a>`)].join("");

    // --- type-specific sections ---
    let typeSection = "";

    if (node.type === "requirement") {
      // Spec block — parse metric/operator/target from props and tables
      const reqRow = data && data.tables && data.tables.requirements
        ? (data.tables.requirements.rows || []).find((r) => r.id === node.id) : null;
      const metricProp = (node.props || []).find((p) => p[0] === "metric");
      const targetProp = (node.props || []).find((p) => p[0] === "target");
      const measuredProp = (node.props || []).find((p) => p[0] === "measured");
      const methodProp = (node.props || []).find((p) => p[0] === "method");
      const titleProp = (node.props || []).find((p) => p[0] === "title");
      const metric = metricProp ? metricProp[1] : (reqRow ? reqRow.metric || reqRow.id : "");
      const targetStr = targetProp ? targetProp[1] : (reqRow ? reqRow.target || "" : "");
      const measured = measuredProp ? measuredProp[1] : (reqRow ? reqRow.measured || "" : "");
      const method = methodProp ? methodProp[1] : (reqRow ? reqRow.method || "" : "");
      const title = titleProp ? titleProp[1] : (reqRow ? reqRow.title || "" : "");

      typeSection += `<div class="insp-sec-block">
        <div class="insp-sec-label">Spec</div>
        <table class="props">
          ${title ? `<tr><td class="k">title</td><td>${esc(title)}</td></tr>` : ""}
          ${metric ? `<tr><td class="k">metric</td><td class="mono">${esc(metric)}</td></tr>` : ""}
          ${targetStr ? `<tr><td class="k">target</td><td class="mono">${esc(targetStr)}</td></tr>` : ""}
          ${measured ? `<tr><td class="k">measured</td><td class="mono">${esc(measured)}</td></tr>` : ""}
          ${method ? `<tr><td class="k">method</td><td>${esc(method)}</td></tr>` : ""}
          <tr><td class="k">status</td><td>${st || badge("pending")}</td></tr>
        </table>
      </div>`;

      // Verification — tests and vvuq nodes that TEST or VVUQ_VERIFY this requirement
      const testingNodes = cy.edges(`[target="${node.id}"][label="TESTS"]`).map((e) => e.data("source"));
      const vvuqNodes = cy.edges(`[target="${node.id}"][label="VVUQ_VERIFIES"]`).map((e) => e.data("source"));
      const verifyNodes = cy.edges(`[target="${node.id}"][label="VERIFIES"]`).map((e) => e.data("source"));
      const verLinks = [
        ...testingNodes.map((id) => `<a data-goto="${escAttr(id)}" class="insp-link">test: ${esc(id)}</a>`),
        ...vvuqNodes.map((id) => `<a data-goto="${escAttr(id)}" class="insp-link">vvuq: ${esc(id)}</a>`),
        ...verifyNodes.map((id) => `<a data-goto="${escAttr(id)}" class="insp-link">model: ${esc(id)}</a>`),
      ].join("");
      if (verLinks) typeSection += `<div class="insp-sec-block">
        <div class="insp-sec-label">Verification</div>
        <div class="rel">${verLinks}</div>
      </div>`;

      // Sensitivity — incoming AFFECTS edges
      const affEdges = cy.edges(`[target="${node.id}"]`).filter((e) => e.data("label").startsWith("AFFECTS"));
      if (affEdges.length) {
        const affRows = affEdges.map((e) => {
          const src = e.data("source"), lbl = e.data("label");
          const coeff = lbl.replace(/^AFFECTS\s*/, "");
          return `<tr><td><a data-goto="${escAttr(src)}" class="insp-link">${esc(src)}</a></td><td class="mono">${esc(coeff)}</td></tr>`;
        }).join("");
        typeSection += `<div class="insp-sec-block">
          <div class="insp-sec-label">Sensitivity — parameters that affect this</div>
          <table class="props"><tr><td class="k">parameter</td><td class="k">coefficient</td></tr>${affRows}</table>
        </div>`;
      }

    } else if (node.type === "parameter") {
      // Sensitivity — node props + outgoing AFFECTS edges + tornado entry
      const affOut = cy.edges(`[source="${node.id}"]`).filter((e) => e.data("label").startsWith("AFFECTS"));
      if (affOut.length) {
        const affRows = affOut.map((e) => {
          const tgt = e.data("target"), lbl = e.data("label");
          const coeff = lbl.replace(/^AFFECTS\s*/, "");
          return `<tr><td><a data-goto="${escAttr(tgt)}" class="insp-link">${esc(tgt)}</a></td><td class="mono">${esc(coeff)}</td></tr>`;
        }).join("");
        typeSection += `<div class="insp-sec-block">
          <div class="insp-sec-label">Sensitivity — requirements this parameter affects</div>
          <table class="props"><tr><td class="k">requirement</td><td class="k">coefficient</td></tr>${affRows}</table>
        </div>`;
      }
      // Tornado entry for this param
      if (data && data.sensitivity && data.sensitivity.tornado) {
        const entry = data.sensitivity.tornado.find((t) => node.id.includes(t.param.split(" ")[0].toLowerCase()) ||
          (node.label && node.label.toLowerCase().includes(t.param.split(" ")[0].toLowerCase())));
        if (entry) {
          typeSection += `<div class="insp-sec-block">
            <div class="insp-sec-label">Fabrication Contribution (Tornado)</div>
            <table class="props">
              <tr><td class="k">param</td><td>${esc(entry.param)}</td></tr>
              <tr><td class="k">sigma</td><td class="mono">${entry.sigma} nm</td></tr>
              <tr><td class="k">∂λ/∂p</td><td class="mono">${entry.d_res_d_param}</td></tr>
              <tr><td class="k">contribution</td><td class="mono">±${entry.contribution_nm.toFixed(2)} nm</td></tr>
            </table>
          </div>`;
        }
      }

    } else if (node.type === "model_run") {
      // Provenance — props as table + what it VERIFIES/PRODUCES
      const verOut = cy.edges(`[source="${node.id}"]`).filter((e) => ["VERIFIES", "PRODUCES"].includes(e.data("label")));
      if (verOut.length) {
        const verLinks2 = verOut.map((e) =>
          `<a data-goto="${escAttr(e.data('target'))}" class="insp-link">${esc(e.data('label'))} → ${esc(e.data('target'))}</a>`).join("");
        typeSection += `<div class="insp-sec-block">
          <div class="insp-sec-label">Provenance</div>
          <div class="rel">${verLinks2}</div>
        </div>`;
      }

    } else if (node.type === "test") {
      // Status badge + requirement it TESTS
      const testsEdge = cy.edges(`[source="${node.id}"][label="TESTS"]`);
      if (testsEdge.length) {
        const tgt = testsEdge[0].data("target");
        typeSection += `<div class="insp-sec-block">
          <div class="insp-sec-label">Tests requirement</div>
          <div class="rel"><a data-goto="${escAttr(tgt)}" class="insp-link">${esc(tgt)}</a></div>
        </div>`;
      }

    } else if (node.type === "vvuq") {
      // Verdict/method + what it VVUQ_VERIFIES
      const vvuqEdges = cy.edges(`[source="${node.id}"][label="VVUQ_VERIFIES"]`);
      if (vvuqEdges.length) {
        const verLinks3 = vvuqEdges.map((e) =>
          `<a data-goto="${escAttr(e.data('target'))}" class="insp-link">${esc(e.data('target'))}</a>`).join("");
        typeSection += `<div class="insp-sec-block">
          <div class="insp-sec-label">VVUQ Verifies</div>
          <div class="rel">${verLinks3}</div>
        </div>`;
      }

    } else if (node.type === "literature") {
      // Reference block: title, Q, V, wavelength, DOI link, comparison vs our point
      const getProp = (key) => { const p = (node.props || []).find((x) => x[0] === key); return p ? p[1] : ""; };
      const title = getProp("title");
      const Q = getProp("Q");
      const V = getProp("V (λ/n)³");
      const lam = getProp("λ (nm)");
      const doi = getProp("doi");
      const doiLink = doi ? `<a href="https://doi.org/${esc(doi)}" target="_blank" rel="noopener" class="insp-link">doi:${esc(doi)}</a>` : "";
      // "Our point" = the design-of-record reference, HYDRATED from the graph data
      // (data.meta.reference_point, emitted by build_data.py from fdtd_results.yaml) — never
      // hardcoded here, so this generic explorer carries no project physics constants (governance:
      // System Model Graph is the SSOT; see governance/SPEC.md G2).
      const rp = (data && data.meta && data.meta.reference_point) || {};
      const ourQ = rp.Q, ourV = rp.V_norm, ourLam = rp.lambda_nm;
      const refQ = parseFloat(Q);
      const refV = parseFloat(V);
      const qRatio = (isNaN(refQ) || !ourQ) ? "—" : (refQ / ourQ).toFixed(1) + "×";
      const vRatio = (isNaN(refV) || !ourV) ? "—" : (refV / ourV).toFixed(2) + "×";
      typeSection += `<div class="insp-sec-block">
        <div class="insp-sec-label">Reference</div>
        <table class="props">
          ${title ? `<tr><td class="k">title</td><td>${esc(title)}</td></tr>` : ""}
          <tr><td class="k">Q</td><td class="mono">${esc(Q)}</td></tr>
          <tr><td class="k">V (λ/n)³</td><td class="mono">${esc(V)}</td></tr>
          <tr><td class="k">λ (nm)</td><td class="mono">${esc(lam)}</td></tr>
          ${doiLink ? `<tr><td class="k">DOI</td><td>${doiLink}</td></tr>` : ""}
        </table>
      </div>`;
      typeSection += `<div class="insp-sec-block">
        <div class="insp-sec-label">vs. our point${ourQ ? ` (Q=${esc(String(ourQ))}, V=${esc(String(ourV))} (λ/n)³)` : ""}</div>
        <table class="props">
          <tr><td class="k">Q ratio (ref/ours)</td><td class="mono">${esc(qRatio)}</td></tr>
          <tr><td class="k">V ratio (ref/ours)</td><td class="mono">${esc(vRatio)}</td></tr>
          ${ourQ ? `<tr><td class="k">our Q</td><td class="mono">${esc(String(ourQ))}</td></tr>` : ""}
          ${ourV ? `<tr><td class="k">our V</td><td class="mono">${esc(String(ourV))} (λ/n)³</td></tr>` : ""}
          ${ourLam ? `<tr><td class="k">our λ</td><td class="mono">${esc(String(ourLam))} nm</td></tr>` : ""}
        </table>
      </div>`;
      // Benchmarks edges — show which requirements this benchmarks
      const benchEdges = cy.edges(`[source="${node.id}"][label="BENCHMARKS"]`);
      if (benchEdges.length) {
        const benchLinks = benchEdges.map((e) =>
          `<a data-goto="${escAttr(e.data('target'))}" class="insp-link">${esc(e.data('target'))}</a>`).join("");
        typeSection += `<div class="insp-sec-block">
          <div class="insp-sec-label">Benchmarks requirements</div>
          <div class="rel">${benchLinks}</div>
        </div>`;
      }

    }

    // Inline edit controls: live backend (window.__EDIT) => active; read-only mirror
    // (window.__writeMode === 'readonly') => same affordances rendered DISABLED with the honest
    // tooltip — discoverable, never silently discarding (persona-mod audit 2026-07-02).
    let editSection = "";
    const roMirror = !global.__EDIT && global.__writeMode === "readonly";
    const dis = roMirror ? ` disabled title="${escAttr(READONLY_TIP)}"` : "";
    if (global.__EDIT || roMirror) {
      // requirement: target editor
      if (node.type === "requirement") {
        const targetPropEd = (node.props || []).find((p) => p[0] === "target");
        const currentTarget = targetPropEd ? targetPropEd[1] : "";
        const opProp = (node.props || []).find((p) => p[0] === "operator");
        const currentOp = opProp ? opProp[1] : ">=";
        editSection += `<details open class="insp-sec insp-edit"><summary>Edit spec</summary>
          <label style="display:flex;gap:6px;align-items:center;font-size:12px;margin:6px 0 4px">
            operator
            <select class="ed-op" style="flex:0 0 auto;width:90px">
              <option${currentOp === ">=" ? " selected" : ""}>>=</option>
              <option${currentOp === "<=" ? " selected" : ""}><=</option>
              <option${currentOp === "within" ? " selected" : ""}>within</option>
              <option${currentOp === "==" ? " selected" : ""}">==</option>
            </select>
          </label>
          <label style="display:flex;gap:6px;align-items:center;font-size:12px;margin-bottom:8px">
            target
            <input class="ed-target" style="flex:1" value="${escAttr(currentTarget)}">
          </label>
          <button class="ed-save-req" data-id="${escAttr(node.id)}"${dis}>save → neo4j</button>
          <div class="ed-msg" style="color:var(--mut);font-size:11px;margin-top:4px"></div>
        </details>`;
      }

      // test: enable/skip toggle
      if (node.type === "test") {
        const isSkipped = node.status === "skipped";
        editSection += `<details open class="insp-sec insp-edit"><summary>Edit test</summary>
          <label style="display:flex;gap:8px;align-items:center;font-size:12px;margin:6px 0">
            <input type="checkbox" class="ed-test" data-id="${escAttr(node.id)}"${!isSkipped ? " checked" : ""}${dis}> enabled
          </label>
          <div class="ed-msg" style="color:var(--mut);font-size:11px;margin-top:4px"></div>
        </details>`;
      }

      // any node: add context mini-form
      editSection += `<details class="insp-sec insp-edit"><summary>Add context (→ this node + graphiti)</summary>
        <select class="ed-ctype" style="width:100%;margin:6px 0 4px">
          <option>decision</option><option>constraint</option><option>finding</option>
          <option>guidance</option><option>note</option>
        </select>
        <textarea class="ed-ctext" placeholder="context to guide future analysis/build…"
          style="width:100%;height:56px;resize:vertical;margin:2px 0 6px;background:#0e1116;border:1px solid var(--grid);border-radius:6px;color:var(--fg);padding:5px 7px;font-size:12px"></textarea>
        <button class="ed-ctx-save" data-node="${escAttr(node.id)}"${dis}>save context</button>
        <div class="ed-msg" style="color:var(--mut);font-size:11px;margin-top:4px"></div>
      </details>`;

      // delete button (server-side guards project scope)
      editSection += `<div style="margin-top:10px">
        <button class="ed-del" data-id="${escAttr(node.id)}"${dis}
          style="background:#f03e3e22;border:1px solid #f03e3e66;color:#f03e3e;border-radius:6px;padding:4px 10px;font-size:12px;cursor:pointer">
          delete node
        </button>
      </div>`;
    }

    // Context entries — surface any context table rows referencing this node
    let ctxSection = "";
    if (data && data.tables && data.tables.context) {
      const ctxRows = (data.tables.context.rows || []).filter((r) => {
        const tags = String(r.tags || "").toLowerCase();
        const text = String(r.text || "").toLowerCase();
        const id = node.id.toLowerCase();
        return tags.includes(id) || text.includes(id) ||
          (node.label && text.includes(node.label.toLowerCase()));
      });
      if (ctxRows.length) {
        const ctxHtml = ctxRows.map((r) => `<div class="ctx-entry">
          <span class="ctx-type">${esc(r.type || "")}</span>
          <span class="ctx-date">${esc(r.date || "")}</span>
          <div class="ctx-text">${esc(r.text || "")}</div>
        </div>`).join("");
        ctxSection = `<details class="insp-sec"><summary>Context</summary>${ctxHtml}</details>`;
      }
    }

    // requirement + literature already show their props via a styled type-section
    // (Spec / Reference) above — skip the generic props table to avoid a duplicate.
    const genericProps = (node.type === "requirement" || node.type === "literature") ? "" : `<table class="props">${rows}</table>`;

    // Generic "open ↗" affordance — ANY node carrying a `link` prop (a worked-design deep-link,
    // an external page, …) gets the SAME open-in-new-tab button. No node-type check: the
    // nanocavity would get this too if it had a link. (This is the data-driven replacement for
    // the old type-specific "open & optimize" button.)
    const linkProp = (node.props || []).find((p) => p[0] === "link");
    const linkBtnHtml = (linkProp && linkProp[1])
      ? `<a class="insp-link-btn" href="${escAttr(linkProp[1])}" target="_blank" rel="noopener"
           title="open ${escAttr(node.label)}">↗ open ${esc(node.label)}</a>`
      : "";

    // "Open 3D Scene" affordance — only for nodes whose OWN geometry IS the device scene. A
    // node that carries its own deep-link (e.g. a worked-design exercise) uses that link as its
    // affordance instead: the generic device scene would show unrelated geometry (the nanobeam).
    const sceneConfig = (linkProp && linkProp[1]) ? null : sceneForNode(node.id, data);
    const sceneBtnHtml = sceneConfig
      ? `<button class="insp-3d-btn" data-nodeid="${escAttr(node.id)}" title="${escAttr(sceneConfig.label)}">🧊 Open 3D Scene</button>`
      : "";

    // Detect whether this node has a GLB prop → render interactive 3D scene container
    const glbProp = (node.props || []).find((p) => p[0] === "glb");
    const isSceneNode = !!(glbProp || (sceneConfig && sceneConfig.glb));
    const glbUrl = glbProp ? glbProp[1] : (sceneConfig && sceneConfig.glb ? sceneConfig.glb : null);

    let outputSection = "";
    if (isSceneNode && glbUrl) {
      outputSection = `<details open class="insp-sec"><summary>Output — interactive 3D (gdsfactory to_3d)</summary>
        <div id="scene3d-host" style="width:100%;height:300px;background:#0e1116;border:1px solid var(--grid);border-radius:8px"></div>
        ${node.image ? `<img class="insp-img" src="${escAttr(node.image)}" alt="" style="margin-top:6px;opacity:0.5" title="static preview fallback">` : ""}
      </details>`;
    } else if (node.image) {
      outputSection = `<details open class="insp-sec"><summary>Output</summary>
        <img class="insp-img" src="${escAttr(node.image)}" alt=""></details>`;
    } else if (!["parameter", "port", "test", "vvuq"].includes(node.type)) {
      // model_run / artifact / system / … keep an Output section (placeholder) so the
      // verification story is consistent; only intrinsically-output-less node types
      // (parameter/port/test/vvuq) omit the empty section.
      outputSection = `<details open class="insp-sec"><summary>Output</summary>
        <div class="ph">no rendered output</div></details>`;
    }
    // else (parameter/port/test/vvuq): omit the empty Output section (no placeholder noise)

    const askSection = `<details open class="insp-sec" id="node-ask"><summary>Ask about this node</summary>
        <div class="na-answer"></div>
        <div class="na-status"></div>
        <div class="na-row">
          <input class="na-input" type="text" placeholder="Ask about ${escAttr(node.id)}…" autocomplete="off">
          <button class="na-send">Ask</button>
        </div></details>`;
    return `<div class="insp-type">${esc(node.type)} ${st}</div>
      <div class="insp-title">${esc(node.label)}</div>
      ${sceneBtnHtml}
      ${linkBtnHtml}
      ${typeSection}
      ${editSection}
      ${operatorPanel(node)}
      ${genericProps}
      ${node.note ? `<div class="note">${esc(node.note)}</div>` : ""}
      ${outputSection}
      <details open class="insp-sec"><summary>Code</summary><pre class="insp-code"><code>loading…</code></pre></details>
      ${rel ? `<details open class="insp-sec"><summary>Subgraph</summary><div class="rel">${rel}</div></details>` : ""}
      ${ctxSection}
      ${askSection}`;
  }

  function renderTable(table) {
    if (!table || !table.rows.length) return `<div class="ph">No data.</div>`;
    const head = table.columns.map((c) => `<th>${esc(c.label)}</th>`).join("");
    const body = table.rows.map((r) => "<tr>" + table.columns.map((c) => {
      const v = r[c.key];
      if (c.badge) return `<td>${badge(v)}</td>`;
      const cls = c.mono ? ' class="mono"' : "";
      return `<td${cls}>${esc(v == null ? "" : v)}</td>`;
    }).join("") + "</tr>").join("");
    return `<table class="data"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
  }

  function renderCards(items) {
    return `<div class="cards">` + (items || []).map((c) => `<div class="card">
      <h2>${esc(c.title)} ${c.status ? badge(c.status) : ""}</h2>
      <div class="csub">${esc(c.subtitle || "")}</div>
      <table class="props">${(c.props || []).map((p) => `<tr><td class="k">${esc(p[0])}</td><td>${esc(p[1])}</td></tr>`).join("")}</table>
      ${c.note ? `<div class="note">${esc(c.note)}</div>` : ""}</div>`).join("") + `</div>`;
  }

  function renderGallery(figs) {
    return `<div class="gallery">` + (figs || []).map((f) =>
      `<figure><img src="${escAttr(f.src)}" loading="lazy"><figcaption>${esc(f.caption)}</figcaption></figure>`).join("") + `</div>`;
  }

  function renderSensitivity(s) {
    if (!s) return `<div class="ph">No sensitivity data.</div>`;
    const mx = Math.max(...s.tornado.map((t) => t.contribution_nm), 1e-9);
    const bars = s.tornado.map((t) => {
      const w = Math.max(2, 100 * t.contribution_nm / mx);
      return `<div class="trow"><div class="tlab">${esc(t.param)}</div>
        <div class="tbarwrap"><div class="tbar" style="width:${w}%"></div></div>
        <div class="tval mono">±${t.contribution_nm.toFixed(2)} nm <span style="color:var(--mut)">(∂λ/∂p=${t.d_res_d_param})</span></div></div>`;
    }).join("");
    const mc = s.monte_carlo;
    const y1 = (mc.yield_SYS001_resonance_in_band * 100).toFixed(0);
    const y5 = (mc.yield_SYS005_bandgap_ge_100 * 100).toFixed(0);
    // tiny histogram of resonance samples
    const samp = s.samples || [];
    let hist = "";
    if (samp.length) {
      const lo = Math.min(...samp), hi = Math.max(...samp), nb = 24;
      const bins = new Array(nb).fill(0);
      samp.forEach((x) => { bins[Math.min(nb - 1, Math.floor((x - lo) / ((hi - lo) || 1) * nb))]++; });
      const hmax = Math.max(...bins);
      hist = `<div class="hist">` + bins.map((b, i) => {
        const c = lo + (i + 0.5) * (hi - lo) / nb;
        const inband = c >= 1295 && c <= 1305;
        return `<div class="hbar" title="${c.toFixed(1)} nm: ${b}" style="height:${100 * b / hmax}%;background:${inband ? "var(--pass)" : "var(--fail)"}"></div>`;
      }).join("") + `</div><div class="hax"><span>${lo.toFixed(0)}</span><span>spec 1295–1305</span><span>${hi.toFixed(0)} nm</span></div>`;
    }
    const diff = (s.model_diff || []).length ? `<table class="data" style="margin-top:14px"><thead><tr><th>Metric</th><th>1D TMM</th><th>3D FDTD</th><th>Δ</th><th>%</th></tr></thead><tbody>` +
      s.model_diff.map((m) => `<tr><td>${esc(m.metric)}</td><td class="mono">${m.tmm_1d}</td><td class="mono">${m.fdtd_3d}</td><td class="mono">${m.delta}</td><td class="mono">${m.rel_pct}%</td></tr>`).join("") + `</tbody></table>` : "";
    return `<h2 class="sec">Tornado — fabrication-tolerance contribution to resonance λ</h2>
      <div class="tornado">${bars}</div>
      <h2 class="sec">Monte-Carlo yield (N=${mc.n_samples}, e-beam tolerances)</h2>
      <div class="mcrow">
        <div class="mcbox"><span>resonance</span><b>${mc.resonance_mean_nm} ± ${mc.resonance_std_nm} nm</b><small>P5–P95: ${mc.resonance_p5_nm}–${mc.resonance_p95_nm}</small></div>
        <div class="mcbox"><span>SYS-001 yield (λ in band)</span><b class="${y1 >= 80 ? 'good' : 'bad'}">${y1}%</b><small>resonance ∈ [1295,1305]</small></div>
        <div class="mcbox"><span>SYS-005 yield (bandgap)</span><b class="${y5 >= 80 ? 'good' : 'bad'}">${y5}%</b><small>bandgap ≥ 100 nm</small></div>
      </div>${hist}
      <h2 class="sec">1D-vs-3D differential</h2>${diff || '<div class="ph">No FDTD results yet.</div>'}`;
  }

  function _nominal(wf, key) { const p = wf.params.find((x) => x.key === key); return p ? p.nominal : 0; }

  function computeWhatIf(wf, vals, useOffset) {
    const lin = (out) => {
      let v = wf.nominalOut[out];
      for (const pk of ["a_nm", "rmir_nm", "rdef_nm", "n_wg"]) {
        const j = (wf.jac[out] || {})[pk];
        if (j != null) v += j * (vals[pk] - _nominal(wf, pk));
      }
      return v;
    };
    const resonance = lin("resonance_nm") + (useOffset ? wf.fdtd_offset_nm : 0);
    const bandgap = lin("bandgap_nm"), mirrorQ = lin("mirror_Q"), modeV = lin("mode_volume");
    const Qi = vals.Qi, Qc = vals.qc_ratio * vals.Qi, r = vals.qc_ratio;
    const loadedQ = Qi * Qc / (Qi + Qc);
    const ext = -10 * Math.log10(Math.pow((r - 1) / (r + 1), 2));
    const mv = {
      resonance_wavelength_nm: resonance, quality_factor: loadedQ, extinction_ratio_dB: ext,
      insertion_loss_dB: 0, fsr_nm: bandgap, polarization: "TE", intrinsic_quality_factor: Qi,
      mode_volume_cubic_lambda: modeV, bandgap_width_nm: bandgap, num_guided_modes_TE: 1, n_eff: vals.n_wg,
    };
    return { mv, resonance, bandgap, mirrorQ, modeV, loadedQ, ext, Qi };
  }

  function evalReq(op, measured, target) {
    if (measured == null) return false;
    if (op === "within") return measured >= target[0] && measured <= target[1];
    if (op === ">=") return measured >= target;
    if (op === "<=") return measured <= target;
    if (op === "==") return String(measured) === String(target);
    return false;
  }

  function renderWhatIf(wf) {
    if (!wf) return `<div class="ph">No surrogate data (run design/sensitivity.py).</div>`;
    const sliders = wf.params.map((p) => `<div class="wf-row">
      <label>${esc(p.label)} <span class="mono wf-val" id="wf-${p.key}-v"></span></label>
      <input type="range" id="wf-${p.key}" min="${p.min}" max="${p.max}" step="${p.step}" value="${p.nominal}">
    </div>`).join("");
    return `<div class="wf">
      <div class="wf-left">
        <h2 class="sec">Design parameters <button id="wf-reset" style="float:right">reset</button></h2>
        ${sliders}
        <label class="wf-chk"><input type="checkbox" id="wf-offset" checked> apply 1D→3D FDTD offset (+${wf.fdtd_offset_nm.toFixed(1)} nm)</label>
        <p class="note">First-order linear surrogate from the 1D Jacobian + closed-form CMT. Exact near nominal; indicative far from it.</p>
      </div>
      <div class="wf-right">
        <h2 class="sec">Predicted metrics &amp; live requirement check</h2>
        <div id="wf-metrics" class="wf-metrics"></div>
        <div id="wf-reqs" class="wf-reqs"></div>
      </div></div>`;
  }

  // ---------- #43: per-project bundle URL + live identity render + project switcher ----------
  function twinBundleURL() {
    const p = new URLSearchParams(location.search).get("project");
    return p ? "/api/bundle?project=" + encodeURIComponent(p) : "/api/bundle";
  }

  // Idempotent identity render so refreshInPlace() can re-apply it (mount used to be fire-once).
  function renderIdentity(meta) {
    document.title = ((meta && meta.title) || "digital twin") + " · twin explorer";
    const h = document.getElementById("twinTitle");
    const s = document.getElementById("twinSub");
    if (h) h.textContent = "⬡ " + ((meta && meta.title) || "");
    if (s) s.textContent = (meta && meta.subtitle) || "";
  }

  // Populate the project switcher from the live registry; navigate ?project= on change. Dormant
  // (hidden) when /api/domains is absent (pure-static mirror) — no project data is baked into JS.
  function initProjectSwitcher() {
    const sel = document.getElementById("projectSel");
    if (!sel) return;
    // No registry (static mirror, /api/domains 204/absent) → fall back to the BAKED data/domains.json
    // (the build_use_case_projects builder writes it); only if THAT is also absent do we drop the
    // control so it's cleanly absent, not a permanently empty + hidden <select> (reads as broken).
    const drop = () => { try { sel.remove(); } catch (_) {} };
    const populate = (domains) => {
      if (!Array.isArray(domains) || domains.length < 2) { drop(); return; }  // <2 → nothing to switch to
      const cur = new URLSearchParams(location.search).get("project");
      sel.innerHTML = domains.map((d) =>
        `<option value="${escAttr(d.domain_id)}"${d.domain_id === cur ? " selected" : ""}>${esc(d.label)}</option>`).join("");
      sel.style.display = "";
      sel.addEventListener("change", () => {
        location.search = "?project=" + encodeURIComponent(sel.value);
      });
    };
    fetch("/api/domains").then((r) => (r.status === 200 ? r.json() : Promise.reject()))
      .then(populate)
      .catch(() => fetch("data/domains.json").then((r) => (r.ok ? r.json() : Promise.reject()))
        .then(populate).catch(drop));
  }

  // ---------- mount (the only side-effectful function) ----------
  function mount(cfg, data) {
    const app = document.getElementById("app");

    const legend = cfg.legend.map((l) => {
      const c = l.key === "requirement" || l.key === "test" || l.key === "vvuq" ? "#888" : (cfg.nodeTypes[l.key] || {}).color;
      return `<div class="legrow"><label><input type="checkbox" checked data-t="${l.key}"><span class="dot" style="background:${c}"></span>${esc(l.label)}</label><button type="button" class="solo-btn" data-solo="${l.key}" title="show only this type (hide all others)">only</button></div>`;
    }).join("");
    const links = (data.links || []).map((l) => `<a href="${escAttr(l.href)}" target="_blank">↗ ${esc(l.label)}</a>`).join("");

    app.innerHTML = `
      <div class="cmdbar">
        <h1 id="twinTitle">⬡ ${esc(data.meta.title)}</h1><span id="twinSub" class="sub">${esc(data.meta.subtitle)}</span>
        <select id="projectSel" class="project-sel" title="switch project" style="display:none"></select>
        <span id="viewTabs" class="view-tabs"></span>
        <div class="spacer"></div>
        <span id="layoutWrap">layout <select id="layoutSel">${cfg.layouts.map((l) => `<option value="${l}"${l === cfg.defaultLayout ? " selected" : ""}>${LAYOUT_LABEL[l] || l}</option>`).join("")}</select></span>
        <button id="addNodeBtn" style="display:none">＋ node</button>
        <button id="wfToggle">What-If</button>
        <button id="scene3dToggle">3D Scene</button>
        <button id="feedbackToggle">Feedback</button>
        <button id="fleetToggle">Fleet</button>
        ${cfg.navLink ? `<a id="navLink" class="nav-link-btn" href="${escAttr(cfg.navLink.href)}" title="${escAttr(cfg.navLink.title || "")}">${esc(cfg.navLink.label || cfg.navLink.href)}</a>` : ""}
        <button id="capsToggle" title="fleet capabilities catalog">Capabilities</button>
        <button id="groupToggle" title="collapse / expand node groups">⊟ groups</button>
        <button id="themeBtn" title="toggle dark / bright mode">◐ theme</button>
        <button id="fitBtn">fit</button>
        <div class="summary"></div>
      </div>
      <div class="main">
        <div class="left">
          <h3>Node types</h3><div class="legend" id="legend">${legend}</div>
          <h3 style="margin-top:16px">Run a simulation</h3>
          <div class="run-hint">Nodes marked <b class="run-mark">▶</b> are runnable — click one, then hit <b>Optimize</b> in the panel to run a real solver (sax / femwell / FDTD) to a cost target.</div>
          <h3 style="margin-top:16px">Status</h3>
          <div class="legend"><label><span class="dot" style="background:var(--pass)"></span>pass</label>
          <label><span class="dot" style="background:var(--fail)"></span>fail</label>
          <label><span class="dot" style="background:var(--pend)"></span>pending</label></div>
          <h3 style="margin-top:16px">Links</h3>${links}
        </div>
        <div class="view active" id="view-graph">
          <div id="cy"></div>
          <div id="schematic" hidden></div>
          <!-- WC-43 design-graph editor: palette rail + Run button + execution trace. Hidden until
               the "Design graph" tab is active (applyView 'graph-edit'); populated from the operator
               catalog. Drag an operator onto the canvas, draw typed wires, then Run the DAG. -->
          <div id="editorPanel" class="ed-panel" hidden>
            <div class="ed-rail">
              <div class="ed-rail-hd">
                <span class="ed-rail-title">Operators</span>
                <button id="edRun" class="ed-run" type="button" title="execute the wired DAG in topological order">▶ Run graph</button>
              </div>
              <div id="edReadonly" class="ed-readonly" hidden></div>
              <div id="edPalette" class="ed-palette" role="list" aria-label="operator palette"></div>
              <div class="ed-legend" id="edLegend"></div>
              <div id="edTrace" class="ed-trace" role="status" aria-live="polite"></div>
            </div>
          </div>
          <div id="wfOverlay" class="wf-overlay" style="display:none">
            <div class="wf-overlay-hdr">
              <span>What-If</span>
              <button id="wfClose" class="wf-close-btn" aria-label="Close" title="Close">✕</button>
            </div>
            <div class="wf-overlay-body"></div>
          </div>
          <div id="scene3dOverlay" class="scene3d-overlay" style="display:none">
            <div class="wf-overlay-hdr">
              <span id="scene3dTitle">3D Scene</span>
              <div class="s3d-controls">
                <label class="s3d-ctrl-lbl"><input type="checkbox" id="s3dLayersChk"> Layers</label>
                <label class="s3d-ctrl-lbl"><input type="checkbox" id="s3dFieldChk"> EM field</label>
                <label class="s3d-ctrl-lbl s3d-opacity-wrap" id="s3dOpacityWrap" style="display:none">
                  <span>opacity</span>
                  <input type="range" id="s3dOpacitySlider" min="0.05" max="1" step="0.05" value="0.8" style="width:70px">
                </label>
                <label class="s3d-ctrl-lbl" title="Toggle scale ruler overlay">
                  <input type="checkbox" id="s3dRulerChk" checked> Ruler
                </label>
                <label class="s3d-ctrl-lbl" title="Highlight the evanescent bus–cavity coupling region">
                  <input type="checkbox" id="s3dCouplerChk"> Coupler
                </label>
              </div>
              <button id="scene3dClose" class="wf-close-btn" aria-label="Close" title="Close">✕</button>
            </div>
            <div id="scene3dHost" class="scene3d-host"></div>
            <div id="scene3dMarkers" class="scene3d-markers"></div>
            <div id="scene3dPop" class="scene3d-pop" style="display:none"></div>
          </div>
          <div id="feedbackModal" style="display:none">
            <div class="fb-hdr"><span>Send feedback</span><button id="feedbackClose" class="wf-close-btn" aria-label="Close" title="Close">✕</button></div>
            <div class="fb-body">
              <textarea id="fbMessage" placeholder="What&#39;s broken or could be better?" rows="4"></textarea>
              <input id="fbName" type="text" placeholder="Name (optional)">
              <input id="fbEmail" type="email" placeholder="Email (optional)">
              <div class="fb-foot">
                <button id="fbSubmit">Send</button>
                <span id="fbStatus"></span>
              </div>
            </div>
          </div>
          <div id="fleetOverlay" class="wf-overlay" style="display:none">
            <div class="wf-overlay-hdr"><span>Fleet — agents &amp; filesystem</span>
              <button id="fleetClose" class="wf-close-btn" aria-label="Close" title="Close">✕</button></div>
            <div class="wf-overlay-body" id="fleetBody"></div>
          </div>
          <div id="capsOverlay" class="wf-overlay" style="display:none">
            <div class="wf-overlay-hdr"><span>Fleet capabilities — catalog &amp; V&amp;V chain</span>
              <button id="capsClose" class="wf-close-btn" aria-label="Close" title="Close">✕</button></div>
            <div class="wf-overlay-body" id="capsBody"></div>
          </div>
          <div class="inspector" id="inspector"><div id="insp-resize" role="separator" aria-orientation="vertical" aria-label="Resize inspector"></div>${renderInspector(null, data, null)}</div>
        </div>
      </div>
      <div class="foot">Generated ${esc(data.meta.generated)} · generic explorer (pure fns + data + config + css) · data/twin.json</div>`;

    // cytoscape
    const byId = Object.fromEntries(data.graph.nodes.map((n) => [n.id, n]));
    // store original node colors for what-if reset
    const _origColors = {};
    data.graph.nodes.forEach((n) => { _origColors[n.id] = nodeColor(n, cfg); });

    // register the expand-collapse extension once (prototype-level: applies to this instance too)
    if (global.cytoscapeExpandCollapse && !global.__ecRegistered) {
      try { global.cytoscape.use(global.cytoscapeExpandCollapse); global.__ecRegistered = true; }
      catch (e) { console.warn("[explorer] expand-collapse registration failed; grouping disabled:", e); }
    }
    // register cytoscape-edgehandles once (drag typed wires between operator nodes — WC-43 editor).
    // Absent CDN -> the Design graph view still renders (palette + read-only note); only drawing is off.
    if (global.cytoscapeEdgehandles && !global.__ehRegistered) {
      try { global.cytoscape.use(global.cytoscapeEdgehandles); global.__ehRegistered = true; }
      catch (e) { console.warn("[explorer] edgehandles registration failed; wiring disabled:", e); }
    }
    const cy = global.cytoscape({
      container: document.getElementById("cy"),
      elements: cyElements(data.graph, cfg),
      style: cyStyle(cfg),
      // preset (no-op): the FIRST real layout is applyView(graphViews[0]) below. Running a
      // full-graph animated layout here raced applyView's visible-slice layout (last writer
      // per node wins) — the boot System Diagram came out sprawled vs every later return.
      layout: { name: "preset" },
      wheelSensitivity: 0.2,
      // Clamp zoom so cy.fit() on a single-/few-node graph (e.g. a gf device's lone system node in
      // the System Diagram view) doesn't blow the node up to fill the viewport with an oversized
      // off-node label. Big graphs fit at zoom < 1 and are unaffected. (User-reported "giant blob".)
      maxZoom: 2.0,
      minZoom: 0.05,
    });
    applyThemeToGraph(cy, cfg);                 // #139: align graph colors with the active theme
    // #27/#14: a collapsed group aggregates each child edge into its OWN meta-edge → dense "fans"
    // between boxes. Bundle them: keep ONE meta-edge per (unordered) box-pair so the overview reads
    // as a clean system diagram. dedupeMetaEdges() runs after every collapse.
    function dedupeMetaEdges() {
      const seen = new Set();
      cy.edges(".cy-expand-collapse-meta-edge").forEach((e) => {
        const a = e.source().id(), b = e.target().id();
        const key = a < b ? a + " " + b : b + " " + a;
        if (seen.has(key)) e.hide(); else { seen.add(key); e.show(); }
      });
    }
    // cose/breadthfirst on a SLICE chokes on the grouping COMPOUNDS (sliced views became a strip /
    // over-spread). flattenCompounds moves leaf nodes OUT of their group boxes for typed/sliced views;
    // restoreCompounds re-parents them (data._grp) so the System Model path can collapse again.
    function flattenCompounds() {
      cy.nodes("[_grp]").forEach((n) => { try { if (n.isChild()) n.move({ parent: null }); } catch (_) {} });
    }
    function restoreCompounds() {
      cy.nodes("[_grp]").forEach((n) => { try { if (!n.isChild()) n.move({ parent: n.data("_grp") }); } catch (_) {} });
    }
    function collapseGroups(opts) {
      if (!cy.__ec) return;
      restoreCompounds();                                        // undo any flatten before re-collapsing
      try { cy.__ec.collapseAll(opts); dedupeMetaEdges(); }
      catch (e) { console.warn("[explorer] collapse failed (graph may stay expanded):", e); }
    }
    // relayoutGrouped(): lay out the WHOLE grouped System Model, then fit. Unlike expandInPlace()
    // (a single-box drill-down that pins geographic anchors), the #groupToggle button is a GLOBAL
    // state flip — collapseAll/expandAll re-inserts the meta-nodes at the origin with NO position,
    // so they piled on top of each other at top-left (the "terrible mess of overlapping overlays"
    // bug). A toggle changes the laid-out set, so it MUST relayout. Drill-down (dbltap / semantic
    // zoom) still NEVER relayouts, so its anchor-fixed contract is untouched.
    //   COLLAPSED → lay out the tidy meta-node BOXES (compounds kept), exactly like the Overview tab.
    //   EXPANDED  → FLATTEN the compounds first (breadthfirst/cose choke on parent boxes → a squashed
    //               strip), so the revealed leaves lay out as one clean flat graph like the typed views.
    function relayoutGrouped(animate = true) {
      if (cy.__viewKind !== "grouped") return;                   // typed/sliced views own their own layout
      const expanded = cy.nodes(".cy-expand-collapse-collapsed-node").length === 0;
      expanded ? flattenCompounds() : restoreCompounds();        // flat for leaves, boxes for collapsed
      cy.batch(() => cy.elements().show());                      // grouped System Model hides nothing
      // flattened leaves left their group parents EMPTY → tinted squares floating in the flat graph.
      // Hide them when expanded (the typed/sliced flat views do the same); boxes ARE the view when
      // collapsed, so keep them shown then.
      if (expanded) cy.batch(() => cy.nodes("[?isGroup]").hide());
      dedupeMetaEdges();                                         // show() un-hid the deduped meta-edges
      if (cfg.labelZoom) {                                       // reset the billboard font (see applyView)
        cy.elements().style("font-size", cfg.labelZoom.target + "px");
        cy.nodes().style("text-max-width", labelMaxWidth(cfg.labelZoom.target, cfg.labelZoom) + "px");
      }
      const vis = cy.elements(":visible");
      // COLLAPSED → breadthfirst (the compact box diagram, like Overview). EXPANDED → cose: the
      // flat full graph is large, and breadthfirst squashes a wide flat graph into a one-row strip
      // (issue #24); cose spreads the leaves out as a force layout, the same way the sliced views do.
      const name = expanded ? "cose" : cfg.defaultLayout;
      const lay = vis.layout(Object.assign(layoutOpts(name, vis), { animate }));
      lay.one("layoutstop", refit);
      lay.run();
    }
    // Expand ONE box IN PLACE: its children come back as a tidy local cluster AROUND the box's
    // position and NOTHING else moves — fixed geographic anchors (no global relayout on drill-down,
    // whether the drill is a double-click, semantic zoom, or an agent graph-control command).
    function expandInPlace(box, anim = true) {
      // anim=false => SYNCHRONOUS placement: callers that fit/center right after (the agent's
      // focus_node via reveal()) must see FINAL positions, not a mid-animation frame.
      const p = box.position();
      cy.__ec.expand(box);
      const kids = box.children();
      if (!kids.length) return;
      kids.show();   // the plugin restores stashed children with their PRE-collapse visibility — but the
                     // boot type-slice (System Diagram) had hidden the grouped nodes, so they restore
                     // HIDDEN; a drill-down must reveal them, else the box expands into nothing (#viz-drilldown).
      const side = Math.max(170, Math.ceil(Math.sqrt(kids.length)) * 95);
      kids.layout({ name: "grid", fit: false, animate: anim, animationDuration: 250,
                    boundingBox: { x1: p.x - side / 2, y1: p.y - side / 2, w: side, h: side } }).run();
    }

    // #27/#14: hierarchical grouping — DEFAULT-COLLAPSE the group boxes so the first thing an
    // engineer sees is a clean system diagram (<= cfg.grouping.maxVisible objects), not the full
    // busy graph. cy.__ec exposes expandAll/collapseAll for the toggle, view switcher, and tests.
    (function initGrouping() {
      try {
        if (typeof cy.expandCollapse !== "function") return;     // extension absent → ungrouped
        cy.__ec = cy.expandCollapse({
          // NO layoutBy: expanding/collapsing must NEVER re-layout the whole graph — the
          // geographic anchors (where every box/anchor sits) stay FIXED; expandInPlace() gives the
          // revealed children a tidy LOCAL cluster instead.
          // cueEnabled:false — the cue overlay is a full-size <canvas> over #cy that intercepts
          // pointer events meant for the What-If/inspector panels. Expand/collapse via the
          // #groupToggle button, double-clicking a group, or semantic zoom instead.
          fisheye: false, animate: true, undoable: false, cueEnabled: false,
        });
        cy.__grouped = computeGrouping(data.graph.nodes, cfg).active;
        cy.__viewKind = "grouped";                               // the boot view is the grouped System Diagram
        if (cy.__grouped) collapseGroups();
      } catch (e) { console.warn("[explorer] grouping init failed (degrading to ungrouped):", e); cy.__ec = null; }
    })();
    // BILLBOARD labels: a ~constant ON-SCREEN font size at any zoom (cytoscape font is model-space).
    // Pure fontForZoom() + this thin shell. The min-zoom floor (target/max) prevents zooming out so
    // far that the on-screen size would drop below `target` (= 13px ≈ 9.75pt) — so text is NEVER < 9pt.
    if (cfg.labelZoom) {
      const lz = cfg.labelZoom;
      // No min-zoom cap: dense views must be able to zoom out to fit. The 9pt floor is enforced by
      // `min-zoomed-font-size` in config (labels HIDE below 9pt-effective rather than render tiny),
      // and the billboard below keeps sparse-view labels above it so they stay shown.
      const maxVis = (cfg.grouping && cfg.grouping.maxVisible) || 16;
      const applyZoomFont = () => {
        // billboard (constant ON-SCREEN size) only for SPARSE views; dense views (many expanded
        // nodes) keep the native target font so constant-size labels don't pile up (issue #24).
        const dense = cy.nodes(":visible").length > maxVis;
        const n = dense ? lz.target : fontForZoom(cy.zoom(), lz);
        cy.batch(() => {
          cy.elements().style("font-size", Number(n).toFixed(1) + "px");
          cy.nodes().style("text-max-width", labelMaxWidth(n, lz) + "px");
        });
      };
      cy.on("zoom", applyZoomFont);
      applyZoomFont();
    }
    // #27 + ADT convention: double-click a collapsed group to DRILL IN (expand to its members);
    // double-click an expanded container to collapse it. (The toggle expands/collapses all.)
    cy.on("dbltap", "node", (e) => {
      if (!cy.__ec) return;
      const n = e.target;
      try {
        if (n.hasClass("cy-expand-collapse-collapsed-node")) { expandInPlace(n); }
        else if (n.isParent()) { cy.__ec.collapse(n); dedupeMetaEdges(); }
      } catch (e) { console.warn("[explorer] drill-in expand/collapse failed:", e); }
    });
    // GOOGLE-MAPS-STYLE SEMANTIC ZOOM — the System Diagram contract: nothing is ever HIDDEN, every
    // node lives inside a group box, and ZOOM is the drill-down. Zoom into a box and it expands IN
    // PLACE into its next hierarchy layer; zoom back out and it folds into one node again. Pure
    // semanticZoomActions() decides; this debounced shell applies. Grouped view only — sliced
    // views (Flow/…) are flat by design.
    (function initSemanticZoom() {
      const t = cfg.grouping && cfg.grouping.semanticZoom;
      if (!t || !cy.__ec) return;
      const measure = (n, collapsed) => {
        const b = n.renderedBoundingBox({ includeLabels: false, includeOverlays: false });
        return { id: n.id(), collapsed, x1: b.x1, y1: b.y1, x2: b.x2, y2: b.y2 };
      };
      const apply = () => {
        if (!cy.__ec || cy.__viewKind !== "grouped") return;
        const groups = [];
        cy.nodes(".cy-expand-collapse-collapsed-node").forEach((n) => groups.push(measure(n, true)));
        cy.nodes("[?isGroup]:visible").forEach((n) => { if (n.isParent()) groups.push(measure(n, false)); });
        const acts = semanticZoomActions(groups, { w: cy.width(), h: cy.height() }, t);
        if (!acts.expand.length && !acts.collapse.length) return;
        try {
          acts.expand.forEach((id) => expandInPlace(cy.getElementById(id)));
          acts.collapse.forEach((id) => cy.__ec.collapse(cy.getElementById(id)));
          if (acts.collapse.length) dedupeMetaEdges();
        } catch (e) { console.warn("[explorer] semantic zoom failed:", e); }
      };
      let szTimer = null;
      cy.on("zoom pan", () => { clearTimeout(szTimer); szTimer = setTimeout(apply, 180); });
    })();
    // layoutOpts(name, eles?) — `eles` is the collection actually being laid out (the visible
    // slice for a view). It matters for breadthfirst roots: pinning a root that is NOT in the
    // collection makes cytoscape collapse every node onto one line → labels stack (issue #24).
    function layoutOpts(n, eles) {
      // nodeDimensionsIncludeLabels: lay out treating each node's footprint as INCLUDING its
      // (bounded) label, so avoidOverlap/repulsion keep LABELS apart, not just the dots (issue #24)
      const o = { name: n, animate: true, animationDuration: 500, padding: 50, nodeDimensionsIncludeLabels: true };
      if (n === "breadthfirst") {
        // small views (e.g. the System Diagram = system + subsystems + ports) stay COMPACT so they
        // fit on screen above the billboard min-zoom floor; the big graph keeps the wide spacing.
        o.directed = true; o.avoidOverlap = true;
        // Small graphs were too tight at 1.2 — a 7-node Overview with long labels (e.g. a gf use-case
        // project: "inverse design (gdsfactory-pdk-v1)") overlapped. 1.8 separates the labels while
        // still fitting on screen; the short-label System Diagram (≤4 nodes) stays compact at 1.5.
        const _nn = eles ? eles.nodes().length : 0;
        o.spacingFactor = _nn <= 4 ? 1.5 : _nn < 9 ? 1.8 : 2.4;
        // deterministic same-depth ordering: collection order differs between the boot
        // collapse and every re-collapse (the extension re-inserts boxes), which silently
        // swapped breadthfirst columns between first load and return. Sort ties by id.
        o.depthSort = (a, b) => String(a.id()).localeCompare(String(b.id()));
        const r = data.graph.nodes.find((x) => x.type === "system");
        // Only seed the system node as root when it's present in what we're laying out.
        // Sliced views (Verification/Flow) HIDE it → let breadthfirst auto-pick roots from
        // the slice's own source nodes so it builds a real, spread-out tree (issue #24).
        const present = r && (eles ? eles.getElementById(r.id).nonempty() : true);
        if (present) o.roots = [r.id];
      }
      if (n === "cose") {
        Object.assign(o, { idealEdgeLength: 200, nodeRepulsion: 52000, gravity: 0.05, numIter: 2800, nodeOverlap: 70, componentSpacing: 200 });
        // Spread into the WIDE canvas box so the flat graph uses the full horizontal extent
        // instead of packing into a ~square that wastes ~60% of the canvas width (the expanded
        // System Diagram + Dependency views were pinned to a thin column). Low gravity keeps it
        // from collapsing back to the centre.
        try {
          const W = cy.width(), H = cy.height();
          if (W > 0 && H > 0) o.boundingBox = { x1: 0, y1: 0, w: W, h: H };
        } catch (_) {}
      }
      if (n === "concentric") { o.concentric = (e) => ({ system: 6, subsystem: 5, requirement: 4, model_run: 3, vvuq: 2, test: 2, artifact: 1 }[e.data("ntype")] || 1); o.levelWidth = () => 1; }
      return o;
    }
    const insp = document.getElementById("inspector");

    // drag-to-resize the inspector. Proper pattern: pointer events + setPointerCapture so the
    // handle keeps receiving moves while the cursor drags LEFT (toward centre) OVER the
    // cytoscape <canvas> — the old document-mousemove version lost those moves to the canvas,
    // so the panel could never widen (issue #1). Width = distance from the right edge.
    (function wireInspResize() {
      if (document.__inspResizeWired) return;   // guard: don't stack listeners if mount() reruns
      document.__inspResizeWired = true;
      const root = document.documentElement;
      document.addEventListener("pointerdown", (e) => {
        const handle = e.target.closest && e.target.closest("#insp-resize");
        if (!handle) return;
        e.preventDefault();
        try { handle.setPointerCapture(e.pointerId); } catch (_) {}   // handle owns the whole drag
        document.body.style.userSelect = "none";
        document.body.style.cursor = "col-resize";   // keep the resize cursor over the canvas
        const move = (ev) => {
          const maxW = Math.max(280, window.innerWidth - 360);   // keep the graph usable (>=360px)
          const w = Math.min(maxW, Math.max(280, window.innerWidth - ev.clientX));
          root.style.setProperty("--insp-w", w + "px");
          try { cy.resize(); } catch (_) {}   // #cy shrank (min-width:0) — re-render to the new size
        };
        const end = (ev) => {
          try { handle.releasePointerCapture(ev.pointerId); } catch (_) {}
          window.removeEventListener("pointermove", move, true);
          window.removeEventListener("pointerup", end, true);
          window.removeEventListener("pointercancel", end, true);
          document.body.style.userSelect = "";
          document.body.style.cursor = "";
        };
        // Listen on WINDOW in the CAPTURE phase (not just the handle): capture-phase moves
        // arrive before cytoscape's canvas can stopPropagation, and don't depend on
        // setPointerCapture — which Chromium honors over the <canvas> but Safari/trackpad can
        // drop, leaving the panel un-widenable (issue #1, the part the prior fix missed).
        window.addEventListener("pointermove", move, true);
        window.addEventListener("pointerup", end, true);
        window.addEventListener("pointercancel", end, true);
      });
    })();

    const _askHistory = {};   // per-node conversation history: {nodeId: [{q, a}]}
    function bindNodeAsk(node, panel) {
      const root = panel.querySelector("#node-ask");
      if (!root || !node) return;
      const input = root.querySelector(".na-input");
      const sendBtn = root.querySelector(".na-send");
      const ansEl = root.querySelector(".na-answer");
      const statusEl = root.querySelector(".na-status");
      const endpoint = (cfg.ragEndpoint || "").replace(/\/$/, "");
      // render any prior turns for this node
      const hist = (_askHistory[node.id] = _askHistory[node.id] || []);  // live array (same ref pushed to below)
      ansEl.innerHTML = hist.map((t) =>
        `<div class="na-turn"><div class="na-q">${esc(t.q)}</div><div class="na-a">${esc(t.a)}</div></div>`).join("");
      async function ask() {
        const q = input.value.trim();
        if (!q) return;
        if (!endpoint) { statusEl.textContent = "RAG endpoint not configured."; return; }
        sendBtn.disabled = true; input.value = "";
        const t0 = Date.now();
        const timer = setInterval(() => { statusEl.textContent =
          `thinking… ${((Date.now() - t0) / 1000).toFixed(0)}s (reasoning model)`; }, 500);
        const question = `[Answer about this specific node using its CURRENT state below]\n` +
          `${nodeAskContext(node)}\n` +
          (hist.length ? `Conversation so far:\n` + hist.map((t) => `Q: ${t.q}\nA: ${t.a}`).join("\n") + "\n" : "") +
          `\nUser question: ${q}`;
        try {
          const r = await fetch(endpoint + "/api/ask", {
            method: "POST", headers: { "Content-Type": "application/json" },
            // #213: ground the RAG on the active project, not just the nanobeam twin
            body: JSON.stringify({ question, project: new URLSearchParams(location.search).get("project") || undefined }),
          });
          clearInterval(timer); statusEl.textContent = "";
          const data = await safeJson(r);
          const a = r.ok && data ? (data.answer || "(no answer)")
                  : (data && data.error) || (r.ok ? "(guidance service returned an empty response)"
                                                   : ("guidance service unavailable — HTTP " + r.status));
          (_askHistory[node.id] = _askHistory[node.id] || []).push({ q, a });
          if (insp.dataset.current === node.id) {
            ansEl.innerHTML += `<div class="na-turn"><div class="na-q">${esc(q)}</div><div class="na-a">${esc(a)}</div></div>`;
          }
        } catch (e) {
          clearInterval(timer); statusEl.textContent = "request failed: " + e.message;
        } finally { sendBtn.disabled = false; }
      }
      sendBtn.onclick = ask;
      input.addEventListener("keydown", (e) => { if (e.key === "Enter") ask(); });
    }

    // Imperative companion to operatorPanel(): wires the Run button to the REAL /demo endpoint and
    // renders the response via the pure operatorResultHtml(). Service URL resolves the same way as the
    // design-exercise page (?svc → window.GF_DEMO_URL → cfg.demoEndpoint) — never hardcoded here.
    function bindOperatorRun(node, panel) {
      const root = panel.querySelector("#node-op");
      if (!root || !node || !node.op) return;
      const op = node.op;
      const runBtn = root.querySelector(".op-run");
      const statusEl = root.querySelector(".op-status");
      const resultEl = root.querySelector(".op-result");
      const svc = (new URLSearchParams(location.search).get("svc") || global.GF_DEMO_URL ||
                   cfg.demoEndpoint || "").replace(/\/$/, "");
      async function run() {
        if (!svc) { statusEl.textContent = "live compute service not configured (static view)."; return; }
        const q = new URLSearchParams();
        root.querySelectorAll(".op-input").forEach((i) => { if (i.value !== "") q.set(i.dataset.name, i.value); });
        // ride-along the fixed (non-tunable) inputs — e.g. gfsweep's {component} — from op.fixed
        if (op.fixed && typeof op.fixed === "object")
          Object.keys(op.fixed).forEach((k) => q.set(k, op.fixed[k]));
        runBtn.disabled = true;
        const t0 = Date.now();
        const timer = setInterval(() => { statusEl.textContent =
          `running ${op.route}… ${((Date.now() - t0) / 1000).toFixed(0)}s (real solver)`; }, 400);
        try {
          const r = await fetch(`${svc}/demo/${encodeURIComponent(op.route)}?${q.toString()}`);
          clearInterval(timer); statusEl.textContent = "";
          const d = await safeJson(r);
          // distinguish a transport failure (HTTP N) from a 200 with an unreadable body — web-ui-critic #6
          if (!r.ok) { statusEl.textContent = "compute failed — HTTP " + r.status; return; }
          if (!d) { statusEl.textContent = "solver returned an unreadable response"; return; }
          if (panel.parentNode && insp.dataset.current === node.id) resultEl.innerHTML = operatorResultHtml(op, d);
        } catch (e) {
          clearInterval(timer); statusEl.textContent = "request failed: " + e.message;
        } finally { runBtn.disabled = false; }
      }
      runBtn.onclick = run;
    }

    async function show(id) {
      insp.innerHTML = `<div id="insp-resize" role="separator" aria-orientation="vertical" aria-label="Resize inspector"></div>` + renderInspector(byId[id], data, cy);
      insp.dataset.current = id;                                   // mark which node owns the panel
      insp.querySelectorAll("[data-goto]").forEach((a) => a.onclick = () => focusEntity(a.dataset.goto));
      bindNodeAsk(byId[id], insp);
      bindOperatorRun(byId[id], insp);

      // Wire "Open 3D Scene" affordance button
      const btn3d = insp.querySelector(".insp-3d-btn");
      if (btn3d) {
        btn3d.onclick = () => {
          const nid = btn3d.dataset.nodeid;
          const cfg3d = sceneForNode(nid, data);
          if (cfg3d) _openScene(cfg3d);
        };
      }
      // Bind inline edit controls (workbench.js sets window.__wb when backend is present)
      if (global.__wb && global.__wb.bind) global.__wb.bind(id, insp);

      // Mount 3D scene if this is a scene node (has #scene3d-host)
      const sceneHost = insp.querySelector("#scene3d-host");
      if (sceneHost && global.mountScene) {
        const node = byId[id];
        const glbProp = (node && node.props || []).find((p) => p[0] === "glb");
        const glbUrl = glbProp ? glbProp[1] : ((sceneForNode(id, data) || {}).glb || null);
        try {
          global.mountScene(sceneHost, glbUrl, {
            meshMap: (sceneForNode(systemNodeId(data), data) || {}).meshMap || {},
            partColors: data.graph.nodes.reduce((a, n) => { if (n.scene && n.scene.color) a[n.id] = n.scene.color; return a; }, {}),
            statusOf: (nid) => {
              const n = (data.graph.nodes.find((x) => x.id === nid));
              return n ? n.status : null;
            },
            onPick: (nid) => {
              const el = cy.$(`#${CSS.escape(nid)}`);
              if (el.length) { cy.elements().addClass("dim"); el.closedNeighborhood().removeClass("dim"); el.select(); }
              show(nid);
            },
          });
        } catch (e) {
          console.warn("[explorer] mountScene error:", e);
        }
      }

      // Highlight mesh in 3D scene when a twin node is selected
      if (global.__scene && global.__scene.select) {
        try { global.__scene.select(id); } catch (_) {}
      }

      const idx = await _loadCode();
      if (insp.dataset.current !== id) return;                     // a newer show() won; don't clobber its panel
      const codeEl = insp.querySelector(".insp-code code");
      if (codeEl) {
        const entries = idx[id] || [];
        if (entries.length) {
          codeEl.textContent = entries.map((e) => `# ${e.file}\n${e.code}`).join("\n\n");
          if (window.hljs) window.hljs.highlightElement(codeEl);
        } else {
          // no source maps to this node (param/port/test/vvuq, or an un-mapped run) → omit the
          // empty Code section entirely rather than rendering a "no source mapped" placeholder.
          const sec = codeEl.closest("details.insp-sec");
          if (sec) sec.remove();
        }
      }
    }
    cy.on("tap", "node", (e) => {
      cy.elements().addClass("dim"); e.target.closedNeighborhood().removeClass("dim");
      const nodeId = e.target.id();
      if (global.__scene && global.__scene.select) { try { global.__scene.select(nodeId); } catch (_) {} }
      show(nodeId);
    });
    cy.on("tap", (e) => { if (e.target === cy) { cy.elements().removeClass("dim"); insp.innerHTML = renderInspector(null, data, cy); } });

    document.getElementById("layoutSel").onchange = (e) => cy.layout(layoutOpts(e.target.value)).run();
    // ONE canonical camera fit (visible elements, the layoutOpts padding). Three diverging
    // conventions (45 button/dock, 50 layout, 60 typed) made the boot camera differ from
    // every return — refit() is the single source the button, the typed layoutstop, and the
    // console dock all share.
    const refit = () => { try { cy.fit(cy.elements(":visible"), 50); } catch (_) {} };
    document.getElementById("fitBtn").onclick = refit;
    document.getElementById("themeBtn").onclick = () => {
      const root = document.documentElement;
      const next = root.dataset.theme === "dark" ? "light" : "dark";
      root.dataset.theme = next;
      try { localStorage.setItem("theme", next); } catch (e) { /* private mode */ }
      applyThemeToGraph(cy, cfg);               // #139: the canvas is not CSS — restyle it too
    };
    (function wireGroupToggle() {
      const btn = document.getElementById("groupToggle");
      if (!btn) return;
      if (!cy.__ec) { btn.style.display = "none"; return; }       // no grouping active → hide control
      let collapsed = !!cy.__grouped;
      const sync = () => { btn.textContent = collapsed ? "⊞ expand" : "⊟ collapse"; };
      sync();
      btn.onclick = () => {
        // The toggle is a GLOBAL group state flip, so it operates on the grouped System Model — not
        // whatever typed/sliced view happens to be active (expanding boxes onto a typed slice piled
        // them, unlaid-out, at the origin). Switch into the grouped view first, then flip, then
        // relayoutGrouped() lays the boxes out cleanly (mirrors the Overview tab).
        try {
          cy.__viewKind = "grouped";
          collapsed ? (cy.__ec.expandAll(), cy.nodes().show()) : collapseGroups();   // expandAll restores children HIDDEN (see expandInPlace) → reveal them
          collapsed = !collapsed;
          relayoutGrouped();
        } catch (e) { console.warn("[explorer] group toggle failed (label unchanged):", e); }
        sync();   // flip the label ONLY if the toggle actually applied — else the button lies about the graph
      };
    })();

    // ---- view registry: System Model / Dependency / Verification tabs (3D Scene / What-If /
    // Feedback remain overlay buttons). Each graph view is a SLICE — the JS mirror of
    // views.py::slice_for_view: prefix-match the edge label (AFFECTS carries '(+95.41)'). ----
    const edgePrefix = (lbl) => String(lbl || "").split(" (")[0].split("(")[0].trim();
    // PURE rendering decision — the JS mirror of views.py::slice_for_view. Given the edge data
    // ({id,source,target,label}) + a graph-layout view, return the visible {edges,nodes} id sets.
    // No cytoscape, no side effects: deterministic + directly testable (exposed below). applyView
    // is the thin imperative SHELL that applies this pure result to the graph.
    function viewSlice(edgeData, view) {
      const want = new Set(view.edgePrefixes), edges = new Set(), nodes = new Set();
      for (const e of edgeData) {
        if (want.has(edgePrefix(e.label))) { edges.add(e.id); nodes.add(e.source); nodes.add(e.target); }
      }
      return { edges, nodes };   // incident nodes only
    }
    // PURE: the SYSTEM DIAGRAM slice — only nodes whose type is in view.types (the architecture:
    // system/subsystem/port) + the edges between two such nodes (containment/coupling). A NODE-type
    // slice (no edge-prefix); this is the clean block diagram an engineer sees first.
    function typeSlice(nodeData, edgeData, view) {
      const types = new Set(view.types || []);
      const nodes = new Set();
      for (const n of nodeData) if (types.has(n.ntype)) nodes.add(n.id);
      const edges = new Set();
      for (const e of edgeData) if (nodes.has(e.source) && nodes.has(e.target)) edges.add(e.id);
      return { nodes, edges };
    }
    // WC-43 design-graph editor: the edit canvas is a CLEAN WORKSPACE showing only the design graph
    // the user is building — operator nodes, the dropped seed/output params, and the dataflow
    // (INPUT/OUTPUT) wires between them — NOT the whole system-model twin (requirements/tests/lit/…),
    // which is noise for wiring. Empty to start; grows as you drag + wire.
    function designGraphNodeIds() {
      const ids = new Set();
      Object.values(byId).forEach((n) => {
        const isOp = n.type === "operator" || !!n.compute;
        const added = (n.props || []).some((p) => p[0] === "added" && String(p[1]).includes("design-graph"));
        if (isOp || added) ids.add(n.id);
      });
      ((data.graph && data.graph.edges) || []).forEach((e) => {   // seeds/outputs joined by dataflow
        if (e.label === "INPUT" || e.label === "OUTPUT") { ids.add(e.source); ids.add(e.target); }
      });
      return ids;
    }
    function applyEditVisibility() {
      const ids = designGraphNodeIds();
      cy.batch(() => {
        cy.elements().hide();
        cy.nodes().forEach((n) => { if (ids.has(n.id())) n.show(); });
        cy.edges().forEach((e) => {
          const l = e.data("label");
          if ((l === "INPUT" || l === "OUTPUT") && ids.has(e.data("source")) && ids.has(e.data("target"))) e.show();
        });
      });
    }
    function applyView(view) {
      if (!view || view.kind === "overlay") return;                // overlays render their own panel
      // Schematics (#27 item 2): a mermaid block diagram in an ABSOLUTE overlay div — #cy is
      // never reparented/destroyed; every other view path hides the panel again.
      const schematicEl = document.getElementById("schematic");
      if (view.kind === "mermaid") {
        if (schematicEl) { schematicEl.hidden = false; renderSchematic(schematicEl); }
        cy.__viewKind = "schematic";                               // gates semantic zoom off
        return;                                                    // the graph underneath is untouched
      }
      if (schematicEl) schematicEl.hidden = true;
      // WC-43 design-graph editor: leaving it tears the editor down; entering it makes a free flat
      // canvas with typed-wire drawing on. viewKind "edit" self-disables semantic zoom + relayoutGrouped.
      if (cy.__viewKind === "edit" && view.kind !== "graph-edit") editor.exit();
      if (view.kind === "graph-edit") {
        cy.__viewKind = "edit";
        if (cy.__ec) { try { cy.__ec.expandAll({ animate: false }); } catch (_) {} }
        flattenCompounds();                                        // free the leaf nodes from group boxes
        applyEditVisibility();                                     // clean canvas: only the design graph
        if (cfg.labelZoom) {
          cy.elements().style("font-size", cfg.labelZoom.target + "px");
          cy.nodes().style("text-max-width", labelMaxWidth(cfg.labelZoom.target, cfg.labelZoom) + "px");
        }
        const visE = cy.elements(":visible");
        const layE = visE.layout(layoutOpts(view.layout || cfg.defaultLayout, visE));
        layE.one("layoutstop", refit); layE.run();
        editor.enter();
        return;
      }
      const typed = view.kind === "graph-types";                   // type-filtered (config-driven, optional)
      const sliced = !typed && !(view.kind === "graph" || !view.edgePrefixes);
      cy.__viewKind = typed ? "typed" : (sliced ? "sliced" : "grouped");   // gates semantic zoom
      // grouping composes with views: the System Diagram + sliced views (Flow/Dependency/Verification)
      // operate on the FLAT graph, so expand groups first (synchronously, so the slice reads real
      // edges); the full System Model view re-collapses to the grouped diagram.
      if (cy.__ec) {
        try { (typed || sliced) ? cy.__ec.expandAll({ animate: false }) : (cy.__grouped && collapseGroups({ animate: false })); }
        catch (e) { console.warn("[explorer] view group sync failed; the slice may be stale:", e); }
      }
      if (typed || sliced) flattenCompounds();                   // flat graph -> cose/breadthfirst lays out cleanly (#24/#40)
      if (typed) {
        const slice = typeSlice(cy.nodes().map((n) => n.data()), cy.edges().map((e) => e.data()), view);
        cy.batch(() => {                                           // group boxes hidden too (type 'group')
          cy.nodes().forEach((n) => (slice.nodes.has(n.id()) ? n.show() : n.hide()));
          cy.edges().forEach((e) => (slice.edges.has(e.id()) ? e.show() : e.hide()));
        });
      } else if (!sliced) {
        cy.batch(() => cy.elements().show());                      // System Model = the whole graph
        dedupeMetaEdges();   // show() above un-hid the duplicate meta-edges the collapse deduped
      } else {
        const slice = viewSlice(cy.edges().map((e) => e.data()), view);   // pure compute …
        cy.batch(() => {                                                  // … thin imperative apply
          cy.edges().forEach((e) => (slice.edges.has(e.id()) ? e.show() : e.hide()));
          cy.nodes().forEach((n) => {
            // group boxes stay visible so their sliced children can render (hiding a parent in
            // cytoscape hides its children); then prune boxes that end up empty in this slice.
            if (n.data("isGroup")) { n.show(); return; }
            slice.nodes.has(n.id()) ? n.show() : n.hide();
          });
          cy.nodes("[?isGroup]").forEach((g) => { if (g.children(":visible").length === 0) g.hide(); });
        });
      }
      const vis = cy.elements(":visible");
      // Reset to the normal (target) font before laying out, so a stale zoomed-out BILLBOARD size
      // doesn't make nodeDimensionsIncludeLabels treat nodes as huge and over-spread the layout into
      // a strip. The billboard re-applies on the post-layout fit's zoom event.
      if (cfg.labelZoom) {
        cy.elements().style("font-size", cfg.labelZoom.target + "px");
        cy.nodes().style("text-max-width", labelMaxWidth(cfg.labelZoom.target, cfg.labelZoom) + "px");
      }
      const lay = vis.layout(layoutOpts(view.layout || cfg.defaultLayout, vis));   // slice -> roots are slice-local (#24)
      if (typed) lay.one("layoutstop", refit);
      lay.run();
      const ls = document.getElementById("layoutSel");
      if (view.layout && ls) ls.value = view.layout;
    }
    // Pure: visibility map for node-type filtering. soloType=null => all visible;
    // otherwise ONLY soloType is visible ("show only this, hide all others", issue #5).
    function typeVisibility(typeKeys, soloType) {
      const vis = {};
      for (const t of typeKeys) vis[t] = soloType == null ? true : t === soloType;
      return vis;
    }
    // #43: identity render is centralized (idempotent) so refreshInPlace() re-applies it; the
    // project switcher hydrates from /api/domains (hidden on the static mirror).
    renderIdentity(data.meta);
    initProjectSwitcher();
    // expose the pure rendering fns so they can be unit-tested directly (no cytoscape needed)
    global.__functorViews = { viewSlice, typeSlice, edgePrefix, typeVisibility };
    global.__functorGrouping = { groupKeyOf, computeGrouping, groupLabelFor, fontForZoom, labelMaxWidth, semanticZoomActions };   // #27/#14 (unit-testable)
    // Schematics (kind mermaid) is a TAB, but only when the project bakes a diagram into
    // data.meta.schematic_mermaid — other domains simply don't get the tab (config-driven).
    function renderSchematic(el) {
      if (el.dataset.rendered) return;                             // render once, then just toggle
      const src = (data.meta && data.meta.schematic_mermaid) || "";
      if (!src || !global.mermaid) {
        el.textContent = "no schematic in data.meta.schematic_mermaid (or mermaid.js missing)";
        return;
      }
      el.dataset.rendered = "1";
      try {
        global.mermaid.initialize({ startOnLoad: false, theme: "dark", securityLevel: "strict" });
        global.mermaid.render("schematicSvg", src).then(
          ({ svg }) => { el.innerHTML = svg; },
          (e) => { el.textContent = "schematic render failed: " + e; console.warn("[explorer] mermaid:", e); });
      } catch (e) { el.textContent = "schematic render failed"; console.warn("[explorer] mermaid:", e); }
    }
    // ==================== WC-43: drag-and-wire design-graph editor ====================
    // A DAG editor over the SAME cytoscape instance: drag typed operators from the palette onto the
    // canvas, draw type-checked wires (cytoscape-edgehandles), press Run to execute the DAG in topo
    // order (POST /api/run_graph). It reuses the landed backend (operators.run_dag / OPERATOR_CATALOG,
    // twin_store typed `compute`, workbench /api/twin/node|edge|run_graph). Palette + client-side type
    // check read data/operator_catalog.json (no catalog hardcoded here). Live-gated: on the read-only
    // mirror the palette renders but drag/wire/run are disabled with the honest tooltip.
    const EDIT = global.__functorEditor;
    const editor = (function makeEditor() {
      let _catalog = null;             // {build_component:{solver,fn,in_types,out_type}, …}
      let _eh = null;                  // the edgehandles instance (created once)
      let _domWired = false;           // drop + button listeners attached once
      const panel = () => document.getElementById("editorPanel");
      const paletteEl = () => document.getElementById("edPalette");
      const traceEl = () => document.getElementById("edTrace");
      const roEl = () => document.getElementById("edReadonly");
      const isLive = () => global.__EDIT === true && global.__writeMode === "live";

      function message(text, ok) {
        const el = traceEl(); if (!el) return;
        const cls = ok === true ? "ok" : ok === false ? "bad" : "run";
        el.innerHTML = `<div class="ed-msg ${cls}">${esc(text)}</div>`;
      }

      // A seed (parameter/settings) node's producer "compute" for the client type check: its declared
      // value type is carried as an `out_type` prop, so wireDecision can treat it as a typed producer.
      function seedComputeOf(node) {
        const n = byId[node.id()]; if (!n) return null;
        if (n.compute) return n.compute;
        const ot = (n.props || []).find((p) => p[0] === "out_type");
        return ot ? { out_type: ot[1], in_types: {} } : null;
      }

      function renderLegend() {
        const el = document.getElementById("edLegend"); if (!el) return;
        el.innerHTML = "<h4>Wire types</h4>" + Object.keys(EDIT.WIRE_COLORS).map((t) =>
          `<span class="ed-lt"><i style="background:${EDIT.WIRE_COLORS[t]}"></i>${esc(t)}</span>`).join("");
      }

      function renderPalette() {
        const el = paletteEl(); if (!el || !_catalog) return;
        const live = isLive();
        const groups = EDIT.paletteGroups(_catalog);
        el.innerHTML = groups.map((g) => {
          const items = g.items.map((it) => {
            const outDot = it.outType
              ? `<span class="ed-port ed-out" style="background:${EDIT.wireColor(it.outType)}" title="output: ${escAttr(it.outType)}"></span>` : "";
            const inDot = it.inPorts
              ? `<span class="ed-port ed-in" title="${it.inPorts} typed input(s)"></span>` : "";
            const wireOnly = it.runnable === false;
            const tip = it.seed ? `${it.id} (seed · ${it.outType})`
              : wireOnly ? `${it.id} · ${it.solver} → ${it.outType || "?"} — wire + type-check only (not yet executable; Run will skip it)`
              : `${it.id} · ${it.solver} → ${it.outType || "?"}`;
            const badge = wireOnly ? `<span class="ed-op-badge" title="not yet executable">wire-only</span>` : "";
            return `<div class="ed-op${live ? "" : " ro"}${wireOnly ? " wire-only" : ""}" role="listitem" draggable="${live}" ` +
              `data-op="${escAttr(it.id)}" title="${escAttr(live ? tip : (EDIT && READONLY_TIP))}">` +
              `${inDot}<span class="ed-op-name">${esc(it.id)}</span>${badge}` +
              `<span class="ed-op-solver">${esc(it.note || it.solver)}</span>${outDot}</div>`;
          }).join("");
          return `<div class="ed-pgroup"><h4>${esc(g.section)}</h4>${items}</div>`;
        }).join("");
        el.querySelectorAll(".ed-op").forEach((it) => {
          it.addEventListener("dragstart", (ev) => {
            if (!isLive()) { ev.preventDefault(); return; }
            ev.dataTransfer.setData("text/operator", it.dataset.op);
            ev.dataTransfer.effectAllowed = "copy";
          });
        });
      }

      // rendered-pixel (relative to the #cy box) -> cytoscape model position
      function modelPos(clientX, clientY) {
        const box = document.getElementById("cy").getBoundingClientRect();
        const pan = cy.pan(), z = cy.zoom();
        return { x: (clientX - box.left - pan.x) / z, y: (clientY - box.top - pan.y) / z };
      }

      let _seq = 0;
      const uid = (base) => `${base}-${Date.now().toString(36)}-${(_seq++).toString(36)}`;

      async function addAndPlace(payload, pos) {
        try {
          await global.__wb.addOperatorNode(payload);      // persist (gated + honest); throws if RO
        } catch (e) { message("add failed — NOT saved: " + e.message, false); return; }
        await refreshInPlace();                            // re-read twin.json (now carries the node)
        const el = cy.$(`#${CSS.escape(payload.id)}`);
        if (el.length && pos) el.position(pos);
        styleGraph();
        message(`✓ added ${payload.id}`, true);
      }

      async function onDrop(opId, pos) {
        if (!isLive()) { message(READONLY_TIP, false); return; }
        if (opId === "parameter" || opId === "settings") {
          const seedType = opId === "settings" ? "settings" : "scalar";
          const name = (window.prompt("Source name — MUST match the operator input port it feeds " +
            "(e.g. target_fsr_nm, V, radius_um):") || "").trim();
          if (!name) return;
          const val = (window.prompt("Value (number):", "1") || "").trim();
          await addAndPlace({ id: name, label: name, type: "parameter",
            props: [["value", val], ["out_type", seedType], ["added", "design-graph"]] }, pos);
          return;
        }
        const compute = EDIT.computeSpecFor(opId, _catalog);
        if (!compute) { message("unknown operator " + opId, false); return; }
        const id = uid(opId);
        await addAndPlace({ id, label: opId, type: "operator", compute,
          props: [["solver", compute.solver], ["fn", String(compute.fn)],
                  ["out_type", compute.out_type || "?"], ["added", "design-graph"]] }, pos);
      }

      async function onEhComplete(_evt, source, target, added) {
        try { if (added && added.remove) added.remove(); } catch (_) {}   // our checks add the real edge
        const tNode = byId[target.id()];
        const tCompute = tNode && tNode.compute;
        if (!tCompute || !Object.keys(tCompute.in_types || {}).length) {
          message(`✗ ${target.id()} is not an operator input (no typed input port)`, false); return;
        }
        const producer = (byId[source.id()] || {}).compute || seedComputeOf(source);
        const decision = EDIT.wireDecision(producer, tCompute);
        if (!decision.ok) { message(`✗ ${source.id()} → ${target.id()}: ${decision.reason}`, false); return; }
        try {
          await global.__wb.addEdge(source.id(), target.id(), "INPUT", decision.port, decision.from);  // persist port + from so run_dag feeds the right field into the right kwarg (gated; throws if RO)
        } catch (e) { message("wire failed — NOT saved: " + e.message, false); return; }
        await refreshInPlace();
        styleGraph();
        message(`✓ ${source.id()} → ${target.id()}  (${decision.reason})`, true);
      }

      // Colour every flow (INPUT/OUTPUT) edge by the data type it carries + outline operator nodes by
      // their output type. Scoped to edit mode; exit() clears these inline styles so other views are
      // untouched. A parameter/seed source colours by its declared out_type; an operator by out_type.
      function styleGraph() {
        cy.batch(() => {
          cy.nodes().forEach((el) => {
            const n = byId[el.id()]; if (!n) return;
            if (n.type === "operator") {
              const c = EDIT.wireColor((n.compute || {}).out_type);
              el.style({ "border-width": 3, "border-color": c, "shape": "round-rectangle" });
            }
          });
          cy.edges().forEach((el) => {
            const lbl = el.data("label");
            if (lbl !== "INPUT" && lbl !== "OUTPUT") return;
            const sn = byId[el.data("source")] || {};
            const t = (sn.compute && sn.compute.out_type) ||
              ((sn.props || []).find((p) => p[0] === "out_type") || [])[1] || "scalar";
            const c = EDIT.wireColor(t);
            el.style({ "line-color": c, "target-arrow-color": c, "width": 3 });
          });
        });
      }
      function clearStyle() {
        try {
          cy.nodes().removeStyle("border-width border-color shape");
          cy.edges().removeStyle("line-color target-arrow-color width");
        } catch (_) {}
      }

      function buildRunPayload() {
        const flowEdges = cy.edges().filter((e) => {
          const l = e.data("label"); return l === "INPUT" || l === "OUTPUT";
        }).map((e) => {
          const fe = { source: e.data("source"), target: e.data("target"), label: e.data("label") };
          if (e.data("port")) fe.port = e.data("port");  // route the seed into the operator's named kwarg
          if (e.data("from")) fe.from = e.data("from");  // WC-44: extract this field of the upstream artifact
          return fe;
        });
        const flowIds = new Set();
        flowEdges.forEach((e) => { flowIds.add(e.source); flowIds.add(e.target); });
        const nodes = [], seed_inputs = {};
        cy.nodes().forEach((el) => {
          const n = byId[el.id()]; if (!n) return;
          const isOp = n.type === "operator";
          if (!isOp && !flowIds.has(n.id)) return;         // only the flow subgraph
          const nd = { id: n.id, type: n.type };
          if (n.compute) nd.compute = n.compute;
          nodes.push(nd);
          if (!isOp) {
            const vp = (n.props || []).find((p) => p[0] === "value");
            if (vp && vp[1] !== "" && Number.isFinite(Number(vp[1]))) seed_inputs[n.id] = Number(vp[1]);
          }
        });
        return { nodes, edges: flowEdges, seed_inputs };
      }

      function renderTrace(order, values) {
        const rows = (order || []).map((id) => {
          const n = byId[id] || {};
          const v = values ? values[id] : undefined;
          const shown = v === undefined ? "—"
            : (v !== null && typeof v === "object") ? JSON.stringify(v).slice(0, 80) : String(v);
          const kind = n.type === "operator" ? "op" : "val";
          return `<div class="ed-trow"><span class="ed-tk ${kind}">${esc(n.type || "?")}</span>` +
            `<span class="ed-tid">${esc(id)}</span><span class="ed-tval">${esc(shown)}</span></div>`;
        }).join("");
        traceEl().innerHTML = `<div class="ed-thead">execution order (topological)</div>${rows || "<div class='ed-msg'>no nodes ran</div>"}`;
        // badge the operator nodes on the canvas with their computed value (honest: pending/errors show as-is)
        cy.batch(() => (order || []).forEach((id) => {
          const el = cy.$(`#${CSS.escape(id)}`);
          if (!el.length || !values || values[id] === undefined) return;
          const v = values[id];
          const s = (v !== null && typeof v === "object") ? "✓" : String(v);
          el.data("label", `${(byId[id] || {}).label || id} = ${s}`);
        }));
      }

      async function runGraph() {
        if (!isLive()) { message(READONLY_TIP, false); return; }
        const payload = buildRunPayload();
        if (!payload.nodes.some((n) => n.type === "operator")) {
          message("drop an operator and wire it before running", false); return;
        }
        message("running the DAG…", null);
        try {
          const r = await fetch("/api/run_graph", { method: "POST",
            headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
          const txt = await r.text();
          const parsed = txt ? (function () { try { return JSON.parse(txt); } catch (_) { return null; } })() : null;
          if (!r.ok) { message("run rejected — " + ((parsed && parsed.error) || ("HTTP " + r.status)), false); return; }
          if (!parsed) { message("run returned an unreadable response", false); return; }
          renderTrace(parsed.order, parsed.values);
        } catch (e) { message("run failed: " + e.message, false); }
      }

      function wireDomOnce() {
        if (_domWired) return; _domWired = true;
        const cyEl = document.getElementById("cy");
        cyEl.addEventListener("dragover", (ev) => {
          if (cy.__viewKind !== "edit") return;
          ev.preventDefault(); ev.dataTransfer.dropEffect = "copy";
        });
        cyEl.addEventListener("drop", (ev) => {
          if (cy.__viewKind !== "edit") return;
          ev.preventDefault();
          const opId = ev.dataTransfer.getData("text/operator");
          if (opId) onDrop(opId, modelPos(ev.clientX, ev.clientY));
        });
        const runBtn = document.getElementById("edRun");
        if (runBtn) runBtn.onclick = runGraph;
      }

      function ensureEdgehandles() {
        if (_eh || typeof cy.edgehandles !== "function") return;
        _eh = cy.edgehandles({
          hoverDelay: 120, snap: true,
          canConnect: (s, t) => s.id() !== t.id() &&
            s.data("ntype") !== "group" && t.data("ntype") !== "group",
          edgeParams: () => ({ data: { _ephemeral: true } }),   // removed in onEhComplete; we add the real one
        });
        cy.on("ehcomplete", onEhComplete);
      }

      async function loadCatalog() {
        if (_catalog) return;
        try {
          const r = await fetch("data/operator_catalog.json");
          const j = r.ok ? await r.json() : null;
          _catalog = (j && j.operators) || {};
        } catch (e) { _catalog = {}; console.warn("[explorer] operator catalog load failed:", e); }
      }

      async function enter() {
        const p = panel(); if (p) p.hidden = false;
        wireDomOnce();
        renderLegend();
        await loadCatalog();
        renderPalette();
        const live = isLive();
        const ro = roEl();
        if (ro) { ro.hidden = live; if (!live) ro.textContent = READONLY_TIP; }
        const runBtn = document.getElementById("edRun");
        if (runBtn) { runBtn.disabled = !live; runBtn.title = live ? "execute the wired DAG" : READONLY_TIP; }
        if (live) { ensureEdgehandles(); if (_eh) { try { _eh.enableDrawMode(); } catch (_) {} } }
        styleGraph();
        if (!traceEl().innerHTML)
          message(live ? "drag an operator onto the canvas, wire it, then Run"
                       : "read-only mirror — explore the palette; edits need the workbench", live ? null : false);
      }

      function exit() {
        if (_eh) { try { _eh.disableDrawMode(); } catch (_) {} }
        clearStyle();
        const p = panel(); if (p) p.hidden = true;
      }

      // _onDrop / _onEhComplete are exposed so the live e2e can drive the REAL drop→persist and
      // wire→type-check→persist paths without a flaky native HTML5 drag gesture.
      return { enter, exit, styleGraph, runGraph, loadCatalog, isLive,
               _buildRunPayload: buildRunPayload, _onDrop: onDrop, _onEhComplete: onEhComplete };
    })();
    global.__editor = editor;   // test hook (webapp e2e)

    const graphViews = (cfg.views || []).filter((v) =>
      v.kind === "graph" || v.kind === "graph-layout" || v.kind === "graph-types" ||
      v.kind === "graph-edit" ||
      (v.kind === "mermaid" && data.meta && data.meta.schematic_mermaid));
    const viewTabs = document.getElementById("viewTabs");
    if (viewTabs && graphViews.length > 1) {
      viewTabs.innerHTML = graphViews.map((v, i) =>
        `<button class="view-tab${i === 0 ? " active" : ""}" data-view="${escAttr(v.id)}">${esc(v.label)}</button>`).join("");
      viewTabs.querySelectorAll(".view-tab").forEach((btn) => {
        btn.onclick = () => {
          viewTabs.querySelectorAll(".view-tab").forEach((b) => b.classList.remove("active"));
          btn.classList.add("active");
          applyView(graphViews.find((v) => v.id === btn.dataset.view));
        };
      });
    }
    // #14/#43: the FIRST graph view (config order) is what the user sees on open — make it the
    // System Diagram (architecture). Apply it after mount so the default isn't the busy full graph.
    // (The constructor layout is `preset`, so this IS the boot layout; a config with no graph
    // views still needs one explicit default-layout pass.)
    if (graphViews.length) applyView(graphViews[0]);
    else cy.layout(layoutOpts(cfg.defaultLayout)).run();

    // ---- deep-link: index.html#node=<id> focuses+selects a node (Ask-view citations) ----
    function focusFromHash() {
      const m = /[#&]node=([^&]+)/.exec(location.hash || "");
      if (!m) return;
      const nid = decodeURIComponent(m[1]);
      const el = cy.$(`#${CSS.escape(nid)}`);
      if (!el.length) return;
      cy.elements().addClass("dim"); el.closedNeighborhood().removeClass("dim");
      el.select(); cy.animate({ fit: { eles: el.closedNeighborhood(), padding: 120 } }, { duration: 500 });
      if (global.__scene && global.__scene.select) { try { global.__scene.select(nid); } catch (_) {} }
      show(nid);
    }
    global.addEventListener("hashchange", focusFromHash);
    focusFromHash();
    // ---- node-type filtering: manual checkboxes + "only" (solo) buttons ----
    // Use ALL node types in the graph (incl. types without a legend chip, e.g. "port"),
    // so "only" truly hides every other type — not just the ones with a checkbox.
    const allTypes = [...new Set((data.graph.nodes || []).map((n) => n.type))];
    let soloType = null;
    // #44: every type-filter change refits the viewport to what is STILL visible — the
    // user is never left staring at the empty space where the hidden nodes were.
    function fitVisible() {
      const vis = cy.nodes(":visible");
      if (vis.length) cy.animate({ fit: { eles: vis, padding: 40 } }, { duration: 250 });
    }
    function applyTypeVisibility(vis) {
      allTypes.forEach((t) => {
        const cb = document.querySelector(`#legend input[data-t="${t}"]`);
        if (cb) cb.checked = !!vis[t];
        cy.nodes(`[ntype="${t}"]`).style("display", vis[t] ? "element" : "none");
      });
      document.querySelectorAll("#legend .solo-btn").forEach((b) =>
        b.classList.toggle("active", soloType === b.dataset.solo));
    }
    document.querySelectorAll("#legend input").forEach((cb) => cb.onchange = () => {
      soloType = null;  // a manual toggle exits solo mode
      cy.nodes(`[ntype="${cb.dataset.t}"]`).style("display", cb.checked ? "element" : "none");
      document.querySelectorAll("#legend .solo-btn").forEach((b) => b.classList.remove("active"));
      fitVisible();
    });
    document.querySelectorAll("#legend .solo-btn").forEach((btn) => btn.onclick = () => {
      soloType = soloType === btn.dataset.solo ? null : btn.dataset.solo;  // toggle solo / restore all
      applyTypeVisibility(global.__functorViews.typeVisibility(allTypes, soloType));
      fitVisible();
    });
    // #44: auto-collapsing left column — the pointer over the VIEWER collapses the sidebar
    // to a slim rail (more room for the graph); hovering the rail expands it again. Class
    // flip only (CSS owns the geometry); pointerover bubbles, so dynamically added views
    // participate for free.
    const leftCol = app.querySelector(".main .left");
    app.querySelector(".main").addEventListener("pointerover", (e) => {
      if (leftCol.contains(e.target)) leftCol.classList.remove("collapsed");
      else if (e.target.closest(".view")) leftCol.classList.add("collapsed");
    });

    // ---- What-If overlay ----
    const wfOverlay = document.getElementById("wfOverlay");
    const wfToggle = document.getElementById("wfToggle");
    const wfClose = document.getElementById("wfClose");
    const wfBody = wfOverlay.querySelector(".wf-overlay-body");
    wfBody.innerHTML = renderWhatIf(data.whatif);

    function wireWhatIf() {
      const wf = data.whatif; if (!wf || !document.getElementById("wf-offset")) return;
      const read = () => { const v = {}; wf.params.forEach((p) => v[p.key] = parseFloat(document.getElementById("wf-" + p.key).value)); return v; };

      function recolorRequirements(r) {
        if (!wf.requirements) return;
        wf.requirements.forEach((q) => {
          const val = r.mv[q.metric];
          const ok = evalReq(q.op, val, q.value);
          const color = ok ? cfg.statusColors["pass"] : cfg.statusColors["fail"];
          cy.$(`#${CSS.escape(q.id)}`).data("color", color).style("background-color", color);
        });
      }
      function restoreColors() {
        data.graph.nodes.forEach((n) => {
          const col = _origColors[n.id];
          cy.$(`#${CSS.escape(n.id)}`).data("color", col).style("background-color", col);
        });
      }

      function update() {
        const vals = read(), off = document.getElementById("wf-offset").checked;
        wf.params.forEach((p) => { const el = document.getElementById("wf-" + p.key + "-v"); if (el) el.textContent = vals[p.key] + (p.unit ? " " + p.unit : ""); });
        const r = computeWhatIf(wf, vals, off);
        const metricsEl = document.getElementById("wf-metrics");
        const reqsEl = document.getElementById("wf-reqs");
        if (metricsEl) metricsEl.innerHTML = [
          ["resonance λ", r.resonance.toFixed(2) + " nm"], ["loaded Q", r.loadedQ.toFixed(0)],
          ["extinction", r.ext.toFixed(1) + " dB"], ["bandgap", r.bandgap.toFixed(0) + " nm"],
          ["intrinsic Q", r.Qi.toFixed(0)], ["mode volume", r.modeV.toFixed(2) + " (λ/n)³"],
        ].map((x) => `<div class="wf-m"><span>${x[0]}</span><b>${x[1]}</b></div>`).join("");
        const npass = wf.requirements.filter((q) => evalReq(q.op, r.mv[q.metric], q.value)).length;
        if (reqsEl) reqsEl.innerHTML =
          `<div class="wf-sum">${npass}/${wf.requirements.length} requirements pass at these parameters</div>` +
          wf.requirements.map((q) => {
            const val = r.mv[q.metric], ok = evalReq(q.op, val, q.value);
            const vs = typeof val === "number" ? (Math.abs(val) >= 1000 ? val.toFixed(0) : val.toFixed(2)) : val;
            return `<div class="wf-q"><span class="badge ${ok ? "pass" : "fail"}">${ok ? "PASS" : "FAIL"}</span>
              <span class="mono">${q.id}</span> ${esc(q.label)} <span style="color:var(--mut)">(${q.metric} ${q.op} ${JSON.stringify(q.value)} → ${vs})</span></div>`;
          }).join("");
        // live-recolor requirement nodes on graph
        recolorRequirements(r);
      }

      wf.params.forEach((p) => {
        const el = document.getElementById("wf-" + p.key);
        if (el) el.addEventListener("input", update);
      });
      const offsetEl = document.getElementById("wf-offset");
      if (offsetEl) offsetEl.addEventListener("change", update);
      const resetEl = document.getElementById("wf-reset");
      if (resetEl) resetEl.addEventListener("click", () => {
        wf.params.forEach((p) => { const el = document.getElementById("wf-" + p.key); if (el) el.value = p.nominal; });
        restoreColors();
        update();
      });
      update();
    }

    wfToggle.onclick = () => {
      const visible = wfOverlay.style.display !== "none";
      wfOverlay.style.display = visible ? "none" : "block";
      wfToggle.classList.toggle("active", !visible);
      if (!visible) wireWhatIf();
    };
    wfClose.onclick = () => {
      wfOverlay.style.display = "none";
      wfToggle.classList.remove("active");
    };

    // ---- Fleet overlay (agents + filesystem) ----
    const fleetOverlay = document.getElementById("fleetOverlay");
    const fleetToggle = document.getElementById("fleetToggle");
    const fleetClose = document.getElementById("fleetClose");
    const fleetBody = document.getElementById("fleetBody");
    if (fleetToggle && fleetOverlay && global.FleetPanel) {
      fleetToggle.onclick = () => {
        const visible = fleetOverlay.style.display !== "none";
        fleetOverlay.style.display = visible ? "none" : "block";
        fleetToggle.classList.toggle("active", !visible);
        if (!visible) global.FleetPanel.open(fleetBody);
        else global.FleetPanel.close();
      };
      fleetClose.onclick = () => {
        fleetOverlay.style.display = "none";
        fleetToggle.classList.remove("active");
        global.FleetPanel.close();
      };
    }

    // ---- Capabilities catalog overlay (reads baked data/capabilities.json; works on the mirror) ----
    const capsOverlay = document.getElementById("capsOverlay");
    const capsToggle = document.getElementById("capsToggle");
    const capsClose = document.getElementById("capsClose");
    const capsBody = document.getElementById("capsBody");
    if (capsToggle && capsOverlay && global.CapabilitiesPanel) {
      capsToggle.onclick = () => {
        const visible = capsOverlay.style.display !== "none";
        capsOverlay.style.display = visible ? "none" : "block";
        capsToggle.classList.toggle("active", !visible);
        if (!visible) global.CapabilitiesPanel.open(capsBody);
      };
      capsClose.onclick = () => {
        capsOverlay.style.display = "none";
        capsToggle.classList.remove("active");
      };
    }

    // ---- 3D Scene overlay ----
    const s3Overlay = document.getElementById("scene3dOverlay");
    const s3Host = document.getElementById("scene3dHost");
    const s3Title = document.getElementById("scene3dTitle");
    const s3LayersChk = document.getElementById("s3dLayersChk");
    const s3FieldChk  = document.getElementById("s3dFieldChk");
    const s3OpacitySlider = document.getElementById("s3dOpacitySlider");
    const s3OpacityWrap = document.getElementById("s3dOpacityWrap");
    let s3Mounted = false;
    // Track current scene config so controls wire correctly
    let _s3CurrentConfig = null;
    const scene3dToggleBtn = document.getElementById("scene3dToggle");

    // _openScene: open the overlay with a specific per-node config (or default SYS config)
    function _openScene(nodeCfg) {
      _s3CurrentConfig = nodeCfg || { layers: false, field: null, highlightCoupler: false, label: "3D Scene" };
      s3Overlay.style.display = "flex";
      scene3dToggleBtn.classList.add("active");
      s3Title.textContent = _s3CurrentConfig.label || "3D Scene";

      // Sync checkboxes to config
      s3LayersChk.checked = !!_s3CurrentConfig.layers;
      s3FieldChk.checked  = !!_s3CurrentConfig.field;
      s3OpacityWrap.style.display = _s3CurrentConfig.field ? "flex" : "none";

      if (!s3Mounted && global.mountScene) {
        s3Mounted = true;
        global.mountScene(s3Host, (sceneForNode(systemNodeId(data), data) || {}).glb, {
          meshMap: (sceneForNode(systemNodeId(data), data) || {}).meshMap || {},
          partColors: data.graph.nodes.reduce((a, n) => { if (n.scene && n.scene.color) a[n.id] = n.scene.color; return a; }, {}),
          statusOf: (nid) => partStatus(nid, data.graph),
          onPick: (nid) => { s3Overlay.style.display = "none"; location.hash = "#node=" + encodeURIComponent(nid); },
          onHover: (nid) => showHotspot(nid),
          layers: _s3CurrentConfig.layers,
          field:  _s3CurrentConfig.field,
          highlightCoupler: _s3CurrentConfig.highlightCoupler,
          focus:  _s3CurrentConfig.focus,
        });
        // Wire marker tick after mount
        const markerHost = document.getElementById("scene3dMarkers");
        const meshParts = data.graph.nodes.filter((n) => n.type === "subsystem").map((n) => n.id);
        const markerEls = {};
        meshParts.forEach((nid) => {
          const el = document.createElement("div");
          el.className = "s3-marker";
          el.dataset.node = nid;
          const stt = partStatus(nid, data.graph);
          el.style.background = (cfg.statusColors[stt] || "#888");
          el.title = nid + (stt ? " · " + stt : "");
          el.onclick = () => showHotspot(nid);
          markerHost.appendChild(el);
          markerEls[nid] = el;
        });
        (function tick() {
          if (s3Overlay.style.display === "none") { requestAnimationFrame(tick); return; }
          meshParts.forEach((nid) => {
            const pos = global.__scene && global.__scene.screenPos && global.__scene.screenPos(nid);
            const el = markerEls[nid];
            if (pos) { el.style.display = "block"; el.style.left = pos.x + "px"; el.style.top = pos.y + "px"; }
            else { el.style.display = "none"; }
          });
          requestAnimationFrame(tick);
        })();
      } else if (s3Mounted && global.__scene && global.__scene.ready) {
        // Already mounted — apply new config opts without remounting
        global.__scene.setLayers(_s3CurrentConfig.layers);
        global.__scene.setField(_s3CurrentConfig.field || null);
        global.__scene.highlightCoupler(_s3CurrentConfig.highlightCoupler);
        // re-frame the camera on this config's focus node (else per-node focus is ignored on re-open)
        if (_s3CurrentConfig.focus && global.__scene.focus) global.__scene.focus(_s3CurrentConfig.focus);
      }
      // keep the coupler checkbox in sync with the active config
      const _cplChk = document.getElementById("s3dCouplerChk");
      if (_cplChk) _cplChk.checked = !!_s3CurrentConfig.highlightCoupler;
    }

    // Overlay toggle controls
    s3LayersChk.onchange = () => {
      if (global.__scene && global.__scene.setLayers) global.__scene.setLayers(s3LayersChk.checked);
    };
    s3FieldChk.onchange = () => {
      const url = s3FieldChk.checked ? ((_s3CurrentConfig && _s3CurrentConfig.field) || null) : null;
      if (global.__scene && global.__scene.setField) global.__scene.setField(url);
      s3OpacityWrap.style.display = s3FieldChk.checked ? "flex" : "none";
    };
    s3OpacitySlider.oninput = () => {
      if (global.__scene && global.__scene.setFieldOpacity) global.__scene.setFieldOpacity(parseFloat(s3OpacitySlider.value));
    };
    const s3RulerChk = document.getElementById("s3dRulerChk");
    if (s3RulerChk) {
      s3RulerChk.onchange = () => {
        if (global.__scene && global.__scene.setRuler) global.__scene.setRuler(s3RulerChk.checked);
      };
    }
    const s3CouplerChk = document.getElementById("s3dCouplerChk");
    if (s3CouplerChk) {
      s3CouplerChk.onchange = () => {
        if (global.__scene && global.__scene.highlightCoupler) global.__scene.highlightCoupler(s3CouplerChk.checked);
      };
    }

    scene3dToggleBtn.onclick = () => {
      const open = s3Overlay.style.display === "none";
      if (open) {
        // Command-bar toggle → SYS config (whole system + layers + field available)
        const sysCfg = sceneForNode(systemNodeId(data), data) || { layers: false, field: null, highlightCoupler: false, label: "3D Scene" };
        _openScene(sysCfg);
      } else {
        s3Overlay.style.display = "none";
        scene3dToggleBtn.classList.remove("active");
      }
    };
    document.getElementById("scene3dClose").onclick = () => {
      s3Overlay.style.display = "none";
      scene3dToggleBtn.classList.remove("active");
    };
    const s3Pop = document.getElementById("scene3dPop");
    function showHotspot(nid) {
      if (!nid) { s3Pop.style.display = "none"; return; }
      const node = byId[nid];
      if (!node) return;
      const stt = partStatus(nid, data.graph);
      const props = Object.fromEntries((node.props || []).map((p) => [p[0], p[1]]));
      const metricRows = Object.entries(props).slice(0, 4)
        .map(([k, v]) => `<div class="s3-metric"><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join("");
      s3Pop.innerHTML = `
        <div class="s3-pop-hdr">${esc(node.label || nid)} ${stt ? badge(stt) : ""}
          <button class="s3-pop-x" aria-label="Close" title="Close">✕</button></div>
        <div class="s3-metrics">${metricRows || '<div class="s3-metric">no metrics</div>'}</div>
        <a class="s3-goto" href="index.html#node=${encodeURIComponent(nid)}">open in graph ↗</a>
        <div class="s3-ask"><input class="s3-ask-in" placeholder="Ask about ${escAttr(nid)}…">
          <button class="s3-ask-go">Ask</button></div>
        <div class="s3-ask-status"></div><div class="s3-ask-out"></div>`;
      const pos = global.__scene && global.__scene.screenPos && global.__scene.screenPos(nid);
      if (pos) { s3Pop.style.left = Math.min(pos.x + 16, window.innerWidth - 320) + "px";
                 s3Pop.style.top = Math.max(pos.y - 20, 20) + "px"; }
      s3Pop.style.display = "block";
      s3Pop.querySelector(".s3-pop-x").onclick = () => { s3Pop.style.display = "none"; };
      s3Pop.querySelector(".s3-goto").onclick = () => { s3Overlay.style.display = "none"; };
      const inEl = s3Pop.querySelector(".s3-ask-in"), goEl = s3Pop.querySelector(".s3-ask-go");
      const stEl = s3Pop.querySelector(".s3-ask-status"), outEl = s3Pop.querySelector(".s3-ask-out");
      const endpoint = (cfg.ragEndpoint || "").replace(/\/$/, "");
      async function ask() {
        const q = inEl.value.trim(); if (!q) return;
        if (!endpoint) { stEl.textContent = "RAG endpoint not configured."; return; }
        goEl.disabled = true; const t0 = Date.now();
        const timer = setInterval(() => { stEl.textContent = `thinking… ${((Date.now()-t0)/1000).toFixed(0)}s`; }, 500);
        const question = `[Answer about this specific part using its CURRENT state]\n${nodeAskContext(node)}\n\nUser question: ${q}`;
        try {
          const r = await fetch(endpoint + "/api/ask", { method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ question, project: new URLSearchParams(location.search).get("project") || undefined }) });
          clearInterval(timer); stEl.textContent = "";
          const d = await safeJson(r);
          outEl.textContent = r.ok && d ? (d.answer || "(no answer)")
                  : (d && d.error) || (r.ok ? "(empty response from the ask service)"
                                            : ("ask service unavailable — HTTP " + r.status));
        } catch (e) { clearInterval(timer); stEl.textContent = "failed: " + e.message; }
        finally { goEl.disabled = false; }
      }
      goEl.onclick = ask;
      inEl.onkeydown = (e) => { if (e.key === "Enter") ask(); };
    }

    // ---- Feedback modal ----
    const fbModal = document.getElementById("feedbackModal");
    const fbToggle = document.getElementById("feedbackToggle");
    const fbClose = document.getElementById("feedbackClose");
    const fbMessage = document.getElementById("fbMessage");
    const fbName = document.getElementById("fbName");
    const fbEmail = document.getElementById("fbEmail");
    const fbSubmit = document.getElementById("fbSubmit");
    const fbStatus = document.getElementById("fbStatus");

    function openFeedback() {
      fbModal.style.display = "flex";
      fbToggle.classList.add("active");
      fbMessage.focus();
    }
    function closeFeedback() {
      fbModal.style.display = "none";
      fbToggle.classList.remove("active");
    }
    fbToggle.onclick = () => {
      if (fbModal.style.display === "none" || fbModal.style.display === "") openFeedback();
      else closeFeedback();
    };
    fbClose.onclick = closeFeedback;
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && fbModal.style.display !== "none") closeFeedback();
    });

    async function submitFeedback() {
      const msg = fbMessage.value.trim();
      if (!msg) { fbStatus.textContent = "Please enter a message."; return; }
      const endpoint = (cfg.ragEndpoint || "").replace(/\/$/, "");
      if (!endpoint) { fbStatus.textContent = "Feedback endpoint not configured."; return; }
      fbSubmit.disabled = true;
      fbSubmit.textContent = "Sending…";
      fbStatus.textContent = "";
      try {
        const r = await fetch(endpoint + "/api/feedback", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            message: msg,
            name: fbName.value.trim() || undefined,
            email: fbEmail.value.trim() || undefined,
            context: location.href,
          }),
        });
        const d = await safeJson(r);
        if (r.ok && d) {
          fbStatus.innerHTML = `Thanks! Filed as <a href="${escAttr(d.issue_url || "")}" target="_blank">issue #${esc(String(d.number || ""))}</a>`;
          fbMessage.value = "";
        } else {
          fbStatus.textContent = (d && d.error) || ("feedback service unavailable — HTTP " + r.status);
        }
      } catch (e) {
        fbStatus.textContent = "failed: " + e.message;
      } finally {
        fbSubmit.disabled = false;
        fbSubmit.textContent = "Send";
      }
    }

    fbSubmit.onclick = submitFeedback;
    fbMessage.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") submitFeedback();
    });

    // ---- Add node button (shown only when edit backend is active) ----
    const addNodeBtn = document.getElementById("addNodeBtn");
    addNodeBtn.onclick = () => { if (global.__wb && global.__wb.addNode) global.__wb.addNode(); };

    // (no boot-time cy.fit here: applyView's layout fit is the single camera authority —
    // a second fit with different padding made the boot zoom differ from every return)

    // ---- toast helper: flash a brief confirmation overlay ----
    function toast(msg) {
      const el = document.createElement("div");
      el.className = "twin-toast";
      el.textContent = msg;
      document.body.appendChild(el);
      setTimeout(() => { el.style.opacity = "0"; setTimeout(() => el.remove(), 420); }, 1500);
    }

    // ---- example-seeded surfacing (issue #21) ----
    // The multi-user console seeds a picked example into the sandbox /workspace then redirects
    // to /app/#example=<id>&path=<p>. Without surfacing, the user just sees the unchanged twin
    // graph and assumes nothing happened. Confirm it + open the filesystem (Fleet) panel so the
    // seeded bundle is actually visible. Generic: it only reacts to the hash, no project data.
    (function surfaceSeededExample() {
      const m = /[#&]example=([^&]+)/.exec(location.hash || "");
      if (!m) return;
      const id = decodeURIComponent(m[1]);
      const pm = /[#&]path=([^&]+)/.exec(location.hash || "");
      const path = pm ? decodeURIComponent(pm[1]) : null;
      toast(`✓ Loaded example “${id}”${path ? " → " + path : ""} · opening your files`);
      try {                                            // open the fs/Fleet panel (console only)
        if (fleetToggle && fleetOverlay && global.FleetPanel &&
            fleetOverlay.style.display === "none") fleetToggle.click();
      } catch (_) {}
      // drop the example hash so a later #node= deep-link / refresh isn't shadowed by it
      try { history.replaceState(null, "", location.pathname + location.search); } catch (_) {}
    })();

    // ---- in-place refresh: re-fetch the per-project bundle and patch cy without layout reset ----
    async function refreshInPlace() {
      let fresh;
      try {
        const bu = twinBundleURL();
        let res = await fetch(bu + (bu.includes("?") ? "&" : "?") + "ts=" + Date.now());
        if (!res.ok || res.status === 204) {   // static-mirror fallback (nginx answers /api/* with 204)
          // Data-driven, no baked project id: try the project's bundle; the DEFAULT project has no
          // data/bundles/<id>.json (it lives at data/twin.json) so it 404s and we fall through to it.
          const proj = new URLSearchParams(location.search).get("project");
          if (proj) res = await fetch("data/bundles/" + encodeURIComponent(proj) + ".json?ts=" + Date.now());
          if (!proj || !res.ok) res = await fetch("data/twin.json?ts=" + Date.now());
        }
        if (!res.ok) throw new Error("HTTP " + res.status);
        const payload = await res.json();
        // /api/bundle -> {config,data}; baked gf bundle -> {config,meta,graph}; default twin.json -> {meta,graph,…}
        fresh = payload.data || payload;
      } catch (e) {
        console.warn("[explorer] refreshInPlace fetch failed:", e);
        toast("refresh failed — reloading…");
        setTimeout(() => location.reload(), 600);
        return;
      }

      // Record current viewport state before we touch anything
      const savedZoom = cy.zoom();
      const savedPan  = cy.pan();
      const currentId = insp.dataset.current;

      // Patch the closure's live data in place
      data.graph = fresh.graph;
      data.tables = fresh.tables;
      data.sensitivity = fresh.sensitivity;
      data.whatif = fresh.whatif;
      data.meta = fresh.meta;
      renderIdentity(data.meta);                  // #43: re-render the title DOM (was never updated)

      // Rebuild byId from fresh nodes
      Object.keys(byId).forEach((k) => delete byId[k]);
      fresh.graph.nodes.forEach((n) => { byId[n.id] = n; });

      // Patch cytoscape elements in a single batch — no layout, no fit
      const addedIds = [];   // newly-added nodes, positioned below (not left at origin)
      cy.batch(() => {
        // Update or add nodes
        fresh.graph.nodes.forEach((n) => {
          const el = cy.$(`#${CSS.escape(n.id)}`);
          const col = nodeColor(n, cfg);
          if (el.length) {
            el.data("color", col);
            el.data("status", n.status || "");
            el.data("label", n.label);
            el.style("background-color", col);
            if (n.status) el.style("border-color", col);
          } else {
            cy.add({ data: {
              id: n.id, label: n.label, ntype: n.type, status: n.status || "",
              color: col, shape: (cfg.nodeTypes[n.type] || {}).shape || "ellipse",
              size: (cfg.nodeTypes[n.type] || {}).size || 18,
            }});
            addedIds.push(n.id);
          }
        });
        // Remove nodes that no longer exist
        const freshIds = new Set(fresh.graph.nodes.map((n) => n.id));
        cy.nodes().forEach((el) => { if (!freshIds.has(el.id())) el.remove(); });
        // Update edges (remove all, re-add fresh) — only if topology changed
        const freshEdgeKeys = new Set(fresh.graph.edges.map((e) => `${e.source}__${e.target}__${e.label}`));
        const existEdgeKeys = new Set(cy.edges().map((e) => e.id()));
        const same = freshEdgeKeys.size === existEdgeKeys.size &&
          [...freshEdgeKeys].every((k) => existEdgeKeys.has(k));
        if (!same) {
          cy.edges().remove();
          fresh.graph.edges.forEach((e) => cy.add({ data: {
            id: `${e.source}__${e.target}__${e.label}`,
            source: e.source, target: e.target, label: e.label,
            ...(e.port ? { port: e.port } : {}),          // keep the dataflow port on refresh → Run payload
            ...(e.from ? { from: e.from } : {}),          // WC-44: keep the from-field on refresh too
          }}));
        }
      });

      // Place newly-added nodes next to a connected neighbour instead of leaving them
      // at the origin (cy.add gives no position, and refresh runs no layout — issue #2).
      // Only the new nodes move; the existing layout is untouched.
      addedIds.forEach((id) => {
        const node = cy.$(`#${CSS.escape(id)}`);
        if (!node.length) return;
        let anchor = null;
        node.neighborhood("node").forEach((nb) => { if (!anchor && nb.id() !== id) anchor = nb; });
        if (anchor) {
          const p = anchor.position();
          node.position({ x: p.x + 70, y: p.y + 50 });
        } else {
          const e = cy.extent();
          node.position({ x: (e.x1 + e.x2) / 2, y: (e.y1 + e.y2) / 2 });
        }
      });

      // Restore viewport exactly
      cy.zoom(savedZoom);
      cy.pan(savedPan);

      // Re-render inspector for the currently selected node so new values appear
      if (currentId && byId[currentId]) {
        show(currentId);
      }

      // in the design-graph editor, keep the canvas a clean design-only workspace after a drop/wire
      // (refresh re-adds the full twin; re-hide everything that isn't part of the design graph)
      if (cy.__viewKind === "edit") applyEditVisibility();

      toast("Saved ✓");
    }

    // reveal(id): make a node addressable even if it is folded inside a collapsed group — expand
    // JUST that box, in place (anchors fixed). The opencode bridge calls this before highlight/
    // focus so agent graph-control commands never silently no-op on a grouped node.
    function reveal(id) {
      let el = cy.getElementById(id);
      if (el.nonempty() || !cy.__ec) return el;
      const box = cy.nodes(".cy-expand-collapse-collapsed-node").filter((g) => {
        const kids = g.data("collapsedChildren");
        return kids && kids.filter((k) => k.id() === id).length > 0;
      });
      if (box.nonempty()) { try { expandInPlace(box[0], false); } catch (e) { console.warn("[explorer] reveal failed:", e); } }
      return cy.getElementById(id);
    }

    // Switch the active graph view — apply its slice AND sync the tab-button highlight.
    function activateTab(viewId) {
      const view = graphViews.find((v) => v.id === viewId);
      if (!view) return;
      applyView(view);
      const vt = document.getElementById("viewTabs");
      if (vt) vt.querySelectorAll(".view-tab").forEach((b) =>
        b.classList.toggle("active", b.dataset.view === viewId));
    }

    // Reveal-and-focus a node the inspector links to. If it is filtered out of the current view,
    // switch to the full graph view ('overview' — every node type), expand any collapsing group,
    // then center + select it. This makes the inspector's Subgraph navigable ON the canvas, not just
    // in the panel (the old handler only .select()'d, which silently no-ops on a hidden node).
    function focusEntity(id) {
      let el = cy.$(`#${CSS.escape(id)}`);
      if (!el.length || !el.visible()) {
        const full = graphViews.find((v) => v.kind === "graph");
        if (full) activateTab(full.id);
      }
      reveal(id);                                             // expand a collapsing group if needed
      el = cy.$(`#${CSS.escape(id)}`);
      if (el.nonempty()) {
        if (!el.visible()) el.show();                         // last resort: unhide a still-filtered node
        cy.$(":selected").unselect();
        el.select();
        try { cy.animate({ center: { eles: el }, zoom: Math.max(cy.zoom(), 0.9) }, { duration: 350 }); }
        catch (_) { try { cy.center(el); } catch (_2) {} }
      }
      show(id);
    }

    // test hook (used by E2E tests; harmless in production)
    global.__twin = { cy, show, data, config: cfg, refresh: refreshInPlace, toast, openScene: _openScene, sceneForNode,
      expandAll: () => { try { if (cy.__ec) { cy.__ec.expandAll(); cy.nodes().show(); } } catch (_) {} },
      collapseAll: () => collapseGroups(),
      reveal, refit, focusEntity,
      grouping: () => computeGrouping(data.graph.nodes, cfg) };
  }

  global.ExplorerApp = { mount, cyStyle, cyElements, renderTable, renderCards, renderGallery, renderInspector, operatorPanel, operatorResultHtml, computeGrouping, nodeAskContext, partStatus, sceneForNode };
})(window);
