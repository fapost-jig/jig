// A risk test is seen red before it passes (adr-20261216-a-risk-test-is-seen-red-before-it-passes): which tests of a task
// must go red, what Jig records of them, when one is proven, the list `jig task red` prints and the gate at `status ready`.
//
// A **risk test** is a path in backticks in a row of the task's "What can break" table (a markdown table whose first header
// cell is `What can break`, in task.md, discovery.md, plan.md or design.md) that is in the task's own change. The record is
// `.ai/workspace/tasks/<id>/red-first`: TSV, `<UTC ISO time>\t<kind>\t<file>\t<blob>\t<change>\t<text>`, kind `red`, `green`
// or `skip`; the log of a red run is `red-first.d/<stamp>.log` beside it. `jig verify --files` writes it (`noteVerify`), after
// its run and never changing it. A test is **proven** by a `red` and a later `green` of the same blob (the test did not change)
// under another change of the task (the code did).

import type { JigCtx } from "../context.ts";
import { nowUtc } from "../clock.ts";
import { die } from "../errors.ts";
import { git, text } from "../exec.ts";
import { paths } from "../os/paths.ts";
import type { PathRules } from "../os/paths.ts";
import { makeDirs } from "../storage/files.ts";
import { appendTaskFile } from "../storage/tasks.ts";
import { isFile, readText } from "../storage/taskfiles.ts";
import { namedFiles } from "../verify/scope.ts";
import { currentTask } from "./current.ts";
import { taskChangeHash, taskChangedFiles } from "./receipt.ts";
import { requireTask, routeDepth, stateGet, usageError, workspaceDir } from "./read.ts";
import { redSignature } from "./stuck.ts";
import { taskUsage } from "./usage.ts";
import { warn } from "./write.ts";
import type { Say } from "./write.ts";

/** The documents a task's risk table may be in. */
const DOCS = ["task.md", "discovery.md", "plan.md", "design.md"];

const oneLine = (s: string): string => s.replace(/[\t\r\n]+/g, " ").trim();

/** The text of a `green` row whose run named that one file alone. */
const ALONE = "alone";

// --- the table -----------------------------------------------------------------------------------------------------------

