// The states `jig monitor` can be opened in, each with what NOW, the stages and the row of tests must say. The picture is drawn from
// records like the ones the runtime and Jig leave, by the code the command runs, and read as a person reads it.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { recordLines } from "../src/core/metrics/store.ts";
import { paint } from "../src/core/monitor/cells.ts";
import { picture } from "../src/core/monitor/screen.ts";
import { folderOf } from "../src/core/monitor/sessions.ts";
import { coreCtx, writeFile } from "./kit.ts";
import type { TestCtx } from "./kit.ts";
import { T0, iso, touch, writeMain, writeSub } from "./metrics-helpers.ts";
import { back, bash, endTurn, over, sentBack, told, use } from "./monitor-helpers.ts";
import { Looker, begin, mark } from "./monitor-project.ts";

/** What the panels say, without their frames: the lines of NOW, then what each row of the task says, and the lines under it all. */
async function seen(l: Looker): Promise<{ now: string[]; rows: Record<string, string>; steps: string[]; all: string }> {
  const lines = picture(await l.look(), { view: "panels", width: 118, height: undefined, colour: false, utf8: false }).lines.map((x) => paint(x, false));
  const now: string[] = [];
  const rows: Record<string, string> = {};
  const steps: string[] = [];
  let box = "";
  for (const line of lines) {
    const title = /^\+- (.+?) -+/.exec(line)?.[1];
    if (title !== undefined) box = title;
    const inside = /^\| (.*?) *\|$/.exec(line)?.[1]?.replace(/ {2,}/g, " ");
    if (inside === undefined || title !== undefined) continue;
    if (box === "NOW") now.push(inside);
    else if (/^LAST (\d+ )?STEPS?/.test(box)) steps.push(inside);
    else {
      const m = /^(\S) (tests|analyze|plan|implement|review|verify|consolidate) ?(.*)$/.exec(inside);
      if (m !== null) rows[`${box === "T-1" || Object.keys(rows).length < 7 ? "" : `${box} `}${m[2]}`] = `${m[1]} ${m[3]}`.trim();
    }
  }
  return { now, rows, steps, all: lines.join("\n") };
}

/** The session's own transcript where the runtime keeps it: in the folder of the directory it was started in. */
function session(l: Looker, id: string, dir: string, lines: readonly string[]): string {
  const project = path.join(l.tr.config, "projects", folderOf(dir));
  fs.mkdirSync(project, { recursive: true });
  return writeMain({ ...l.tr, project }, [JSON.stringify({ type: "user", timestamp: iso(0), cwd: dir, message: { role: "user", content: "Go" } }), ...lines], id);
}

/** The task T-1 is over: nothing of it is in progress. */
const closed = (t: TestCtx, opts: ConstructorParameters<typeof Looker>[1] = {}): Looker => {
  const l = new Looker(t, opts);
  writeFile(l.root, ".ai/workspace/tasks/T-1/state", "task_id: T-1\nclass: T2\nstatus: consolidated\nbranch: task/T-1\nbase_branch: main\n");
  return l;
};

const ended = (l: Looker, at: number): void => fs.appendFileSync(path.join(l.root, ".ai/workspace/tasks/T-1/autopilot"), `${iso(at)}\tend\tready to ship\n`);
/** What `jig verify` leaves when it ends. */
const verified = (l: Looker, at: number, result: string, tests: { passed: number; failed: number } | undefined, more: Record<string, unknown> = {}): void =>
  void recordLines({ ...coreCtx(l.root), clock: { epoch: () => T0 + at } }, [{ kind: "verify_run", fields: { task: "T-1", result, code: 0, seconds: 90, tests_passed: tests?.passed ?? null, tests_failed: tests?.failed ?? null, ...more } }]);
