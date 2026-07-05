/**
 * Pure-ish cytoscape highlight logic for the Living Graph — kept out of the React
 * component so it unit-tests with a fake `cy`.
 *
 * Feature (a) "fit-vs-flash": highlighting the nodes an answer referenced must
 * NOT move the viewport (no fit / animate / center) — the user shouldn't lose
 * their place. Instead we add a persistent `twinref` class plus a transient
 * `twinflash` that is removed after `flashMs` — a brief pulse.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
export interface CyEle {
  length: number;
  addClass(c: string): CyEle;
  removeClass(c: string): CyEle;
  merge?(o: CyEle): CyEle;
  edgesWith?(o: CyEle): CyEle;
}
export interface CyLike {
  elements(): CyEle;
  collection(): CyEle;
  getElementById(id: string): CyEle;
  fit?(...a: any[]): void;
  animate?(...a: any[]): void;
  center?(...a: any[]): void;
}
export interface HighlightOpts {
  flashMs?: number;
  schedule?: (fn: () => void, ms: number) => void;
}

/**
 * Add `twinref` (persistent) + `twinflash` (transient pulse) to the nodes in
 * `ids` and their interconnecting edges. Returns the count of resolved nodes.
 * Deliberately performs NO viewport change.
 */
export function applyHighlight(cy: CyLike, ids: string[], opts: HighlightOpts = {}): number {
  const flashMs = opts.flashMs ?? 900;
  const schedule = opts.schedule ?? ((fn, ms) => setTimeout(fn, ms));

  cy.elements().removeClass("twinref twinflash");

  const coll = cy.collection();
  let n = 0;
  for (const id of ids) {
    const el = cy.getElementById(id);
    if (el && el.length) {
      coll.merge?.(el);
      n++;
    }
  }
  if (n > 0) {
    coll.addClass("twinref");
    coll.edgesWith?.(coll).addClass("twinref");
    // brief pulse, then settle to the persistent highlight
    coll.addClass("twinflash");
    schedule(() => {
      try { coll.removeClass("twinflash"); } catch { /* cy changed */ }
    }, flashMs);
  }
  // NOTE: no cy.fit / cy.animate / cy.center — keep the user's current view.
  return n;
}

/**
 * Feature (b): open a node's inspector in the explorer. Reuses the explorer's
 * exposed `focusEntity(id)` (select + center + inspector) and falls back to
 * `show(id)` (inspector only). Safe no-op if the twin API or id is missing.
 */
export interface TwinApi {
  focusEntity?(id: string): void;
  show?(id: string): void;
}
export function openNodeInspector(twin: TwinApi | null | undefined, id: string): boolean {
  if (!twin || !id) return false;
  try {
    if (typeof twin.focusEntity === "function") { twin.focusEntity(id); return true; }
    if (typeof twin.show === "function") { twin.show(id); return true; }
  } catch { /* explorer changed — ignore */ }
  return false;
}
