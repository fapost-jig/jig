// `jig task gate <id> approved|answered` (task_gate, _task_gate_body and _task_gate_check of scripts/lib/task.sh) in its
// text form: the human's decision at a T3/T4 task's gate, recorded as `gate`, `gate_design` (the design hash it was given
// on) and `gate_by`, and, for an answer, a line appended to the task's `gate-answers`
// (`<utc>\t<design-hash>\t<by>\t<text>`). The three keys and the answer's line land under one claim of the clone
// revision, checked against the caller's `--revision` or the one read before the task is.
//
// The decision reads the task's autopilot run: `--by agent` is an unattended run's self-approval and refused outside one;
// a person's decision inside an unattended run is refused with the run's own road (its repair limit when spent); and a
// person's decision on an attended run stopped at the gate (the last stage it marked is one before the gate) answers that
// stop, as `task autopilot answer` would, so the run resumes. Under `--json` it answers with the decision's
// record, which cli/task.ts prints beside the task as `task list --json` lists it (json.ts).

import { nowUtc, today } from "../clock.ts";
import type { JigCtx } from "../context.ts";
import { jsonQuote } from "../json.ts";
import { JigError, die } from "../errors.ts";
import { paths } from "../os/paths.ts";
import { appendTaskFile } from "../storage/tasks.ts";
import { readAutopilotJournal } from "../storage/taskfiles.ts";
import { revisionRead } from "../storage/revision.ts";
import { validTaskId } from "../storage/state-read.ts";
import { isFile, moveInto, readText, removeQuietly, writeWhole } from "../storage/taskwrite.ts";
import { atLimit, modeOf } from "./autopilot.ts";
import { stateGet, usageError, workspaceDir } from "./read.ts";
import { designHash, gateState } from "./show.ts";
import { taskUsage } from "./usage.ts";
import { claimOrRefuse, guard, recordChanged, rewriteState, stateOf, stateSet, stateText, validField, validRevision } from "./write.ts";
import type { Say } from "./write.ts";

/** A refusal of `task gate` by the task's state: the message and the code a program acts on, `failed` when none. */
export interface GateRefusal {
  message: string;
  code: "failed" | "autopilot-running" | "autopilot-stopped" | "no-gate";
}

/** `_task_run_unattended`: the task's own run started unattended and not ended (`on` or `stopped`). */
export function runUnattended(ctx: JigCtx, id: string): boolean {
  const run = stateGet(ctx, id, "autopilot");
  return (run === "on" || run === "stopped") && modeOf(ctx, id) === "unattended";
}

/**
 * `_task_gate_check <id> <by> [<decision>]`: why `jig task gate <id> <decision> --by <by>` refuses this task by its state,
 * or undefined when it would record the decision. What the actions table asks too (for `--by human`).
 */
export async function gateCheck(ctx: JigCtx, id: string, by: string, decision = "approved"): Promise<GateRefusal | undefined> {
  const verb = decision === "answered" ? "answer" : "approve";
  const run = stateGet(ctx, id, "autopilot");
  if (by === "agent") {
    if (run !== "on" || modeOf(ctx, id) !== "unattended") {
      return {
        code: "failed",
        message: `task gate: --by agent is an unattended run's self-approval; ${id} has no unattended autopilot run on, so the gate is the human's`,
      };
    }
  } else if (runUnattended(ctx, id)) {
    if (run === "on") {
      return {
        code: "autopilot-running",
        message:
          decision === "answered"
            ? `task gate: ${id}'s run is unattended, so nobody answers at its gate: the agent approves its own design with the recommendations: jig task gate ${id} approved --by agent`
            : `task gate: ${id}'s run is unattended, so this approval is the agent's: jig task gate ${id} approved --by agent`,
      };
    }
    if (atLimit(ctx, id)) {
      return {
        code: "autopilot-stopped",
        message: `task gate: ${id} exhausted its unattended repair limit; ship a draft, or, if a person takes the task on: jig task autopilot ${id} handover --by human --answer <text>`,
      };
    }
    return {
      code: "autopilot-stopped",
      message: `task gate: ${id} is stopped; if a human answered, run: jig task autopilot ${id} resume --answer <text> --by human; then approve with --by agent; or, if a person takes the task on: jig task autopilot ${id} handover --by human --answer <text>`,
    };
  }
  const cls = stateGet(ctx, id, "class");
  if (cls !== "T3" && cls !== "T4") {
    return { code: "no-gate", message: `task gate: ${id} is ${cls === "" ? "unclassified" : cls}; only T3 and T4 tasks have a human gate` };
  }
  if ((await designHash(ctx, id)) === "-") return { code: "no-gate", message: `task gate: ${id} has no design.md to ${verb}` };
  return undefined;
}