test("no task in progress and nobody at work: nothing is running, and what was last", async (t) => {
  const l = closed(t);
  session(l, "sess-9", l.root, [bash(10, "b1", "make", "Builds it"), back(20, "b1"), endTurn(30)]);
  const s = await seen(l);
  assert.deepEqual(s.now, ["Nothing is running. Last activity 1m ago: jig task autopilot."]);
  // The session's turn is over: that it waits is said for a while, then nothing of it.
  assert.match(s.all, /waiting for you/);
  l.now = 700;
  assert.match((await seen(l)).all, /No task is in progress\./);
});

test("no task in progress and a session at work: it is shown with the agents it started, and only those of this clone", async (t) => {
  const l = closed(t);
  const titled = (customTitle: string): string => JSON.stringify({ type: "custom-title", customTitle });
  session(l, "sess-9", l.root, [titled("Tidy up"), use(20, "u1", "Agent", { description: "Asks around" }), sentBack(21, "u1", "p0"), bash(100, "b1", "make", "Builds it")]);
  writeSub({ ...l.tr, project: path.join(l.tr.config, "projects", folderOf(l.root)) }, "a1", "u1", [told(22, "Ask"), bash(150, "h1", "grep x", "Searches")], "sess-9");
  // One started below the root is of the clone too; one of a directory whose name only begins like it is not, nor is one long silent.
  session(l, "sess-8", path.join(l.root, "docs"), [titled("The docs"), bash(170, "b1", "make docs", "Builds the docs")]);
  session(l, "sess-7", `${l.root}-other`, [bash(170, "b1", "make", "Builds another project")]);
  touch(session(l, "sess-6", l.root, [bash(1, "b1", "make", "Left long ago")]), -90_000);
  let s = await seen(l);
  assert.deepEqual(s.now.toSorted(), ["* helper 30s Tidy up: Searches", "* main 10s The docs: Builds the docs", "* main 2m Tidy up: in background: Asks around", "* main 1m Tidy up: Builds it"].toSorted());
  // A session that was closed in the middle of a step works no more, by the record of its end.
  writeFile(l.root, ".ai/runtime/taken/T-1/sess-8", `checkout: ${l.root}\nended: ${iso(178)}\n`);
  s = await seen(l);
  assert.doesNotMatch(s.all, /Builds the docs/);
});

test("an ordinary task the main session works on: the session is its agent, the stages are its marks", async (t) => {
  const l = new Looker(t);
  fs.rmSync(path.join(l.root, ".ai/workspace/tasks/T-1/autopilot"));
  writeFile(l.root, ".ai/workspace/tasks/T-1/state", "task_id: T-1\nclass: T2\nstatus: active\nbranch: task/T-1\nbase_branch: main\n");
  writeFile(l.root, ".ai/workspace/tasks/T-1/stages", `${iso(0)}\tstage\tanalyze\n${iso(60)}\tstage\timplement\n`);
  writeMain(l.tr, [told(0, "Go"), bash(1, "m1", "jig context resolve --task T-1 --stage analyze", "Enters it"), back(2, "m1"), bash(70, "b1", "npm test", "Runs the tests"), back(80, "b1", "ℹ pass 7\nℹ fail 0"), bash(100, "b2", "make", "Builds it")]);
  const s = await seen(l);
  assert.deepEqual(s.now, ["* agent 1m Builds it"]);
  assert.deepEqual([s.rows["analyze"], s.rows["plan"], s.rows["implement"], s.rows["review"]], ["+ 1m", "? not recorded", "> 2m", "."]);
  assert.match(s.rows["tests"] ?? "", /^\+ 1 run, last \d\d:\d\d: 7 passed$/);
});

/** A coordinating session that marked the task before its run, and the agent it started for the run. */
function coordinated(l: Looker, lead: readonly string[], agent: readonly string[]): void {
  writeMain(l.tr, [told(-90, "Go"), bash(-80, "m0", "jig context resolve --task T-1 --stage analyze", "Reads"), back(-79, "m0"), use(-5, "u1", "Agent", { description: "Runs the task" }), back(-4, "u1", "started", { agentId: "a1" }), ...lead]);
  writeSub(l.tr, "a1", "u1", [told(0, "Run it"), mark(1, "m1"), back(2, "m1"), ...agent]);
}

