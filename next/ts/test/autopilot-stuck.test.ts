// A run going in circles (adr-20261216-jig-notices-a-run-going-in-circles): the `loops` record an autopilot run keeps of its
// refusals, red verifies and repairs, the advice a repeat earns, the stop on the third identical refusal, the report's
// block, and the `autopilot-stalled` item of `jig status`. Nothing is recorded or said while the run is not on.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fixedClock, nowUtc } from "../src/core/clock.ts";
import type { JigCtx } from "../src/core/context.ts";
import { noteRefusal, redSignature, normalize } from "../src/core/task/stuck.ts";
import { installed } from "./status-head-helpers.ts";
import { draw, startedTask } from "./status-page-helpers.ts";
import { statusText } from "./status-flow-helpers.ts";
import { PINNED_NOW, ap, execWith, jig, jigTask, journal, ok, started, stateValue, taskDir, taskProject, writeFile } from "./task-helpers.ts";
import type { TestCtx } from "./task-helpers.ts";

const T = "\t";
const loopsFile = (dir: string, id = "T-1"): string => path.join(taskDir(dir, id), "loops");
const loops = (dir: string): string[] => (fs.existsSync(loopsFile(dir)) ? fs.readFileSync(loopsFile(dir), "utf8").split("\n").filter((l) => l !== "") : []);
const kinds = (dir: string, kind: string): string[] => loops(dir).filter((l) => l.split(T)[1] === kind);
const stuckEvents = (dir: string): string[] => journal(dir).split("\n").filter((l) => l.split(T)[1] === "stuck").map((l) => l.split(T)[2] as string);
const set = (dir: string, ...args: string[]) => jigTask(dir, ["set", "T-1", ...args]);
const repair = (dir: string, reason: string) => ap(dir, "T-1", "repair", "--reason", reason);

/** A project with T-1 started and its autopilot run on. */
async function running(t: TestCtx): Promise<string> {
  const dir = taskProject(t);
  await started(dir, "T-1");
  await ok(dir, ["task", "autopilot", "T-1", "start"]);
  return dir;
}

/** The task's own change moves: a file of the checkout takes this text. */
const edit = (dir: string, text: string): void => writeFile(dir, "src/work.txt", text);

/** A red `jig verify` as the loops record keeps it, written as the CLI writes it. */
const red = (dir: string, signature: string): void => fs.appendFileSync(loopsFile(dir), [nowUtc(fixedClock(Number(PINNED_NOW))), "red", signature, "-", signature].join(T) + "\n");

/** The task's findings ledger, `F<n>` rows of `<severity> <where>`. */
function ledger(dir: string, rows: Array<[string, string, string]>): void {
  const text = rows.map(([f, sev, where]) => [f, sev, "open", where, "summary", "2026-11-26", ""].join(T)).join("\n") + "\n";
  fs.writeFileSync(path.join(taskDir(dir, "T-1"), "findings"), text);
}

// --- nothing without a run -------------------------------------------------------------------------------------------------

test("a run that is not on records nothing and says nothing: a refusal, a red verify and a repair attempt", async (t) => {
  const dir = taskProject(t);
  await started(dir, "T-1");
  for (let i = 0; i < 4; i++) {
    const r = await set(dir, "class", "T9");
    assert.equal(r.code, 1);
    assert.equal(r.err, "jig: error: task set: invalid class: T9\n");
  }
  assert.equal((await jig(dir, ["verify"])).code, 1);
  assert.equal(loops(dir).length, 0);
  // A run that ended is not on either.
  await ok(dir, ["task", "autopilot", "T-1", "start"]);
  await ok(dir, ["task", "autopilot", "T-1", "end"]);
  await set(dir, "class", "T9");
  assert.equal(loops(dir).length, 0);
});

// --- repair signals ----------------------------------------------------------------------------------------------------------

test("the first repair says nothing more than before and leaves one row; a second with a changed file, another red and another place is quiet", async (t) => {
  const dir = await running(t);
  ledger(dir, [["F1", "P1", "src/a.ts:3"]]);
  edit(dir, "one\n");
  red(dir, "node: tests: fail");
  const one = await repair(dir, "r1");
  assert.equal(one.code, 0);
  assert.equal(one.out, "repair 1/2\n");
  assert.equal(kinds(dir, "repair").length, 1);
  assert.equal((kinds(dir, "repair")[0] as string).split(T)[2], "F1");
  edit(dir, "two\n");
  red(dir, "node: lint: fail");
  ledger(dir, [["F1", "P1", "src/a.ts:3"], ["F2", "P1", "src/b.ts:9"]]);
  const two = await repair(dir, "r2");
  assert.equal(two.code, 0);
  assert.equal(two.out, "repair 2/2\n");
  assert.deepEqual(stuckEvents(dir), []);
});

