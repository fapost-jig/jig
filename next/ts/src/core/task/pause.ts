// `jig task pause` and `jig task resume` (task_pause, _task_pause_body, task_resume, _task_resume_body,
// _task_resume_from_park and _task_resume_overlap of scripts/lib/task.sh). Under `--json` each answers with what the write
// found (`record`), which cli/task.ts prints beside the task as `task list --json` lists it (json.ts).
//
// Pause is a field, not a status (ADR-0012): `paused`, `paused_at`, `paused_reason` and, with `--stash`, `paused_stash`
// — the SHA of the stash this checkout's changes went into. Both writes are checked against a revision, the caller's
// (`--revision`) or the one read before the task is: the revision is claimed, and only then are the pause request taken
// out of the queue, the stash made or applied and the state written, over the state as it is by then (a pause or a resume
// made meanwhile stays).

import { placeLine, placeOf, returnHint } from "../checkout/task.ts";
import type { Place } from "../checkout/task.ts";
import { today, nowUtc } from "../clock.ts";
import type { JigCtx } from "../context.ts";
import { jsonIntOrNull, jsonQuote, jsonStrOrNull } from "../json.ts";
import { JigError, die } from "../errors.ts";
import { trimStart } from "../storage/flat.ts";
import { git, text } from "../exec.ts";
import { baseRef, currentBranch, touchedFiles } from "../git/read.ts";
import { daysSince } from "../housekeeping/housekeeping.ts";
import { parkedRead } from "../staging/parked.ts";
import type { Parked } from "../staging/parked.ts";
import { sortBytes } from "../storage/bytes.ts";
import { revisionRead } from "../storage/revision.ts";
import { validTaskId } from "../storage/state-read.ts";
import { appendTaskFile } from "../storage/tasks.ts";
import { isFile, removeQuietly, writeWhole } from "../storage/taskwrite.ts";
import { pageFlushLater } from "../status/dirty.ts";
import { taskBase } from "./current.ts";
import { pausedCheckout } from "./pause-checkout.ts";
import { honourPauseRequest, takePauseRequest, putRequestBack } from "./pause-request.ts";
import { stateGet, usageError } from "./read.ts";
import { taskUsage } from "./usage.ts";
import { claimOrRefuse, guard, rewriteState, stateOf, stateSet, stateText, stateWithout, validRevision, landState, valueIn } from "./write.ts";
import type { Say } from "./write.ts";

/** What a pause or a resume prints on stdout, and its exit status. */
/** `_task_pause_refusal <id>`: why `jig task pause` refuses this task by its state, or "". Shared with the actions table. */
export function pauseRefusal(ctx: JigCtx, id: string): string {
  return stateGet(ctx, id, "paused") === "true" ? `task pause: already paused: ${id}` : "";
}

/**
 * `_task_resume_refusal <id> <parked>`: why `jig task resume` refuses this task by its state, or "": a task parked at the
 * staging branch is resumed too, for a fix. Shared with the actions table.
 */
export function taskResumeRefusal(ctx: JigCtx, id: string, parked: boolean): string {
  return stateGet(ctx, id, "paused") !== "true" && !parked ? `task resume: not paused or parked: ${id}` : "";
}

export interface PauseOut {
  readonly out: string;
  readonly rc: number;
  /** Under `--json`, what the write found (`_task_pause_json`'s `pause`, `_task_resume_json`'s `resume`), for the caller to print beside the task. */
  readonly record?: string;
}

/** `_task_current_branch`: the branch checked out here, or `detached`. */
async function hereBranch(ctx: JigCtx): Promise<string> {
  return (await currentBranch(ctx)) ?? "detached";
}

/** `_task_count_lines` of a command's output: its non-empty lines. */
function countLines(s: string): number {
  return s.split("\n").filter((l) => l !== "").length;
}

/** The output of a git command in `dir`, or "" when it failed (`2>/dev/null || true`). */
async function gitOut(ctx: JigCtx, dir: string, args: readonly string[]): Promise<string> {
  const r = await git(ctx, dir, args);
  return r.code === 0 ? text(r.stdout) : "";
}

/** `--revision <n>` checked as both commands check it. */
function revisionArg(verb: string, rev: string | undefined): void {
  if (rev === undefined) return;
  if (rev === "") throw new JigError("usage", `${verb}: --revision is empty`);
  if (!validRevision(rev)) throw new JigError("usage", `${verb}: --revision is not a revision: ${rev}`);
}