test("a run in a subagent with the coordinator at work beside it: one is the agent, the other is main", async (t) => {
  const l = new Looker(t);
  // It writes the task's documents, which does not make the task its own.
  coordinated(l, [bash(160, "c1", "jig task artifact append T-1 task --from /x", "Writes down the answer")], [bash(100, "b1", "make", "Builds it")]);
  assert.deepEqual((await seen(l)).now, ["* agent 1m Builds it", "* main 20s Writes down the answer"]);
});

test("the run ended and its agent still writes: it is the agent, with the task named and without", async (t) => {
  const l = new Looker(t);
  coordinated(l, [bash(160, "c1", "jig task artifact append T-1 task --from /x", "Writes down the answer")], [bash(150, "b1", "make", "Tidies up")]);
  ended(l, 140);
  writeFile(l.root, ".ai/workspace/tasks/T-1/state", "task_id: T-1\nclass: T2\nstatus: ready\nbranch: task/T-1\nbase_branch: main\nautopilot: done\n");
  // Its session is found through the folder of the clone here, for no task is on the screen.
  fs.cpSync(l.tr.project, path.join(l.tr.config, "projects", folderOf(l.root)), { recursive: true });
  fs.rmSync(l.tr.project, { recursive: true });
  let s = await seen(l);
  assert.deepEqual(s.now, ["* main 20s Writes down the answer", "* agent 30s Tidies up"]);
  // The task has left the screen; the session that still works is there by itself, and NOW says no task beside it either.
  assert.doesNotMatch(s.all, /^\+- T-1 /m);
  assert.match(s.all, /no task \| last 2 steps/);
  const one = l.named("T-1");
  s = await seen(one);
  assert.deepEqual(s.now, ["* agent 30s Tidies up", "* main 20s Writes down the answer"]);
  assert.deepEqual([s.rows["analyze"], s.rows["implement"], s.rows["review"]], ["+ 1m", "+ 1m", "."]);
  assert.deepEqual(s.steps.map((x) => x.slice(6)), ["Marks the stage", "Tidies up"]);
});

test("the run ended and its agent is gone: nothing runs, for the clone and for the task, and what it did stays", async (t) => {
  const l = new Looker(t);
  coordinated(l, [endTurn(150)], [bash(70, "b1", "npm test", "Runs the tests"), back(80, "b1", "ℹ pass 7\nℹ fail 1"), use(139, "e", "SubagentHandback", {})]);
  ended(l, 140);
  assert.match((await seen(l)).now.join(), /^Nothing is running\. Last activity /);
  const s = await seen(l.named("T-1"));
  assert.match(s.now.join(), /^Nothing is running for T-1\. Last activity /);
  assert.equal(s.rows["implement"], "+ 1m");
  assert.match(s.rows["tests"] ?? "", /^! 1 run, last \d\d:\d\d: 7 passed, 1 failed$/);
});

test("only a step in the background: it is what runs, and the task does not wait for the person", async (t) => {
  const l = new Looker(t);
  writeMain(l.tr, [told(0, "Go"), mark(1, "m1"), back(2, "m1"), bash(100, "b1", "npm test", "Runs the tests"), sentBack(101, "b1", "p1"), endTurn(110)]);
  const s = await seen(l);
  assert.deepEqual(s.now, ["* agent 1m in background: test: Runs the tests"]);
  assert.equal(s.rows["tests"], "> 1m run 1");
  assert.doesNotMatch(s.all, /waiting for you/);
});

