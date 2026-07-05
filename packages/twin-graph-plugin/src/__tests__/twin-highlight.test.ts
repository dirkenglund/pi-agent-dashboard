import { describe, it, expect } from "vitest";
import { applyHighlight, openNodeInspector, type CyLike } from "../twin-highlight.js";

/** Minimal fake cytoscape that records class + viewport calls. */
function fakeCy() {
  const collCls = new Set<string>();
  let merged = 0;
  const edgeColl = {
    length: 0,
    addClass() { return edgeColl; },
    removeClass() { return edgeColl; },
  };
  const coll = {
    get length() { return merged; },
    addClass(c: string) { c.split(/\s+/).forEach((x) => collCls.add(x)); return coll; },
    removeClass(c: string) { c.split(/\s+/).forEach((x) => collCls.delete(x)); return coll; },
    merge() { merged++; return coll; },
    edgesWith() { return edgeColl; },
  };
  const node = { length: 1, addClass() { return node; }, removeClass() { return node; } };
  const events = { fit: 0, animate: 0, center: 0 };
  const cy: CyLike = {
    elements() { return { length: 0, addClass() { return this; }, removeClass() { return this; } } as any; },
    collection() { return coll as any; },
    getElementById() { return node as any; },
    fit() { events.fit++; },
    animate() { events.animate++; },
    center() { events.center++; },
  };
  return { cy, collCls, events, get merged() { return merged; } };
}

describe("applyHighlight — Feature (a): flash, don't move the viewport", () => {
  it("adds a persistent 'twinref' + a transient 'twinflash' to the referenced set", () => {
    const f = fakeCy();
    const scheduled: (() => void)[] = [];
    const n = applyHighlight(f.cy, ["SYS-002", "param:gap"], { flashMs: 900, schedule: (fn) => scheduled.push(fn) });
    expect(n).toBe(2);
    expect(f.collCls.has("twinref")).toBe(true);
    expect(f.collCls.has("twinflash")).toBe(true);
  });

  it("does NOT reposition the viewport (no fit / animate / center)", () => {
    const f = fakeCy();
    applyHighlight(f.cy, ["SYS-002"], { schedule: () => {} });
    expect(f.events.fit).toBe(0);
    expect(f.events.animate).toBe(0);
    expect(f.events.center).toBe(0);
  });

  it("removes the flash after flashMs but keeps twinref", () => {
    const f = fakeCy();
    const scheduled: (() => void)[] = [];
    applyHighlight(f.cy, ["SYS-002"], { flashMs: 900, schedule: (fn) => scheduled.push(fn) });
    expect(f.collCls.has("twinflash")).toBe(true);
    scheduled.forEach((fn) => fn());
    expect(f.collCls.has("twinflash")).toBe(false);
    expect(f.collCls.has("twinref")).toBe(true);
  });

  it("returns 0 and touches nothing when no ids resolve", () => {
    const f = fakeCy();
    // getElementById returns a node with length 1 in the fake; simulate 'not found'
    const cy = { ...f.cy, getElementById: () => ({ length: 0, addClass() { return this; }, removeClass() { return this; } }) } as CyLike;
    const n = applyHighlight(cy, ["nope"], { schedule: () => {} });
    expect(n).toBe(0);
  });
});

describe("openNodeInspector — Feature (b): ref chip opens the node inspector", () => {
  it("calls the explorer's focusEntity(id) when available", () => {
    const calls: [string, string][] = [];
    const twin = { focusEntity: (id: string) => calls.push(["focusEntity", id]), show: (id: string) => calls.push(["show", id]) };
    const ok = openNodeInspector(twin, "SYS-002");
    expect(ok).toBe(true);
    expect(calls).toContainEqual(["focusEntity", "SYS-002"]);
    // prefers focusEntity (focus + inspector) over show alone
    expect(calls.find((c) => c[0] === "show")).toBeUndefined();
  });

  it("falls back to show(id) when focusEntity is absent", () => {
    const calls: [string, string][] = [];
    const twin = { show: (id: string) => calls.push(["show", id]) };
    const ok = openNodeInspector(twin, "param:gap");
    expect(ok).toBe(true);
    expect(calls).toContainEqual(["show", "param:gap"]);
  });

  it("is a safe no-op when twin or id is missing", () => {
    expect(openNodeInspector(null, "X")).toBe(false);
    expect(openNodeInspector({}, "X")).toBe(false);
    expect(openNodeInspector({ focusEntity() {} }, "")).toBe(false);
  });
})
