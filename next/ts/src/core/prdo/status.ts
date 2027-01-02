// `jig task pr-status <id> --json` (scripts/lib/prdo.sh, _prdo_pr_status_body): where the task's pull request stands on
// the forge now — its state, checks, review, the rules of its base branch and what holds the merge back, in the
// vocabulary of `task merge-pr` and `task land`. Writes nothing.

import type { JigCtx } from "../context.ts";
import { JigError } from "../errors.ts";
import { glabHold } from "../forge/forge.ts";
import { jsonIntOrNull, jsonQuote, jsonStrOrNull } from "../json.ts";
import { readStateValue } from "../storage/state-read.ts";
import { hasState } from "../storage/tasks.ts";
import { validTaskId } from "../storage/state-read.ts";
import { ForgeFailed, PrdoForge } from "./read.ts";

export const PR_STATUS_USAGE = "usage: jig task pr-status <id> --json";

/** `_prdo_ts <value>`: a forge time as UTC `YYYY-MM-DDTHH:MM:SSZ`, or "": fractions dropped, the zero time and anything not UTC read as none. */
export function forgeTime(value: string): string {
  let v = value;
  if (/\..*Z$/.test(v)) v = `${v.slice(0, v.indexOf("."))}Z`;
  if (v.startsWith("0001-")) return "";
  return /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$/.test(v) ? v : "";
}

/** `jig_utc_epoch <UTC ISO time>`: seconds since the epoch, or undefined. */
function utcEpoch(v: string): number | undefined {
  const t = Date.parse(v);
  return Number.isNaN(t) ? undefined : Math.floor(t / 1000);
}

/** `for w in $(printf '%s' "$list" | tr ',' ' ')`: the words of a comma-separated list, split on commas and whitespace. */
function commaWords(list: string): string[] {
  return list.split(/[,\s]+/).filter((w) => w !== "");
}

/** The body of `jig task pr-status`, its arguments without `--json`: the `data` of the envelope, one line. */
export async function prStatus(ctx: JigCtx, args: readonly string[], warn: (t: string) => void): Promise<string> {
  const who = "task pr-status";
  if (args.length !== 1) throw new JigError("usage", PR_STATUS_USAGE);
  const id = args[0] as string;
  if (!validTaskId(id)) throw new JigError("usage", `invalid task id: ${id}`);
  if (!hasState(ctx, id)) throw new JigError("not-found", `${who}: unknown task: ${id}`);
  const url = readStateValue(ctx, id, "pr_url") ?? "";
  if (url === "") throw new JigError("no-pull-request", `task pr-status: ${id} has no pull request; run jig task ship ${id} first`);

  const f = new PrdoForge(ctx, warn);
  await f.prepare(who);
  let v;
  try {
    v = await f.view(url);
  } catch (e) {
    if (e instanceof ForgeFailed) throw new JigError("forge-unavailable", `${who}: the forge could not be asked about ${url}: ${e.message}`);
    throw e;
  }

  // The checks, each with its time.
  const now = ctx.clock.epoch();
  let passes = 0;
  let reds = 0;
  let waits = 0;
  const list: string[] = [];
  for (const [name = "", bucket = "", link0 = "", started0 = "", completed0 = ""] of await f.checks(url, v.pipeline)) {
    if (name === "") continue;
    const link = link0 === "-" ? "" : link0;
    const started = forgeTime(started0 === "-" ? "" : started0);
    const completed = forgeTime(completed0 === "-" ? "" : completed0);
    let st: string;
    if (bucket === "pass") {
      st = "pass";
      passes++;
    } else if (bucket === "fail") {
      st = "fail";
      reds++;
    } else if (bucket === "cancel") {
      st = "cancel";
      reds++;
    } else if (bucket === "skipping") st = "skipped";
    else {
      st = "pending";
      waits++;
    }
    let dur = "null";
    if (started !== "") {
      const s = utcEpoch(started);
      let e: number | undefined;
      if (completed !== "") e = utcEpoch(completed);
      else if (st === "pending") e = now;
      if (s !== undefined && e !== undefined) dur = String(Math.max(e - s, 0));
    }
    list.push(`{"name":${jsonQuote(name)},"state":${jsonQuote(st)},"url":${jsonStrOrNull(link)},"started_at":${jsonStrOrNull(started)},"completed_at":${jsonStrOrNull(completed)},"duration_s":${dur}}`);
  }
  // GitLab's verdict is the head pipeline's, so a job allowed to fail is listed and does not make it red.
  let checks: string;
  if (v.ci !== undefined) checks = v.ci;
  else if (reds > 0) checks = "red";
  else if (waits > 0) checks = "pending";
  else if (passes > 0) checks = "green";
  else checks = "none";

  // The review, as `task land` reads it.
  const review = await f.approval(url);
  const waiting = commaWords(review.pending.join(",")).map(jsonQuote);

  // What the base branch asks for.
  const rules = await f.protection(url, v.base);
  let reqA = "null";
  let reqC = "null";
  if (rules !== undefined) {
    reqA = jsonIntOrNull(rules.approvals);
    if (f.kind === "github") reqC = `[${commaWords(rules.checks).map(jsonQuote).join(",")}]`;
  }

  // What holds the merge back now.
  const blockers: string[] = [];
  if (v.state === "open") {
    if (v.draft === "true") blockers.push('"draft"');
    if (v.mergeable === "conflict") blockers.push('"conflict"');
    else if (v.mergeable === "unknown") blockers.push('"mergeable-unknown"');
    if (checks === "red") blockers.push('"ci-red"');
    else if (checks === "pending") blockers.push('"ci-pending"');
    else if (checks === "none") blockers.push('"ci-none"');
    const held = f.kind === "gitlab" ? glabHold(v.mstate) : undefined;
    if (review.state === "changes" || review.state === "waiting" || held?.code === "not-approved") blockers.push('"not-approved"');
    // A pipeline that holds the merge back is already named by its `ci-` code.
    if (held?.code === "merge-blocked" && !(v.mstate.startsWith("ci_") && checks !== "green")) blockers.push('"merge-blocked"');
  }

  return (
    `{"task_id":${jsonQuote(id)},"pull_request":{"url":${jsonQuote(url)},"state":${jsonQuote(v.state)},"draft":${v.draft},` +
    `"base":${jsonStrOrNull(v.base)},"head":${jsonStrOrNull(v.head)},"mergeable":${jsonQuote(v.mergeable)},` +
    `"checks":{"state":${jsonQuote(checks)},"list":[${list.join(",")}]},` +
    `"review":{"state":${jsonQuote(review.state)},"waiting_for":[${waiting.join(",")}]},` +
    `"protection":{"merge_state":${jsonStrOrNull(v.mstate)},"required_approvals":${reqA},"required_checks":${reqC}},` +
    `"blockers":[${blockers.join(",")}]}}\n`
  );
}