test("`jig verify` in the background: its count while it runs, its own record once it ended", async (t) => {
  const NOW = T0 + 180;
  const l = new Looker(t, { busyIo: { now: () => NOW, pid: 1, alive: (p) => p === 77, sleep: () => Promise.resolve(), every: () => () => undefined } });
  const lines = [told(0, "Go"), mark(1, "m1"), back(2, "m1"), bash(80, "b1", "time jig verify > /x/verify.log 2>&1", "Checks it all"), sentBack(81, "b1", "p1")];
  writeMain(l.tr, lines);
  const busy = path.join(l.root, ".ai/runtime/verify/busy/run");
  writeFile(l.root, ".ai/runtime/verify/busy/run", `checkout: ${l.root}\npid: 77\nttl: 1800\nsince: ${NOW - 90}\ntests: 118 passed, 0 failed, of 96 files\n`);
  touch(busy, 170);
  let s = await seen(l);
  assert.deepEqual(s.now, ["* jig verify 1m test: 118 passed, 0 failed, of 96 files", "* agent 2m thinking after: Marks the stage", "* agent 1m in background: test: Checks it all"]);
  assert.equal(s.rows["tests"], "> 1m run 1");
  // It ended: the record of the run that goes on is gone, and the output went to a file nobody reads here.
  fs.rmSync(path.dirname(busy), { recursive: true });
  writeMain(l.tr, [...lines, told(171, over("p1"))]);
  verified(l, 170, "pass", { passed: 119, failed: 0 });
  l.now += 5;
  s = await seen(l);
  assert.match(s.rows["tests"] ?? "", /^\+ 1 run, last \d\d:\d\d: 119 passed$/);
  assert.match(s.steps.at(-1) ?? "", /test: Checks it all 1m 119 passed$/);
});

test("the run ended and `jig verify` runs for the task again: its panel is back for as long as that goes on", async (t) => {
  const NOW = T0 + 180;
  const l = new Looker(t, { busyIo: { now: () => NOW, pid: 1, alive: (p) => p === 77, sleep: () => Promise.resolve(), every: () => () => undefined } });
  coordinated(l, [endTurn(150)], [use(139, "e", "SubagentHandback", {})]);
  ended(l, 140);
  writeFile(l.root, ".ai/workspace/tasks/T-1/state", "task_id: T-1\nclass: T2\nstatus: ready\nbranch: task/T-1\nbase_branch: main\nautopilot: done\n");
  const busy = path.join(l.root, ".ai/runtime/verify/busy/run");
  writeFile(l.root, ".ai/runtime/verify/busy/run", `checkout: ${l.root}\npid: 77\nttl: 1800\nsince: ${NOW - 90}\n`);
  touch(busy, 170);
  let s = await seen(l);
  assert.deepEqual(s.now, ["* jig verify 1m"]);
  assert.equal(s.rows["implement"], "+ 1m");
  assert.doesNotMatch(s.all, /No task is in progress/);
  fs.rmSync(path.dirname(busy), { recursive: true });
  s = await seen(l);
  assert.deepEqual(s.rows, {});
  assert.match(s.all, /No task is in progress\./);
});

test("the record of `jig verify` says how it ended, whatever its command ends with, and nothing of another run beside it", async (t) => {
  const row = async (command: string, printed: string, record?: readonly [string, { passed: number; failed: number } | undefined]): Promise<string> => {
    const l = new Looker(t);
    writeMain(l.tr, [told(0, "Go"), mark(1, "m1"), back(2, "m1"), bash(80, "b1", command, "Checks it"), back(171, "b1", printed)]);
    if (record !== undefined) verified(l, 170, ...record);
    return ((await seen(l)).rows["tests"] ?? "").replace(/ 1 run, last \d\d:\d\d:/, "");
  };
  assert.equal(await row("jig verify | tail", "", ["pass", undefined]), "+ passed");
  assert.equal(await row("jig verify | tail", "", ["fail", { passed: 5, failed: 0 }]), "! 5 passed, the run failed");
  assert.equal(await row("jig verify", "", ["incomplete", { passed: 5, failed: 0 }]), "? 5 passed, not finished");
  const beside = "jig verify --files a | tail -3; php artisan test --filter Foo | head -20";
  const green = ["pass", { passed: 3, failed: 0 }] as const;
  assert.equal(await row(beside, "   FAILED  Tests\\ATest > it works", green), "! 3 passed, the run failed");
  assert.equal(await row(beside, "words", green), "? 3 passed");
  assert.equal(await row(`docker exec app bash -lc '${beside}'`, "words", green), "? 3 passed");
  // No record, and a command whose exit status is not that of its tests: the numbers stand, with no tick.
  assert.equal(await row("npm test | tail -5", "ℹ pass 7\nℹ fail 0"), "? 7 passed");
});

