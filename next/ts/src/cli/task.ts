// `jig task` (cmd_task in scripts/lib/task.sh), as far as it is ported: the reads (`list` as text, `show`, `current`,
// `route`, `changes`, `artifacts`, `findings`), `pr-status`, a person's read of where a task's pull request stands
// (scripts/lib/prdo.sh), the records a person or a reviewer writes into a task's workspace (`artifact`, `finding`,
// `waive`), the review receipt (`receipt`), the text form of the lifecycle writes `new`, `set` (the sign-offs with their
// gates and the close too), `abandon`, `archive`, `unarchive`, `pause` and `resume`, `autopilot`, a run's state and journal, and `gate`,
// the human's decision at a T3/T4 task's gate, `start` (in this checkout, in a worktree of its own with the carry of the
// state git does not track, and a started task moved into one), `bootstrap`, that carry run again, and `merge`, a task
// absorbed into another, `ship` (core/task/ship.ts) and `land`, a task's pull request landed on the staging branch (core/task/land.ts),
// `promote`, "prepare for prod" (core/task/promote.ts), and `request-review` and `merge-pr`, a person's actions on a task's pull request (core/task/prdo.ts); `list --json` and the `--json` of those lifecycle writes, each task as data with the table of
// what a person may do next (core/task/json.ts, actions.ts). Every other subcommand is bash's until the rest of
// `jig task` is ported.

import { nowUtc, systemClock } from "../core/clock.ts";
import type { Env } from "../core/clock.ts";
import type { JigCtx } from "../core/context.ts";
import { JigError } from "../core/errors.ts";
import { jsonQuote } from "../core/json.ts";
import { PR_STATUS_USAGE, prStatus } from "../core/prdo/status.ts";
import { currentBranch } from "../core/git/read.ts";
import { pageFlushLater } from "../core/status/dirty.ts";
import { AbandonDropFailed, taskAbandon } from "../core/task/abandon.ts";
import { taskArchiveMove } from "../core/task/archive.ts";
import { taskArtifact, taskArtifactJson } from "../core/task/artifact.ts";
import { taskArtifacts, taskArtifactsJson } from "../core/task/artifacts.ts";
import { taskAutopilot } from "../core/task/autopilot.ts";
import { taskChanges } from "../core/task/changes.ts";
import { currentTask } from "../core/task/current.ts";
import { taskFindings } from "../core/task/findings.ts";
import { taskGate } from "../core/task/gate.ts";
import { taskFinding, taskWaive } from "../core/task/ledger.ts";
import { taskJsonFiled, taskJsonOne, taskListJson } from "../core/task/json.ts";
import { taskList } from "../core/task/list.ts";
import { taskNew } from "../core/task/new.ts";
import { taskPause, taskResume } from "../core/task/pause.ts";
import { usageError } from "../core/task/read.ts";
import { taskReceipt } from "../core/task/receipt.ts";
import { taskRoute } from "../core/task/route.ts";
import { taskSet } from "../core/task/set.ts";
import { taskLand } from "../core/task/land.ts";
import { taskMergePr, taskRequestReview } from "../core/task/prdo.ts";
import { taskPromote } from "../core/task/promote.ts";
import { taskShip } from "../core/task/ship.ts";
import { taskShow } from "../core/task/show.ts";
import { ShareRefused, taskStart } from "../core/task/start.ts";
import { taskBootstrap } from "../core/task/bootstrap.ts";
import { taskMerge } from "../core/task/merge.ts";
import { taskUsage } from "../core/task/usage.ts";
import type { Io } from "./run.ts";

/** The subcommands of `jig task` this program runs; the others are not ported. */
export const TASK_PORTED = ["list", "show", "current", "route", "changes", "artifacts", "findings", "pr-status", "artifact", "finding", "waive", "new", "set", "abandon", "archive", "unarchive", "pause", "resume", "autopilot", "receipt", "gate", "start", "bootstrap", "merge", "ship", "land", "promote", "request-review", "merge-pr"] as const;

/** The lifecycle writes whose `--json` answers with the task they wrote, as `task list --json` lists it. */
const WRITES = ["new", "set", "abandon", "archive", "unarchive", "pause", "resume", "gate"];

/**
 * A lifecycle write under `--json` (`json_run _task_<sub>_body 1`): the whole command is the producer, its refusals the
 * envelope's error, and its answer the task it wrote with what the write found beside it. The status page is redrawn after.
 */
