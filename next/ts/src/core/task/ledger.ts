// The two tab-separated ledgers of a task's workspace a person or a reviewer writes line by line:
// `jig task finding add|set` (`task_finding_add`, `task_finding_set`: the review's findings) and `jig task waive`
// (`task_waive`: a hook of the project's `hooks.<gate>` set aside for one task) of scripts/lib/task.sh.

import type { JigCtx } from "../context.ts";
import { today } from "../clock.ts";
import { die } from "../errors.ts";
import { paths } from "../os/paths.ts";
import { isReviewStage, lastRun, reviewRounds, stageInProgress } from "../metrics/autopilot-journal.ts";
import { FINDERS } from "../metrics/ledger.ts";
import { STORE_REL, mustReadFindingLines, recordFindingOutcome } from "../metrics/store.ts";
import type { JournalLine } from "../metrics/store.ts";
import { taskDir, validTaskId } from "../storage/state-read.ts";
import { marksAfterRun, readMarks } from "../metrics/marks.ts";
import { cfgList } from "../storage/config.ts";
import { exists, isFile, isSymlink, readAutopilotJournal, readText, readTextIfThere, replaceTaskFile } from "../storage/taskfiles.ts";
import { changeTask, warnTo } from "../storage/taskchange.ts";
import { stdinHash } from "../git/hash.ts";
import { blockingFindings } from "../status/world.ts";
import { blockingMessage, ledgerUnread } from "./signoff.ts";
import { stateGet, usageError } from "./read.ts";
import { receiptCurrent, receiptRepinFindings } from "./receipt.ts";
import { taskUsage } from "./usage.ts";
import { workspaceRoot } from "./workspace.ts";
import { awkRecords, recordChanged } from "./written.ts";

/** `_task_finding_valid_field`: a ledger field holds no tab (the delimiter) and no newline (the record's end). */
function validField(v: string): boolean {
  return !v.includes("\n") && !v.includes("\t");
}

