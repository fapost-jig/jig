// The findings sweep on data (convention-test-layers, layer 1): which findings a sweep takes, when one is filed, what holds
// the next one back, and what its task.md says. Filing through `jig housekeeping` is hk-findings-sweep.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { eligibleFindings, isSweep, listedFindings, pickFindings, sweepDue, sweepHeld, sweepText } from "../src/core/housekeeping/sweep.ts";
import type { SweepFinding, SweepTask } from "../src/core/housekeeping/sweep.ts";
import type { JournalLine } from "../src/core/metrics/store.ts";

const AT = "2026-11-27T10:00:00Z";
const DAY = "2026-11-27";

const line = (task: string, finding: string, over: Record<string, unknown> = {}): JournalLine =>
  ({ v: 1, kind: "finding", at: AT, task, finding, severity: "P2", status: "deferred", where: "a.ts:1", summary: "s", date: DAY, ...over }) as JournalLine;
const taskRow = (task: string, status: string): [string, JournalLine] => [task, { v: 1, kind: "task", at: AT, task, status } as JournalLine];
const found = (task: string, id: string, date: string): SweepFinding => ({ task, id, severity: "P2", where: "a.ts", summary: "s", date });
const many = (n: number, date: string = DAY): SweepFinding[] => Array.from({ length: n }, (_, i) => found("t", `F${i + 1}`, date));
const names = (list: readonly SweepFinding[]): string[] => list.map((f) => `${f.task} ${f.id}`);

test("only a deferred finding of a consolidated task that left the workspace is taken", () => {
  const rows = [
    line("gone", "F1"),
    line("gone", "F2", { status: "open" }),
    line("gone", "F3", { status: "closed" }),
    line("here", "F1"),
    line("dropped", "F1"),
    line("unknown", "F1"),
    line("gone", "F4", { where: null, date: null }),
  ];
  const tasks = new Map([taskRow("gone", "consolidated"), taskRow("here", "consolidated"), taskRow("dropped", "abandoned")]);
  const got = eligibleFindings(rows, tasks, new Set(["here"]));
  assert.deepEqual(names(got), ["gone F1", "gone F4"]);
  // No date is read from the row's `at`: an undated finding gives no age.
  assert.deepEqual([got[1]?.where, got[1]?.date], ["-", ""]);
});

test("a sweep is due at ten findings or when the oldest was deferred thirty days ago", () => {
  assert.equal(sweepDue([], DAY), false);
  assert.equal(sweepDue(many(9), DAY), false);
  assert.equal(sweepDue(many(10), DAY), true);
  // 2026-10-29 is 29 days before DAY, 2026-10-28 is 30.
  assert.equal(sweepDue([found("t", "F1", "2026-10-29")], DAY), false);
  assert.equal(sweepDue([found("t", "F1", "2026-10-28")], DAY), true);
  assert.equal(sweepDue([found("t", "F1", "")], DAY), false);
  assert.equal(sweepDue(many(10, ""), DAY), true);
});

test("a sweep takes fifteen at most: the oldest first, then by task and number, the undated last", () => {
  const list = [found("b", "F1", ""), found("b", "F10", DAY), found("b", "F9", DAY), found("a", "F2", DAY), found("z", "F1", "2026-01-01")];
  assert.deepEqual(names(pickFindings(list)), ["z F1", "a F2", "b F9", "b F10", "b F1"]);
  const picked = pickFindings([...many(20), found("old", "F1", "2026-01-01")]);
  assert.equal(picked.length, 15);
  assert.deepEqual(names(picked).slice(0, 3), ["old F1", "t F1", "t F2"]);
});

const BRIEF = "# x\n\nSweep: deferred findings\n";
const task = (over: Partial<SweepTask>): SweepTask => ({ id: "findings-sweep-2026-10-01", status: "active", brief: BRIEF, abandonedAt: "", abandonedReason: "", archivedAt: "", updatedAt: DAY, ...over });
const held = (tasks: SweepTask[], known: string[] = []): boolean => sweepHeld(tasks, new Set([...tasks.map((t) => t.id), ...known]), DAY);

test("a live sweep holds the next one under any id, and a task that is no sweep holds nothing", () => {
  assert.equal(held([]), false);
  assert.equal(held([task({})]), true);
  assert.equal(held([task({ id: "JIG-9-sweep", status: "ready" })]), true);
  assert.equal(held([task({ status: "consolidated" })]), false);
  assert.equal(held([task({ brief: "# x\nA Sweep: deferred findings, in passing.\n" })]), false);
});

