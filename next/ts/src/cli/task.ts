// `jig task` (cmd_task in scripts/lib/task.sh), as far as it is ported: `pr-status`, a person's read of where a task's
// pull request stands (scripts/lib/prdo.sh). Every other subcommand is bash's until `jig task` is ported (Phase 5).

import { nowUtc, systemClock } from "../core/clock.ts";
import type { Env } from "../core/clock.ts";
import type { JigCtx } from "../core/context.ts";
import { JigError } from "../core/errors.ts";
import { jsonQuote } from "../core/json.ts";
import { PR_STATUS_USAGE, prStatus } from "../core/prdo/status.ts";
import type { Io } from "./run.ts";

/** The subcommands of `jig task` this program runs; the others are not ported. */
export const TASK_PORTED = ["pr-status"] as const;

/**
 * `json_run <producer>`: one envelope on stdout, the producer's stderr passed through, a refusal printed as a person reads
 * it besides the envelope's error. `revision` was read before the producer ran.
 */
async function jsonRun(env: Env, revision: number, io: Io, produce: (warn: (t: string) => void) => Promise<string>): Promise<number> {
  const at = nowUtc(systemClock(env));
  const head = `{"schema":1,"revision":${revision},"generated_at":"${at}",`;
  let failure: { code: string; message: string } | undefined;
  let data = "";
  try {
    data = (await produce((t) => io.err(t))).replace(/\n+$/, "");
  } catch (e) {
    const err = e instanceof JigError ? e : new JigError("failed", e instanceof Error ? e.message : String(e));
    io.err(`jig: error: ${err.message}\n`);
    const message = err.message.replace(/\n+$/, "");
    failure = message === "" ? { code: "failed", message: "exited with status 1" } : { code: err.code, message };
  }
  if (failure === undefined) {
    if (data !== "") {
      io.out(`${head}"data":${data}}\n`);
      return 0;
    }
    failure = { code: "failed", message: "printed no data" };
  }
  io.out(`${head}"error":{"code":"${failure.code}","message":${jsonQuote(failure.message)}}}\n`);
  return 1;
}

/** `jig task <sub> <args>`: the ported subcommands; `revision` is the clone's, read before anything ran. */
export async function runTask(args: readonly string[], env: Env, revision: number, project: () => Promise<JigCtx>, io: Io): Promise<number> {
  const sub = args[0] ?? "";
  const rest = args.slice(1);
  if (sub === "pr-status") {
    // `jig task pr-status <id> -h` prints its usage and does nothing else: only the first argument counts.
    if (rest[0] === "-h" || rest[0] === "--help") {
      io.out(`${PR_STATUS_USAGE}\n`);
      return 0;
    }
    if (!rest.includes("--json")) throw new JigError("usage", `task pr-status: it answers as data only: ${PR_STATUS_USAGE}`);
    return jsonRun(env, revision, io, async (warn) => prStatus(await project(), rest.filter((a) => a !== "--json"), warn));
  }
  throw new JigError("failed", `task ${sub}: not ported to the TypeScript skeleton; only ${TASK_PORTED.join(", ")} is`);
}
