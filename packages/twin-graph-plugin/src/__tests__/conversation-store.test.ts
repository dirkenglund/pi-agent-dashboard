import { describe, it, expect } from "vitest";
import { twinKey, saveConversation, loadConversation, clearConversation, type StorageLike } from "../conversation-store.js";

function fakeStorage(): StorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k)! : null),
    setItem: (k, v) => { map.set(k, v); },
    removeItem: (k) => { map.delete(k); },
  };
}

describe("twinKey — Feature (c): a stable per-twin key", () => {
  it("derives distinct, stable keys from the twin title", () => {
    const a = twinKey({ meta: { title: "PhC Nanobeam Filter" } });
    const b = twinKey({ meta: { title: "Ring Add-Drop" } });
    expect(a).toBe(twinKey({ meta: { title: "PhC Nanobeam Filter" } })); // stable
    expect(a).not.toBe(b); // distinct
  });
  it("falls back to a default key when no title", () => {
    expect(twinKey(null)).toBe(twinKey({}));
    expect(twinKey(undefined)).toBeTruthy();
  });
});

describe("save/load conversation — Feature (c): survives reload", () => {
  it("round-trips messages", () => {
    const s = fakeStorage();
    const msgs = [{ role: "user", text: "hi" }, { role: "twin", text: "hello", refs: [{ id: "SYS-002", label: "SYS-002" }] }];
    saveConversation(s, "phc", msgs);
    expect(loadConversation(s, "phc")).toEqual(msgs);
  });
  it("returns [] when nothing stored", () => {
    expect(loadConversation(fakeStorage(), "empty")).toEqual([]);
  });
  it("returns [] on corrupt JSON instead of throwing", () => {
    const s = fakeStorage();
    s.setItem("twin-graph:chat:bad", "{not json");
    expect(loadConversation(s, "bad")).toEqual([]);
  });
  it("isolates conversations by key (per-twin)", () => {
    const s = fakeStorage();
    saveConversation(s, "twinA", [{ role: "user", text: "A" }]);
    saveConversation(s, "twinB", [{ role: "user", text: "B" }]);
    expect(loadConversation(s, "twinA")).toEqual([{ role: "user", text: "A" }]);
    expect(loadConversation(s, "twinB")).toEqual([{ role: "user", text: "B" }]);
  });
  it("clear removes a conversation", () => {
    const s = fakeStorage();
    saveConversation(s, "k", [{ role: "user", text: "x" }]);
    clearConversation(s, "k");
    expect(loadConversation(s, "k")).toEqual([]);
  });
  it("caps stored history to bound storage", () => {
    const s = fakeStorage();
    const many = Array.from({ length: 300 }, (_, i) => ({ role: "user", text: String(i) }));
    saveConversation(s, "k", many, 200);
    const out = loadConversation<{ text: string }>(s, "k");
    expect(out.length).toBe(200);
    expect(out[out.length - 1].text).toBe("299"); // keeps the most recent
  });
});
