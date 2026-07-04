/**
 * phido2-plugin · SERVER entry.
 *
 * Registers `POST /api/phido2/run` on the dashboard's Fastify instance. The
 * handler *shells out* to the phido2 spec-driven photonic designer, which lives
 * in its OWN uv venv at `~/Projects/phido2-pic-designer`, and returns the REAL
 * stdout/stderr to the browser panel.
 *
 * ISOLATION (non-negotiable, per the task brief): phido2 is NEVER imported into
 * this Node process. It runs only as `uv run pic-designer <cmd>` with cwd set to
 * its repo, so it uses its own interpreter + venv. This process only spawns it
 * and relays output.
 *
 * SAFETY: the subcommand is chosen from a fail-closed allow-list (no free-form
 * command string from the client), and we spawn with an argv array (no shell),
 * so there is no command-injection surface.
 */
import type { ServerPluginContext } from "@blackbelt-technology/dashboard-plugin-runtime/server";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Allow-listed subcommands → the argv passed after `pic-designer`. These are the
 * cheap, read-only commands that need no ANTHROPIC_API_KEY and no paid LLM run,
 * so the first slice proves the dashboard invokes phido2 for real. Extend this
 * map (not the client) to expose more commands.
 */
const ALLOWED: Record<string, string[]> = {
  help: ["--help"],
  technologies: ["technologies"],
  status: ["status"],
  coverage: ["coverage"],
  tree: ["tree"],
};

/** phido2 repo dir (env override wins; else the conventional path). */
function phido2Dir(): string {
  return process.env.PHIDO2_DIR || path.join(os.homedir(), "Projects", "phido2-pic-designer");
}

/** Resolve the `uv` binary: conventional install dir first, then PATH. */
function uvBin(): string {
  const local = path.join(os.homedir(), ".local", "bin", "uv");
  return existsSync(local) ? local : "uv";
}

interface RunResult {
  ok: boolean;
  command: string;
  argv: string[];
  cwd: string;
  code: number | null;
  signal: string | null;
  durationMs: number;
  stdout: string;
  stderr: string;
  error?: string;
}

function runPhido2(command: string): Promise<RunResult> {
  const argv = ALLOWED[command];
  const cwd = phido2Dir();
  const fullArgv = ["run", "pic-designer", ...argv];
  const started = Date.now();

  return new Promise<RunResult>((resolve) => {
    const base: Omit<RunResult, "ok" | "code" | "signal" | "durationMs" | "stdout" | "stderr"> = {
      command,
      argv: fullArgv,
      cwd,
    };

    if (!existsSync(cwd)) {
      resolve({
        ...base,
        ok: false,
        code: null,
        signal: null,
        durationMs: 0,
        stdout: "",
        stderr: "",
        error: `phido2 repo not found at ${cwd} (set PHIDO2_DIR to override)`,
      });
      return;
    }

    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(uvBin(), fullArgv, {
        cwd,
        env: process.env,
        // No shell — argv is passed directly, so `command` cannot inject.
      });
    } catch (e) {
      resolve({
        ...base,
        ok: false,
        code: null,
        signal: null,
        durationMs: Date.now() - started,
        stdout: "",
        stderr: "",
        error: e instanceof Error ? e.message : String(e),
      });
      return;
    }

    let stdout = "";
    let stderr = "";
    const CAP = 512 * 1024; // cap captured output at 512 KB
    child.stdout?.on("data", (d) => {
      if (stdout.length < CAP) stdout += d.toString();
    });
    child.stderr?.on("data", (d) => {
      if (stderr.length < CAP) stderr += d.toString();
    });

    // Hard timeout so a hung solver can't wedge the route.
    const TIMEOUT_MS = 180_000;
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
    }, TIMEOUT_MS);

    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({
        ...base,
        ok: false,
        code: null,
        signal: null,
        durationMs: Date.now() - started,
        stdout,
        stderr,
        error: e instanceof Error ? e.message : String(e),
      });
    });

    child.on("close", (code, signal) => {
      clearTimeout(timer);
      resolve({
        ...base,
        ok: code === 0,
        code,
        signal: signal ?? null,
        durationMs: Date.now() - started,
        stdout,
        stderr,
      });
    });
  });
}

