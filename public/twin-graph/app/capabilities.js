/* Capabilities catalog panel — renders the baked data/capabilities.json into the explorer's
   Capabilities overlay. Pure + read-only: reads a STATIC baked file (no live API), so it works
   on the deployed mirror exactly like in the workbench. Mirrors fleet.js's open(body)/close(). */
(function (global) {
  "use strict";

  function el(tag, cls, html) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html != null) e.innerHTML = html;
    return e;
  }
  function esc(s) {
    // Escape for BOTH text and attribute contexts: these values land inside title="..." /
    // style="..." attributes, so quotes must be escaped too or a value containing `"` could
    // break out of the attribute (incomplete-html-attribute-sanitization / XSS).
    return String(s == null ? "" : s).replace(/[&<>"']/g, (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }
  function sevColor(sev) {
    return { cosmetic: "#7fb39a", moderate: "#d9a441", major: "#d2784a", fundamental: "#c2543d" }[sev] || "#8a8378";
  }

  // pure: build the catalog DOM from the baked data object (unit-testable, no fetch)
  function render(data) {
    const wrap = el("div", "caps-wrap");
    const meta = (data && data.meta) || {};
    wrap.appendChild(el("div", "caps-head",
      `<h2>${esc(meta.title || "Fleet capabilities")}</h2>` +
      `<div class="caps-sub">${esc(meta.subtitle || "")}</div>` +
      `<div class="caps-note">${esc(meta.note || "")}</div>`));

    if (data && data.vv_chain) {
      const vv = data.vv_chain;
      const steps = (vv.steps || []).map((s) => `<code>${esc(s)}</code>`).join('<span class="caps-arrow">→</span>');
      wrap.appendChild(el("div", "caps-vv",
        `<div class="caps-vv-title">⛓ ${esc(vv.title)}</div>` +
        `<div class="caps-vv-steps">${steps}</div>` +
        `<div class="caps-vv-note">${esc(vv.note || "")}</div>`));
    }

    const grid = el("div", "caps-grid");
    (data && data.capabilities || []).forEach((c) => {
      const card = el("div", "caps-card");
      // D3 (#159): mark an endpoint as an HONEST BOUNDARY (staged / 501 / needs creds) per-endpoint,
      // derived from the gap text mentioning that path near a 501/boundary/needs-cred phrase.
      const gp = c.gap || "";
      const eps = (c.endpoints || []).map((e) => {
        const idx = gp.indexOf(e.path);
        const boundary = idx >= 0 && /501|honest boundary|needs[^.]*(key|cloud|cred)/i.test(gp.slice(idx, idx + 110));
        return `<code class="caps-ep${boundary ? " caps-ep-boundary" : ""}"` +
          `${boundary ? ' title="honest boundary — staged (501 / needs creds)"' : ""}>` +
          `${esc(e.method)} ${esc(e.path)}</code>`;
      }).join("");
      const mat = Math.max(0, Math.min(10, c.maturity || 0));
      card.innerHTML =
        `<div class="caps-card-h">` +
          `<span class="caps-wave" title="Wave ${esc(c.wave)}">W${esc(c.wave)}</span>` +
          `<h3>${esc(c.capability_id)}</h3>` +
          `<span class="caps-status" title="${esc(c.status)} / ${esc(c.health_status)}">${esc(c.health_status || c.status || "")}</span>` +
          // D2 (#159): surface the available/building lifecycle as visible text (was only in title=)
          `<span class="caps-lifecycle">${esc(c.status || "")}</span>` +
          // D1 (#159): a real live/deployed badge — only for actually-deployed (status:'available') caps
          `${c.status === "available" ? '<span class="caps-live">● live</span>' : ""}` +
        `</div>` +
        `<div class="caps-mat" title="maturity vs SOTA">` +
          `<span class="caps-mat-bar"><span class="caps-mat-fill" style="width:${mat * 10}%"></span></span>` +
          `<span class="caps-mat-num">${mat}/10</span>` +
        `</div>` +
        `<p class="caps-summary">${esc(c.summary)}</p>` +
        `<div class="caps-eps">${eps}</div>` +
        `<div class="caps-gap" style="border-left-color:${sevColor(c.gap_severity)}">` +
          `<span class="caps-gap-sev" style="color:${sevColor(c.gap_severity)}">${esc(c.gap_severity)} gap</span> ` +
          `${esc(c.gap)}</div>` +
        `<div class="caps-auth">🔒 ${esc(c.auth || "X-API-Key")} · ${esc(c.secret || "VVUQ_API_KEY")} · public: ${esc((c.public_endpoints || []).join(", ") || "—")}</div>` +
        // D4 (#160): a real invoke control — calls the capability's public /health via the vvuq proxy.
        // D5 (#160): the gdsfactory PDK gets a component-browser affordance (the real gf layout gallery).
        `<div class="caps-actions">` +
          `<button class="caps-try" data-cap="${esc(c.capability_id)}">▷ Try /health</button>` +
          (c.capability_id === "gdsfactory-pdk-v1"
            ? `<a class="caps-browse" href="reproductions.html">Browse PDK components ↗</a>` : "") +
          `<span class="caps-try-out" aria-live="polite"></span>` +
        `</div>`;
      grid.appendChild(card);
    });
    // D4: wire the invoke buttons (event delegation) — a genuine call, honest outcome on failure.
    grid.addEventListener("click", async (ev) => {
      const btn = ev.target.closest(".caps-try");
      if (!btn) return;
      const cap = btn.getAttribute("data-cap");
      const out = btn.parentElement.querySelector(".caps-try-out");
      btn.disabled = true; out.textContent = " calling…";
      try {
        const r = await fetch(`https://vvuq.dirkenglund.org/api/v1/services/${encodeURIComponent(cap)}/health`,
                              { headers: { "User-Agent": "twin-explorer" } });
        out.textContent = ` → HTTP ${r.status}${r.ok ? " ✓ live" : ""}`;
      } catch (e) {
        out.textContent = " → unreachable from this origin (run from the console / tailnet)";
      } finally { btn.disabled = false; }
    });
    wrap.appendChild(grid);
    return wrap;
  }

  const CapabilitiesPanel = {
    _loaded: null,
    open: function (body) {
      if (!body) return;
      body.innerHTML = '<div class="caps-loading">loading capabilities…</div>';
      const apply = (data) => { this._loaded = data; body.innerHTML = ""; body.appendChild(render(data)); };
      if (this._loaded) { apply(this._loaded); return; }
      fetch("data/capabilities.json")
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error("no capabilities.json"))))
        .then(apply)
        .catch(() => { body.innerHTML = '<div class="caps-loading">capabilities catalog unavailable</div>'; });
    },
    close: function () {},
    render: render,   // exposed for tests
  };

  global.CapabilitiesPanel = CapabilitiesPanel;
})(window);
