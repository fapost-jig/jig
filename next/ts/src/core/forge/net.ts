// A call that reaches the network, bounded while a deadline stands (scripts/lib/common.sh: jig_net, _JIG_NET_DEADLINE,
// _JIG_NET_CALL). Unbounded while no deadline is set. With one, a call runs at most min(JIG_NET_CALL, what is left
// before the deadline) seconds and is cut off with what it started (SIGTERM, exit 124, one line on stderr naming the cut-off); past the
// deadline it is not started. What it printed comes back stderr first, stdout last: a caller that reads both takes its
// answer from the last line (the URL `gh pr create` prints).

import type { Env } from "../clock.ts";
import type { Ctx } from "../context.ts";
import type { ExecCmd, ExecOpts } from "../exec.ts";

/** The cap of one call, in seconds (_JIG_NET_CALL), which JIG_NET_CALL in the environment overrides. */
export function netCallSeconds(env: Env): number {
  const v = env["JIG_NET_CALL"] ?? "";
  return /^[0-9]+$/.test(v) ? Number(v) : 120;
}

/** The real clock, in seconds: the deadline is a wait, never a recorded time. */
export function realNow(): number {
  return Math.floor(Date.now() / 1000);
}

/** The deadline under which network calls run; undefined bounds nothing. Shared by every caller of one command. */
export interface NetDeadline {
  at: number | undefined;
}

export interface NetResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** `jig_net <program> <args>`: run it, bounded by `deadline` when one stands. */
export async function net(ctx: Pick<Ctx, "exec" | "env">, deadline: NetDeadline, cmd: ExecCmd, args: readonly string[], opts: ExecOpts = {}): Promise<NetResult> {
  if (deadline.at === undefined) {
    const r = await runOrMissing(ctx, cmd, args, opts);
    return r;
  }
  const call = netCallSeconds(ctx.env);
  let left = deadline.at - realNow();
  if (left > call) left = call;
  if (left <= 0) return { code: 124, stdout: "", stderr: `${cmd}: not started, no time left for the network under the lock\n` };
  const r = await runOrMissing(ctx, cmd, args, { ...opts, timeoutMs: left * 1000 }, true);
  if (r.timedOut === true) return { code: 124, stdout: "", stderr: `${cmd}: no answer within ${left}s; cut off\n` };
  return r;
}

/** Run a program; one that cannot be started reads as bash's `command not found` (127). */
async function runOrMissing(ctx: Pick<Ctx, "exec">, cmd: ExecCmd, args: readonly string[], opts: ExecOpts, stdinNull = false): Promise<NetResult & { timedOut?: boolean }> {
  try {
    const r = await ctx.exec(cmd, args, stdinNull ? { ...opts, input: opts.input ?? "" } : opts);
    return { code: r.code, stdout: r.stdout.toString("utf8"), stderr: r.stderr.toString("utf8"), ...(r.timedOut === true ? { timedOut: true } : {}) };
  } catch (e) {
    return { code: 127, stdout: "", stderr: `${cmd}: ${e instanceof Error ? e.message : String(e)}\n` };
  }
}

/** What a call printed as `2>&1` read it under jig_net: stderr first, stdout last. */
export function both(r: NetResult): string {
  return r.stderr + r.stdout;
}

/** `$(...)`: the text without its trailing newlines. */
export function chomp(s: string): string {
  return s.replace(/\n+$/, "");
}