/**
 * `_task_autopilot_stop_stage_v`: the last stage the task's current run marked, "" when it marked none since `start`
 * (a resume does not reset it). The journal's lines are `<time>\t<event>\t<text>`, read as bash's loop reads them.
 */
export function stopStage(ctx: JigCtx, id: string): string {
  const journal = readAutopilotJournal(ctx, id);
  let stage = "";
  if (journal === undefined) return stage;
  const rows = journal.split("\n");
  if (rows[rows.length - 1] === "") rows.pop();
  for (const row of rows) {
    const f = row.split("\t");
    if (f.length < 2) continue;
    if (f[1] === "start") stage = "";
    else if (f[1] === "stage") stage = f[2] ?? "";
  }
  return stage;
}

/** `_task_autopilot_stage_before_gate`: the stage is one before a T3/T4 route's human gate, or the gate itself. */
export function stageBeforeGate(stage: string): boolean {
  return ["", "-", "discover", "specify", "alternatives", "design", "human-gate", "gate"].includes(stage);
}

/** The parsed words of `task gate <id> <decision> ...`. */
interface GateArgs {
  id: string;
  decision: string;
  by: string;
  answer: string;
  rev: string | undefined;
}

function parse(args: readonly string[]): GateArgs {
  const usage = (): JigError => new JigError("usage", usageError(taskUsage("gate") as string).message);
  if (args.length < 2) throw usage();
  const id = args[0] as string;
  const decision = args[1] as string;
  let by = "human";
  let byGiven = false;
  let answer: string | undefined;
  let rev: string | undefined;
  for (let i = 2; i < args.length; ) {
    const a = args[i] as string;
    if (a === "--by") {
      if (i + 1 >= args.length) throw usage();
      const v = args[i + 1] as string;
      if (v !== "human" && v !== "agent") throw new JigError("usage", `task gate: invalid --by: ${v} (expected human|agent)`);
      by = v;
      byGiven = true;
      i += 2;
    } else if (a === "--answer") {
      if (i + 1 >= args.length) throw new JigError("usage", "task gate: --answer requires a value");
      answer = args[i + 1] as string;
      i += 2;
    } else if (a === "--revision") {
      if (i + 1 >= args.length) throw new JigError("usage", "task gate: --revision requires a value");
      rev = args[i + 1] as string;
      i += 2;
    } else if (a.startsWith("--")) {
      throw new JigError("usage", `task gate: unknown argument: ${a}`);
    } else {
      throw usage();
    }
  }
  if (rev === "") throw new JigError("usage", "task gate: --revision is empty");
  if (rev !== undefined && !validRevision(rev)) throw new JigError("usage", `task gate: --revision is not a revision: ${rev}`);
  if (decision === "approved") {
    if (answer !== undefined) {
      throw new JigError("usage", `task gate: --answer is for the answered decision: jig task gate ${id} answered --answer <text>`);
    }
  } else if (decision === "answered") {
    // The agent has no answer to its own questions: an unattended run's recommendation is its approval (--by agent).
    if (byGiven && by !== "human") throw new JigError("usage", "task gate: an answer is a human's: --by agent is refused for answered");
    if (answer === undefined) {
      throw new JigError(
        "usage",
        `task gate: --answer is required: the human's answer to the design's questions, in their words: jig task gate ${id} answered --answer <text>`,
      );
    }
    if (answer === "") throw new JigError("usage", "task gate: --answer must not be empty");
    if (!validField(answer)) throw new JigError("usage", "task gate: --answer must be a single line with no tab");
  } else {
    throw new JigError("usage", `task gate: unknown decision: ${decision} (expected approved|answered)`);
  }
  if (!validTaskId(id)) throw new JigError("usage", `invalid task id: ${id}`);
  return { id, decision, by, answer: answer ?? "", rev };
}