/**
 * The revision claimed for a pause or a resume, once the state's new text is known to be writable: a refused claim, or a
 * file that cannot be written, takes no request out of the queue and touches no stash.
 */
function claimWritable(ctx: JigCtx, id: string, state: string, who: string, expected: number): void {
  const tmp = `${stateOf(ctx, id)}.tmp.${process.pid}`;
  writeWhole(tmp, state);
  try {
    claimOrRefuse(ctx, who, expected);
  } finally {
    removeQuietly(tmp);
  }
}

/** `jig task pause <id> --if-requested --stage <name>`: a stage is about to begin; only a pending request pauses there (exit 4). */
async function pauseIfRequested(ctx: JigCtx, id: string, stage: string, err: Say): Promise<PauseOut> {
  if (!/^[a-z0-9-]+$/.test(stage)) throw new JigError("usage", `task pause: invalid stage: ${stage} (expected [a-z0-9-]+)`);
  await guard(ctx, id, "task pause");
  if (stateGet(ctx, id, "paused") === "true") return { out: "", rc: 0 };
  const taken = takePauseRequest(ctx, id, "task pause");
  if (taken.kind === "refused") throw die(taken.message);
  if (taken.kind === "none") return { out: "", rc: 0 };
  for (const line of taken.said) err(`${line}\n`);
  const journal = (line: string): void => appendTaskFile(ctx, id, "autopilot", `${nowUtc(ctx.clock)}\tpause\t${line}\n`);
  const out = await honourPauseRequest(ctx, id, stage, taken, journal, err);
  pageFlushLater();
  return { out, rc: 4 };
}

