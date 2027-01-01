// The runs of tests of a task (src/core/monitor/runs.ts): what came of them, how many there were and how long they took in all.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Transcript } from "../src/core/monitor/follow.ts";
import type { Step } from "../src/core/monitor/follow.ts";
import { VerifyRuns, testRuns } from "../src/core/monitor/runs.ts";
import type { Check, Present, VerifyRun } from "../src/core/monitor/runs.ts";
import type { TestRuns } from "../src/core/monitor/snapshot.ts";
import { recordLines } from "../src/core/metrics/store.ts";
import { tmpDir } from "./helpers.ts";
import { coreCtx } from "./kit.ts";
import type { TestCtx } from "./kit.ts";
import { back, bash, ms, sentBack, told } from "./monitor-helpers.ts";

/** What `jig verify` recorded of a run that ended at `end`, after so many seconds. */
const recorded = (end: number, seconds: number, more: Partial<VerifyRun> = {}): VerifyRun => ({ at: ms(end - seconds), end: ms(end), run: "passed", passed: undefined, failed: 0, narrow: false, waited: 0, first: undefined, ...more });
const checking = (seconds: number): Check => ({ state: "runs", who: "jig verify", task: "T-1", where: "x", seconds, counts: undefined });

interface Scene extends Partial<Present> {
  readonly records?: readonly VerifyRun[];
  /** The agents are gone, and were last heard of then: nobody tells the end of what they left. */
  readonly gone?: number;
  /** How many of the agents, the last ones, are reviewers. */
  readonly reviewers?: number;
}

/** The row of tests of a task on which agents with these transcripts worked. */
function runsOf(t: TestCtx, agents: ReadonlyArray<readonly string[]>, { records = [], gone, reviewers = 0, ...present }: Scene = {}): TestRuns {
  const dir = tmpDir(t);
  const transcripts = agents.map((lines, i) => {
    const file = path.join(dir, `${i}.jsonl`);
    fs.writeFileSync(file, [told(0, "Go"), ...lines].map((l) => `${l}\n`).join(""));
    const tr = new Transcript(file, i === 0);
    tr.read();
    return tr;
  });
  const of = (some: readonly Transcript[]): Step[] => some.flatMap((tr) => [...tr.testRuns, ...tr.running().filter((s) => s.test)]);
  const steps = of(transcripts);
  const own = agents.length - reviewers;
  const lost = new Map(gone === undefined ? [] : steps.filter((s) => s.end === undefined).map((s): [Step, number] => [s, ms(gone)]));
  return testRuns({ steps: of(transcripts.slice(0, own)), reviewed: of(transcripts.slice(own)), recorded: records, lost, verifies: steps.filter((s) => s.verify !== false) }, { check: undefined, whole: false, waits: present.check !== undefined, changed: undefined, slept: [], now: ms(1000) / 1000, ...present });
}

const ran = (at: number, end: number, id: string, command = "npm test"): string[] => [bash(at, id, command, "Tests it"), back(end, id, "ℹ pass 7\nℹ fail 0")];

test("the time of the tests is that of all the runs together, each moment once, the one that goes on included", (t) => {
  const seconds = (agents: ReadonlyArray<readonly string[]>, scene?: Scene): number => runsOf(t, agents, scene).seconds;
  const two = [...ran(100, 160, "b1"), ...ran(200, 230, "b2")];
  assert.equal(seconds([two]), 90, "one after another");
  assert.equal(seconds([two, ran(130, 210, "h1")]), 130, "two at once");
  assert.equal(seconds([[...two, bash(900, "b3", "npm test", "Tests it")]]), 190, "one goes on");
  assert.equal(seconds([[...two, bash(900, "b3", "npm test", "Tests it")]], { now: ms(1100) / 1000 }), 290, "and the time grows with it");
  // The machine slept in the middle of a run.
  assert.equal(seconds([ran(100, 900, "b1")], { slept: [{ at: ms(200), end: ms(800) }] }), 200);
  // The agent is gone: up to when it was last heard of.
  const left = runsOf(t, [[...two, bash(300, "b3", "npm test", "Tests it"), sentBack(301, "b3", "p1")]], { gone: 350 });
  assert.deepEqual([left.seconds, left.runs, left.running, left.last?.at], [140, 3, undefined, ms(230)]);
});