test("a run `jig verify` recorded for the task counts though no step says it ran tests, and a reviewer's does not", async (t) => {
  const l = new Looker(t);
  const agent = [told(0, "Run it"), mark(1, "m1"), back(2, "m1"), bash(10, "b1", "npm test", "Runs the tests"), back(20, "b1", "ℹ pass 7\nℹ fail 0"), use(21, "u2", "Agent", { description: "Reviews the change" }), sentBack(22, "u2", "p2"), bash(30, "b2", "sh /x/try.sh", "Tries it")];
  coordinated(l, [], agent);
  writeSub(l.tr, "a2", "u2", [told(23, "Review it"), bash(140, "r1", "jig verify --files x", "Checks one file"), back(150, "r1", "4 passed, 0 failed")]);
  fs.writeFileSync(path.join(l.tr.project, "sess-1", "subagents", "agent-a2.meta.json"), JSON.stringify({ toolUseId: "u2", agentType: "jig-reviewer" }));
  verified(l, 120, "fail", { passed: 3, failed: 1 });
  verified(l, 149, "pass", { passed: 4, failed: 0 }, { seconds: 8 });
  assert.match((await seen(l)).rows["tests"] ?? "", /^! 2 runs, last \d\d:\d\d: 3 passed, 1 failed$/);
});

test("a finished task taken up again keeps the times of the run before, the stages after the present one are ahead again", async (t) => {
  const l = new Looker(t);
  const journal = ["0 start attended", "0 stage analyze", "10 stage plan", "15 stage implement", "45 stage review", "60 repair two findings", "70 stage verify", "80 stage consolidate", "90 end ready to ship", "150 start attended", "150 stage implement"];
  writeFile(l.root, ".ai/workspace/tasks/T-1/autopilot", journal.map((x) => x.replace(/^(\d+) (\w+) (.*)$/, (_, at: string, event: string, text: string) => `${iso(Number(at))}\t${event}\t${text}\n`)).join(""));
  coordinated(l, [], [bash(70, "b1", "npm test", "Runs the tests"), back(80, "b1", "ℹ pass 7\nℹ fail 0"), use(89, "e", "SubagentHandback", {}), told(149, "Three faults"), mark(150, "m2"), back(152, "m2"), bash(160, "b2", "make", "Mends it")]);
  const s = await seen(l);
  assert.deepEqual(s.now, ["* agent 20s Mends it", "* main 3m thinking after: Runs the task"]);
  const { tests, ...stages } = s.rows;
  // The minute between the two runs is in none of them.
  assert.deepEqual(stages, { analyze: "+ 10s", plan: "+ 5s", implement: "> 30s", review: ".", verify: ".", consolidate: "." });
  assert.match(tests ?? "", /^\+ 1 run, last \d\d:\d\d: 7 passed$/);
});

test("a task that waits for the person says so, and nothing is said to run", async (t) => {
  const l = new Looker(t);
  writeMain(l.tr, [told(0, "Go"), mark(1, "m1"), back(2, "m1"), endTurn(120)]);
  let s = await seen(l);
  assert.match(s.now.join(), /^Nothing is running\./);
  assert.match(s.rows["implement"] ?? "", /waiting for you/);
  writeFile(l.root, ".ai/workspace/tasks/T-1/state", "task_id: T-1\nclass: T2\nstatus: active\nbranch: task/T-1\nbase_branch: main\nautopilot: stopped\n");
  s = await seen(l);
  assert.match(s.rows["implement"] ?? "", /stopped, waiting for you/);
});