test("a sweep that was given up holds the next for thirty days", () => {
  const given = (over: Partial<SweepTask>): SweepTask => task({ status: "abandoned", abandonedAt: "2026-10-29", ...over });
  assert.equal(held([given({})]), true);
  assert.equal(held([given({ abandonedAt: "2026-10-28" })]), false);
  assert.equal(held([task({ status: "archived", archivedAt: "2026-10-29" })]), true);
  assert.equal(held([task({ status: "archived", archivedAt: "2026-10-28" })]), false);
  // The day it was abandoned wins over the day it was archived.
  assert.equal(held([given({ status: "archived", abandonedAt: "2026-10-28", archivedAt: "2026-11-27" })]), false);
});

test("a day nobody wrote down is read from updated_at, and one that cannot be read holds", () => {
  const dropped = (over: Partial<SweepTask>): SweepTask => task({ status: "abandoned", ...over });
  // `jig task set <id> status abandoned` writes no abandoned_at.
  assert.equal(held([dropped({ updatedAt: "2026-10-29" })]), true);
  assert.equal(held([dropped({ updatedAt: "2026-10-28" })]), false);
  assert.equal(held([dropped({ updatedAt: "" })]), true);
  assert.equal(held([dropped({ abandonedAt: "yesterday", updatedAt: "2026-10-28" })]), false);
  assert.equal(held([dropped({ abandonedAt: "yesterday", updatedAt: "soon" })]), true);
});

test("only a reason that names another sweep says the sweep was filed again", () => {
  const given = (abandonedReason: string): SweepTask => task({ status: "abandoned", abandonedAt: "2026-10-29", abandonedReason });
  const other = (id: string, brief: string): SweepTask => task({ id, brief, status: "consolidated" });
  // In the workspace the brief says what the named task is.
  const refiled = other("JIG-9-sweep", BRIEF);
  assert.equal(held([given("filed again as JIG-9-sweep."), refiled]), false);
  assert.equal(held([task({ status: "archived", archivedAt: DAY, abandonedReason: "filed again as JIG-9-sweep" }), refiled]), false);
  assert.equal(held([given("not now, JIG-40 goes first"), other("JIG-40", "# JIG-40\n")]), true);
  assert.equal(held([given("after JIG-3-findings-sweep"), other("JIG-3-findings-sweep", "# the feature\n")], ["JIG-3-findings-sweep"]), true);
  // Purged, its brief is gone: the id has to say it.
  assert.equal(held([given("filed again as JIG-7-findings-sweep-2")], ["JIG-7-findings-sweep-2"]), false);
  assert.equal(held([given("not now, JIG-40 goes first")], ["JIG-40"]), true);
  assert.equal(held([given("see findings-sweep-nobody-has")]), true);
  assert.equal(held([given("not these, see findings-sweep-2026-10-01")]), true);
});

test("the task says it is a sweep, what to reach, how, and every finding on a line of its own", () => {
  const picked = [{ task: "old-task", id: "F3", severity: "P2", where: "src/a.ts:7", summary: "Падает на пробеле — see Spec: x" }, found("other", "F1", DAY)].map((f) => ({ date: DAY, ...f }));
  const text = sweepText("findings-sweep-2026-11-27", picked);
  assert.ok(text.startsWith("# findings-sweep-2026-11-27\n\nSweep: deferred findings\n"), text);
  assert.match(text, /\n## Goal\n\n\S/);
  assert.match(text, /class is at least T2/);
  assert.match(text, /Record nothing in the source tasks before the merge/);
  assert.match(text, /finding set <task> <F-id> closed/);
  assert.match(text, /finding set <task> <F-id> dismissed --reason "<why>"/);
  assert.ok(text.includes("\n## Findings\n\n- old-task F3 P2 src/a.ts:7 — Падает на пробеле — see Spec: x\n- other F1 P2 a.ts — s\n"), text);
  assert.equal(isSweep(text), true);
  assert.deepEqual(listedFindings(text), [{ task: "old-task", finding: "F3" }, { task: "other", finding: "F1" }]);
  assert.deepEqual(listedFindings("- a F1 P2 x — not under the heading\n"), []);
});