test("the wait of `jig verify` for the clone is no time of tests: of one that ended, one that goes on and one that still waits", (t) => {
  const verify = bash(100, "v1", "jig verify", "Checks it");
  const seconds = (agents: ReadonlyArray<readonly string[]>, scene?: Scene): number => runsOf(t, agents, scene).seconds;
  assert.equal(seconds([[verify, back(400, "v1", "")]], { records: [recorded(400, 300, { waited: 120_000 })] }), 180);
  assert.equal(seconds([[verify]], { check: checking(250) }), 250);
  assert.equal(seconds([[verify]], { waits: true }), 0);
  assert.equal(seconds([[verify]]), 900, "none waits in this clone");
  // One that no step is known of: a script started it.
  assert.equal(seconds([], { records: [recorded(400, 300, { waited: 120_000 })] }), 180);
  // Its agent handed over before the end: the record knows it, and what came of it.
  const left = runsOf(t, [[verify, sentBack(101, "v1", "p1")]], { gone: 120, records: [recorded(400, 300, { passed: 9 })] });
  assert.deepEqual([left.seconds, left.runs, left.last], [300, 1, { at: ms(400), verdict: { passed: 9, failed: 0 }, run: "passed" }]);
  // The runtime cut the command off while it waited; the check went on by itself, and its record ends long after the step.
  const cut = back(700, "v1", "Exit code 143\nCommand timed out after 10m 0s\njig: verify: another run holds this clone (in /x, started 3m ago); waiting for it", undefined, true);
  const went = runsOf(t, [[verify, cut]], { records: [recorded(1395, 1293, { waited: 1_242_000, passed: 9 })], waits: true, now: ms(2000) / 1000 });
  assert.deepEqual([went.seconds, went.runs, went.last], [51, 1, { at: ms(1395), verdict: { passed: 9, failed: 0 }, run: "passed" }]);
  // Of a reviewer's that was cut off so, what came of the check is no word on the task either.
  const theirs = runsOf(t, [ran(20, 60, "b1"), [verify, cut]], { reviewers: 1, records: [recorded(1395, 1293, { waited: 1_242_000, run: "failed", passed: 9, failed: 1 })], waits: true, now: ms(2000) / 1000 });
  assert.deepEqual([theirs.seconds, theirs.runs, theirs.last?.at, theirs.last?.run], [91, 1, ms(60), "passed"]);
});