// ── Shared "Design Room" (multi-user + agent collaboration) ──────────────────
// In-memory, process-wide. The 4 designers + the phido2 agent all read/write the
// SAME transceiver spec + activity feed. Clients poll GET /api/phido2/room to
// sync; presence entries expire after PRESENCE_TTL_MS of silence.
//
// This is the authoring surface the usability test found missing: instead of a
// read-only CLI runner, the room lets several people co-edit one spec and pull
// the agent (the real pic-designer CLI) into the conversation.

interface DesignSpec {
  title: string;
  channels: number;
  modulation: string;
  lineRateGbps: number;
  grid: string;
  pdk: string;
  notes: string;
}
interface FeedItem {
  id: number;
  ts: number;
  role: "user" | "agent" | "system";
  author: string;
  color?: string;
  text: string;
}
interface Presence {
  id: string;
  name: string;
  color: string;
  ts: number;
}

const PRESENCE_TTL_MS = 12_000;

const room: { spec: DesignSpec; feed: FeedItem[]; presence: Map<string, Presence>; seq: number } = {
  spec: {
    // Seeded with the goal the usability test handed every designer.
    title: "4-channel PAM4 transceiver",
    channels: 4,
    modulation: "PAM4",
    lineRateGbps: 40,
    grid: "ITU-T G.694.1 DWDM (100 GHz)",
    pdk: "",
    notes: "",
  },
  feed: [],
  presence: new Map(),
  seq: 0,
};

function pushFeed(item: Omit<FeedItem, "id" | "ts">): FeedItem {
  const f: FeedItem = { ...item, id: ++room.seq, ts: Date.now() };
  room.feed.push(f);
  if (room.feed.length > 200) room.feed.splice(0, room.feed.length - 200);
  return f;
}

function livePresence(): Presence[] {
  const cutoff = Date.now() - PRESENCE_TTL_MS;
  const live: Presence[] = [];
  for (const [id, p] of room.presence) {
    if (p.ts >= cutoff) live.push(p);
    else room.presence.delete(id);
  }
  return live.sort((a, b) => a.name.localeCompare(b.name));
}

/** Condense phido2 CLI output into a short agent message for the shared feed. */
function summarizeForFeed(command: string, r: { ok: boolean; code: number | null; stdout: string; stderr: string; durationMs: number }): string {
  const head = `ran \`pic-designer ${command === "help" ? "--help" : command}\` → ${r.ok ? "OK" : `exit ${r.code}`} (${r.durationMs} ms)`;
  const body = (r.stdout || r.stderr || "").trim();
  const lines = body.split("\n").slice(0, 14).join("\n");
  return `${head}\n${lines}${body.split("\n").length > 14 ? "\n…" : ""}`;
}

