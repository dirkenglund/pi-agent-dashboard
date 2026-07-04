/* Workbench editing layer. Activates only when the local Flask backend (workbench.py,
   /api/state answers 200 + a body) is reachable; on the static Cloud Run mirror (nginx
   204s /api/*) it goes HONESTLY read-only — affordances render disabled + tooltip'd,
   and any attempted write fails loudly instead of being silently discarded.

   Inline editing: controls are rendered by explorer.js (pure HTML, when window.__EDIT
   is true) and bound here via window.__wb.bind(id, insp). No floating panel.

   Edits POST to the backend, which regenerates twin.json; data/value edits then
   refresh in-place (no navigation) via window.__twin.refresh(). Add-node also
   refreshes in-place — refreshInPlace() positions the new node next to a connected
   neighbour so it isn't left at the origin (no full re-layout, so existing nodes
   don't move). Delete still uses location.reload() (a re-layout is simplest when
   nodes disappear).

   Keeps explorer.js pure render functions untouched. */
(function () {
  "use strict";
  const API = "/api";

  // ---- small helpers ----
  async function post(path, body) {
    const r = await fetch(API + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const text = await r.text();
    // A 2xx with an EMPTY body is the static mirror's nginx 204 fallback: the write was
    // DISCARDED server-side. Fail loudly with the honest message — never let a discarded
    // write look like a success (persona-mod audit 2026-07-02).
    const ws = window.__functorWrite || {};
    if (r.ok && ws.writeSurface && ws.writeSurface(r.status, text.length) !== "live") {
      throw new Error(ws.READONLY_TIP || "read-only mirror — write discarded");
    }
    if (!r.ok) throw new Error(text);
    return JSON.parse(text);
  }

  function reloadSoon() { setTimeout(() => location.reload(), 400); }

  // In-place refresh: patch cy data without navigation.
  // Falls back to reloadSoon() if explorer is not yet mounted.
  async function refreshInPlace(msgEl, confirmText) {
    if (window.__twin && window.__twin.refresh) {
      await window.__twin.refresh();
      // toast is shown by refreshInPlace itself; update the .ed-msg as extra confirmation
      if (msgEl) msgEl.textContent = confirmText || "saved ✓";
    } else {
      if (msgEl) msgEl.textContent = (confirmText || "saved") + " → reloading";
      reloadSoon();
    }
  }

  // ---- bind: attach handlers to the inline edit controls inside insp ----
  function bind(id, insp) {
    // helper: find first matching el inside insp, silence if absent
    const q = (sel) => insp.querySelector(sel);
    const msg = (el, t) => { if (el) el.textContent = t; };

    // requirement: save target (in-place refresh — no navigation)
    const saveReq = q(".ed-save-req");
    if (saveReq) {
      saveReq.onclick = async () => {
        const m = q(".ed-save-req ~ .ed-msg") || q(".insp-edit .ed-msg");
        const targetEl = q(".ed-target");
        if (!targetEl || !targetEl.value) { msg(m, "enter a target value"); return; }
        msg(m, "saving…");
        try {
          await post("/requirement", { id: saveReq.dataset.id, value: targetEl.value });
          await refreshInPlace(m, "saved ✓");
        } catch (e) { msg(m, "err: " + e.message); }
      };
    }

    // test: enable/skip toggle (in-place refresh — no navigation)
    const testCb = q(".ed-test");
    if (testCb) {
      testCb.onchange = async () => {
        const m = q(".ed-test ~ .ed-msg") || insp.querySelector(".insp-edit .ed-msg");
        msg(m, "saving…");
        try {
          await post("/test", { id: testCb.dataset.id, enabled: testCb.checked });
          await refreshInPlace(m, "saved ✓");
        } catch (e) { msg(m, "err: " + e.message); }
      };
    }

    // context: save context to this node + graphiti (in-place refresh — no navigation)
    const ctxSave = q(".ed-ctx-save");
    if (ctxSave) {
      ctxSave.onclick = async () => {
        const ctypeEl = q(".ed-ctype"), ctextEl = q(".ed-ctext");
        // the ed-msg for context is the last .ed-msg in the parent details
        const ctxDetails = ctxSave.closest("details");
        const m = ctxDetails ? ctxDetails.querySelector(".ed-msg") : null;
        if (!ctextEl || !ctextEl.value) { msg(m, "enter context text"); return; }
        msg(m, "saving context…");
        try {
          const r = await post("/context", {
            type: ctypeEl ? ctypeEl.value : "note",
            text: ctextEl.value,
            tags: [],
            node: ctxSave.dataset.node,
          });
          await refreshInPlace(m, "context " + r.saved + " saved ✓");
        } catch (e) { msg(m, "err: " + e.message); }
      };
    }

    // delete node — topology change: keep location.reload()
    const delBtn = q(".ed-del");
    if (delBtn) {
      delBtn.onclick = async () => {
        if (!confirm("Delete node " + delBtn.dataset.id + "?")) return;
        try {
          await post("/twin/delete", { id: delBtn.dataset.id });
          reloadSoon();
        } catch (e) { alert("delete error: " + e.message); }
      };
    }
  }

  // ---- addNode: window.prompt-based flow ----
  async function addNode() {
    const id = (window.prompt("Node id (e.g. SYS-007):") || "").trim();
    if (!id) return;
    const label = (window.prompt("Label (default: " + id + "):") || id).trim();
    const type = (window.prompt("Type (requirement / artifact / test / note, default: requirement):") || "requirement").trim();
    const payload = { id, label, type, props: [["added", "workbench"]] };

    // A requirement is only a real, verifiable requirement if it has metric/operator/target;
    // capture them so it actually SAVES as a checkable requirement (not a phantom node) — #3.
    if (type === "requirement") {
      const metric = (window.prompt("Metric (e.g. resonance_shift_per_K_pm):") || "").trim();
      const operator = (window.prompt("Operator (>= / <= / within / ==):", ">=") || ">=").trim();
      const target = (window.prompt("Target value (number, or 'a,b' for within):") || "").trim();
      if (metric) payload.metric = metric;
      if (operator) payload.operator = operator;
      if (target) payload.target = target.includes(",") ? target.split(",").map((s) => parseFloat(s)) : parseFloat(target);
    }

    const parent = (window.prompt("Attach to node id (leave blank to skip):") || "").trim();
    payload.edges = parent ? [{ source: parent, target: id, label: "REQUIRES" }] : [];

    try {
      await post("/twin/node", payload);
    } catch (e) {
      alert("add failed — NOT saved: " + e.message);   // explicit failure, no silent reload
      return;
    }
    // Saved to neo4j + twin.json regenerated server-side. Refresh IN PLACE (no full reload),
    // so the current layout/zoom/focus is preserved instead of jumping to the default layout
    // (#3 "bad UI → jumped to default layout"); then reveal + confirm the new node.
    if (window.__twin && window.__twin.refresh) {
      await window.__twin.refresh();
      if (window.__twin.toast) window.__twin.toast("added " + id + " ✓");
      if (window.__twin.show) window.__twin.show(id);
    } else {
      reloadSoon();
    }
  }

  // ---- init: classify the write surface ONCE, then activate or go honestly read-only ----
  async function init() {
    // The old `r.ok` probe read the Cloud Run mirror (nginx answers /api/* with 204 — ok!)
    // as an editable backend, so every write was silently discarded while appearing to
    // succeed. Classify with the PURE window.__functorWrite.writeSurface (explorer.js, loaded
    // first): only 200 + non-empty body is 'live'; 204/empty, 404, and network errors are all
    // 'readonly' (the mirror AND any plain static server behave identically: disabled buttons).
    const ws = window.__functorWrite || {};
    const classify = ws.writeSurface || ((s, b) => (s === 200 && b > 0 ? "live" : "readonly"));
    let mode = "readonly";
    try {
      const r = await fetch(API + "/state");
      mode = classify(r.status, (await r.text()).length);
    } catch (e) { /* network error -> readonly */ }
    window.__writeMode = mode;    // explorer.js renders the disabled edit affordances off this

    if (mode !== "live") {
      const tip = ws.READONLY_TIP || "read-only mirror — edits persist only via the workbench/console";
      // If a write is somehow still attempted (console/programmatic), FAIL loudly — post()
      // above also throws on any discarded (2xx-empty) response as defense in depth.
      window.__wb = { readonly: true, bind: () => {}, addNode: () => alert(tip),
                      // WC-43 design-graph editor: programmatic add/wire — fail LOUDLY on the mirror
                      // (never a silently-discarded write), so the editor shows the honest read-only note.
                      addOperatorNode: () => { throw new Error(tip); },
                      addEdge: () => { throw new Error(tip); },
                      select: () => {}, selected: () => null };
      // "+ node" stays DISCOVERABLE but disabled + tooltip'd. explorer.js injects the button
      // on mount (async bundle fetch), so retry until it exists — same pattern as rerender().
      const markReadonly = () => {
        const addBtn = document.getElementById("addNodeBtn");
        if (!addBtn) { setTimeout(markReadonly, 200); return; }
        addBtn.style.display = ""; addBtn.disabled = true; addBtn.title = tip;
      };
      markReadonly();
      return;
    }

    // Backend present: set the module-level flag explorer.js reads before rendering
    window.__EDIT = true;

    // Show the "+ node" button that explorer.js mounted (hidden by default)
    const addBtn = document.getElementById("addNodeBtn");
    if (addBtn) addBtn.style.display = "";

    // Expose the bind API (select/selected kept for E2E test hooks)
    let _selected = null;
    window.__wb = {
      bind,
      addNode,
      // WC-43 design-graph editor: programmatic persistence for the drag-and-wire flow. Both route
      // through post() (which throws on any discarded/2xx-empty write), so a drop/wire that fails is
      // surfaced, never silently lost. addOperatorNode carries a typed `compute` spec; addEdge writes
      // a labelled (INPUT/OUTPUT) relationship.
      addOperatorNode: (payload) => post("/twin/node", payload),
      addEdge: (source, target, label, port, from) => post("/twin/edge", { source, target, label, port, from }),
      select: (id) => { _selected = id; },
      selected: () => _selected,
    };

    // Re-render the inspector of the currently selected node so edit controls appear.
    // Wait until explorer has mounted (window.__twin available).
    const rerender = () => {
      if (!window.__twin) { setTimeout(rerender, 200); return; }
      const cy = window.__twin.cy;
      // Wire tap → track selected for test hooks
      cy.on("tap", "node", (e) => { _selected = e.target.id(); });
      // Re-render inspector for whatever is currently selected (if any)
      const insp = document.getElementById("inspector");
      const curId = insp && insp.dataset.current;
      if (curId && window.__twin.show) {
        window.__twin.show(curId);
      }
    };
    rerender();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();
})();