/** The paths in backticks of the rows of the "What can break" table of a document, normalised by `rules`; undefined without a table. */
export function riskTable(md: string, rules: PathRules = paths): string[] | undefined {
  const out: string[] = [];
  let found = false;
  let inTable = false;
  for (const raw of md.split("\n")) {
    const line = raw.trim();
    if (!line.startsWith("|")) {
      inTable = false;
      continue;
    }
    if (!inTable) {
      const first = (line.split("|")[1] ?? "").replace(/[*`_]/g, "").trim();
      if (first === "What can break") {
        found = true;
        inTable = true;
      }
      continue;
    }
    if (/^\|[\s:|-]+$/.test(line)) continue;
    for (const m of line.matchAll(/`([^`]+)`/g)) {
      // The path comes first: `:<line>`, `::<name>`, `#<anchor>` and ` <name of the test>` after it are not part of it.
      const p = rules.cleanRel(((m[1] as string).trim().split(/\s/)[0] as string).split("#")[0]?.split(":")[0] ?? "");
      if (p !== "" && !out.some((o) => rules.same(o, p))) out.push(p);
    }
  }
  return found ? out : undefined;
}

/** `riskTable` without telling a table with no path from none. */
export function riskPaths(md: string, rules: PathRules = paths): string[] {
  return riskTable(md, rules) ?? [];
}

/** The risk table of a task over its documents: undefined when none has one. */
export function taskRiskTable(ctx: JigCtx, id: string): string[] | undefined {
  let found: string[] | undefined;
  for (const doc of DOCS) {
    const md = readText(paths.join(workspaceDir(ctx, id), doc));
    const t = md === undefined ? undefined : riskTable(md);
    if (t === undefined) continue;
    found ??= [];
    for (const p of t) if (!found.some((o) => paths.same(o, p))) found.push(p);
  }
  return found;
}

/** The files of `table` that are in the task's own change, and the checkout that holds it; none when the change cannot be told. */
async function inChange(ctx: JigCtx, id: string, table: readonly string[]): Promise<{ dir: string; tests: string[] }> {
  const ch = await taskChangedFiles(ctx, id);
  if (ch === undefined) return { dir: ctx.root, tests: [] };
  const own = ch.files.map((f) => paths.cleanRel(f));
  return { dir: ch.dir, tests: table.filter((p) => own.some((o) => paths.same(o, p))) };
}

// --- the record ----------------------------------------------------------------------------------------------------------

interface Row {
  readonly at: string;
  readonly kind: string;
  readonly file: string;
  readonly blob: string;
  readonly change: string;
  readonly text: string;
}

function rowsOf(ctx: JigCtx, id: string): Row[] {
  const raw = readText(paths.join(workspaceDir(ctx, id), "red-first"));
  if (raw === undefined) return [];
  const out: Row[] = [];
  for (const line of raw.split("\n")) {
    const f = line.split("\t");
    if (f.length < 6) continue;
    out.push({ at: f[0] as string, kind: f[1] as string, file: f[2] as string, blob: f[3] as string, change: f[4] as string, text: f.slice(5).join(" ") });
  }
  return out;
}

export interface Standing {
  readonly file: string;
  readonly state: "proven" | "skipped" | "red" | "never-red";
  /** The reason of a skip. */
  readonly reason: string;
  /** The blob a proof was made on. */
  readonly provenOn: string;
  /** The log of the file's latest red run, "" if none. */
  readonly log: string;
}

/** Where each file stands, by the record's rows alone. */
export function standing(rows: readonly Row[], file: string): Standing {
  const mine = rows.filter((r) => paths.same(r.file, file));
  let provenOn = "";
  mine.forEach((red, i) => {
    if (red.kind !== "red") return;
    if (mine.slice(i + 1).some((g) => g.kind === "green" && g.blob === red.blob && g.change !== red.change)) provenOn = red.blob;
  });
  const reds = mine.filter((r) => r.kind === "red");
  const skip = [...mine].reverse().find((r) => r.kind === "skip");
  const log = /\(log: (.+)\)$/.exec(reds[reds.length - 1]?.text ?? "")?.[1] ?? "";
  const base = { file, reason: skip?.text ?? "", provenOn, log };
  if (provenOn !== "") return { ...base, state: "proven" };
  if (skip !== undefined) return { ...base, state: "skipped" };
  return { ...base, state: reds.length > 0 ? "red" : "never-red" };
}

async function blobOf(ctx: JigCtx, dir: string, file: string): Promise<string> {
  const r = await git(ctx, dir, ["hash-object", "--", file]);
  return r.code === 0 ? text(r.stdout).trim() : "-";
}

async function changeOf(ctx: JigCtx, id: string): Promise<string> {
  try {
    return (await taskChangeHash(ctx, id)) ?? "-";
  } catch {
    return "-";
  }
}

function append(ctx: JigCtx, id: string, kind: string, file: string, blob: string, change: string, words: string): void {
  appendTaskFile(ctx, id, "red-first", `${[nowUtc(ctx.clock), kind, file, blob, change, oneLine(words) || "-"].join("\t")}\n`);
}

// --- jig verify --files ---------------------------------------------------------------------------------------------------

const FAIL_LINE = /^[^:\s][^:]*: [^:]+: fail\b/m;
const PASS_LINE = /^[^:\s][^:]*: [^:]+: pass\b/m;

/**
 * A `jig verify --files <list>` that ran, for the task whose branch is checked out here: a red of one risk test is recorded with
 * the log of the run, a green of every risk test it named. The run's status and output are never changed. Never throws.
 */
export async function noteVerify(ctx: JigCtx, args: readonly string[], rc: number, output: string): Promise<void> {
  try {
    const at = args.lastIndexOf("--files"); // verify runs the last --files it is given
    const list = at < 0 ? undefined : args[at + 1];
    if (list === undefined || list === "-") return;
    const red = rc !== 0 && FAIL_LINE.test(output);
    const green = rc === 0 && PASS_LINE.test(output);
    if (!red && !green) return;
    const cur = await currentTask(ctx);
    if (cur.kind !== "one") return;
    const table = taskRiskTable(ctx, cur.id);
    if (table === undefined) return;
    const named = namedFiles(ctx, list.replaceAll(",", "\n")).map((f) => paths.cleanRel(f));
    const maybe = table.filter((p) => named.some((n) => paths.same(n, p)));
    if (maybe.length === 0) return;
    let { dir, tests: risk } = await inChange(ctx, cur.id, maybe);
    // A hotfix's bug test may be an existing file (a red main's failing test): its runs are recorded too.
    if (routeDepth(ctx, cur.id).depth === "hotfix") {
      const bug = (await hotfixBugTests(ctx, cur.id)).map((b) => b.file).filter((f) => maybe.some((m) => paths.same(m, f)));
      risk = [...risk, ...bug.filter((f) => !risk.some((x) => paths.same(x, f)))];
      if (bug.length > 0) dir = (await taskChangedFiles(ctx, cur.id))?.dir ?? dir;
    }
    if (risk.length === 0) return;
    if (red && risk.length > 1) return;
    const change = await changeOf(ctx, cur.id);
    let words = "";
    if (red) {
      const base = nowUtc(ctx.clock).replace(/[-:]/g, "");
      const taskDir = workspaceDir(ctx, cur.id);
      makeDirs(paths.join(taskDir, "red-first.d"));
      let name = `${base}.log`;
      for (let n = 2; isFile(paths.join(taskDir, "red-first.d", name)); n++) name = `${base}-${n}.log`;
      appendTaskFile(ctx, cur.id, `red-first.d/${name}`, output);
      words = `${oneLine(redSignature(output))} (log: .ai/workspace/tasks/${cur.id}/red-first.d/${name})`;
    } else if (named.length === 1) {
      // A green run that named this one file alone: only such a run counts as a hotfix's bug test seen passing.
      words = ALONE;
    }
    for (const f of risk) append(ctx, cur.id, red ? "red" : "green", f, await blobOf(ctx, dir, f), change, words);
  } catch {
    // Recording never fails or slows the command it watches.
  }
}

// --- jig task red ----------------------------------------------------------------------------------------------------------

/** The risk tests of a task: undefined without a table, else the files of the table that the task's change holds. */
async function riskTestsOf(ctx: JigCtx, id: string): Promise<{ dir: string; tests: string[] } | undefined> {
  const table = taskRiskTable(ctx, id);
  if (table === undefined) return undefined;
  return inChange(ctx, id, table);
}

/** `jig task red <id> [--skip <file> --reason <text>]`: the standing of each risk test, or a skip recorded. */
export async function taskRed(ctx: JigCtx, args: readonly string[]): Promise<string> {
  if (args.length < 1) throw usageError(taskUsage("red") as string);
  const id = args[0] as string;
  let skip: string | undefined;
  let reason: string | undefined;
  for (let i = 1; i < args.length; i++) {
    const a = args[i] as string;
    if ((a === "--skip" || a === "--reason") && i + 1 < args.length) {
      if (a === "--skip") skip = args[i + 1] as string;
      else reason = args[i + 1] as string;
      i++;
    } else throw die(a === "--skip" || a === "--reason" ? `task red: ${a} requires a value` : `task red: unknown argument: ${a}`);
  }
  requireTask(ctx, id, "task red");
  if (reason !== undefined && skip === undefined) throw die("task red: --reason belongs to --skip");
  const risk = await riskTestsOf(ctx, id);
  if (skip !== undefined) {
    const file = paths.cleanRel(skip.replaceAll("\\", "/"));
    if (risk === undefined || !risk.tests.some((t) => paths.same(t, file))) {
      throw die(`task red: ${skip} is not a risk test of ${id}: a file of this task's change that its "What can break" table names in backticks`);
    }
    if (reason === undefined || oneLine(reason) === "") throw die(`task red: --skip needs --reason <why ${skip} cannot be seen red>`);
    append(ctx, id, "skip", file, await blobOf(ctx, risk.dir, file), await changeOf(ctx, id), reason);
    return `skipped: ${file}: ${oneLine(reason)}\n`;
  }
  if (risk === undefined) return `${id}: no risk table (a "What can break" table in task.md, discovery.md, plan.md or design.md)\n`;
  if (risk.tests.length === 0) return `${id}: no risk tests (the "What can break" table names no file of this task's change)\n`;
  const rows = rowsOf(ctx, id);
  let out = "";
  for (const f of risk.tests) {
    const s = standing(rows, f);
    switch (s.state) {
      case "proven":
        out += `${f}: proven${(await blobOf(ctx, risk.dir, f)) !== s.provenOn ? " (changed since its proof)" : ""}\n`;
        break;
      case "skipped":
        out += `${f}: skipped: ${s.reason}\n`;
        break;
      case "red":
        out += `${f}: red, never green after a code change\n`;
        break;
      default:
        out += `${f}: never red\n  a red run counts when jig verify --files names exactly one risk test\n`;
    }
    if (s.log !== "") out += `  red log: ${s.log}\n`;
  }
  return out;
}

// --- the gate and the report ---------------------------------------------------------------------------------------------------

/**
 * The bug tests of a hotfix task: the files its "What can break" table names in backticks that exist in the task's checkout,
 * each with whether the task's own change holds it (a new test) or not (an existing one: a red main's failing test).
 */
export async function hotfixBugTests(ctx: JigCtx, id: string): Promise<Array<{ file: string; inChange: boolean; green: boolean }>> {
  try {
    const table = taskRiskTable(ctx, id) ?? [];
    if (table.length === 0) return [];
    const ch = await taskChangedFiles(ctx, id);
    const dir = ch?.dir ?? ctx.root;
    const own = (ch?.files ?? []).map((f) => paths.cleanRel(f));
    const rows = rowsOf(ctx, id);
    const out: Array<{ file: string; inChange: boolean; green: boolean }> = [];
    for (const file of table.filter((p) => isFile(paths.join(dir, p)))) {
      // Green: `jig verify --files <file>`, naming it alone, ran a check that passed on the file as it is now. A path no check
      // reads never passes; whether a file some check reads is a test of the bug is the reader's to judge (the report names it).
      const blob = await blobOf(ctx, dir, file);
      const green = rows.some((r) => r.kind === "green" && paths.same(r.file, file) && r.blob === blob && r.text === ALONE);
      out.push({ file, inChange: own.some((o) => paths.same(o, file)), green });
    }
    return out;
  } catch {
    return [];
  }
}

/** What a T2-T4 task is told when its risk table asks for nothing: there is none, or nothing it names in backticks is a file. */
function unreadTable(id: string, none: boolean): string {
  const found = none ? `${id} has no "What can break" table Jig can read` : `the "What can break" table of ${id} names no file in backticks that is in this checkout`;
  return `${found}, so no test is asked to be seen red. If the change has something to test, write a markdown table whose first header cell is What can break, in English, with each test's path in backticks in its row, in task.md, discovery.md, plan.md or design.md (jig task artifact append ${id} task --from <file>)`;
}

/**
 * The `status ready` check: a risk test of a T2-T4 task that was never seen red and is not skipped is refused for a task filed
 * with `red_first: required`, warned for an older one; a T1 task is only warned; T0 hears nothing. A T2-T4 task filed with
 * `red_first: required` whose documents hold no risk table Jig can read, or one that names no file, is warned of that.
 */
export async function redFirstGate(ctx: JigCtx, id: string, err: Say): Promise<void> {
  const cls = stateGet(ctx, id, "class");
  if (routeDepth(ctx, id).depth === "hotfix") {
    // A hotfix is not asked to see its test red: it must name the test that reproduces the bug, which exists in this checkout,
    // and Jig must have seen a check pass on it as it is now.
    const bug = await hotfixBugTests(ctx, id);
    if (bug.length === 0) {
      throw die(
        'task set: hotfix: name the test that reproduces the bug in a "What can break" table (task.md, discovery.md, plan.md or design.md), as a path in backticks of a file in this checkout',
      );
    }
    if (!bug.some((b) => b.green)) {
      throw die(`task set: hotfix: the bug test was never seen passing as it is now: jig verify --files ${bug.map((b) => b.file).join(",")} (run one at a time)`);
    }
    return;
  }
  if (cls !== "T1" && cls !== "T2" && cls !== "T3" && cls !== "T4") return;
  let unproven: string[] = [];
  try {
    const table = taskRiskTable(ctx, id);
    const asked = cls !== "T1" && stateGet(ctx, id, "red_first") === "required";
    if (table === undefined) {
      if (asked) warn(err, `task set: red first: ${unreadTable(id, true)}`);
      return;
    }
    const { dir, tests } = await inChange(ctx, id, table);
    // Backticks also hold names that are no path: a table is read as naming a file only if one is in the change or exists.
    if (asked && tests.length === 0 && !table.some((p) => isFile(paths.join(dir, p)))) warn(err, `task set: red first: ${unreadTable(id, false)}`);
    const rows = rowsOf(ctx, id);
    unproven = tests.filter((f) => {
      const s = standing(rows, f).state;
      return s !== "proven" && s !== "skipped";
    });
  } catch {
    return;
  }
  if (unproven.length === 0) return;
  const words = unproven.map(
    (f) =>
      `red first: ${f} was never seen red (write it before the code: jig verify --files ${f} while it fails); or say why it cannot be: jig task red ${id} --skip ${f} --reason <text>`,
  );
  if (cls !== "T1" && stateGet(ctx, id, "red_first") === "required") throw die(`task set: ${words.join("\ntask set: ")}`);
  for (const w of words) warn(err, `task set: ${w}`);
}

/** The lines of the report's block: each risk test skipped, with its reason, in the order they were first skipped. */
export function skipLines(ctx: JigCtx, id: string): string[] {
  const last = new Map<string, string>();
  for (const r of rowsOf(ctx, id)) if (r.kind === "skip") last.set(r.file, r.text);
  return [...last].map(([file, reason]) => `- ${file}: ${reason}`);
}