test("two tasks at once: each row of NOW names its task, and a run of the checks the one whose branch it checks, or none", async (t) => {
  const NOW = T0 + 180;
  const l = new Looker(t, { busyIo: { now: () => NOW, pid: 1, alive: (p) => p === 77, sleep: () => Promise.resolve(), every: () => () => undefined } });
  // Both were taken in this checkout, which is on the branch of T-2 now.
  begin(l.root, "T-0", "task/T-0");
  const agent = (at: number, id: string, task: string): string => bash(at, id, `jig task autopilot ${task} stage implement`, `Marks ${task}`);
  writeMain(l.tr, [told(0, "Go"), use(1, "u1", "Agent", { description: "One" }), sentBack(2, "u1", "p1"), use(3, "u2", "Agent", { description: "Two" }), sentBack(4, "u2", "p2"), endTurn(5)]);
  writeSub(l.tr, "a1", "u1", [told(2, "Run it"), agent(3, "m1", "T-0"), back(4, "m1"), bash(100, "b1", "make", "Builds the first")]);
  writeSub(l.tr, "a2", "u2", [told(4, "Run it"), agent(5, "m1", "T-1"), back(6, "m1"), bash(120, "b1", "make", "Builds the second")]);
  const verify = async (since: number): Promise<string[]> => {
    writeFile(l.root, ".ai/runtime/verify/busy/run", `checkout: ${l.root}\npid: 77\nttl: 1800\nsince: ${NOW - since}\n`);
    touch(path.join(l.root, ".ai/runtime/verify/busy/run"), 170);
    return (await seen(l)).now;
  };
  assert.deepEqual((await verify(30)).slice(0, 3), ["* jig verify 30s T-1:", "* agent 1m T-0: Builds the first", "* agent 1m T-1: Builds the second"]);
  // Two tasks of one branch: whose run it is cannot be told.
  begin(l.root, "T-0", "task/T-1");
  assert.equal((await verify(30))[0], "* jig verify 30s T-1:", "whose run it is does not change while it goes on");
  assert.equal((await verify(20))[0], `* jig verify 20s in ${path.basename(l.root)}`);
});

/** An agent the one that made the tool use `by` started for a review. */
function reviewer(l: Looker, id: string, by: string, lines: readonly string[]): void {
  writeSub(l.tr, id, by, lines);
  fs.writeFileSync(path.join(l.tr.project, "sess-1", "subagents", `agent-${id}.meta.json`), JSON.stringify({ toolUseId: by, agentType: "jig-reviewer", description: "Reads the change" }));
}

/** The journal of a task, `<seconds> <event> <text>` a line. */
const journal = (l: Looker, lines: readonly string[]): void =>
  writeFile(l.root, ".ai/workspace/tasks/T-1/autopilot", lines.map((x) => x.replace(/^(\d+) (\w+) (.*)$/, (_, at: string, event: string, text: string) => `${iso(Number(at))}\t${event}\t${text}\n`)).join(""));