async function writeJson(sub: string, args: readonly string[], project: () => Promise<JigCtx>, stdin: () => Promise<string>, warn: (t: string) => void): Promise<string> {
  const rest = args.filter((a) => a !== "--json");
  // `set` counts its words before it asks for the project: bash's order.
  if (sub === "set" && rest.length < 3) throw new JigError("usage", (taskUsage("set") as string).replace(/\n+$/, ""));
  const ctx = await project();
  const id = rest[0] ?? "";
  const quiet = (): void => undefined;
  switch (sub) {
    case "new":
      return `{"task":${await taskJsonFiled(ctx, await taskNew(ctx, rest, stdin, warn, quiet, true))}}\n`;
    case "set":
      await taskSet(ctx, rest, warn, quiet, true);
      return `{"task":${await taskJsonOne(ctx, id)}}\n`;
    case "abandon": {
      const rec = await taskAbandon(ctx, rest, warn, true);
      return `{"task":${await taskJsonOne(ctx, id)},"abandon":${rec}}\n`;
    }
    case "archive":
    case "unarchive":
      await taskArchiveMove(ctx, sub, rest, warn);
      return `{"task":${await taskJsonOne(ctx, id)}}\n`;
    case "pause": {
      const r = await taskPause(ctx, rest, warn, true);
      return `{"task":${await taskJsonOne(ctx, id)},"pause":${r.record ?? "null"}}\n`;
    }
    case "resume": {
      const r = await taskResume(ctx, rest, warn);
      return `{"task":${await taskJsonOne(ctx, id)},"resume":${r.record ?? "null"}}\n`;
    }
    default: {
      const rec = await taskGate(ctx, rest, warn, true);
      return `{"task":${await taskJsonOne(ctx, id)},"gate":${rec}}\n`;
    }
  }
}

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

/** `task_current`: the one task of the branch checked out here (exit 0), none (exit 1, a warning) or several (exit 2). */
async function current(ctx: JigCtx, io: Io): Promise<number> {
  const c = await currentTask(ctx);
  if (c.kind === "one") {
    io.out(`${c.id}\n`);
    return 0;
  }
  if (c.kind === "none") {
    io.err(`jig: warning: no current task for branch: ${(await currentBranch(ctx)) ?? "detached"}\n`);
    return 1;
  }
  io.err(c.listing);
  return 2;
}

/**
 * `jig task <sub> <args>`: the ported subcommands; `revision` is the clone's, read before anything ran. As bash's
 * `cmd_task` does, one redraw of the status page follows whatever the subcommand wrote (`jig_status_page_flush`); a
 * subcommand that failed is redrawn for by the run's own end (core/status/status.ts, `pageEnd`).
 */
export async function runTask(...a: Parameters<typeof runTaskSub>): Promise<number> {
  const rc = await runTaskSub(...a);
  pageFlushLater();
  return rc;
}

