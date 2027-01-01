// The stages of a task on the screen, and how long a stage usually takes (src/core/monitor/route.ts).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { workOf } from "../src/core/monitor/doing.ts";
import { Transcript } from "../src/core/monitor/follow.ts";
import { stageRows, usualSeconds } from "../src/core/monitor/route.ts";
import { routeStages } from "../src/core/task/route.ts";
import { tmpDir } from "./helpers.ts";
import { T0, iso } from "./metrics-helpers.ts";
import { back, bash, endTurn, over, sentBack, told, use } from "./monitor-helpers.ts";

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
  assert.deepEqual(again.map((r) => r.seconds), [60, 30, 160, undefined, undefined, undefined]);
  assert.equal(again[2]?.round, 50);
  const later = stageRows(route("T2"), [...before, event(1000, "start"), stage(1050, "implement"), stage(1100, "review")], iso(1110), none);
  assert.deepEqual(later.map((r) => r.seconds), [60, 30, 160, 40, undefined, undefined]);
});

test("a passed stage says how many times it was entered; marks with nothing between them are one time", () => {
  const event = (at: number, name: string, text = ""): { at: string; event: string; text: string } => ({ at: iso(at), event: name, text });
  // The journal of the task that asked for it: 40 minutes, then 12 more in a second run.
  const journal = [event(0, "start"), stage(0, "analyze"), stage(420, "plan"), stage(600, "implement"), stage(3000, "review"), event(4000, "repair"), stage(5100, "verify"), stage(5460, "consolidate"), event(5480, "end"), event(5700, "start"), event(5700, "runner", "subagent"), stage(5700, "implement"), event(5702, "repair"), stage(6420, "review")];
  const rows = stageRows(route("T2"), journal, iso(6500), none);
  assert.deepEqual(rows.map((r) => [r.name, r.seconds, r.rounds]), [["analyze", 420, undefined], ["plan", 180, undefined], ["implement", 3120, 2], ["review", 1080, 2], ["verify", undefined, undefined], ["consolidate", undefined, undefined]]);
  assert.equal(rows[3]?.round, 80, "the round it is in is told apart");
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

test("a stage takes as long as somebody worked in it: a long command, a check in the background and a helper are work, a night is not", (t) => {
  const dir = tmpDir(t);
  const HOUR = 3600;
  /** The seconds of `implement`, entered at 0, for these transcripts at `now`; `partly`: of somebody else there is none. */
  const took = (now: number, transcripts: ReadonlyArray<readonly string[]>, partly = false): number | undefined => {
    const work = transcripts.flatMap((lines, i) => {
      const file = path.join(dir, `${i}.jsonl`);
      fs.writeFileSync(file, lines.map((l) => `${l}\n`).join(""));
      const tr = new Transcript(file, i === 0);
      tr.read();
      return workOf({ t: tr, over: false }, T0 + now);
    });
    return stageRows(route("T0"), [stage(0, "implement")], iso(now), none, { work: work.sort((a, b) => a.at - b.at), partly })[0]?.seconds;
  };
  // A command of 40 minutes that has ended, and one that still runs.
  assert.equal(took(2500, [[told(0, "Go"), bash(10, "b1", "make"), back(2410, "b1"), endTurn(2420)]]), 2420);
  assert.equal(took(2500, [[told(0, "Go"), bash(10, "b1", "make")]]), 2500);
  // A check in the background goes on after the turn; the hour after it is nobody's.
  const check = [told(0, "Go"), bash(10, "b1", "npm test"), sentBack(11, "b1", "p1"), endTurn(20)];
  assert.equal(took(1500, [check]), 1500);
  assert.equal(took(HOUR + 1800, [[...check, told(1800, over("p1")), endTurn(1810)]]), 1810);
  // The helper works while its session waits, each moment counted once.
  const lead = [told(0, "Go"), use(5, "u1", "Agent", {}), sentBack(6, "u1", "p0"), endTurn(10), told(1300, over("p0")), endTurn(1310)];
  const helper = [told(6, "Look"), bash(20, "h1", "make"), back(1290, "h1"), endTurn(1295)];
  assert.equal(took(2 * HOUR, [lead, helper]), 1310);
  // The night between two turns.
  assert.equal(took(15 * HOUR, [[told(0, "Go"), endTurn(100), told(15 * HOUR - 60, "Go on")]]), 160);
  // A turn that did not end and goes silent does not make the stage grow, from the last thing it wrote; until ten minutes have passed it may be writing.
  const silent = [told(0, "Go"), bash(10, "b1", "make"), back(100, "b1")];
  assert.deepEqual([took(400, [silent]), took(700, [silent]), took(5 * HOUR, [silent])], [400, 100, 100]);
  // Where nobody is seen in the stage and somebody's transcript is missing, the journal's time is all there is.
  assert.deepEqual([took(300, [[]], true), took(300, [[]])], [300, 0]);
});

test("a review stands while what it found is mended, and goes on when a reviewer begins anew", () => {
  const repair = { at: iso(100), event: "repair", text: "one" };
  const review = (now: number, reviews: readonly number[]): unknown[] => {
    const r = stageRows(route("T2"), [stage(0, "review"), repair], iso(now), none, { reviews: reviews.map((x) => (T0 + x) * 1000) }).find((x) => x.name === "review");
    return [r?.state, r?.seconds, r?.mending ?? false];
  };
  assert.deepEqual(review(900, [5]), ["now", 100, true]);
  assert.deepEqual(review(900, [5, 700]), ["now", 300, false]);
});

test("after a repair a review is a new round, with its own time from the first reviewer on, also where the stage is marked anew", () => {
  const span = (at: number, end: number) => ({ at: (T0 + at) * 1000, end: (T0 + end) * 1000 });
  const repair = (at: number) => ({ at: iso(at), event: "repair", text: "one" }) as const;
  const review = (now: number, events: Parameters<typeof stageRows>[1], ...work: ReturnType<typeof span>[]): unknown[] => {
    const r = stageRows(route("T2"), [stage(0, "implement"), stage(100, "review"), ...events], iso(now), none, { work, reviewing: work, reviews: work.map((s) => s.at) }).find((x) => x.name === "review");
    return [r?.rounds ?? 1, r?.round, r?.seconds, r?.mending ?? false];
  };
  const first = span(110, 200);
  assert.deepEqual(review(250, [repair(210)], first), [1, undefined, 90, true]);
  assert.deepEqual(review(302, [repair(210)], first, span(300, 302)), [2, 2, 92, false]);
  assert.deepEqual(review(302, [repair(210), stage(290, "review")], first, span(300, 302)), [2, 2, 92, false]);
  // Two reviewers of one round, then the next repair.
  assert.deepEqual(review(450, [repair(210), repair(400)], first, span(300, 380), span(310, 390)), [2, 90, 180, true]);
  assert.deepEqual(review(450, [repair(210), repair(400)], first, span(300, 380), span(440, 450)), [3, 10, 180, false]);
  assert.deepEqual(review(450, [repair(210), stage(400, "verify")], first, span(300, 380)), [2, undefined, 170, false]);
  // The files are written in another stage between the two.
  assert.deepEqual(review(450, [repair(210), stage(211, "implement"), stage(400, "review")], first, span(410, 450)), [2, 40, 130, false]);
});

test("a review takes as long as its reviewers work, and stands while there is none; where they are not known it is as any other stage", () => {
  const span = (at: number, end: number) => ({ at: (T0 + at) * 1000, end: (T0 + end) * 1000 });
  const review = (now: number, reviewing: ReturnType<typeof span>[] | undefined, events = [stage(0, "implement"), stage(100, "review")]): unknown[] => {
    const r = stageRows(route("T2"), events, iso(now), none, { work: [span(0, now)], reviewing }).find((x) => x.name === "review");
    return [r?.state, r?.seconds, r?.away !== undefined];
  };
  assert.deepEqual(review(400, undefined), ["now", 300, false]);
  assert.deepEqual(review(400, []), ["now", undefined, true]);
  // One that ended before the stage was marked is of the review before.
  assert.deepEqual(review(400, [span(20, 90)]), ["now", undefined, true]);
  assert.deepEqual(review(400, [span(150, 400)]), ["now", 250, false]);
  assert.deepEqual(review(900, [span(150, 400), span(300, 450)]), ["now", 300, true]);
  const over = [stage(0, "implement"), stage(100, "review"), stage(500, "verify")];
  assert.deepEqual([review(900, [span(150, 450)], over), review(900, [], over)], [["done", 300, false], ["done", 400, false]], "one that had none was somebody's own");
});

test("an approved gate the task is past is done, and without the approval it is unrecorded", () => {
  const route = routeStages("T3", "full").split(", ");
  const events = [
    { at: iso(0), event: "stage", text: "discover" },
    { at: iso(10), event: "stage", text: "design" },
    { at: iso(20), event: "stage", text: "implement" },
  ];
  const gate = (value: string): string | undefined => stageRows(route, events, iso(30), new Map(), { gate: value }).find((r) => r.name === "human gate")?.state;
  assert.equal(gate("approved"), "done");
  assert.equal(gate(""), "unrecorded");
});