test("a second repair with the task's files unchanged says so, and the journal keeps it as a stuck event", async (t) => {
  const dir = await running(t);
  edit(dir, "one\n");
  await repair(dir, "r1");
  const two = await repair(dir, "r2");
  assert.equal(two.code, 0);
  assert.equal(two.out, "repair 2/2\nstuck: Nothing in the task's own files changed since repair 1: the last fix was undone or never written.\n");
  assert.deepEqual(stuckEvents(dir), ["Nothing in the task's own files changed since repair 1: the last fix was undone or never written."]);
  assert.equal(stateValue(dir, "T-1", "autopilot"), "on");
});

test("an edit that goes back to the files of an earlier repair is named", async (t) => {
  const dir = await running(t);
  edit(dir, "one\n");
  await repair(dir, "r1");
  edit(dir, "two\n");
  await repair(dir, "r2");
  edit(dir, "one\n");
  const three = await repair(dir, "r3");
  assert.equal(three.code, 3);
  const text = (await ap(dir, "T-1", "report")).out;
  assert.ok(text.includes("repair limit reached (2): r3; going in circles: The task's files are back to what they were at repair 1: an edit is going back and forth."), text);
});

test("the same failing check before both repairs earns the advice about a stale expectation", async (t) => {
  const dir = await running(t);
  red(dir, "node: tests: fail");
  edit(dir, "one\n");
  await repair(dir, "r1");
  red(dir, "node: tests: fail");
  edit(dir, "two\n");
  const two = await repair(dir, "r2");
  assert.equal(
    two.out,
    "repair 2/2\nstuck: node: tests: fail is red again after repair 1. If the failing test is outside your change and asserts what your change altered on purpose, update that expectation in this repair; otherwise the fix missed the cause — read the failure again from its first line.\n",
  );
  // The same red with no verify between the repairs is the same record, not a second failure.
  const dir2 = await running(t);
  red(dir2, "node: tests: fail");
  edit(dir2, "one\n");
  await repair(dir2, "r1");
  edit(dir2, "two\n");
  assert.equal((await repair(dir2, "r2")).out, "repair 2/2\n");
});

test("a blocking finding in a file that had one in an earlier round names both findings", async (t) => {
  const dir = await running(t);
  ledger(dir, [["F1", "P0", "src/a.ts:3"], ["F2", "P3", "src/z.ts"]]);
  edit(dir, "one\n");
  await repair(dir, "r1");
  ledger(dir, [["F1", "P0", "src/a.ts:3"], ["F2", "P3", "src/z.ts"], ["F3", "P2", "src/a.ts"], ["F4", "P1", "src/a.ts:40"]]);
  edit(dir, "two\n");
  const two = await repair(dir, "r2");
  assert.equal(two.out, "repair 2/2\nstuck: Review found a blocking problem in src/a.ts again (F1, now F4). Read both findings together before changing it: the earlier fix may be the cause.\n");
  // A P2 in the same file is not a blocking problem; a new file is not the same place.
  const dir2 = await running(t);
  ledger(dir2, [["F1", "P0", "src/a.ts:3"]]);
  edit(dir2, "one\n");
  await repair(dir2, "r1");
  ledger(dir2, [["F1", "P0", "src/a.ts:3"], ["F2", "P2", "src/a.ts:9"], ["F3", "P0", "src/c.ts"]]);
  edit(dir2, "two\n");
  assert.equal((await repair(dir2, "r2")).out, "repair 2/2\n");
});

test("at the limit the stop carries the words of the first signal; a limit with no signal keeps its text", async (t) => {
  const dir = await running(t);
  edit(dir, "one\n");
  await repair(dir, "r1");
  await repair(dir, "r2");
  const three = await repair(dir, "r3");
  assert.equal(three.code, 3);
  assert.equal(three.out, "stop: repair limit reached (2)\n");
  assert.ok(
    journal(dir).includes(`${T}stop${T}repair limit reached (2): r3; going in circles: Nothing in the task's own files changed since repair 2: the last fix was undone or never written.`),
    journal(dir),
  );
  const dir2 = await running(t);
  for (const [n, reason] of [["one", "r1"], ["two", "r2"], ["three", "r3"]] as const) {
    edit(dir2, `${n}\n`);
    await repair(dir2, reason);
  }
  assert.ok(journal(dir2).includes(`${T}stop${T}repair limit reached (2): r3\n`), journal(dir2));
});

test("the report lists what Jig noticed in a block of its own", async (t) => {
  const dir = await running(t);
  edit(dir, "one\n");
  await repair(dir, "r1");
  await repair(dir, "r2");
  const out = (await ap(dir, "T-1", "report")).out;
  assert.ok(out.includes("\nGoing in circles, noticed by Jig:\n- Nothing in the task's own files changed since repair 1: the last fix was undone or never written.\n"), out);
  const clean = await running(t);
  assert.ok(!(await ap(clean, "T-1", "report")).out.includes("Going in circles"));
});

