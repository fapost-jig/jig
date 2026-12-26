// The stages of a task on the screen, and how long a stage usually takes (src/core/monitor/route.ts).

import assert from "node:assert/strict";
import { test } from "node:test";
import { stageRows, usualSeconds } from "../src/core/monitor/route.ts";
import { routeStages } from "../src/core/task/route.ts";
import { iso } from "./metrics-helpers.ts";

const none: ReadonlyMap<string, number> = new Map();
const route = (cls: string, depth = "full"): string[] => routeStages(cls, depth).split(", ");
const stage = (at: number, text: string): { at: string; event: "stage"; text: string } => ({ at: iso(at), event: "stage", text });
const short = (rows: ReturnType<typeof stageRows>): string[] => rows.map((r) => `${r.name} ${r.state}`);

test("the stages are the ones of the task's own class and depth, and the cursor stands on the one it is in", () => {
  assert.deepEqual(short(stageRows(route("T0"), [stage(0, "implement"), stage(60, "verify")], iso(90), none)), ["implement done", "verify now", "consolidate next"]);
  assert.deepEqual(short(stageRows(route("T2"), [stage(0, "analyze"), stage(60, "plan"), stage(90, "implement")], iso(100), none)), [
    "analyze done",
    "plan done",
    "implement now",
    "review next",
    "verify next",
    "consolidate next",
  ]);
  const t3 = stageRows(route("T3"), [stage(0, "discover"), stage(10, "design"), stage(20, "implement"), stage(30, "architecture-review")], iso(40), none);
  assert.equal(t3.find((r) => r.state === "now")?.name, "architecture review");
});

test("a stage the task passed with no record says so, and one that is not on its route is shown where it came", () => {
  const rows = stageRows(route("T1"), [stage(0, "implement"), stage(60, "review"), stage(90, "verify")], iso(100), none);
  assert.deepEqual(short(rows), ["analyze unrecorded", "implement done", "review done", "verify now", "consolidate next"]);
});

test("the time of a stage leaves out what came after a stop; a run that ended has no current stage", () => {
  const events = [stage(0, "implement"), { at: iso(600), event: "stop" as const, text: "a question" }];
  const rows = stageRows(route("T0"), events, iso(9000), none);
  assert.equal(rows.find((r) => r.name === "implement")?.seconds, 600);
  assert.equal(rows.find((r) => r.state === "now")?.name, "implement");
  const over = stageRows(route("T0"), [stage(0, "implement"), { at: iso(600), event: "end", text: "done" }], iso(9000), none);
  assert.deepEqual(short(over), ["implement done", "verify next", "consolidate next"]);
});

test("a task taken up again keeps what its runs before went through; the time between two runs is no stage's", () => {
  const event = (at: number, name: string, text = ""): { at: string; event: string; text: string } => ({ at: iso(at), event: name, text });
  const before = [event(0, "start"), stage(0, "analyze"), stage(60, "plan"), stage(90, "implement"), stage(200, "review"), event(230, "end")];
  const again = stageRows(route("T2"), [...before, event(1000, "start"), stage(1050, "implement")], iso(1100), none);
  assert.deepEqual(short(again), ["analyze done", "plan done", "implement now", "review next", "verify next", "consolidate next"]);
  assert.deepEqual(again.map((r) => r.seconds), [60, 30, 50, undefined, undefined, undefined]);
  const later = stageRows(route("T2"), [...before, event(1000, "start"), stage(1050, "implement"), stage(1100, "review")], iso(1110), none);
  assert.deepEqual(later.map((r) => r.seconds), [60, 30, 160, 10, undefined, undefined]);
});

test("a passed stage says how many times it was entered; marks with nothing between them are one time", () => {
  const event = (at: number, name: string, text = ""): { at: string; event: string; text: string } => ({ at: iso(at), event: name, text });
  // The journal of the task that asked for it: 40 minutes, then 12 more in a second run.
  const journal = [event(0, "start"), stage(0, "analyze"), stage(420, "plan"), stage(600, "implement"), stage(3000, "review"), event(4000, "repair"), stage(5100, "verify"), stage(5460, "consolidate"), event(5480, "end"), event(5700, "start"), event(5700, "runner", "subagent"), stage(5700, "implement"), event(5702, "repair"), stage(6420, "review")];
  const rows = stageRows(route("T2"), journal, iso(6500), none);
  assert.deepEqual(rows.map((r) => [r.name, r.seconds, r.rounds]), [["analyze", 420, undefined], ["plan", 180, undefined], ["implement", 3120, 2], ["review", 80, undefined], ["verify", undefined, undefined], ["consolidate", undefined, undefined]]);
  const twice = stageRows(route("T0"), [stage(0, "implement"), stage(60, "implement"), stage(90, "verify")], iso(100), none);
  assert.deepEqual([twice[0]?.seconds, twice[0]?.rounds], [90, undefined]);
});

test("the usual length is the median of the work, the wait for a person left out, and nothing is said of fewer than three records", () => {
  const row = (stage: string, seconds: number, person = 0): { stage: string; seconds: number; person: number } => ({ stage, seconds, person });
  // One of the runs waited two hours for an answer: with the wait counted, the median would be 900.
  const usual = usualSeconds([row("implement", 600), row("implement", 7900, 7200), row("implement", 900), row("verify", 60), row("verify", 70)]);
  assert.deepEqual([...usual], [["implement", 700]]);
  const rows = stageRows(route("T0"), [stage(0, "implement")], iso(60), usual);
  assert.deepEqual(rows.map((r) => r.usual), [700, undefined, undefined]);
});
