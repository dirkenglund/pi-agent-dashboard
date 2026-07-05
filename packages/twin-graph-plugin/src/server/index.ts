/**
 * twin-graph-plugin · SERVER entry — "Ask the twin".
 *
 * Registers `POST /api/twin-graph/ask`: a grounded chat over the photonic-design
 * twin. The handler loads the bundled twin graph (`public/twin-graph/data/twin.json`),
 * compiles it into a compact context, and asks Claude — so answers are about
 * THIS twin (its nodes, edges, requirements) rather than generic photonics.
 *
 * Credentials: the same Anthropic key the dashboard already uses — resolved from
 * the ambient env first, else `~/.pi/agent/auth.json` (`writeCredential` target).
 * Never imports a provider SDK; a plain fetch to the Messages API.
 */
import type { ServerPluginContext } from "@blackbelt-technology/dashboard-plugin-runtime/server";
import { readFileSync, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const ANTHROPIC_URL = "https://api.anthropic.com/v1/messages";
const MODEL = "claude-haiku-4-5";

/** Resolve the Anthropic API key: ambient env → ~/.pi/agent/auth.json. */
function anthropicKey(): string | null {
  const env = process.env.ANTHROPIC_API_KEY;
  if (env && env.trim()) return env.trim();
  try {
    const authPath = path.join(os.homedir(), ".pi", "agent", "auth.json");
    const auth = JSON.parse(readFileSync(authPath, "utf-8")) as Record<string, { type?: string; key?: string }>;
    const k = auth.anthropic?.key;
    if (typeof k === "string" && k.trim()) return k.trim();
  } catch { /* no auth.json */ }
  return null;
}

/** Locate the bundled twin graph (repo public/ dir, relative to this module). */
function twinJsonPath(): string {
  // src/server/index.ts → ../../../../public/twin-graph/data/twin.json
  const here = path.dirname(new URL(import.meta.url).pathname);
  const candidate = path.resolve(here, "../../../../public/twin-graph/data/twin.json");
  if (existsSync(candidate)) return candidate;
  // Fallback: walk up for a public/twin-graph.
  let dir = here;
  for (let i = 0; i < 8; i++) {
    const p = path.join(dir, "public", "twin-graph", "data", "twin.json");
    if (existsSync(p)) return p;
    dir = path.dirname(dir);
  }
  return candidate;
}

interface TwinNode { id: string; label?: string; type?: string; status?: string | null; props?: [string, string][] }
interface TwinData { meta?: { title?: string; subtitle?: string }; summary?: string; graph?: { nodes?: TwinNode[]; edges?: { source: string; target: string; type?: string }[] } }

let cachedContext: string | null = null;

/** Compile the twin graph into a compact, token-bounded context string. */
function twinContext(): string {
  if (cachedContext) return cachedContext;
  let data: TwinData = {};
  try { data = JSON.parse(readFileSync(twinJsonPath(), "utf-8")) as TwinData; } catch { /* leave empty */ }
  const meta = data.meta ?? {};
  const nodes = data.graph?.nodes ?? [];
  const edges = data.graph?.edges ?? [];
  const nodeLines = nodes.map((n) => {
    const st = n.status ? ` [${n.status}]` : "";
    return `- ${n.id} "${n.label ?? n.id}" (${n.type ?? "node"})${st}`;
  });
  const edgeLines = edges.map((e) => `- ${e.source} --${e.type ?? "rel"}--> ${e.target}`);
  cachedContext = [
    `Twin: ${meta.title ?? "photonic-design twin"} — ${meta.subtitle ?? ""}`.trim(),
    data.summary ? `Summary: ${data.summary}` : "",
    ``,
    `NODES (${nodeLines.length}):`,
    ...nodeLines,
    ``,
    `EDGES (${edgeLines.length}):`,
    ...edgeLines,
  ].filter(Boolean).join("\n");
  return cachedContext;
}

const SYSTEM_PROMPT = (ctx: string) =>
  `You are an assistant embedded in a photonic-design "twin" graph explorer. ` +
  `Answer questions about THIS specific twin, grounded in the graph below. Be concise ` +
  `(a few sentences), reference nodes by their label, and if a fact isn't in the graph, ` +
  `say so rather than inventing it.\n\n=== TWIN GRAPH ===\n${ctx}`;

interface AskResult { ok: boolean; answer?: string; model?: string; error?: string }

export default async function registerPlugin(ctx: ServerPluginContext): Promise<void> {
  ctx.fastify.get("/api/twin-graph/context", async () => {
    const c = twinContext();
    return { nodes: (c.match(/^- /gm) ?? []).length, hasKey: !!anthropicKey(), bytes: c.length };
  });

  ctx.fastify.post("/api/twin-graph/ask", async (request, reply): Promise<AskResult> => {
    const body = (request.body ?? {}) as { question?: unknown; focus?: unknown };
    const question = typeof body.question === "string" ? body.question.trim() : "";
    const focus = typeof body.focus === "string" ? body.focus.trim() : "";
    if (!question) { reply.code(400); return { ok: false, error: "question required" }; }

    const key = anthropicKey();
    if (!key) { reply.code(503); return { ok: false, error: "no Anthropic API key (env ANTHROPIC_API_KEY or ~/.pi/agent/auth.json)" }; }

    const userMsg = focus ? `About the node "${focus}": ${question}` : question;
    try {
      const res = await fetch(ANTHROPIC_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": key,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({
          model: MODEL,
          max_tokens: 1024,
          system: SYSTEM_PROMPT(twinContext()),
          messages: [{ role: "user", content: userMsg }],
        }),
      });
      if (!res.ok) {
        const txt = await res.text();
        ctx.logger.warn(`[twin-graph] anthropic ${res.status}: ${txt.slice(0, 200)}`);
        reply.code(502);
        return { ok: false, error: `Anthropic API ${res.status}: ${txt.slice(0, 300)}` };
      }
      const data = (await res.json()) as { content?: { type: string; text?: string }[] };
      const answer = (data.content ?? []).filter((b) => b.type === "text").map((b) => b.text ?? "").join("").trim();
      return { ok: true, answer, model: MODEL };
    } catch (e) {
      ctx.logger.error(`[twin-graph] ask failed: ${e instanceof Error ? e.message : String(e)}`);
      reply.code(500);
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  });

  ctx.logger.info("twin-graph server entry ready (POST /api/twin-graph/ask)");
}