export default async function registerPlugin(ctx: ServerPluginContext): Promise<void> {
  // List the allowed commands (drives the client dropdown; single source here).
  ctx.fastify.get("/api/phido2/commands", async () => ({
    commands: Object.keys(ALLOWED),
    cwd: phido2Dir(),
  }));

  // ── Design Room: shared read ──────────────────────────────────────────────
  ctx.fastify.get("/api/phido2/room", async () => ({
    spec: room.spec,
    feed: room.feed,
    presence: livePresence(),
    seq: room.seq,
    now: Date.now(),
  }));

  // Presence heartbeat — who is in the room right now.
  ctx.fastify.post("/api/phido2/room/presence", async (request) => {
    const b = (request.body ?? {}) as { id?: string; name?: string; color?: string };
    if (typeof b.id === "string" && b.id) {
      const existed = room.presence.has(b.id);
      room.presence.set(b.id, {
        id: b.id,
        name: typeof b.name === "string" ? b.name.slice(0, 40) : b.id.slice(0, 8),
        color: typeof b.color === "string" ? b.color : "#3bc9db",
        ts: Date.now(),
      });
      if (!existed) {
        pushFeed({ role: "system", author: "room", text: `${room.presence.get(b.id)!.name} joined` });
      }
    }
    return { presence: livePresence(), seq: room.seq };
  });

  // Co-edit the shared spec.
  ctx.fastify.post("/api/phido2/room/spec", async (request) => {
    const b = (request.body ?? {}) as { patch?: Partial<DesignSpec>; author?: string; color?: string };
    const patch = (b.patch ?? {}) as Partial<DesignSpec>;
    const allowed: (keyof DesignSpec)[] = ["title", "channels", "modulation", "lineRateGbps", "grid", "pdk", "notes"];
    const changed: string[] = [];
    for (const k of allowed) {
      if (patch[k] !== undefined && patch[k] !== (room.spec as Record<string, unknown>)[k]) {
        (room.spec as Record<string, unknown>)[k] = patch[k];
        changed.push(k);
      }
    }
    if (changed.length) {
      pushFeed({
        role: "user",
        author: (b.author || "someone").slice(0, 40),
        color: b.color,
        text: `edited ${changed.join(", ")}`,
      });
    }
    return { spec: room.spec, seq: room.seq };
  });

  // Post a chat message into the shared feed.
  ctx.fastify.post("/api/phido2/room/message", async (request) => {
    const b = (request.body ?? {}) as { author?: string; text?: string; color?: string; role?: string };
    const text = typeof b.text === "string" ? b.text.trim().slice(0, 2000) : "";
    if (!text) return { ok: false, seq: room.seq };
    pushFeed({
      role: b.role === "agent" ? "agent" : "user",
      author: (b.author || "someone").slice(0, 40),
      color: b.color,
      text,
    });
    return { ok: true, seq: room.seq };
  });

  // Invite the AGENT into the room: run a real pic-designer command and post its
  // (summarized) output into the shared feed for everyone. The agent = phido2.
  ctx.fastify.post("/api/phido2/room/agent", async (request, reply) => {
    const b = (request.body ?? {}) as { command?: unknown; author?: string };
    const command = typeof b.command === "string" ? b.command : "";
    if (!Object.prototype.hasOwnProperty.call(ALLOWED, command)) {
      reply.code(400);
      return { ok: false, error: `unknown command "${command}"; allowed: ${Object.keys(ALLOWED).join(", ")}` };
    }
    pushFeed({ role: "system", author: "room", text: `${(b.author || "someone").slice(0, 40)} asked the phido2 agent to run \`${command}\`` });
    const r = await runPhido2(command);
    const item = pushFeed({ role: "agent", author: "phido2 agent", color: "#9775fa", text: summarizeForFeed(command, r) });
    return { ok: r.ok, item, seq: room.seq };
  });

  ctx.fastify.post("/api/phido2/run", async (request, reply) => {
    const body = (request.body ?? {}) as { command?: unknown };
    const command = typeof body.command === "string" ? body.command : "";
    if (!Object.prototype.hasOwnProperty.call(ALLOWED, command)) {
      reply.code(400);
      return {
        ok: false,
        error: `unknown command "${command}"; allowed: ${Object.keys(ALLOWED).join(", ")}`,
      };
    }
    ctx.logger.info(`[phido2] running: uv run pic-designer ${ALLOWED[command].join(" ")}`);
    const result = await runPhido2(command);
    if (!result.ok) reply.code(result.error ? 500 : 200);
    return result;
  });

  ctx.logger.info("phido2 server entry ready (POST /api/phido2/run + Design Room /api/phido2/room/*)");
}