/** `jig task pause <id> [--reason <text>] [--stash] [--revision <n>]`, and `--if-requested --stage <name>`. */
export async function taskPause(ctx: JigCtx, args: readonly string[], err: Say, asJson = false): Promise<PauseOut> {
  const usage = (): JigError => new JigError("usage", (taskUsage("pause") as string).replace(/\n+$/, ""));
  if (args.length < 1 || (args[0] as string).startsWith("-")) throw usage();
  const id = args[0] as string;
  let reason = "";
  let hasReason = false;
  let stash = false;
  let ifRequested = false;
  let stage = "";
  let rev: string | undefined;
  for (let i = 1; i < args.length; ) {
    const a = args[i] as string;
    const value = (what: string): string => {
      if (i + 1 >= args.length) throw new JigError("usage", `task pause: ${what} requires a value`);
      return args[i + 1] as string;
    };
    if (a === "--reason") {
      reason = trimStart(value("--reason"));
      hasReason = true;
      i += 2;
    } else if (a === "--stash") {
      stash = true;
      i++;
    } else if (a === "--if-requested") {
      ifRequested = true;
      i++;
    } else if (a === "--stage") {
      stage = value("--stage");
      i += 2;
    } else if (a === "--revision") {
      rev = value("--revision");
      i += 2;
    } else throw new JigError("usage", `task pause: unknown argument: ${a}`);
  }
  revisionArg("task pause", rev);
  if (!validTaskId(id)) throw new JigError("usage", `invalid task id: ${id}`);

  if (ifRequested) {
    if (hasReason) throw new JigError("usage", "task pause: --if-requested takes the reason from the request; drop --reason");
    if (stash) throw new JigError("usage", "task pause: --if-requested does not stash; drop --stash");
    if (rev !== undefined) throw new JigError("usage", "task pause: --if-requested takes no --revision");
    if (asJson) throw new JigError("usage", "task pause: --if-requested takes no --json");
    if (stage === "") throw new JigError("usage", "task pause: --if-requested requires --stage <name>");
    return pauseIfRequested(ctx, id, stage, err);
  }
  if (stage !== "") throw new JigError("usage", "task pause: --stage needs --if-requested");
  if (reason.includes("\n")) throw new JigError("usage", "task pause: --reason must be a single line");

  // The revision this write is checked against: the caller's, or the one read here before the task is.
  const expected = rev !== undefined ? Number(rev) : revisionRead(ctx.root);
  if (!isFile(stateOf(ctx, id))) throw new JigError("not-found", `task pause: unknown task: ${id}`);
  await guard(ctx, id, "task pause");
  const refused = pauseRefusal(ctx, id);
  if (refused !== "") throw new JigError("already-paused", refused);

  // --stash sets aside this checkout's changes: they are the task's only where its branch is checked out.
  if (stash) {
    const branch = stateGet(ctx, id, "branch");
    if (branch !== "" && branch !== (await hereBranch(ctx))) {
      throw new JigError("wrong-checkout", `task pause: --stash stashes this checkout, but ${id} is on ${branch}; run it where ${branch} is checked out`);
    }
  }

  const day = today(ctx.clock);
  // A stash recorded by an earlier pause is not this one's (a Jig up to 1.6.0 left it after the resume that applied it).
  const paused = (state: string, sha: string): string => {
    let next = stateSet(stateSet(stateWithout(state, ["paused_stash"], day), "paused", "true", day), "paused_at", day, day);
    if (reason !== "") next = stateSet(next, "paused_reason", reason, day);
    return sha === "" ? next : stateSet(next, "paused_stash", sha, day);
  };
  claimWritable(ctx, id, paused(stateText(ctx, id), ""), "task pause", expected);

  // A pause made by hand honours a pending request too: it goes with it, before the stash.
  let took: { at: string; reason: string } | undefined;
  const taken = takePauseRequest(ctx, id, "task pause");
  if (taken.kind === "refused") throw die(taken.message);
  if (taken.kind === "taken") {
    for (const line of taken.said) err(`${line}\n`);
    took = { at: taken.at, reason: taken.reason };
  }

  let out = "";
  let stashSha = "";
  if (stash) {
    const changed = await gitOut(ctx, ctx.root, ["status", "--porcelain"]);
    const count = countLines(changed);
    if (count > 0) {
      const r = await git(ctx, ctx.root, ["stash", "push", "-u", "-m", `jig: ${id}`]);
      err(text(r.stderr));
      if (r.code !== 0) {
        if (took !== undefined) putRequestBack(ctx, id, took.reason, err);
        throw die("task pause: git stash push failed");
      }
      const sha = (await gitOut(ctx, ctx.root, ["rev-parse", "stash@{0}"])).replace(/\n+$/, "");
      stashSha = sha;
      out += `stashed ${count} file(s): ${sha}\n`;
    } else {
      out += "working tree is clean; nothing to stash\n";
    }
  }
  try {
    landState(
      ctx,
      id,
      (state) => {
        if (valueIn(state, "paused") !== "true") return paused(state, stashSha);
        // Paused meanwhile, and that pause stays; only a stash made here would be lost track of.
        if (stashSha === "") return undefined;
        throw new JigError("already-paused", `task pause: already paused: ${id}; your changes are in the stash ${stashSha}, take them back with: git stash apply ${stashSha}`);
      },
      err,
    );
  } catch (e) {
    if (took !== undefined && !(e instanceof JigError && e.code === "already-paused")) putRequestBack(ctx, id, took.reason, err);
    throw e;
  }
  out += `paused ${id}\n${await pausedCheckout(ctx, id, err)}`;
  const request = took === undefined ? "null" : `{"requested_at":${jsonQuote(took.at)},"reason":${jsonStrOrNull(took.reason)}}`;
  return { out, rc: 0, record: `{"stash":${jsonStrOrNull(stashSha)},"request":${request}}` };
}

/**
 * `_task_resume_overlap <id> <tree> <branch>`: the files this task changed that were also changed on its base since the
 * merge base, sorted; undefined when the base or the merge base is missing. `tree` is where the branch is checked out,
 * "" when nowhere: then the task's files are read from the branch's commits.
 */
async function resumeOverlap(ctx: JigCtx, id: string, tree: string, branch: string): Promise<string[] | undefined> {
  const base = taskBase(ctx, id);
  const ref = await baseRef(ctx, base);
  if (ref === "") return undefined;
  const head = tree === "" ? branch : "HEAD";
  if (head === "") return undefined;
  const mbr = await git(ctx, tree === "" ? ctx.root : tree, ["merge-base", ref, head]);
  if (mbr.code !== 0) return undefined;
  const mb = text(mbr.stdout).replace(/\n+$/, "");
  const mine =
    tree !== ""
      ? await touchedFiles({ ...ctx, root: tree }, base)
      : (await gitOut(ctx, ctx.root, ["diff", "--name-only", mb, branch])).split("\n");
  const theirs = new Set((await gitOut(ctx, ctx.root, ["diff", "--name-only", mb, ref])).split("\n").filter((l) => l !== ""));
  return sortBytes([...new Set(mine.filter((l) => l !== "" && theirs.has(l)))]);
}