async function runTaskSub(
  args: readonly string[],
  env: Env,
  revision: number,
  project: () => Promise<JigCtx>,
  io: Io,
  stdin: () => Promise<string> = () => Promise.resolve(""),
  cwd = ".",
  stdinBytes: () => Promise<Uint8Array> = async () => Buffer.from(await stdin(), "utf8"),
): Promise<number> {
  const sub = args[0] ?? "";
  const rest = args.slice(1);
  if (sub === "help" || sub === "-h" || sub === "--help") {
    io.out(taskUsage() as string);
    return 0;
  }
  // `jig task <sub> -h|--help` prints that subcommand's usage and does nothing else: only the first argument counts.
  if ((rest[0] === "-h" || rest[0] === "--help") && taskUsage(sub) !== undefined) {
    io.out(taskUsage(sub) as string);
    return 0;
  }
  const err = (t: string): void => io.err(t);
  if (WRITES.includes(sub) && rest.includes("--json")) {
    const rc = await jsonRun(env, revision, io, (warn) => writeJson(sub, rest, project, stdin, warn));
    pageFlushLater();
    return rc;
  }
  const outBytes = (b: string): void => (io.outBytes !== undefined ? io.outBytes(Buffer.from(b, "latin1")) : io.out(Buffer.from(b, "latin1").toString("utf8")));
  switch (sub) {
    case "new":
      await taskNew(await project(), rest, stdin, err, (t) => io.out(t));
      pageFlushLater();
      return 0;
    case "set":
      // The count of the words is checked before the project is: bash's order.
      if (rest.length < 3) throw new JigError("usage", (taskUsage("set") as string).replace(/\n+$/, ""));
      await taskSet(await project(), rest, err, (t) => io.out(t));
      pageFlushLater();
      return 0;
    case "start":
      try {
        io.out(await taskStart(await project(), rest, err));
      } catch (e) {
        if (!(e instanceof ShareRefused)) throw e;
        io.err(e.printed);
        return 1;
      }
      pageFlushLater();
      return 0;
    case "bootstrap":
      try {
        await taskBootstrap(await project(), rest, err);
      } catch (e) {
        if (!(e instanceof ShareRefused)) throw e;
        io.err(e.printed);
        return 1;
      }
      pageFlushLater();
      return 0;
    case "merge":
      io.out(await taskMerge(await project(), rest, err));
      pageFlushLater();
      return 0;
    case "ship": {
      const rc = await taskShip(await project(), rest, cwd, (t) => io.out(t), err);
      pageFlushLater();
      return rc;
    }
    case "land": {
      if (rest.includes("--json")) {
        const rc = await jsonRun(env, revision, io, async (warn) => (await taskLand(await project(), rest, true, warn, warn)).data);
        pageFlushLater();
        return rc;
      }
      const r = await taskLand(await project(), rest, false, (t) => io.out(t), err);
      pageFlushLater();
      return r.rc;
    }
    case "request-review":
    case "merge-pr": {
      const act = sub === "request-review" ? taskRequestReview : taskMergePr;
      if (rest.includes("--json")) {
        const rc = await jsonRun(env, revision, io, async (warn) => act(await project(), rest, true, warn, warn));
        pageFlushLater();
        return rc;
      }
      await act(await project(), rest, false, (t) => io.out(t), err);
      pageFlushLater();
      return 0;
    }
    case "promote": {
      if (rest.includes("--json")) {
        const rc = await jsonRun(env, revision, io, async (warn) => (await taskPromote(await project(), rest, true, cwd, warn, warn)).data);
        pageFlushLater();
        return rc;
      }
      const r = await taskPromote(await project(), rest, false, cwd, (t) => io.out(t), err);
      pageFlushLater();
      return r.rc;
    }
    case "abandon":
      try {
        outBytes(await taskAbandon(await project(), rest, err));
      } catch (e) {
        if (e instanceof AbandonDropFailed) outBytes(e.printed);
        throw e;
      }
      pageFlushLater();
      return 0;
    case "archive":
    case "unarchive":
      await taskArchiveMove(await project(), sub, rest, err);
      pageFlushLater();
      return 0;
    case "pause":
    case "resume": {
      const r = await (sub === "pause" ? taskPause : taskResume)(await project(), rest, err);
      io.out(r.out);
      pageFlushLater();
      return r.rc;
    }
    case "pr-status":
      if (!rest.includes("--json")) throw new JigError("usage", `task pr-status: it answers as data only: ${PR_STATUS_USAGE}`);
      return jsonRun(env, revision, io, async (warn) => prStatus(await project(), rest.filter((a) => a !== "--json"), warn));
    case "list":
      if (rest.includes("--json")) return jsonRun(env, revision, io, async () => taskListJson(await project(), rest));
      io.out(await taskList(await project(), rest));
      return 0;
    case "show": {
      const ctx = await project();
      const out = io.outBytes?.bind(io) ?? ((b: Uint8Array) => io.out(Buffer.from(b).toString("utf8")));
      await taskShow(ctx, rest, out, err);
      return 0;
    }
    case "current":
      return current(await project(), io);
    case "route":
      io.out(await taskRoute(await project(), rest, err));
      return 0;
    case "changes":
      io.out(await taskChanges(await project(), rest, stdin, err));
      return 0;
    case "artifacts":
      if (rest.includes("--json")) return jsonRun(env, revision, io, async (warn) => taskArtifactsJson(await project(), rest, warn));
      io.out(await taskArtifacts(await project(), rest, err));
      return 0;
    case "artifact": {
      if (rest.includes("--json")) return jsonRun(env, revision, io, async (warn) => taskArtifactJson(project, rest, warn));
      const outBytes = io.outBytes?.bind(io) ?? ((b: Uint8Array) => io.out(Buffer.from(b).toString("utf8")));
      await taskArtifact({ project, cwd, stdin: stdinBytes, out: outBytes, err }, rest);
      return 0;
    }
    case "finding":
      await taskFinding(await project(), rest, (t) => io.out(t), err);
      return 0;
    case "waive":
      await taskWaive(await project(), rest, (t) => io.out(t), err);
      return 0;
    case "receipt": {
      const outBytes = io.outBytes?.bind(io) ?? ((b: Uint8Array) => io.out(Buffer.from(b).toString("utf8")));
      const emit = (b: string | Buffer): void => outBytes(typeof b === "string" ? Buffer.from(b, "utf8") : b);
      return taskReceipt(await project(), rest, emit, err);
    }
    case "findings": {
      const r = taskFindings(await project(), rest, err);
      io.out(r.out);
      return r.rc;
    }
    case "autopilot":
      return taskAutopilot(project, rest, io);
    case "gate":
      io.out(await taskGate(await project(), rest, err));
      pageFlushLater();
      return 0;
    default:
      if (taskUsage(sub) === undefined || sub === "") throw usageError(taskUsage() as string);
      throw new JigError("failed", `task ${sub}: not ported to the TypeScript skeleton; only ${TASK_PORTED.join(", ")} are`);
  }
}