// --- repeated refusals -----------------------------------------------------------------------------------------------------

test("the second identical refusal is advice, the third stops the run; a different refusal does not count", async (t) => {
  const dir = await running(t);
  edit(dir, "base\n");
  const first = await set(dir, "class", "T9");
  assert.equal(first.err, "jig: error: task set: invalid class: T9\n");
  assert.equal(kinds(dir, "refusal").length, 1);
  assert.equal((kinds(dir, "refusal")[0] as string).split(T)[2], "task set: failed: task set: invalid class: T#");
  // Another refusal is another signature.
  const other = await set(dir, "status", "bogus");
  assert.equal(other.err, "jig: error: task set: invalid status: bogus\n");
  // The same refusal again, digits aside.
  const second = await set(dir, "class", "T8");
  assert.equal(second.code, 1);
  assert.equal(
    second.err,
    "jig: error: task set: invalid class: T8\n" +
      "jig: stuck: the same refusal a second time: task set: invalid class: T8. Nothing in the task's own files changed since the first. Do not run it again unchanged: do what it names, or take another way; a third identical refusal stops the run.\n",
  );
  assert.deepEqual(stuckEvents(dir), ["the same refusal a second time: task set: invalid class: T8"]);
  assert.equal(stateValue(dir, "T-1", "autopilot"), "on");
  const third = await set(dir, "class", "T7");
  assert.equal(third.code, 1);
  assert.ok(third.err.includes("jig: stuck: going in circles: jig task set refused three times the same way: task set: invalid class: T7. The autopilot run is stopped"), third.err);
  assert.equal(stateValue(dir, "T-1", "autopilot"), "stopped");
  assert.ok(journal(dir).includes(`${T}stop${T}going in circles: jig task set refused three times the same way: task set: invalid class: T7\n`), journal(dir));
  // A stopped run records nothing more.
  const n = loops(dir).length;
  await set(dir, "class", "T6");
  assert.equal(loops(dir).length, n);
});

test("a refusal after the task's files changed is a repeat without the unchanged sentence", async (t) => {
  const dir = await running(t);
  edit(dir, "base\n");
  await set(dir, "class", "T9");
  edit(dir, "one\n");
  const second = await set(dir, "class", "T9");
  assert.ok(second.err.includes("jig: stuck: the same refusal a second time: task set: invalid class: T9. Do not run it again unchanged"), second.err);
  assert.ok(!second.err.includes("Nothing in the task's own files changed"), second.err);
});

test("three failed artifact reads neither advise nor stop: a read is a question", async (t) => {
  const dir = await running(t);
  for (let i = 0; i < 3; i++) {
    const r = await jigTask(dir, ["artifact", "read", "T-1", "design"]);
    assert.equal(r.code, 1);
    assert.ok(!r.err.includes("stuck"), r.err);
  }
  assert.equal(kinds(dir, "refusal").length, 0);
  assert.equal(stateValue(dir, "T-1", "autopilot"), "on");
});

test("a questioning receipt is no refusal; a waiting code never counts, however often it comes", async (t) => {
  const dir = await running(t);
  for (let i = 0; i < 3; i++) await jigTask(dir, ["receipt", "T-1", "--stage", "review", "--check"]);
  assert.equal(kinds(dir, "refusal").length, 0);
  const ctx: JigCtx = { root: dir, exec: execWith(dir, undefined), clock: fixedClock(Number(PINNED_NOW)), env: { HOME: dir }, keys: { local: new Set(), localOnly: new Set() }, lib: undefined };
  const err: string[] = [];
  for (const code of ["ci-pending", "write-busy", "stale-revision", "verify-running", "ship-running", "forge-unavailable", "mergeable-unknown", "checkout-in-use", "autopilot-running", "autopilot-stopped"]) {
    for (let i = 0; i < 4; i++) await noteRefusal(ctx, "T-1", "ship", code, "waiting for 12 minutes", (s) => err.push(s));
  }
  assert.equal(kinds(dir, "refusal").length, 0);
  assert.equal(err.length, 0);
  assert.equal(stateValue(dir, "T-1", "autopilot"), "on");
  // The same message under a code that is not waiting counts.
  await noteRefusal(ctx, "T-1", "ship", "failed", "pull request refused", (s) => err.push(s));
  await noteRefusal(ctx, "T-1", "ship", "failed", "pull request refused", (s) => err.push(s));
  assert.equal(err.length, 1);
});

