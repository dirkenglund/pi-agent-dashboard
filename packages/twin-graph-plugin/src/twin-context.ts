/**
 * Pure helpers for the "Ask the twin" chat — no server / DOM deps, so they unit-
 * test cleanly.
 *
 *  - compileTwinContext: flatten the twin graph (INCLUDING each node's props) into
 *    a compact, token-bounded context string, so the agent can cite real values
 *    like "loaded Q 7,360 vs >= 10,000".
 *  - extractRefs: given an answer, find which graph nodes it references (by id or
 *    label) — the set the UI then highlights in the graph (the Living Graph).
 */

export interface TwinNode {
  id: string;
  label?: string;
  type?: string;
  status?: string | null;
  props?: [string, string][];
}
export interface TwinData {
  meta?: { title?: string; subtitle?: string };
  summary?: string;
  graph?: { nodes?: TwinNode[]; edges?: { source: string; target: string; type?: string }[] };
}

/** One node → a single context line, props inlined as `key=value; …`. */
function nodeLine(n: TwinNode): string {
  const st = n.status ? ` [${n.status}]` : "";
  const props = (n.props ?? []).filter(([k, v]) => k && v != null && String(v) !== "");
  const propStr = props.length ? `  ::  ${props.map(([k, v]) => `${k}=${v}`).join("; ")}` : "";
  return `- ${n.id} "${n.label ?? n.id}" (${n.type ?? "node"})${st}${propStr}`;
}

export function compileTwinContext(data: TwinData): string {
  const meta = data.meta ?? {};
  const nodes = data.graph?.nodes ?? [];
  const edges = data.graph?.edges ?? [];
  const nodeLines = nodes.map(nodeLine);
  const edgeLines = edges.map((e) => `- ${e.source} --${e.type ?? "rel"}--> ${e.target}`);
  return [
    `Twin: ${meta.title ?? "photonic-design twin"} — ${meta.subtitle ?? ""}`.trim(),
    data.summary ? `Summary: ${data.summary}` : "",
    "",
    `NODES (${nodeLines.length}) — "id" label (type) [status] :: props:`,
    ...nodeLines,
    "",
    `EDGES (${edgeLines.length}):`,
    ...edgeLines,
  ].filter(Boolean).join("\n");
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Which nodes does `answer` reference? Match an id as a bounded token (so "SYS"
 * does not match inside "SYS-002") or a label as a case-insensitive substring
 * (labels ≥ 3 chars). Deduped by id, in graph order.
 */
export function extractRefs(answer: string, nodes: TwinNode[]): { id: string; label: string }[] {
  const hay = answer ?? "";
  const hayLower = hay.toLowerCase();
  const seen = new Set<string>();
  const out: { id: string; label: string }[] = [];
  for (const n of nodes) {
    if (!n.id || seen.has(n.id)) continue;
    let hit = false;
    try {
      const re = new RegExp(`(?<![\\w-])${escapeRegExp(n.id)}(?![\\w-])`);
      if (re.test(hay)) hit = true;
    } catch {
      if (hay.includes(n.id)) hit = true;
    }
    if (!hit && n.label && n.label.length >= 3 && hayLower.includes(n.label.toLowerCase())) hit = true;
    if (hit) {
      seen.add(n.id);
      out.push({ id: n.id, label: n.label ?? n.id });
    }
  }
  return out;
}