test("a task another agent or another session goes on with keeps the runs of tests of whoever worked on it before", async (t) => {
  const red = [bash(70, "b1", "npm test", "Runs the tests"), back(80, "b1", "ℹ pass 7\nℹ fail 2")];
  // A second run, led by a new agent.
  let l = new Looker(t);
  journal(l, ["0 start attended", "0 stage analyze", "10 stage implement", "90 end ready to ship", "150 start attended", "150 stage implement"]);
  coordinated(l, [use(145, "u2", "Agent", { description: "Runs it again" }), back(146, "u2", "started", { agentId: "a2" })], [...red, use(89, "e", "SubagentHandback", {})]);
  writeSub(l.tr, "a2", "u2", [told(146, "Again"), mark(150, "m2"), back(152, "m2"), bash(160, "b2", "make", "Mends it")]);
  let s = await seen(l);
  assert.deepEqual(s.now, ["* agent 20s Mends it", "* main 34s thinking after: Runs it again"]);
  assert.match(s.rows["tests"] ?? "", /^! 1 run, last \d\d:\d\d: 7 passed, 2 failed$/);
  assert.match(s.steps.join("\n"), /test: Runs the tests 10s 7 passed, 2 failed/);

  // An ordinary task, the next session.
  l = new Looker(t);
  fs.rmSync(path.join(l.root, ".ai/workspace/tasks/T-1/autopilot"));
  writeFile(l.root, ".ai/workspace/tasks/T-1/state", "task_id: T-1\nclass: T2\nstatus: active\nbranch: task/T-1\nbase_branch: main\n");
  writeFile(l.root, ".ai/workspace/tasks/T-1/stages", `${iso(0)}\tstage\timplement\n`);
  const enter = (at: number): string[] => [bash(at, "m1", "jig context resolve --task T-1 --stage implement", "Enters it"), back(at + 1, "m1")];
  writeMain(l.tr, [told(0, "Go"), ...enter(1), ...red, endTurn(90)]);
  writeMain(l.tr, [told(140, "Go on"), ...enter(141), bash(160, "b2", "make", "Mends it")], "sess-2");
  for (const id of ["sess-1", "sess-2"]) writeFile(l.root, `.ai/runtime/taken/T-1/${id}`, `checkout: ${l.root}\n`);
  for (const id of ["sess-1", "sess-2"]) touch(path.join(l.root, ".ai/runtime/taken/T-1", id), 100);
  s = await seen(l);
  assert.deepEqual(s.now, ["* agent 20s Mends it"]);
  assert.match(s.rows["tests"] ?? "", /^! 1 run, last \d\d:\d\d: 7 passed, 2 failed$/);

  // The transcript of the one before is gone: what it ran is not known, which is not the same as none.
  fs.rmSync(path.join(l.tr.project, "sess-1.jsonl"));
  assert.doesNotMatch((await seen(l.named("T-1"))).all, /not run yet/);
});

test("a reviewer the coordinating session started is shown for the task it reviews, with the task named and without", async (t) => {
  const l = new Looker(t);
  coordinated(l, [use(150, "u9", "Agent", { description: "Reviews" }), back(151, "u9", "started", { agentId: "a9" }), endTurn(152)], [use(139, "e", "SubagentHandback", {})]);
  const enter = "jig context resolve --task T-1 --stage review --files x";
  reviewer(l, "a9", "u9", [told(151, "Review T-1"), bash(153, "r0", enter, "Reads the rules"), back(154, "r0"), bash(160, "r1", "grep x", "Looks at the change")]);
  assert.deepEqual((await seen(l)).now, ["* reviewer 20s Looks at the change"]);
  assert.deepEqual((await seen(l.named("T-1"))).now, ["* reviewer 20s Looks at the change"]);
});

test("an agent that ended its turn and waits for its own background step still works, until its end is told", async (t) => {
  const l = new Looker(t);
  const notice = (at: number, how: string): string => told(at, `<task-notification>\n<task-id>a1</task-id>\n<tool-use-id>u1</tool-use-id>\n<status>completed</status>\n<summary>Agent "Runs the task" ${how}</summary>\n<note>x</note>\n</task-notification>`);
  const agent = [bash(100, "b1", "npm test", "Runs the tests"), sentBack(101, "b1", "p1"), endTurn(110)];
  const waits = [notice(111, "is waiting on its own background work"), endTurn(112)];
  coordinated(l, waits, agent);
  let s = await seen(l);
  assert.deepEqual(s.now, ["* agent 1m in background: test: Runs the tests"]);
  assert.equal(s.rows["tests"], "> 1m run 1");
  // What it left running when it finished, or handed its report over, is nobody's any more.
  coordinated(l, [...waits, notice(150, "finished"), endTurn(151)], agent);
  s = await seen(l.named("T-1"));
  assert.match(s.now.join(), /^Nothing is running for T-1\./);
  coordinated(l, waits, [...agent.slice(0, 2), use(110, "e", "SubagentHandback", {})]);
  s = await seen(l.named("T-1"));
  assert.match(s.now.join(), /^Nothing is running for T-1\./);
});

