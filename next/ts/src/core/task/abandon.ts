// `jig task abandon <id>` (task_abandon and _task_abandon_body of scripts/lib/task.sh), its text form: give a task up
// and say why where the next agent reads it (adr-20261029-an-abandoned-task-says-why-and-its-roadmap-item-follows). The
// new state is built whole and lands under one revision claim; a task linked to a spec must give a reason, and its
// roadmap item is closed by `jig spec drop`, which bash runs as a nested jig and the port runs in this process.
// Under `--json` it answers with the abandon's record, and cli/task.ts prints it beside the task as `task list --json`
// lists it (json.ts); no `spec drop` runs then.

import { today } from "../clock.ts";
import type { JigCtx } from "../context.ts";
import { jsonStrOrNull } from "../json.ts";
import { JigError } from "../errors.ts";
import { trimStart } from "../storage/flat.ts";
import { parseTaskRef, taskRefDir } from "../context/linked.ts";
import { specDrop } from "../spec/drop.ts";
import { SpecExit } from "../spec/out.ts";
import { revisionRead } from "../storage/revision.ts";
import { pageTouchLater } from "../status/dirty.ts";

import { validTaskId } from "../storage/state-read.ts";
import { isFile } from "../storage/taskwrite.ts";
import { archivedRefusal, specIdOf } from "./set.ts";
import { taskUsage } from "./usage.ts";
import { guard, landClaimed, queuePruneAfter, stateOf, stateSet, stateText, stateWithout, validField, validRevision, valueIn } from "./write.ts";
import type { Say } from "./write.ts";

/**
 * `jig task abandon <id> [--reason <text>] [--moved-to <ref>] [--revision <n>]`: the text it prints, or with <asJson> the
 * abandon's record (`{"reason","moved_to","note","spec"}`).
 */
export async function taskAbandon(ctx: JigCtx, args: readonly string[], err: Say, asJson = false): Promise<string> {
  if (args.length < 1) throw new JigError("usage", (taskUsage("abandon") as string).replace(/\n+$/, ""));
  const id = args[0] as string;
  let reason = "";
  let hasReason = false;
  let moved = "";
  let rev: string | undefined;
  for (let i = 1; i < args.length; ) {
    const a = args[i] as string;
    const value = (): string => {
      if (i + 1 >= args.length) throw new JigError("usage", `task abandon: ${a} requires a value`);
      const v = args[i + 1] as string;
      i += 2;
      return v;
    };
    if (a === "--reason") {
      reason = trimStart(value());
      hasReason = true;
    } else if (a === "--moved-to") moved = value();
    else if (a === "--revision") rev = value();
    else throw new JigError("usage", `task abandon: unknown argument: ${a} (${(taskUsage("abandon") as string).replace(/\n+$/, "")})`);
  }
  if (rev === "") throw new JigError("usage", "task abandon: --revision is empty");
  if (rev !== undefined && !validRevision(rev)) throw new JigError("usage", `task abandon: --revision is not a revision: ${rev}`);
  if (!validTaskId(id)) throw new JigError("usage", `invalid task id: ${id}`);
  const expected = rev !== undefined ? Number(rev) : revisionRead(ctx.root);
  if (!isFile(stateOf(ctx, id))) throw new JigError("not-found", `task abandon: unknown task: ${id}`);
  if (hasReason) {
    if (reason === "") throw new JigError("usage", "task abandon: --reason must not be empty");
    if (!validField(reason)) throw new JigError("usage", "task abandon: --reason must be a single line with no tab");
  }
  let ref: ReturnType<typeof parseTaskRef> | undefined;
  if (moved !== "") {
    ref = parseTaskRef(moved);
    if (typeof ref === "string") throw new JigError("usage", `task abandon: --moved-to ${moved}: ${ref}`);
  }
  const sid = specIdOf(ctx, id);
  if (sid !== "" && !hasReason) {
    throw new JigError("usage", `task abandon: ${id} is linked to spec ${sid}; say why: jig task abandon ${id} --reason <text> [--moved-to <repo>#<task-id>]`);
  }
  await guard(ctx, id, "task abandon");
  // The state this write is made from: it must still be the one when it lands.
  const checked = stateText(ctx, id);
  const refusal = archivedRefusal(ctx, id);
  if (refusal !== "") throw new JigError("wrong-status", `task abandon: ${refusal}`);
  const was = valueIn(checked, "status");

  const day = today(ctx.clock);
  let state = stateSet(checked, "status", "abandoned", day);
  state = stateSet(state, "abandoned_at", day, day);
  state = hasReason ? stateSet(state, "abandoned_reason", reason, day) : stateWithout(state, ["abandoned_reason"], day);
  state = moved !== "" ? stateSet(state, "moved_to", moved, day) : stateWithout(state, ["moved_to"], day);
  landClaimed(ctx, id, checked, state, "task abandon", expected, err);
  if (was !== "abandoned") await queuePruneAfter(ctx, id, "task abandon", err);

  let note = "";
  if (ref !== undefined && typeof ref !== "string") {
    const there = taskRefDir(ctx, ref);
    if ("error" in there) {
      note =
        ref.kind === "spec"
          ? `moved: ${moved} is not there (${there.error}); nothing is written there, so add it to that spec yourself`
          : `moved: ${moved} is not there (${there.error}); file it there yourself: (cd ${ref.repo} && jig task new ${ref.id})`;
    }
  }
  // Under `--json` the answer is the abandon's record, for the caller to print beside the task; no `spec drop` runs.
  if (asJson) {
    const spec = sid === "(more than one)" ? "" : sid;
    return `{"reason":${jsonStrOrNull(reason)},"moved_to":${jsonStrOrNull(moved)},"note":${jsonStrOrNull(note)},"spec":${jsonStrOrNull(spec)}}`;
  }
  let out = `task abandon: ${id} abandoned${moved !== "" ? `, moved to ${moved}` : ""}\n`;
  if (note !== "") out += `${note}\n`;
  out = Buffer.from(out, "utf8").toString("latin1");
  if (sid === "") return out;

  // `jig spec drop <id>`, its stdout and stderr together, printed after the command's own lines.
  let said = "";
  let rc = 0;
  try {
    await specDrop(() => Promise.resolve(ctx), [id], false, {
      out: (b) => {
        said += b;
      },
      err: (t) => {
        said += Buffer.from(t, "utf8").toString("latin1");
      },
    });
    pageTouchLater();
  } catch (e) {
    if (e instanceof SpecExit) rc = e.status;
    else {
      rc = 1;
      const message = e instanceof Error ? e.message : String(e);
      said += Buffer.from(`jig: error: ${message}\n`, "utf8").toString("latin1");
    }
  }
  said = said.replace(/\n+$/, "");
  if (said !== "") out += `${said}\n`;
  if (rc === 0 || rc === 3) return out;
  throw new AbandonDropFailed(out, `task abandon: ${id} is abandoned, but its roadmap item was not rewritten (above); fix that and run jig spec drop ${id}`);
}

/** The roadmap item was not rewritten: what was printed so far goes out before the refusal. */
export class AbandonDropFailed extends JigError {
  readonly printed: string;

  constructor(printed: string, message: string) {
    super("failed", message);
    this.printed = printed;
  }
}
