// `jig task set <id> <key> <value>` (task_set, _task_set_body, _task_set_class and _task_abandon_keys_clear of
// scripts/lib/task.sh) in its text form: every key a person may write, the three a stage signs off with — `status ready`
// (verify), `knowledge_consolidated true` (consolidation), each through its gates (signoff.ts), and `status consolidated`
// (the close, which asks the forge: close.ts) — and the close checked against a revision (`--revision`). `--json` closes
// the same way, and cli/task.ts prints the closed task as `task list --json` lists it (json.ts).

import { nowUtc, today } from "../clock.ts";
import type { JigCtx } from "../context.ts";
import { revisionRead } from "../storage/revision.ts";
import { JigError, die } from "../errors.ts";
import { trimStart } from "../storage/flat.ts";
import { git, text } from "../exec.ts";
import { configValueProblem } from "../config/validate.ts";
import { paths } from "../os/paths.ts";
import { cfg } from "../storage/config.ts";
import { readText } from "../storage/taskwrite.ts";
import { appendJournal } from "../storage/tasks.ts";
import { readByteString } from "../storage/spec.ts";
import { validTaskId } from "../storage/state-read.ts";
import { taskLink } from "../spec/task.ts";
import { stateGet, validClass, validStatus, workspaceDir } from "./read.ts";
import { taskUsage } from "./usage.ts";
import { adoptSay, closeAdopt, closeBuild, closeDone, closeRefusal } from "./close.ts";
import type { Adoption } from "./close.ts";
import { bareTriage, isBareTriage, signoffGates } from "./signoff.ts";
import { Forge } from "../forge/forge.ts";
import { isFile } from "../storage/taskwrite.ts";
import { validDomains } from "./new.ts";
import { guard, info, landClaimed, landState, notQueuedHint, queuePruneAfter, recordChanged, stateSet, stateText, stateWithout, validField, validRevision, valueIn } from "./write.ts";
import type { Say } from "./write.ts";

const VERB = "task set";

/** The keys only Jig's own commands write. */
const NOT_WRITABLE = new Set(
  (
    "task_id issue branch base_commit base_branch branch_adopted created_at updated_at paused paused_at paused_reason paused_stash paused_stash_applied " +
    "autopilot autopilot_repairs autopilot_mode autopilot_phase autopilot_handover autopilot_answered gate gate_design gate_by pr_url pr_into shipped_head finishes_epic promote_url park_resumed_at " +
    "archived_at archived_reason archived_from abandoned_at abandoned_reason moved_to triage_task triage_of absorbed_into absorbs partly_in absorbs_partly " +
    "route_evidence red_first context_guard class_lowered_from class_lowered_reason out_of_order_over out_of_order_reason share setup " +
    "executor_implement_runtime_source executor_review_runtime_source executor_implement_model_source executor_review_model_source"
  ).split(" "),
);

const EXECUTOR = new Set(["executor_implement_runtime", "executor_review_runtime", "executor_implement_model", "executor_review_model"]);

/** `_task_spec_id`: the spec a task's task.md links to, `(more than one)` for two, or "". */
export function specIdOf(ctx: Pick<JigCtx, "root">, id: string): string {
  const md = paths.join(workspaceDir(ctx, id), "task.md");
  if (readText(md) === undefined) return "";
  const link = taskLink(readByteString(md));
  return link.kind === "conflict" ? "(more than one)" : link.id;
}

/** `_task_archived_refusal`: why an archived task's status cannot be written, or "". */
export function archivedRefusal(ctx: Pick<JigCtx, "root">, id: string): string {
  return archivedWords(id, stateGet(ctx, id, "status"));
}

function archivedWords(id: string, status: string): string {
  return status === "archived" ? `task ${id} is archived; run jig task unarchive ${id} first` : "";
}

/** `_task_nobody_answers`: this clone sets `autopilot.unattended`, or the task's own run is unattended. */
export function nobodyAnswers(ctx: JigCtx, id: string, state: string = stateText(ctx, id)): boolean {
  if (cfg(ctx, ctx.keys, "autopilot.unattended", "false") === "true") return true;
  const run = valueIn(state, "autopilot");
  return (run === "on" || run === "stopped") && valueIn(state, "autopilot_mode") === "unattended";
}

/**
 * What the state forbids `task set <id> <key> <value>` to write. Asked of the state the command looks at first, and again of
 * the one it writes over, so two writes cannot leave what one is refused. The class's own rules for a lowering are `setClass`'s.
 */
