/* Fleet panel — live opencode agent-session tree + transcripts + filesystem view.
   Pure render fns (data -> HTML string, exposed on window.FleetPanel for tests) +
   a thin polling shell. NO hardcoded project data: all content comes from the
   /api/fleet/* and /api/fs/* endpoints. Only active on the local workbench. */
(function (global) {
  "use strict";
  const API = "/api";
  // escape &<>"' so values are safe in BOTH text and double/single-quoted attributes
  // (data-rel/data-sid hold filenames + session ids — a filename with a quote must not
  // break out of the attribute into an event handler).
  const esc = (s) => String(s == null ? "" : s)
    .replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  // ---------- PURE render functions ----------
  function renderFleetTree(fleet) {
    // No backend at all (the static hosted mirror) → don't tell the user to run a local shell
    // script they can't run here; say the view needs the live backend.
    if (!fleet)
      return `<div class="fleet-empty">Fleet view needs the live workbench / orchestrator backend — not available in this static demo.</div>`;
    if (!fleet.up)
      return `<div class="fleet-empty">No fleet running. Launch <code>design/viz/orchestrator/orchestrate.sh</code> (local workbench).</div>`;
    const node = (s) =>
      `<div class="fleet-session" data-sid="${esc(s.id)}" data-parent="${esc(s.parentID || "")}">` +
      `<span class="fleet-agent">${esc(s.agent || "agent")}</span> <span class="fleet-title">${esc(s.title || s.id)}</span>` +
      // #9: per-session "open terminal" — jumps to the docked console (the ttyd terminal)
      `<button class="fleet-term" data-sid="${esc(s.id)}" title="open the console terminal">⌨</button></div>` +
      (s.children && s.children.length ? `<div class="fleet-children">${s.children.map(node).join("")}</div>` : "");
    const roots = fleet.roots || [];
    return roots.length ? roots.map(node).join("") : `<div class="fleet-empty">No sessions yet.</div>`;
  }
  // #9: human file size for the fs-tree badge
  function _fmtSize(n) {
    if (n == null) return "";
    if (n < 1024) return n + " B";
    if (n < 1048576) return (n / 1024).toFixed(1) + " KB";
    return (n / 1048576).toFixed(1) + " MB";
  }
  function renderMessages(data) {
    const msgs = (data && data.messages) || [];
    if (!msgs.length) return `<div class="fleet-empty">No messages.</div>`;
    return msgs.map((m) =>
      `<div class="fleet-msg fleet-msg-${esc(m.role)}"><span class="fleet-role">${esc(m.role)}</span> ${esc(m.text)}</div>`
    ).join("");
  }
  function renderFsTree(fs) {
    const entries = (fs && fs.entries) || [];
    const path = (fs && fs.path) || "";
    let html = "";
    if (path) {                                       // navigate UP (not at the /workspace root)
      const parent = path.split("/").slice(0, -1).join("/");
      html += `<div class="fs-entry fs-dir fs-up" data-rel="${esc(parent)}" data-dir="1">⬆ ..</div>`;
    }
    if (!entries.length) return html || `<div class="fleet-empty">(empty)</div>`;
    return html + entries.map((e) =>
      `<div class="fs-entry ${e.dir ? "fs-dir" : "fs-file"}" data-rel="${esc(e.rel || e.name)}" data-dir="${e.dir ? 1 : 0}">` +
      `${e.dir ? "📁" : "📄"} ${esc(e.name)}` +
      (e.dir ? "" : `<span class="fs-size">${_fmtSize(e.size)}</span>`) +     // #9: file-size badge
      `</div>`
    ).join("");
  }
  // is this filename an inline-previewable image?
  const _isImg = (rel) => /\.(png|jpe?g|gif|svg|webp|bmp|ico)$/i.test(rel || "");

  // ---------- imperative shell: fetch + render into the panel body ----------
  let _pollTimer = null;
  // Endpoint base. LOCAL workbench: /api/fleet/* + /api/fs/*. DEPLOYED multi-user console:
  // /api/console/fleet/* (per-user, auth-scoped to YOUR sandbox) and no local fs (the
  // per-sandbox filesystem view is its own route). Auto-detected once per open().
  let _cfg = { fleetBase: "/fleet", fsBase: "/fs" };
  async function _json(path) {
    try { const r = await fetch(API + path); return r.ok ? await r.json() : null; }
    catch (_) { return null; }
  }
  async function _detectBase() {
    // Probe /api/state (present in BOTH environments — avoids a 404 that would pollute the
    // console). The deployed multi-user orchestrator reports graph_source "static-multiuser"
    // and routes the per-user panel under /api/console/fleet/* + the per-user filesystem under
    // /api/sandbox/fs/* (auth-scoped to YOUR sandbox); the local workbench reports its own
    // source and serves /api/fleet/* + /api/fs/*.
    const st = await _json("/state");
    if (st && st.graph_source === "static-multiuser")
      return { fleetBase: "/console/fleet", fsBase: "/sandbox/fs" };
    return { fleetBase: "/fleet", fsBase: "/fs" };
  }
  function panelHTML(hasFs) {
    const fsCol = hasFs ? `
      <div class="fleet-col fleet-col-fs">
        <h4>Filesystem <span id="fs-path" class="fs-path">/</span></h4>
        <div id="fs-tree" class="fs-tree" data-path=""></div>
        <div id="fs-file" class="fs-file"></div>
      </div>` : "";
    return `<div class="fleet-wrap">
      <div class="fleet-col fleet-col-agents">
        <h4>Agents <button id="fleet-refresh" title="refresh">⟳</button></h4>
        <div id="fleet-tree" class="fleet-tree"></div>
        <h4>Transcript</h4>
        <div id="fleet-messages" class="fleet-messages"><div class="fleet-empty">click an agent</div></div>
      </div>${fsCol}
    </div>`;
  }
  async function _refreshFleet(body) {
    const el = body.querySelector("#fleet-tree");
    if (el) el.innerHTML = renderFleetTree(await _json(_cfg.fleetBase + "/sessions"));
  }
  async function _showMessages(body, sid) {
    const el = body.querySelector("#fleet-messages");
    el.innerHTML = `<div class="fleet-empty">loading…</div>`;
    el.innerHTML = renderMessages(await _json(_cfg.fleetBase + "/sessions/" + encodeURIComponent(sid) + "/messages"));
  }
  async function _refreshFs(body, path) {
    if (!_cfg.fsBase) return;                          // deployed console has no local fs view
    const el = body.querySelector("#fs-tree");
    const fs = await _json(_cfg.fsBase + "/tree?path=" + encodeURIComponent(path || ""));
    if (el) { el.innerHTML = renderFsTree(fs); el.dataset.path = path || ""; }
    const pl = body.querySelector("#fs-path"); if (pl) pl.textContent = "/" + (path || "");
  }
  async function _showFile(body, rel) {
    if (!_cfg.fsBase) return;
    const el = body.querySelector("#fs-file");
    const raw = API + _cfg.fsBase + "/raw?path=" + encodeURIComponent(rel);
    const hdr = `<div class="fs-fhdr">${esc(rel)} ` +
      `<a class="fs-dl" href="${esc(raw)}&download=1" download>⬇ download</a></div>`;
    if (_isImg(rel)) {                                 // inline image preview (e.g. example PNGs)
      el.innerHTML = hdr +
        `<img class="fs-img" style="max-width:100%;height:auto;display:block;margin-top:6px;` +
        `background:#fff;border-radius:6px" src="${esc(raw)}" alt="${esc(rel)}">`;
      return;
    }
    // #9: editable view + a Save button (writes back via POST fsBase/write). A TRUNCATED read
    // (file > the read cap) is shown READ-ONLY — saving the partial view would clobber the file.
    el.innerHTML = hdr +
      `<textarea class="fs-edit" data-rel="${esc(rel)}" spellcheck="false" ` +
      `style="width:100%;box-sizing:border-box;min-height:240px;margin:6px 0 0;font-family:monospace;` +
      `font-size:12px;white-space:pre;overflow:auto">loading…</textarea>` +
      `<div class="fs-editbar" style="margin-top:4px;display:flex;gap:8px;align-items:center">` +
      `<button class="fs-save" data-rel="${esc(rel)}">💾 save</button>` +
      `<span class="fs-savemsg muted"></span></div>`;
    const ta = el.querySelector(".fs-edit");
    const d = await _json(_cfg.fsBase + "/read?path=" + encodeURIComponent(rel));
    if (!d) { ta.value = "(unreadable)"; ta.disabled = true; }
    else if (d.truncated) {
      ta.value = d.content; ta.disabled = true;
      const m = el.querySelector(".fs-savemsg"); if (m) m.textContent = "read-only: file too large to edit safely";
      const b = el.querySelector(".fs-save"); if (b) b.disabled = true;
    } else { ta.value = d.content; }
  }
  async function _saveFile(body, rel) {
    if (!_cfg.fsBase) return;
    const ta = body.querySelector(".fs-edit");
    const msg = body.querySelector(".fs-savemsg");
    if (!ta || ta.disabled) return;
    if (msg) msg.textContent = "saving…";
    try {
      const r = await fetch(API + _cfg.fsBase + "/write", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: rel, content: ta.value }),
      });
      const d = await r.json().catch(() => ({}));
      if (msg) msg.textContent = r.ok ? ("saved ✓ (" + (d.bytes || 0) + " bytes)")
                                      : ("save failed: " + (d.error || r.status));
    } catch (e) { if (msg) msg.textContent = "save failed: " + ((e && e.name) || "error"); }
  }
  // open(body[, opts]) — opts.fleetBase/opts.fsBase force a base (tests); else auto-detect.
  async function open(body, opts) {
    close();   // clear any prior poll timer so repeated open() can't stack intervals
    _cfg = (opts && opts.fleetBase)
      ? { fleetBase: opts.fleetBase, fsBase: ("fsBase" in opts ? opts.fsBase : null) }
      : await _detectBase();
    body.innerHTML = panelHTML(!!_cfg.fsBase);
    body.onclick = (e) => {
      const term = e.target.closest(".fleet-term");           // #9: open the console terminal
      if (term) {                                             // (checked BEFORE .fleet-session: it's nested)
        try { (global.__console && global.__console.open) ? global.__console.open() : null; } catch (_) {}
        return;
      }
      const s = e.target.closest(".fleet-session");
      if (s) { _showMessages(body, s.dataset.sid); return; }
      const f = e.target.closest(".fs-entry");
      if (f) { f.dataset.dir === "1" ? _refreshFs(body, f.dataset.rel) : _showFile(body, f.dataset.rel); return; }
      const sv = e.target.closest(".fs-save");                 // #9: save the edited file
      if (sv) { _saveFile(body, sv.dataset.rel); return; }
      if (e.target.closest("#fleet-refresh")) _refreshFleet(body);
    };
    _refreshFleet(body); _refreshFs(body, "");
    _pollTimer = setInterval(() => _refreshFleet(body), 3000);
  }
  function close() { if (_pollTimer) { clearInterval(_pollTimer); _pollTimer = null; } }

  global.FleetPanel = { renderFleetTree, renderMessages, renderFsTree, open, close, _detectBase };
})(window);