test("of the runs those are told apart that checked the whole task, by what `jig verify` recorded, or by its command where it recorded nothing", (t) => {
  const narrow = { narrow: true };
  const verify = (command: string, end = 400): string[] => [bash(100, "v1", command, "Checks it"), back(end, "v1", "")];
  const CASES: ReadonlyArray<readonly [string, readonly string[], Scene, number, number]> = [
    ["tests by themselves", ran(20, 60, "b1"), {}, 1, 0],
    ["the whole task", verify("jig verify"), { records: [recorded(400, 300)] }, 1, 1],
    ["the files it was told", verify("jig verify --files a"), { records: [recorded(400, 300, narrow)] }, 1, 0],
    ["a script says nothing of it, and the record does", verify("npm test; sh -c 'jig verify --files a'; jig verify"), { records: [recorded(200, 50, narrow), recorded(399, 100)] }, 1, 1],
    ["cut off: its command says it", [bash(100, "v1", "jig verify", "Checks it"), back(400, "v1", "Exit code 143\nRESULT shell: pass", undefined, true)], { waits: true }, 1, 1],
    ["the tests before it failed, and it never began", verify("npm test && jig verify"), {}, 1, 0],
    ["the tests before it go on", [bash(100, "v1", "npm test && jig verify", "Checks it")], {}, 1, 0],
    ["the tests before it are over, and it goes on", [bash(100, "v1", "npm test && jig verify", "Checks it")], { check: checking(90), whole: true }, 1, 1],
    ["the files it was told stand in a variable", verify("jig verify $FILES"), { records: [recorded(400, 300, narrow)] }, 1, 0],
    ["seen to run beside others and then stopped", verify("npm test; jig verify"), { records: [recorded(390, 100, { narrow: undefined, run: "not finished" })] }, 1, 1],
    ["nobody known ran them", [], { records: [recorded(200, 50), recorded(300, 50, narrow), recorded(400, 50, narrow)] }, 3, 1],
    ["one goes on, of the whole task", [...ran(20, 60, "b1"), bash(900, "v1", "jig verify", "Checks it")], { check: checking(90), whole: true }, 2, 1],
    ["one goes on, of what is not known", ran(20, 60, "b1"), { check: checking(90) }, 2, 0],
  ];
  for (const [what, lines, scene, runs, whole] of CASES) {
    const x = runsOf(t, [lines], scene);
    assert.deepEqual([x.runs, x.whole], [runs, whole], what);
  }
});

test("a `jig verify` that left no record counts from where its output shows that the checks began, and else not at all", (t) => {
  const seconds = (printed: string, command = "jig verify"): number => runsOf(t, [[bash(100, "v1", command, "Checks it"), back(700, "v1", `Exit code 143\n${printed}`, undefined, true)]], { waits: true }).seconds;
  const held = "jig: verify: another run holds this clone (in /x, started 3m ago); waiting for it\n";
  assert.equal(seconds(held), 0);
  assert.equal(seconds(`${held}jig: verify: still waiting (9m)\n`), 0);
  assert.equal(seconds(""), 0);
  // One that was refused stands for nothing either: the run before it is still the last.
  const refused = runsOf(t, [[...ran(20, 60, "b1"), bash(100, "v1", "jig verify --files a b", "Checks it"), back(225, "v1", "Exit code 1\njig: error: verify: unknown argument: b", undefined, true)]], { waits: true });
  assert.deepEqual([refused.seconds, refused.runs, refused.last?.at, refused.last?.run], [40, 1, ms(60), "passed"]);
  assert.equal(seconds(`${held}verify: waited 8m for the run in /x\n`), 120);
  assert.equal(seconds(`${held}verify: waited 8m for the run in /x\njig: verify: another run holds the environment app (in /y, started 1m ago); waiting for it\n`), 0);
  assert.equal(seconds("RESULT shell: pass\n"), 600);
  assert.equal(seconds("ℹ pass 7\nℹ fail 0\n"), 600);
});

test("tests that a command ran beside `jig verify` count though its output went to a file or it was cut off, but for the wait it tells of", (t) => {
  const row = (command: string, code: number, printed = ""): unknown[] => {
    const x = runsOf(t, [[...ran(20, 60, "b0"), bash(100, "v1", command, "Checks it"), back(600, "v1", `Exit code ${code}\n${printed}`, undefined, true)]], { waits: true });
    return [x.seconds, x.runs, x.last?.at, x.last?.run];
  };
  // The tests were red, and `jig verify` never began.
  assert.deepEqual(row("npm test > log 2>&1 && jig verify", 1), [540, 2, ms(600), undefined]);
  assert.deepEqual(row("npm test > log; jig verify > log2", 143), [540, 2, ms(600), "not finished"]);
  // It was not cut off and left no record: it was refused, and the others ran.
  assert.deepEqual(row("jig verify --files a b; npm test > log", 1), [540, 2, ms(600), undefined]);
  // Cut off, and `jig verify` came first: it may have waited to the end.
  assert.deepEqual(row("jig verify > log; npm test", 143), [40, 1, ms(60), "passed"]);
  const held = "jig: verify: another run holds this clone (in /x, started 3m ago); waiting for it\n";
  assert.deepEqual(row("npm test > log; jig verify", 143, `${held}jig: verify: still waiting (1m)\njig: verify: still waiting (7m)\n`), [120, 2, ms(600), "not finished"]);
  assert.deepEqual(row("npm test > log; jig verify", 143, `${held}jig: verify: still waiting (7m)\nverify: waited 8m for the run in /x\n`), [60, 2, ms(600), "not finished"]);
});