function stateRefusal(ctx: JigCtx, id: string, key: string, value: string, state: string): void {
  const has = (k: string): string => valueIn(state, k);
  if (key === "class" && (value === "T3" || value === "T4") && has("route_depth") === "hotfix") {
    throw die(`task set: ${id} runs the hotfix route, which stops at T2: end it first (jig task set ${id} route_depth full), then raise the class`);
  }
  if (key === "status") {
    const refusal = archivedWords(id, has("status"));
    if (refusal !== "") throw die(`task set: ${refusal}`);
    if (value === "abandoned" && has("status") !== "abandoned" && specIdOf(ctx, id) !== "") {
      throw die(`task set: ${id} is linked to a spec; abandon it with jig task abandon ${id} --reason <text>`);
    }
  }
  if (key === "route_depth") {
    if (value === "hotfix" && ["T3", "T4"].includes(has("class"))) {
      throw die(`task set: ${id} is ${has("class")}: the hotfix route stops at T2; a T3 or T4 fix runs its full route`);
    }
    // Turning a started task into a hotfix would shed its review and red-first proof with nobody deciding it at filing.
    if (value === "hotfix" && has("route_depth") !== "hotfix" && has("branch") !== "") {
      throw die(`task set: ${id} has started: a hotfix is filed as one (jig task new <id> --hotfix), never switched to midway`);
    }
  }
  if (EXECUTOR.has(key) && has("branch") !== "") {
    throw die(`task set: executor choice is fixed when ${id} starts; stop this task and file a new one to change the stage executor`);
  }
}

/** ADR-0030's order, the other way: a closed task keeps its knowledge decision. */
function knowledgeRefusal(id: string, key: string, value: string, state: string): void {
  if (key === "knowledge_consolidated" && value === "false" && valueIn(state, "status") === "consolidated") {
    throw die(`task set: knowledge_consolidated cannot be false on a consolidated task: ${id}`);
  }
}

/** A close is written over a state that still holds the knowledge decision, or is a bare triage task's (ADR-0030). */
function closeKnowledge(id: string, state: string): void {
  if (valueIn(state, "knowledge_consolidated") !== "true" && !bareTriage(state)) {
    throw die(`task set: status consolidated requires knowledge_consolidated true; record the knowledge decision first: jig task set ${id} knowledge_consolidated true`);
  }
}

/** `_task_autopilot_log <id> <event> <text>`: one line appended to the run journal. */
async function journal(ctx: JigCtx, id: string, event: string, line: string, err: Say): Promise<void> {
  await guard(ctx, id, VERB);
  appendJournal(paths.join(workspaceDir(ctx, id), "autopilot"), `${nowUtc(ctx.clock)}\t${event}\t${line}\n`);
  recordChanged(ctx, err);
}

/** `_task_set_class`: the class, a lowering recorded with its reason, a raise back clearing that record, as one write. */
async function setClass(ctx: JigCtx, id: string, value: string, hasReason: boolean, reason: string, err: Say): Promise<void> {
  await guard(ctx, id, VERB);
  const n = (c: string): number => Number(c.slice(1));
  const day = today(ctx.clock);
  let lowered = "";
  landState(
    ctx,
    id,
    (state) => {
      stateRefusal(ctx, id, "class", value, state);
      const old = valueIn(state, "class");
      const classed = stateSet(state, "class", value, day);
      if (validClass(old) && n(value) < n(old)) {
        if (!hasReason) throw die(`task set: lowering ${id} from ${old} to ${value} sheds stages of its route; say why: jig task set ${id} class ${value} --reason <text>`);
        if ((old === "T3" || old === "T4") && n(value) < 3 && nobodyAnswers(ctx, id, state)) {
          throw die(`task set: an unattended run does not lower ${id} from ${old} below T3: nobody can read the reason before the gate is gone; stay in ${old}`);
        }
        let from = valueIn(state, "class_lowered_from");
        if (!validClass(from) || n(old) > n(from)) from = old;
        lowered = old;
        return stateSet(stateSet(classed, "class_lowered_from", from, day), "class_lowered_reason", reason, day);
      }
      if (hasReason) throw die(`task set: --reason is only for lowering a class; ${value} is not lower than ${old === "" ? "unclassified" : old}`);
      const from = valueIn(state, "class_lowered_from");
      return validClass(from) && n(value) >= n(from) ? stateWithout(classed, ["class_lowered_from", "class_lowered_reason"], day) : classed;
    },
    err,
    VERB,
  );
  if (lowered !== "" && stateGet(ctx, id, "autopilot") === "on") await journal(ctx, id, "lower", `${lowered} to ${value}: ${reason}`, err);
}

