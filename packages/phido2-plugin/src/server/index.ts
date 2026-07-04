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

export default async function registerPlugin(ctx: ServerPluginContext): Promise<void> {
  // List the allowed commands (drives the client dropdown; single source here).
  ctx.fastify.get("/api/phido2/commands", async () => ({
    commands: Object.keys(ALLOWED),
    cwd: phido2Dir(),
  }));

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

  ctx.logger.info("phido2 server entry ready (POST /api/phido2/run)");
}