test("a check that was seen to run and left no record is one that was stopped, once it is over and could have written it", (t) => {
  const tr = new Transcript(path.join(tmpDir(t), "a.jsonl"), true);
  fs.writeFileSync(tr.file, [told(0, "Go"), bash(100, "v1", "jig verify", "Checks it"), back(700, "v1", "Exit code 143", undefined, true)].map((l) => `${l}\n`).join(""));
  tr.read();
  const runs = new VerifyRuns(coreCtx(tmpDir(t)));
  const stopped = (now: number, id = "T-1"): unknown[] => runs.stopped(id, ms(now), tr.testRuns, new Map()).map((r) => [r.at, r.end, r.run]);
  for (const now of [130, 690]) runs.saw("x", "T-1", ms(110), ms(now));
  assert.deepEqual(stopped(690), [], "it still runs");
  assert.deepEqual([stopped(702), stopped(702, "T-2")], [[[ms(110), ms(690), "not finished"]], []]);
  // The command was cut off, and the check went on without it.
  runs.saw("x", "T-1", ms(110), ms(720));
  assert.deepEqual([stopped(725).length, stopped(731).length], [0, 1]);
});

test("another task's short run that went beside a check does not hide that the check was stopped", (t) => {
  const ctx = coreCtx(tmpDir(t));
  const runs = new VerifyRuns(ctx);
  const ran = (task: string): void => {
    recordLines(ctx, [{ kind: "verify_run", fields: { at: `${new Date(ms(200)).toISOString().slice(0, 19)}Z`, task, result: "pass", code: 0, seconds: 30, seconds_waiting: 0, checked: true, scope: "files" } }]);
  };
  runs.saw("x", "T-1", ms(110), ms(690), true);
  ran("T-2");
  assert.deepEqual(runs.stopped("T-1", ms(720), [], new Map()).map((r) => r.run), ["not finished"]);
  ran("T-1");
  assert.deepEqual(runs.stopped("T-1", ms(720), [], new Map()), [], "its own record tells of it");
});

test("a later check in a process of the same id is another one", (t) => {
  const runs = new VerifyRuns(coreCtx(tmpDir(t)));
  runs.saw("x", "T-1", ms(100), ms(200), true);
  runs.saw("x", "T-1", ms(110), ms(190), true);
  runs.saw("x", "T-1", ms(300), ms(400), true);
  assert.deepEqual(runs.stopped("T-1", ms(500), [], new Map()).map((r) => [r.at, r.end]), [[ms(100), ms(200)], [ms(300), ms(400)]]);
});

test("of several checks in one command that passed, one that left no record leaves open how it ended", (t) => {
  const last = (more: readonly VerifyRun[]): unknown => runsOf(t, [[bash(100, "v1", "for f in a b; do jig verify --files $f; done", "Checks it"), back(400, "v1", "")]], { waits: true, records: [recorded(200, 90), ...more] }).last?.run;
  assert.deepEqual([last([]), last([recorded(400, 90, { run: undefined })])], ["passed", undefined]);
});