/**
 * `jig task set <id> <key> <value> [--reason <text>] [--revision <n>]`: the text form. What it prints goes to stdout
 * (the line of a close that adopted a pull request); messages to `err`.
 */
export async function taskSet(ctx: JigCtx, args: readonly string[], err: Say, out: Say = () => undefined, asJson = false): Promise<void> {
  if (args.length < 3) throw new JigError("usage", (taskUsage("set") as string).replace(/\n+$/, ""));
  const id = args[0] as string;
  const key = args[1] as string;
  let value = args[2] as string;
  let reason = "";
  let hasReason = false;
  let rev: string | undefined;
  for (let i = 3; i < args.length; ) {
    const a = args[i] as string;
    if (a === "--reason") {
      if (i + 1 >= args.length) throw new JigError("usage", (taskUsage("set") as string).replace(/\n+$/, ""));
      reason = trimStart(args[i + 1] as string);
      hasReason = true;
      i += 2;
    } else if (a === "--revision") {
      if (i + 1 >= args.length) throw new JigError("usage", "task set: --revision requires a value");
      rev = args[i + 1] as string;
      i += 2;
    } else throw new JigError("usage", `task set: unknown argument: ${a}`);
  }
  if (hasReason) {
    if (key !== "class") throw new JigError("usage", "task set: --reason is only for lowering a class");
    if (reason === "") throw new JigError("usage", "task set: --reason must not be empty");
    if (!validField(reason)) throw new JigError("usage", "task set: --reason must be a single line with no tab");
  }
  if (rev !== undefined || asJson) {
    if (`${key}:${value}` !== "status:consolidated") {
      throw new JigError("usage", `task set: --revision and --json are only for closing a task: jig task set ${id} status consolidated`);
    }
    if (rev === "") throw new JigError("usage", "task set: --revision is empty");
    if (rev !== undefined && !validRevision(rev)) throw new JigError("usage", `task set: --revision is not a revision: ${rev}`);
  }
  const claim = rev !== undefined || asJson;
  if (!validTaskId(id)) throw new JigError("usage", `invalid task id: ${id}`);
  // The revision this write is checked against: the caller's, or the one read here before the task is, so the state read
  // below is never newer than it.
  const expected = !claim ? 0 : rev !== undefined ? Number(rev) : revisionRead(ctx.root);
  if (claim && !isFile(paths.join(workspaceDir(ctx, id), "state"))) throw new JigError("not-found", `task set: unknown task: ${id}`);
  await guard(ctx, id, VERB);

  switch (key) {
    case "class":
      if (!validClass(value)) throw die(`task set: invalid class: ${value}`);
      break;
    case "status": {
      if (!validStatus(value)) throw die(`task set: invalid status: ${value}`);
      if (value === "archived") throw die(`task set: a task is archived by jig task archive ${id}`);
      break;
    }
    case "knowledge_consolidated":
      if (value !== "true" && value !== "false") throw die(`task set: invalid knowledge_consolidated: ${value}`);
      break;
    case "domains":
      if (!validDomains(value)) throw die(`task set: invalid domains: ${value}`);
      break;
    case "route_depth":
      if (value !== "full" && value !== "lean" && value !== "hotfix") throw die(`task set: invalid route_depth: ${value} (full, lean or hotfix)`);
      break;
    case "notes_through": {
      const r = await git(ctx, ctx.root, ["rev-parse", "--verify", "--quiet", `${value}^{commit}`]);
      const sha = text(r.stdout).replace(/\n+$/, "");
      if (r.code !== 0) throw die(`task set: notes_through is not a commit here: ${value}; fetch the base and name its commit`);
      value = sha;
      break;
    }
    default:
      if (EXECUTOR.has(key)) {
        if (value !== "inherit") {
          const problem = configValueProblem(`executor.${key.slice("executor_".length)}`, value);
          if (problem !== undefined) throw die(`task set: invalid ${key}: ${problem}`);
        }
        break;
      }
      if (NOT_WRITABLE.has(key)) throw die(`task set: key is not writable: ${key}`);
      throw die(`task set: unknown key: ${key}`);
  }

  // The state this command looks at: a write checked against a revision lands only over this one.
  const checked = stateText(ctx, id);
  stateRefusal(ctx, id, key, value, checked);

  // ADR-0030: a task closes only after the knowledge decision is recorded, and a merge alone never closes a task, nor does
  // closing stand in for one: the refusal asks the forge about the pull request now. What the close would adopt in place
  // of a closed `pr_url` is decided first, and written only with the close.
  let adopt: Adoption | undefined;
  if (key === "status" && value === "consolidated") {
    const forge = new Forge(ctx, { at: undefined }, err);
    adopt = await closeAdopt(ctx, forge, id);
    const refusal = await closeRefusal(ctx, forge, id, adopt);
    if (refusal !== "") throw new JigError("not-closable", refusal);
  }
  knowledgeRefusal(id, key, value, checked);

  // Completion stops here: `status ready` is verify's own sign-off and `knowledge_consolidated true` consolidation's; a
  // bare triage task's close records its knowledge decision, so it passes the same gates as recording it would.
  const triageClose = `${key}:${value}` === "status:consolidated" && isBareTriage(ctx, id) && stateGet(ctx, id, "knowledge_consolidated") !== "true";
  if (`${key}:${value}` === "status:ready") await signoffGates(ctx, id, "ready", err);
  else if (`${key}:${value}` === "knowledge_consolidated:true" || triageClose) await signoffGates(ctx, id, "consolidate", err);

  if (key === "class") {
    await setClass(ctx, id, value, hasReason, reason, err);
    return;
  }

  const day = today(ctx.clock);
  if (claim) {
    // One write under one claim: the new state built whole, the revision claimed, and only then moved into place.
    await guard(ctx, id, VERB);
    landClaimed(ctx, id, checked, closeBuild(adopt, checked, day), VERB, expected, err);
    // Under `--json` stdout is the envelope: the adoption is said on stderr.
    if (adopt !== undefined) (asJson ? err : out)(adoptSay(id, adopt));
    await closeDone(ctx, id, VERB, err);
    return;
  }

  // A close that adopts a merged replacement of the recorded pull request is one file, built whole.
  if (adopt !== undefined) {
    await guard(ctx, id, VERB);
    landState(
      ctx,
      id,
      (state) => {
        stateRefusal(ctx, id, key, value, state);
        closeKnowledge(id, state);
        return closeBuild(adopt, state, day);
      },
      err,
      VERB,
    );
    out(adoptSay(id, adopt));
    await closeDone(ctx, id, VERB, err);
    return;
  }
  await guard(ctx, id, VERB);
  let was = "";
  let abandoned = "";
  landState(
    ctx,
    id,
    (state) => {
      stateRefusal(ctx, id, key, value, state);
      knowledgeRefusal(id, key, value, state);
      let next = state;
      if (key === "status") {
        was = valueIn(state, "status");
        // The close's own condition, over what is written: the knowledge decision is recorded, or recorded with it.
        if (value === "consolidated" && valueIn(state, "knowledge_consolidated") !== "true") {
          closeKnowledge(id, state);
          // A bare triage task closes in one command, its knowledge decision recorded with the close (ADR-0030).
          next = stateSet(next, "knowledge_consolidated", "true", day);
        }
      }
      next = value === "inherit" ? stateWithout(next, [key], day) : stateSet(next, key, value, day);
      if (was === "abandoned" && value !== "abandoned") {
        // A task taken back from `abandoned` loses the record of why it was abandoned.
        abandoned = valueIn(next, "abandoned_at");
        next = stateWithout(next, ["abandoned_at", "abandoned_reason", "moved_to"], day);
      }
      return next;
    },
    err,
    VERB,
  );
  const sid = abandoned === "" ? "" : specIdOf(ctx, id);
  if (sid !== "") info(ctx, err, `task set: ${id} is live again; if .ai/specs/${sid}/roadmap.md closed its item as dropped or moved, reopen that item by hand`);
  if (key === "status") {
    if (value === "consolidated") await closeDone(ctx, id, VERB, err);
    else if (value === "abandoned") await queuePruneAfter(ctx, id, VERB, err);
    else if (was === "abandoned") notQueuedHint(ctx, id, err);
  }
}
