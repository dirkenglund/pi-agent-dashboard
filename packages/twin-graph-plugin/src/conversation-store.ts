/**
 * Feature (c): persist the Ask-the-twin conversation per-twin so it survives a
 * reload. Pure over a `StorageLike` (localStorage in the browser, a fake Map in
 * tests) — keyed by the twin so different twins keep separate histories.
 */
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const PREFIX = "twin-graph:chat:";

/** Stable, filesystem-safe key derived from the twin's title. */
export function twinKey(data: { meta?: { title?: string } } | null | undefined): string {
  const title = data?.meta?.title?.trim();
  if (!title) return "default";
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return slug || "default";
}

export function saveConversation<T>(storage: StorageLike, key: string, msgs: T[], cap = 200): void {
  try {
    storage.setItem(PREFIX + key, JSON.stringify(msgs.slice(-cap)));
  } catch { /* storage full / unavailable — non-fatal */ }
}

export function loadConversation<T>(storage: StorageLike, key: string): T[] {
  try {
    const raw = storage.getItem(PREFIX + key);
    if (!raw) return [];
    const v = JSON.parse(raw);
    return Array.isArray(v) ? (v as T[]) : [];
  } catch {
    return [];
  }
}

export function clearConversation(storage: StorageLike, key: string): void {
  try {
    storage.removeItem(PREFIX + key);
  } catch { /* non-fatal */ }
}