test("a command that runs `jig verify` and other tests counts while it goes on for as long as it is known not to wait", (t) => {
  const seconds = (command: string, scene: Scene): number => runsOf(t, [[bash(100, "b1", command, "Checks it")]], { waits: true, ...scene }).seconds;
  assert.equal(seconds("jig verify --files a; npm test", {}), 0);
  assert.equal(seconds("jig verify --files a; npm test", { check: checking(50) }), 50);
  assert.equal(seconds("jig verify --files a; npm test", { records: [recorded(400, 290, { waited: 200_000 })] }), 700);
  assert.equal(seconds("npm test; jig verify", {}), 900);
  // Some of several checks are over: the command goes on, and nothing of it is the last run yet.
  const some = runsOf(t, [[...ran(20, 60, "b0"), bash(100, "b1", "for f in a b; do jig verify --files $f; done", "Checks it")]], { waits: true, check: checking(50), records: [recorded(400, 290, { waited: 200_000 })] });
  assert.deepEqual([some.seconds, some.runs, some.running?.seconds, some.last?.at], [180, 2, 50, ms(60)]);
  assert.equal(seconds("npm test; jig verify", { check: checking(50) }), 900);
  // Another run took the clone meanwhile: up to then it was the tests, after it the wait may have begun.
  assert.equal(seconds("npm test; jig verify", { held: ms(400) }), 300);
  assert.equal(seconds("npm test; jig verify", { held: ms(50) }), 900, "held before it began: nothing says how long the tests took");
});

test("the time of the present run has neither the sleep of the machine nor the wait in it", (t) => {
  const now = (agents: ReadonlyArray<readonly string[]>, scene: Scene): unknown[] => {
    const x = runsOf(t, agents, scene);
    return [x.seconds, x.running?.seconds, x.runs];
  };
  const slept = [{ at: ms(200), end: ms(29_900) }];
  assert.deepEqual(now([[bash(100, "b1", "npm test", "Tests it")]], { slept, now: ms(30_000) / 1000 }), [200, 200, 1]);
  assert.deepEqual(now([[bash(100, "v1", "jig verify", "Checks it")]], { slept, check: checking(29_850), now: ms(30_000) / 1000 }), [150, 150, 1]);
  // One that waits for its turn is no run yet.
  assert.deepEqual(now([[...ran(100, 160, "b1"), bash(300, "v1", "jig verify", "Checks it")]], { waits: true }), [60, undefined, 1]);
});

test("the record of `jig verify` says how it ended, whatever its command ends with, and nothing of another run beside it", (t) => {
  const row = (command: string, printed: string, record?: Partial<VerifyRun>): string => {
    const { last } = runsOf(t, [[bash(80, "b1", command, "Checks it"), back(171, "b1", printed)]], { records: record === undefined ? [] : [recorded(170, 90, record)] });
    return `${last?.verdict === undefined ? "" : `${last.verdict.passed}/${last.verdict.failed} `}${last?.run ?? "not known"}`;
  };
  assert.equal(row("jig verify | tail", "", {}), "passed");
  assert.equal(row("jig verify | tail", "", { run: "failed", passed: 5 }), "5/0 failed");
  assert.equal(row("jig verify", "", { run: "not finished", passed: 5 }), "5/0 not finished");
  const beside = "jig verify --files a | tail -3; php artisan test --filter Foo | head -20";
  const green = { passed: 3 };
  assert.equal(row(beside, "   FAILED  Tests\\ATest > it works", green), "3/0 failed");
  assert.equal(row(`docker exec app bash -lc '${beside}'`, "words", green), "3/0 not known");
  // The tests beside it all passed, and so did it by its record; without that nobody knows of it.
  assert.equal(row(beside, "OK (3 tests, 5 assertions)", green), "3/0 passed");
  assert.equal(row(beside, "OK (3 tests, 5 assertions)"), "3/0 not known");
  // A command whose exit status is not that of its tests: passed is what their summary says, if it says that none failed.
  assert.equal(row("npm test | tail -5", "ℹ pass 7\nℹ fail 0"), "7/0 passed");
});