test("two runs of `jig verify` of one task at once: each step has the numbers of its own", async (t) => {
  // The other one began while the agent's step went on, and before it.
  for (const began of [25, 12]) {
    const l = new Looker(t);
    coordinated(l, [], [use(10, "u2", "Agent", { description: "Reviews" }), sentBack(11, "u2", "p2"), bash(20, "b1", "jig verify --files a", "Checks it"), back(150, "b1", "it waited for the other")]);
    reviewer(l, "a2", "u2", [told(11, "Review"), bash(began, "r1", "jig verify --files b", "Sees it go red"), back(60, "r1", "3 passed, 2 failed")]);
    verified(l, 60, "fail", { passed: 3, failed: 2 }, { seconds: 59 - began });
    verified(l, 149, "pass", { passed: 5, failed: 0 }, { seconds: 88 });
    const s = await seen(l);
    assert.match(s.rows["tests"] ?? "", /^\+ 1 run, last \d\d:\d\d: 5 passed$/);
    assert.match(s.steps.join("\n"), /test: Checks it 2m 5 passed(\n|$)/);
  }
});

test("a `jig verify` that was refused before it checked anything is no run of tests", async (t) => {
  const l = new Looker(t);
  writeMain(l.tr, [told(0, "Go"), mark(1, "m1"), back(2, "m1"), bash(60, "b0", "npm test", "Runs the tests"), back(70, "b0", "ℹ pass 7\nℹ fail 0"), bash(150, "b2", "make", "Builds it")]);
  verified(l, 101, "fail", undefined, { code: 1, seconds: 1, checked: false });
  assert.match((await seen(l)).rows["tests"] ?? "", /^\+ 1 run, last \d\d:\d\d: 7 passed$/);
});

test("an agent that died is not at work: its transcript ends in the middle, and who started it was told", async (t) => {
  const l = new Looker(t);
  const died = (at: number): string =>
    told(at, `<task-notification>\n<task-id>a1</task-id>\n<tool-use-id>u1</tool-use-id>\n<status>failed</status>\n<summary>Agent "Runs the task" failed: Agent terminated early due to an API error: API Error: Connection "lost".</summary>\n</task-notification>`);
  const agent = [bash(90, "b0", "npm test", "Runs the tests"), sentBack(91, "b0", "p1"), bash(100, "b1", "make", "Builds it"), back(110, "b1")];
  coordinated(l, [died(111), endTurn(112)], agent);
  assert.match((await seen(l)).now.join(), /^Nothing is running\./);
  // Started once more, it works, though the same notice comes again as a stored copy: its time goes on from its last step.
  coordinated(l, [died(111), endTurn(112), died(160), endTurn(161)], [...agent, told(150, "Go on")]);
  assert.match((await seen(l.named("T-1"))).now.join("\n"), /^\* agent 1m thinking after: Builds it$/m);
});

test("the repairs are those of all runs, with the limit only while it counts all of them", async (t) => {
  const l = new Looker(t);
  const state = (repairs: number): void => writeFile(l.root, ".ai/workspace/tasks/T-1/state", `task_id: T-1\nclass: T2\nstatus: active\nbranch: task/T-1\nbase_branch: main\nautopilot: on\nautopilot_repairs: ${repairs}\n`);
  coordinated(l, [], [bash(160, "b2", "make", "Mends it")]);
  journal(l, ["0 start attended", "0 stage implement", "50 stage review", "60 repair one"]);
  state(1);
  assert.match((await seen(l)).rows["review"] ?? "", /1 repair of 2$/);
  journal(l, ["0 start attended", "0 stage implement", "50 stage review", "60 repair one", "70 repair two", "80 stop at the limit", "90 resume go on", "100 repair three"]);
  assert.match((await seen(l)).rows["review"] ?? "", /3 repairs$/);
});