/** awk's numeric value of a string (`n + 0`): its leading number, 0 when it has none. */
function awkNumber(s: string): number {
  const m = /^[ \t\n\f\r\v]*[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?/.exec(s);
  if (m === null) return 0;
  const n = Number(m[0].trim());
  return Number.isFinite(n) ? n : 0;
}

/** `_task_finding_next_id <file>`: `F<n>`, one more than the highest `F<n>` of the ledger. */
function nextFindingId(text: string | undefined): string {
  let max = 0;
  for (const line of awkRecords(text ?? "")) {
    const n = awkNumber((line.split("\t")[0] ?? "").replace(/^F/, ""));
    if (n > max) max = n;
  }
  return `F${Math.trunc(max) + 1}`;
}

/**
 * A severity that blocks nothing: the agent fixes a P2 only when cheap, else defers it, and always
 * defers a P3, for a later sweep (adr-20261217-only-p0-and-p1-block-a-ship).
 */
export function minorSeverity(severity: string): boolean {
  return severity === "P2" || severity === "P3";
}

/**
 * The refusal of reopening a finding a review resolved (`closed` or `dismissed`), "" when it may be reopened: a resolved
 * P2 or P3 never is, so a later review cannot undo an earlier decision for something that blocks nothing; a resolved P0 or
 * P1 is, with the reason (adr-20261207-review-findings-are-decided-in-the-task).
 */
export function reopenRefusal(fid: string, severity: string, current: string, reason: string): string {
  if (current !== "closed" && current !== "dismissed") return "";
  if (minorSeverity(severity)) {
    return `task finding set: ${fid} is a ${current} ${severity}; a resolved P2 or P3 is not reopened (record a new finding only if it is P0 or P1)`;
  }
  if (reason === "") return `task finding set: reopening the ${current} ${severity} ${fid} requires --reason "<why>"`;
  return "";
}

/**
 * The finder and the round of a finding recorded now, from the task's last autopilot run, or from its stage marks when it has no
 * run (when a person took the run over, the marks go on from it: the stage in progress is theirs, the rounds are both's). The finder is the stage in progress when it is a review or the verify (never a guess for another stage, or for a run or
 * marks that have ended); the round is the number of review stages entered, empty when the task has neither.
 */
function runFinder(ctx: JigCtx, id: string): { finder: string; round: string } {
  const journal = lastRun(readAutopilotJournal(ctx, id));
  // A task a person took over from its run goes on in its marks: they hold the stage in progress, and the rounds of both count.
  const after = journal.length > 0 ? marksAfterRun(ctx, id) : [];
  const run = journal.length > 0 ? journal : readMarks(ctx, id);
  if (run.length === 0) return { finder: "", round: "" };
  const stage = stageInProgress(after.length > 0 ? after : run);
  const finder = stage === undefined ? "" : isReviewStage(stage) ? "review" : stage === "verify" ? "verify" : "";
  return { finder, round: String(reviewRounds(run) + reviewRounds(after)) };
}

/** `task_finding add|set`. */
export async function taskFinding(ctx: JigCtx, args: readonly string[], out: (t: string) => void, err: (t: string) => void): Promise<void> {
  const action = args[0] ?? "";
  const rest = args.slice(1);
  if (action === "add") return findingAdd(ctx, rest, out, err);
  if (action === "set") return findingSet(ctx, rest, err);
  throw usageError(taskUsage("finding") as string);
}

/** `task_finding_add <id> --severity P0|P1|P2|P3 --where <path[:line]|-> --summary <text> [--found-by <finder>]`: prints the new id. */
async function findingAdd(ctx: JigCtx, args: readonly string[], out: (t: string) => void, err: (t: string) => void): Promise<void> {
  if (args.length < 1) throw usageError(taskUsage("finding") as string);
  const id = args[0] as string;
  await workspaceRoot(ctx, id, "task finding add");
  let severity: string | undefined;
  let where: string | undefined;
  let summary: string | undefined;
  let foundBy: string | undefined;
  for (let i = 1; i < args.length; ) {
    const a = args[i] as string;
    const has = args.length - i >= 2;
    const v = args[i + 1] as string;
    if (a === "--severity") {
      if (!has) throw die("task finding add: --severity requires a value");
      severity = v;
    } else if (a === "--where") {
      if (!has) throw die("task finding add: --where requires a value");
      where = v;
    } else if (a === "--summary") {
      if (!has) throw die("task finding add: --summary requires a value");
      summary = v;
    } else if (a === "--found-by") {
      if (!has) throw die("task finding add: --found-by requires a value");
      foundBy = v;
    } else throw die(`task finding add: unknown argument: ${a}`);
    i += 2;
  }
  if (severity === undefined) throw die("task finding add: --severity is required");
  if (where === undefined) throw die("task finding add: --where is required");
  if (summary === undefined) throw die("task finding add: --summary is required");
  if (!["P0", "P1", "P2", "P3"].includes(severity)) throw die(`task finding add: invalid severity: ${severity} (expected P0|P1|P2|P3)`);
  if (foundBy !== undefined && !FINDERS.includes(foundBy)) throw die(`task finding add: invalid --found-by: ${foundBy} (expected ${FINDERS.join("|")})`);
  if (summary === "") throw die("task finding add: --summary must not be empty");
  if (!validField(where)) throw die("task finding add: --where must be a single line with no tab");
  if (!validField(summary)) throw die("task finding add: --summary must be a single line with no tab");
  const day = today(ctx.clock);
  const seen = runFinder(ctx, id);
  const fid = changeTask(ctx, id, { refuse: "task finding add", warn: warnTo(err) }, (e) => {
    const text = e.read("findings");
    const next = nextFindingId(text);
    const line = `${next}\t${severity}\topen\t${where}\t${summary}\t${day}\t\t${foundBy ?? seen.finder}\t${seen.round}\n`;
    e.put("findings", `${text ?? ""}${line}`);
    return next;
  });
  recordChanged(ctx, err);
  out(`${fid}\n`);
}

/** `task_finding_set <id> <F-id> open|fixed|closed|dismissed|deferred [--reason <text>]`: one ledger line's status rewritten. */
async function findingSet(ctx: JigCtx, args: readonly string[], err: (t: string) => void): Promise<void> {
  if (args.length < 3) throw usageError(taskUsage("finding") as string);
  const [id, fid, status] = args as [string, string, string];
  let reason = "";
  let hasReason = false;
  for (let i = 3; i < args.length; ) {
    const a = args[i] as string;
    if (a !== "--reason") throw die(`task finding set: unknown argument: ${a}`);
    if (args.length - i < 2) throw die("task finding set: --reason requires a value");
    reason = args[i + 1] as string;
    hasReason = true;
    i += 2;
  }
  // A task that left the workspace has its findings in the metrics store alone.
  if (validTaskId(id) && !exists(taskDir(ctx, id)) && !isSymlink(taskDir(ctx, id))) {
    // No row may be a store that gives none: that is what to say, not that the task is unknown.
    let rows: JournalLine[];
    try {
      rows = mustReadFindingLines(ctx);
    } catch (e) {
      throw die(`task finding set: cannot read ${STORE_REL}: ${(e as Error).message}`);
    }
    const stored = rows.filter((l) => l["task"] === id);
    if (stored.length > 0) return findingSetStored(ctx, stored, { id, fid, status, reason, hasReason }, err);
  }
  const dir = await workspaceRoot(ctx, id, "task finding set");
  const file = paths.join(dir, "findings");
  if (!isFile(file)) throw die(`task finding set: no findings recorded for task: ${id}`);
  if (!["open", "fixed", "closed", "dismissed", "deferred"].includes(status)) {
    throw die(`task finding set: invalid status: ${status} (expected open|fixed|closed|dismissed|deferred)`);
  }
  if (status === "dismissed") {
    if (!hasReason || reason === "") throw die("task finding set: dismissed requires --reason");
    if (!validField(reason)) throw die("task finding set: --reason must be a single line with no tab");
  } else if (hasReason && status !== "open" && status !== "deferred") throw die("task finding set: --reason is only valid with dismissed or deferred");
  else if (hasReason && !validField(reason)) throw die("task finding set: --reason must be a single line with no tab");
  const day = today(ctx.clock);
  const apply = (text: string): { next: string; severity: string } => findingChange(text, { fid, status, reason, hasReason, day });
  // The rules are read twice: here, so that a refusal needs no git, and again over the ledger as it is when it is written.
  let checked: string;
  try {
    checked = readTextIfThere(file) ?? "";
  } catch (e) {
    // Taken for empty, the ledger would answer that it has no such finding.
    throw die(`task finding set: cannot read .ai/workspace/tasks/${id}/findings: ${(e as Error).message}`);
  }
  const first = apply(checked);
  // A dismissed or deferred P2 or P3 leaves a current receipt current: the review it signed still stands.
  const repin = (status === "dismissed" || status === "deferred") && minorSeverity(first.severity) && (await receiptCurrent(ctx, id));
  const pinned = repin ? await stdinHash(ctx, first.next) : "";
  changeTask(ctx, id, { refuse: "task finding set", warn: warnTo(err) }, (e) => {
    const text = e.read("findings") ?? "";
    e.put("findings", apply(text).next);
    // Over another ledger than the one looked at, the receipt stays as it is and reads as stale.
    if (repin && text === checked) receiptRepinFindings(e, pinned);
  });
  recordChanged(ctx, err);
}

/** The ledger with finding `fid` in its new status, and the finding's severity; throws the refusal of the change. */
function findingChange(
  text: string,
  w: { fid: string; status: string; reason: string; hasReason: boolean; day: string },
): { next: string; severity: string } {
  const { fid, status, reason, hasReason, day } = w;
  const records = awkRecords(text);
  const lines = records.filter((l) => (l.split("\t")[0] ?? "") === fid);
  const matched = lines.map((l) => l.split("\t")[2] ?? "");
  if (matched.length === 0) throw die(`task finding set: unknown finding: ${fid}`);
  const current = matched.join("\n");
  const severity = (lines[0] as string).split("\t")[1] ?? "";
  if ((current === "closed" || current === "dismissed") && status !== "open") {
    throw die(`task finding set: ${fid} is ${current}; only \`open\` follows it (regression)`);
  }
  if (status === "deferred" && !minorSeverity(severity)) {
    throw die(`task finding set: ${fid} is a ${severity}; only a P2 or P3 is deferred (a P0/P1 is fixed or, with the person, dismissed)`);
  }
  if (status === "open") {
    const refusal = reopenRefusal(fid, severity, current, reason);
    if (refusal !== "") throw die(refusal);
    if (hasReason && current !== "closed" && current !== "dismissed") {
      throw die("task finding set: --reason is only valid with dismissed");
    }
  }
  const next = records.map((l) => {
    const f = l.split("\t");
    if ((f[0] ?? "") !== fid) return `${l}\n`;
    while (f.length < 7) f.push("");
    f[2] = status;
    f[5] = day;
    f[6] = reason;
    return `${f.join("\t")}\n`;
  });
  return { next: next.join(""), severity };
}

/** `finding set` over the stored rows of a purged task: its deferred finding is closed or dismissed, nothing else. */
function findingSetStored(
  ctx: JigCtx,
  stored: readonly JournalLine[],
  w: { id: string; fid: string; status: string; reason: string; hasReason: boolean },
  err: (t: string) => void,
): void {
  const { id, fid, status, reason, hasReason } = w;
  if (status !== "closed" && status !== "dismissed") {
    throw die(`task finding set: ${id} is no longer in the workspace: only closed or dismissed is recorded`);
  }
  if (status === "dismissed") {
    if (!hasReason || reason === "") throw die("task finding set: dismissed requires --reason");
    if (!validField(reason)) throw die("task finding set: --reason must be a single line with no tab");
  } else if (hasReason) throw die("task finding set: --reason is only valid with dismissed or deferred");
  const row = stored.find((l) => l["finding"] === fid);
  if (row === undefined) throw die(`task finding set: unknown finding: ${fid}`);
  if (row["status"] !== "deferred") {
    throw die(`task finding set: ${fid} is ${String(row["status"])}; only a deferred finding of a task no longer in the workspace is recorded`);
  }
  if (!recordFindingOutcome(ctx, id, fid, status, today(ctx.clock), status === "dismissed" ? reason : null, err)) {
    throw die(`task finding set: could not record ${fid} of ${id} in the metrics store`);
  }
  recordChanged(ctx, err);
}

/**
 * What a ship does to the P2 and P3 still `open`: each becomes `deferred` (today, no reason), a current review receipt is
 * re-pinned as for a deferral by hand, and the ids come back (adr-20261217-only-p0-and-p1-block-a-ship). Nothing is written
 * when none is open. Before anything, a P0 or P1 the ship's gates did not see refuses it, looked for under the task's lock.
 */
export async function deferOpenMinor(ctx: JigCtx, id: string, err: (t: string) => void, cmd = "task ship"): Promise<string[]> {
  const file = paths.join(await workspaceRoot(ctx, id, cmd), "findings");
  const open = (l: string): boolean => {
    const f = l.split("\t");
    return minorSeverity(f[1] ?? "") && f[2] === "open";
  };
  const day = today(ctx.clock);
  const defer = (text: string): { next: string; ids: string[] } => {
    const ids: string[] = [];
    const next = awkRecords(text).map((l) => {
      if (!open(l)) return `${l}\n`;
      const f = l.split("\t");
      while (f.length < 7) f.push("");
      f[2] = "deferred";
      f[5] = day;
      f[6] = "";
      ids.push(f[0] as string);
      return `${f.join("\t")}\n`;
    });
    return { next: next.join(""), ids };
  };
  const checked = isFile(file) ? (readText(file) ?? "") : "";
  // Before the write: the ledger is part of what the receipt pins.
  const repin = awkRecords(checked).some(open) && (await receiptCurrent(ctx, id));
  const pinned = repin ? await stdinHash(ctx, defer(checked).next) : "";
  const deferred = changeTask(ctx, id, { refuse: cmd, warn: warnTo(err) }, (e) => {
    const text = e.read("findings") ?? "";
    refuseRecorded(ctx, id, cmd);
    const { next, ids } = defer(text);
    if (ids.length === 0) return ids;
    e.put("findings", next);
    if (repin && text === checked) receiptRepinFindings(e, pinned);
    return ids;
  });
  if (deferred.length > 0) recordChanged(ctx, err);
  return deferred;
}

/** The refusal of a ship about to commit over a P0 or P1 recorded after its gates passed. */
function refuseRecorded(ctx: JigCtx, id: string, cmd: string): void {
  const blocking = blockingFindings(ctx, id);
  if (blocking.length === 0) return;
  if (ledgerUnread(blocking)) throw die(`${cmd}: nothing was committed: ${blockingMessage(id, blocking)}`);
  throw die(
    `${cmd}: a finding was recorded while this ship was being checked, and nothing was committed: ${blockingMessage(id, blocking)}. If you or a spec removal staged the index, add the fix to it (git add <path>)`,
  );
}

/** `_task_gate_hook_paths <gate>`: the paths `hooks.<gate>` names. */
function hookPaths(ctx: JigCtx, gate: string): string[] {
  return cfgList(ctx, ctx.keys, `hooks.${gate}`);
}

/** `_task_waiver_reason <id> <gate> <path>`: the reason of the waiver of that hook, or "". */
function waiverReason(text: string | undefined, gate: string, path: string): string {
  for (const l of awkRecords(text ?? "")) {
    const f = l.split("\t");
    if (f[0] === gate && (f[1] ?? "") === path) return f[3] ?? "";
  }
  return "";
}

/**
 * `task_waive <id> ready|consolidate|ship <path> --reason <text> | --withdraw`: set aside the refusal of one hook of
 * `hooks.<gate>` for this task, or take that back. Refused while the task's autopilot run is on.
 */
export async function taskWaive(ctx: JigCtx, args: readonly string[], out: (t: string) => void, err: (t: string) => void): Promise<void> {
  if (args.length < 3) throw usageError(taskUsage("waive") as string);
  const [id, gate, path] = args as [string, string, string];
  let reason = "";
  let hasReason = false;
  let withdraw = false;
  for (let i = 3; i < args.length; ) {
    const a = args[i] as string;
    if (a === "--reason") {
      if (args.length - i < 2) throw die("task waive: --reason requires a value");
      reason = args[i + 1] as string;
      hasReason = true;
      i += 2;
    } else if (a === "--withdraw") {
      withdraw = true;
      i += 1;
    } else throw die(`task waive: unknown argument: ${a}`);
  }
  if (gate !== "ready" && gate !== "consolidate" && gate !== "ship") throw die(`task waive: invalid gate: ${gate} (expected ready|consolidate|ship)`);
  if (path === "") throw die("task waive: the hook path must not be empty");
  if (!validField(path)) throw die("task waive: the hook path must be a single line with no tab");
  if (withdraw) {
    if (hasReason) throw die("task waive: --reason and --withdraw exclude each other");
  } else {
    if (!hasReason) throw die("task waive: --reason is required");
    if (reason === "") throw die("task waive: --reason must not be empty");
    if (!validField(reason)) throw die("task waive: --reason must be a single line with no tab");
  }
  const dir = await workspaceRoot(ctx, id, "task waive");
  if (stateGet(ctx, id, "autopilot") === "on") {
    throw die(
      `task waive: ${id} has an autopilot run on; a hook refusal is a stop of the run: stop it (jig task autopilot ${id} stop --reason <text>) and a person waives it`,
    );
  }
  const file = paths.join(dir, "waivers");
  const text = isFile(file) ? readText(file) : undefined;
  if (!withdraw) {
    // Only a path the gate names: a typo must not leave a record that waives nothing.
    const named = hookPaths(ctx, gate);
    if (!named.includes(path)) throw die(`task waive: ${path} is not named by hooks.${gate} in this checkout (it names: ${named.join(" ")})`);
  } else if (waiverReason(text, gate, path) === "") {
    throw die(`task waive: ${id} has no waiver of ${path} at hooks.${gate}`);
  }
  const record = `${gate}\t${path}\t${today(ctx.clock)}\t${reason}\n`;
  let done = false;
  let body = "";
  for (const l of awkRecords(text ?? "")) {
    const f = l.split("\t");
    if (f[0] === gate && (f[1] ?? "") === path) {
      if (!withdraw && !done) {
        body += record;
        done = true;
      }
      continue;
    }
    body += `${l}\n`;
  }
  if (!withdraw && !done) body += record;
  replaceTaskFile(file, body);
  recordChanged(ctx, err);
  out(`${withdraw ? "withdrawn" : "waived"}: hooks.${gate} ${path} for ${id}\n`);
}