/** `_task_parked_words`: the reason a task waits at the staging branch, `, landing` when the person may land it now. */
function parkedWords(p: Parked): string {
  return p.hint === "landing" ? `${p.reason}, landing` : p.reason;
}

/** `_task_resume_from_park`: a parked task, not paused, goes back to work for a fix, in one write under the claim. */
async function resumeFromPark(ctx: JigCtx, id: string, expected: number, parked: Parked, err: Say): Promise<PauseOut> {
  const day = today(ctx.clock);
  const at = nowUtc(ctx.clock);
  const resumed = (state: string): string => stateSet(stateSet(state, "status", "active", day), "park_resumed_at", at, day);
  claimWritable(ctx, id, resumed(stateText(ctx, id)), "task resume", expected);
  landState(ctx, id, resumed, err);
  const place = await placeOf(ctx, id, stateGet(ctx, id, "branch"));
  return {
    out: `resumed ${id} from parked (${parkedWords(parked)}): fix it, jig verify, then jig task ship ${id}\n${placeLine(id, place)}`,
    rc: 0,
    record: `{"paused_days":0,"stash":null,"uncommitted":null,"overlap":null,"parked":${jsonQuote(parked.reason)},"checkout":${placeJson(place)}}`,
  };
}

/** `resume.checkout`: where the task's branch is, seen from this checkout. */
function placeJson(p: Place): string {
  return `{"branch":${jsonStrOrNull(p.here)},"task_branch":${jsonQuote(p.branch)},"path":${jsonStrOrNull(p.path)},"ready":${p.ready}}`;
}

/** `_task_unmerged_paths`: the paths this checkout's index holds unmerged. */
async function unmergedPaths(ctx: JigCtx): Promise<string> {
  return gitOut(ctx, ctx.root, ["diff", "--name-only", "--diff-filter=U"]);
}