test("a run resumed after its stop starts a new window: earlier refusals do not count", async (t) => {
  const dir = await running(t);
  await set(dir, "class", "T9");
  await set(dir, "class", "T9");
  await set(dir, "class", "T9");
  assert.equal(stateValue(dir, "T-1", "autopilot"), "stopped");
  // The journal's resume is the start of the next window; stamp it later than the rows.
  await ok(dir, ["task", "autopilot", "T-1", "resume", "--answer", "go on"]);
  const file = path.join(taskDir(dir, "T-1"), "autopilot");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/^[^\t]*\tresume\t/m, "2099-01-01T00:00:00Z\tresume\t"));
  const again = await set(dir, "class", "T9");
  assert.ok(!again.err.includes("stuck"), again.err);
  assert.equal(stateValue(dir, "T-1", "autopilot"), "on");
});

// --- a red verify -------------------------------------------------------------------------------------------------------------

test("a red verify is kept for the task whose branch is checked out, as the sorted lines that name what failed", async (t) => {
  const dir = await running(t);
  const r = await jig(dir, ["verify"]);
  assert.equal(r.code, 1);
  assert.deepEqual(
    kinds(dir, "red").map((l) => l.split(T)[2]),
    ["FAIL generic: not installed (run jig upgrade)"],
  );
  assert.equal(redSignature("b: lint: fail (3 errors)\nverify: 2 profiles\na: tests: incomplete (killed)\nFAIL x: 12 gone\nb: lint: fail\n"), "FAIL x: # gone; a: tests: incomplete; b: lint: fail");
  assert.equal(redSignature("all fine\n"), "");
  assert.equal(normalize("took 12 s\t on   line 40 ".padEnd(300, "x")).length, 200);
});

// --- no sign of work --------------------------------------------------------------------------------------------------------------

/** Every file of the task's workspace given this time: what a run that touched nothing for hours leaves. */
function age(dir: string, id: string, epoch: number): void {
  const root = taskDir(dir, id);
  for (const f of fs.readdirSync(root)) fs.utimesSync(path.join(root, f), epoch, epoch);
}

const stalledItem = (id: string): string => `"kind":"autopilot-stalled","subject":{"type":"task","id":"${id}"}`;
const at = (later: number) => ({ env: { JIG_NOW: String(Number(PINNED_NOW) + later) } });

test("a run with no record and no file touched for an hour is an attention item, with its age and its last record; a fresh one is not", async (t) => {
  const dir = await installed(t);
  await startedTask(dir, "quiet", "--class", "T2");
  await ap(dir, "quiet", "start");
  await ap(dir, "quiet", "stage", "implement");
  age(dir, "quiet", Number(PINNED_NOW));
  const fresh = await statusText(dir, ["--json"], at(40 * 60));
  assert.ok(!fresh.includes(stalledItem("quiet")), fresh);
  const out = await statusText(dir, ["--json"], at(2 * 3600 + 10 * 60));
  assert.ok(out.includes(stalledItem("quiet")), out);
  assert.ok(out.includes('"title":"Autopilot shows no sign of work"'), out);
  assert.match(out, /"detail":"No sign of work for 2 h 10 min; last record: stage implement at [^"]*"/);
  assert.ok(out.includes('"todo":"Look at the session or helper running it: a command may be waiting for input. Stop that command; if the run cannot go on: jig task autopilot quiet stop --reason <text>."'), out);
  // The page draws it too.
  const later = at(2 * 3600 + 10 * 60);
  const page = await draw(dir, later);
  assert.ok(page.includes("Autopilot shows no sign of work"), page);
  // A file touched lately is a sign of life.
  fs.utimesSync(path.join(taskDir(dir, "quiet"), "state"), Number(PINNED_NOW) + 2 * 3600, Number(PINNED_NOW) + 2 * 3600);
  assert.ok(!(await statusText(dir, ["--json"], at(2 * 3600 + 10 * 60))).includes(stalledItem("quiet")));
});

test("a paused run, a stopped run and one that is done are not stalled", async (t) => {
  const dir = await installed(t);
  await startedTask(dir, "paused", "--class", "T2");
  await ap(dir, "paused", "start");
  await ok(dir, ["task", "pause", "paused", "--reason", "break"]);
  await startedTask(dir, "stopped", "--class", "T2");
  await ap(dir, "stopped", "start");
  await ap(dir, "stopped", "stop", "--reason", "a question");
  for (const id of ["paused", "stopped"]) age(dir, id, Number(PINNED_NOW));
  const out = await statusText(dir, ["--json"], at(3 * 3600));
  assert.ok(!out.includes(stalledItem("paused")), out);
  assert.ok(!out.includes(stalledItem("stopped")), out);
  assert.ok(out.includes('"kind":"autopilot-stopped"'), out);
});