/** `jig task gate <id> approved|answered [--by human|agent] [--answer <text>] [--revision <n>]`: the line it prints. */
export async function taskGate(ctx: JigCtx, args: readonly string[], err: Say, asJson = false): Promise<string> {
  const { id, decision, by, answer, rev } = parse(args);
  // The revision this write is checked against: the caller's, or the one read here before the task is.
  const expected = rev !== undefined ? Number(rev) : revisionRead(ctx.root);
  const dir = workspaceDir(ctx, id);
  if (!isFile(paths.join(dir, "state"))) throw new JigError("not-found", `task gate: unknown task: ${id}`);
  await guard(ctx, id, "task gate");
  const refusal = await gateCheck(ctx, id, by, decision);
  if (refusal !== undefined) throw new JigError(refusal.code, refusal.message);
  const before = await gateState(ctx, id);
  // An approved design is in work: an answer to it is said in the session, and the agent changes the design.
  if (decision === "answered" && before === "approved") throw die(`task gate: ${id}'s design is approved; nothing waits at its gate`);
  const design = await designHash(ctx, id);

  // The new state and the answer's line, whole, before the claim: a refused claim leaves nothing.
  const day = today(ctx.clock);
  const state = stateSet(stateSet(stateSet(stateText(ctx, id), "gate", decision, day), "gate_design", design, day), "gate_by", by, day);
  const file = stateOf(ctx, id);
  const tmp = `${file}.tmp.${process.pid}`;
  const answers = paths.join(dir, "gate-answers");
  const jtmp = `${answers}.tmp.${process.pid}`;
  writeWhole(tmp, state);
  if (decision === "answered") {
    try {
      writeWhole(jtmp, `${readText(answers) ?? ""}${nowUtc(ctx.clock)}\t${design}\t${by}\t${answer}\n`);
    } catch (e) {
      removeQuietly(tmp);
      throw e;
    }
  }
  try {
    claimOrRefuse(ctx, "task gate", expected);
  } catch (e) {
    removeQuietly(tmp);
    removeQuietly(jtmp);
    throw e;
  }
  if (decision === "answered") moveInto(jtmp, answers);
  moveInto(tmp, file);
  recordChanged(ctx, err);

  // The stop of an attended run at this gate is answered by the decision.
  if (stateGet(ctx, id, "autopilot") === "stopped" && by === "human" && stageBeforeGate(stopStage(ctx, id))) {
    if (modeOf(ctx, id) === "attended" && ["waiting", "changed", "answered"].includes(before)) {
      appendTaskFile(ctx, id, "autopilot", `${nowUtc(ctx.clock)}\tanswer\t${decision === "answered" ? `gate answered: ${answer}` : "gate approved"}\n`);
      await rewriteState(ctx, id, "task gate", "autopilot_answered", nowUtc(ctx.clock), err);
    }
  }

  // Under `--json` the answer is the decision's record, for the caller to print beside the task.
  if (asJson) return `{"state":"${decision}","by":${jsonQuote(by)},"design":${jsonQuote(design)}${decision === "answered" ? `,"answer":${jsonQuote(answer)}` : ""}}`;
  if (decision === "answered") return "gate: answered\n";
  return by === "agent" ? "gate: approved by the agent\n" : "gate: approved\n";
}