/** `jig task resume <id> [--revision <n>]`. */
export async function taskResume(ctx: JigCtx, args: readonly string[], err: Say): Promise<PauseOut> {
  if (args.length < 1 || (args[0] as string).startsWith("-")) {
    throw new JigError("usage", (taskUsage("resume") as string).replace(/\n+$/, ""));
  }
  const id = args[0] as string;
  let rev: string | undefined;
  for (let i = 1; i < args.length; ) {
    const a = args[i] as string;
    if (a === "--revision") {
      if (i + 1 >= args.length) throw new JigError("usage", "task resume: --revision requires a value");
      rev = args[i + 1] as string;
      i += 2;
    } else throw new JigError("usage", `task resume: unknown argument: ${a}`);
  }
  revisionArg("task resume", rev);
  if (!validTaskId(id)) throw new JigError("usage", `invalid task id: ${id}`);

  const expected = rev !== undefined ? Number(rev) : revisionRead(ctx.root);
  if (!isFile(stateOf(ctx, id))) throw new JigError("not-found", `task resume: unknown task: ${id}`);
  await guard(ctx, id, "task resume");
  // Parked at the staging branch, as this checkout reads it now: no fetch and no forge.
  const parked = (await parkedRead(ctx, [id])).get(id);
  const paused = stateGet(ctx, id, "paused") === "true";
  const refused = taskResumeRefusal(ctx, id, parked !== undefined);
  if (refused !== "") throw new JigError("not-paused", refused);
  if (!paused) return resumeFromPark(ctx, id, expected, parked as Parked, err);

  // Where the task's branch is checked out: this checkout, a worktree, or nowhere (""). A task never started has none.
  const branch = stateGet(ctx, id, "branch");
  const place = branch === "" ? undefined : await placeOf(ctx, id, branch);
  const tree = place === undefined || place.ready ? ctx.root : place.path;

  const sha = stateGet(ctx, id, "paused_stash");
  if (sha !== "" && place !== undefined && !place.ready) {
    if (place.path !== "") throw new JigError("wrong-checkout", `task resume: ${id} has a stash to apply, and ${branch} is checked out in ${place.path}; run it there`);
    throw new JigError("wrong-checkout", `task resume: ${id} has a stash to apply; switch to ${branch} first${returnHint(id, place)}`);
  }

  // A stash a resume already merged with conflicts is not applied again: the retry only waits for the conflicts to go.
  const applied = sha !== "" && stateGet(ctx, id, "paused_stash_applied") === sha;
  if (sha !== "") {
    const unmerged = await unmergedPaths(ctx);
    if (countLines(unmerged) > 0) {
      if (applied) {
        throw new JigError(
          "stash-conflict",
          `task resume: the stash ${sha} is applied, and ${countLines(unmerged)} file(s) still have conflicts; resolve them and \`git add\` them, then run \`jig task resume ${id}\` again`,
        );
      }
      throw new JigError("stash-conflict", `task resume: this checkout has unresolved conflicts; resolve them before \`jig task resume ${id}\` applies its stash`);
    }
  }

  const days = daysSince(stateGet(ctx, id, "paused_at"), ctx.clock.epoch());
  // The stash goes with the pause that made it: git keeps the entry, and no later resume applies it again.
  const day = today(ctx.clock);
  const resumed = (state: string): string => stateWithout(state, ["paused", "paused_at", "paused_reason", "paused_stash", "paused_stash_applied"], day);
  claimWritable(ctx, id, resumed(stateText(ctx, id)), "task resume", expected);

  let stashLine = "";
  if (applied) {
    stashLine = `stash: applied ${sha}, conflicts resolved (kept; drop with git stash drop ${sha})`;
  } else if (sha !== "") {
    const before = await gitOut(ctx, ctx.root, ["status", "--porcelain"]);
    const r = await git(ctx, ctx.root, ["stash", "apply", sha]);
    if (r.code === 0) {
      stashLine = `stash: applied ${sha} (kept; drop with git stash drop ${sha})`;
    } else {
      if ((await unmergedPaths(ctx)) !== "") {
        await rewriteState(ctx, id, "task resume", "paused_stash_applied", sha, err);
        throw new JigError(
          "stash-conflict",
          `task resume: git stash apply of ${sha} left conflicts; resolve them and \`git add\` them (or commit), then run \`jig task resume ${id}\` again; it will not apply the stash twice`,
        );
      }
      if ((await gitOut(ctx, ctx.root, ["status", "--porcelain"])) !== before) {
        await rewriteState(ctx, id, "task resume", "paused_stash_applied", sha, err);
        throw new JigError(
          "stash-conflict",
          `task resume: git stash apply of ${sha} stopped part way and applied only some of it; restore what is missing (its untracked files are in ${sha}^3), then run \`jig task resume ${id}\` again; it will not apply the stash twice`,
        );
      }
      throw new JigError(
        "stash-conflict",
        `task resume: git stash apply failed for ${sha} and applied nothing; commit or move aside the changes in its way, then run \`jig task resume ${id}\` again`,
      );
    }
  }
  landState(
    ctx,
    id,
    (state) => {
      const here = sha === "" ? "" : `; the stash ${sha} is applied here`;
      if (valueIn(state, "paused") !== "true") throw new JigError("stale-revision", `task resume: ${id} is not paused any more: another command ended its pause meanwhile${here}`);
      if (valueIn(state, "paused_stash") === sha) return resumed(state);
      throw new JigError("stale-revision", `task resume: ${id} was paused again meanwhile, and that pause stays${here}`);
    },
    err,
  );

  // What the resume found, read in the task's checkout.
  const n = tree === "" ? undefined : countLines(await gitOut(ctx, tree, ["status", "--porcelain"]));
  const known = await resumeOverlap(ctx, id, tree, branch);
  const overlap = known ?? [];

  let out = `resumed ${id} (paused ${days} days)\n`;
  if (n !== undefined && n !== 0) out += `uncommitted: ${n} files\n`;
  if (stashLine !== "") out += `${stashLine}\n`;
  if (overlap.length > 0) {
    out += `overlap: ${overlap.length} files you changed also changed on ${taskBase(ctx, id)}\n`;
    for (const f of overlap) out += `  ${f}\n`;
  }
  if (place !== undefined) out += placeLine(id, place);
  // A pause ends where it began: a task paused while parked is parked again.
  if (parked !== undefined) out += `still parked (${parkedWords(parked)}): jig task resume ${id} again to fix it\n`;
  // A resume that ends a pause takes no task back from parking.
  const record =
    `{"paused_days":${jsonIntOrNull(String(days))},"stash":${sha === "" ? "null" : `{"sha":${jsonQuote(sha)},"applied":true}`},` +
    `"uncommitted":${n === undefined ? "null" : String(n)},"overlap":${known === undefined ? "null" : `[${overlap.map(jsonQuote).join(",")}]`},"parked":null,"checkout":${place === undefined ? "null" : placeJson(place)}}`;
  return { out, rc: 0, record };
}
