/**
 * Reverse proxy for the aingineer C_theta workspace (a standalone Flask app deployed as its
 * own Service in the collab-eng namespace). Registered on the board Fastify instance AFTER
 * registerAuthPlugin (server.ts), so every /workspace request inherits the global auth gate
 * for free — no per-route auth here.
 *
 * The upstream Flask app is rooted at "/" and serves ONLY relative asset/fetch paths, so we
 * strip the "/workspace" prefix before forwarding: the browser at board.dirkenglund.org/workspace/
 * resolves "api/graph" -> "/workspace/api/graph" -> (strip) -> upstream "/api/graph". A request to
 * "/workspace" (no trailing slash) is redirected to "/workspace/" so that relative resolution has
 * the correct base. No WebSocket handling — the workspace is request/response only.
 */
import type { FastifyInstance } from "fastify";

const DEFAULT_UPSTREAM = "http://aingineer-workspace.collab-eng.svc.cluster.local:8010";
const PREFIX = "/workspace";

export function registerWorkspaceProxy(fastify: FastifyInstance) {
  const upstream = process.env.WORKSPACE_UPSTREAM ?? DEFAULT_UPSTREAM;
  const upstreamHost = new URL(upstream).host;

  // reply.from is provided by @fastify/reply-from, which registerEditorProxy() registers
  // unconditionally on this same root instance immediately before us (server.ts). We must NOT
  // register it again: fastify.register() is deferred to .ready(), so a hasReplyDecorator()
  // guard would still see false here and queue a SECOND registration, throwing
  // "The decorator 'from' has already been added!" at boot. Depend on editor-proxy's copy.

  // /workspace (no trailing slash) -> /workspace/ so relative asset paths resolve under the prefix.
  fastify.get(PREFIX, (_request, reply) => {
    reply.redirect(`${PREFIX}/`, 301);
  });

  // /workspace/* -> strip the /workspace prefix, forward (path + query) to the Flask upstream.
  fastify.all(`${PREFIX}/*`, (request, reply) => {
    const subPath = request.url.slice(PREFIX.length) || "/"; // keeps the query string
    reply.from(`${upstream}${subPath}`, {
      rewriteRequestHeaders: (_req, headers) => {
        headers.host = upstreamHost;
        return headers;
      },
      rewriteHeaders: (headers) => {
        // Re-prefix any absolute Location the upstream emits (defensive; the app uses relative URLs).
        const location = headers.location;
        if (typeof location === "string" && location.startsWith("/") && !location.startsWith(PREFIX)) {
          headers.location = `${PREFIX}${location}`;
        }
        return headers;
      },
    });
  });
}
