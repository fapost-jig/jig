// The states `jig monitor` can be opened in, each with what NOW, the stages and the row of tests must say. The picture is drawn from
// records like the ones the runtime and Jig leave, by the code the command runs, and read as a person reads it.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { paint } from "../src/core/monitor/cells.ts";
import { picture } from "../src/core/monitor/screen.ts";
import { folderOf } from "../src/core/monitor/sessions.ts";
import { coreCtx, writeFile } from "./kit.ts";
import type { TestCtx } from "./kit.ts";
import { T0, iso, touch, writeMain, writeSub } from "./metrics-helpers.ts";
import { back, bash, endTurn, over, sentBack, told, use } from "./monitor-helpers.ts";
import { begin, mark, still, verified } from "./monitor-project.ts";
import type { Looker } from "./monitor-project.ts";

/** What the panels say, without their frames: the rows of NOW, ` / ` between the two lines of one, then what each row of the task says but for the files it changed, and the lines under it all. */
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
    if (box === "NOW") inside.startsWith(" ") ? now.push(`${now.pop()} /${inside}`) : now.push(inside);
    else if (/^LAST (\d+ )?STEPS?/.test(box)) steps.push(inside);
    else {
      const m = /^(\S) (tests|analyze|plan|implement|review|verify|consolidate) ?(.*)$/.exec(inside);
      if (m !== null) rows[`${box === "T-1" || Object.keys(rows).length < 7 ? "" : `${box} `}${m[2]}`] = `${m[1]} ${(m[3] ?? "").replace(/(?:, |^| )[0-9]+ files?(?: changed|, last file change).*$/, "")}`.trim();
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
  const l = still(t, opts);
  writeFile(l.root, ".ai/workspace/tasks/T-1/state", "task_id: T-1\nclass: T2\nstatus: consolidated\nbranch: task/T-1\nbase_branch: main\n");
  return l;
};

const ended = (l: Looker, at: number): void => fs.appendFileSync(path.join(l.root, ".ai/workspace/tasks/T-1/autopilot"), `${iso(at)}\tend\tready to ship\n`);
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
  writeSub({ ...l.tr, project: path.join(l.tr.config, "projects", folderOf(l.root)) }, "a1", "u1", [told(22, "Ask"), bash(30, "h0", "ls", "Looks"), back(31, "h0"), bash(150, "h1", "grep x", "Searches")], "sess-9");
  // One started below the root is of the clone too; one of a directory whose name only begins like it is not, nor is one long silent.
  session(l, "sess-8", path.join(l.root, "docs"), [titled("The docs"), bash(170, "b1", "make docs", "Builds the docs")]);
  session(l, "sess-7", `${l.root}-other`, [bash(170, "b1", "make", "Builds another project")]);
  touch(session(l, "sess-6", l.root, [bash(1, "b1", "make", "Left long ago")]), -90_000);
  let s = await seen(l);
  assert.match(s.all, /helper: Looks/);
  assert.deepEqual(s.now.toSorted(), ["* helper 30s Tidy up: Searches", "* main 3m The docs / 10s Builds the docs", "* main 3m Tidy up / 1m Builds it +1 in background"].toSorted());
  // A session that was closed in the middle of a step works no more, by the record of its end.
  writeFile(l.root, ".ai/runtime/taken/T-1/sess-8", `checkout: ${l.root}\nended: ${iso(178)}\n`);
  s = await seen(l);
  assert.doesNotMatch(s.all, /Builds the docs/);
});

test("an ordinary task the main session works on: the session is its agent, the stages are its marks", async (t) => {
  const l = still(t);
  fs.rmSync(path.join(l.root, ".ai/workspace/tasks/T-1/autopilot"));
  writeFile(l.root, ".ai/workspace/tasks/T-1/state", "task_id: T-1\nclass: T2\nstatus: active\nbranch: task/T-1\nbase_branch: main\n");
  writeFile(l.root, ".ai/workspace/tasks/T-1/stages", `${iso(0)}\tstage\tanalyze\n${iso(60)}\tstage\timplement\n`);
  // The session was named for what it did before the task, and is called by the task.
  const named = JSON.stringify({ type: "custom-title", customTitle: "The task before this one" });
  writeMain(l.tr, [named, told(0, "Go"), bash(1, "m1", "jig context resolve --task T-1 --stage analyze", "Enters it"), back(2, "m1"), bash(70, "b1", "npm test", "Runs the tests"), back(80, "b1", "ℹ pass 7\nℹ fail 0"), bash(100, "b2", "make", "Builds it")]);
  const s = await seen(l);
  assert.deepEqual(s.now, ["* agent 3m T-1 session: The task before this one / 1m Builds it"]);
  assert.deepEqual([s.rows["analyze"], s.rows["plan"], s.rows["implement"], s.rows["review"]], ["+ 1m", "? not recorded", "> 2m", "."]);
  assert.match(s.rows["tests"] ?? "", /^\+ 10s 7 passed at \d\d:\d\d$/);
});

/** A coordinating session that marked the task before its run, and the agent it started for the run. */
function coordinated(l: Looker, lead: readonly string[], agent: readonly string[]): void {
  writeMain(l.tr, [told(-90, "Go"), bash(-80, "m0", "jig context resolve --task T-1 --stage analyze", "Reads"), back(-79, "m0"), use(-5, "u1", "Agent", { description: "Runs the task" }), back(-4, "u1", "started", { agentId: "a1" }), ...lead]);
  writeSub(l.tr, "a1", "u1", [told(0, "Run it"), mark(1, "m1"), back(2, "m1"), ...agent]);
}

test("a run in a subagent with the coordinator at work beside it: one is the agent, the other is main", async (t) => {
  const l = still(t);
  // It writes the task's documents, which does not make the task its own.
  coordinated(l, [bash(160, "c1", "jig task artifact append T-1 task --from /x", "Writes down the answer")], [bash(100, "b1", "make", "Builds it")]);
  assert.deepEqual((await seen(l)).now, ["* agent 1m Builds it", "* main 20s Writes down the answer"]);
});

test("the run ended and its agent still writes: it is the agent, with the task named and without", async (t) => {
  const l = still(t);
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
  const l = still(t);
  coordinated(l, [endTurn(150)], [bash(70, "b1", "npm test", "Runs the tests"), back(80, "b1", "ℹ pass 7\nℹ fail 1"), use(139, "e", "SubagentHandback", {})]);
  ended(l, 140);
  assert.match((await seen(l)).now.join(), /^Nothing is running\. Last activity /);
  const s = await seen(l.named("T-1"));
  assert.match(s.now.join(), /^Nothing is running for T-1\. Last activity /);
  assert.equal(s.rows["implement"], "+ 1m");
  assert.match(s.rows["tests"] ?? "", /^! 10s 7 passed, 1 failed at \d\d:\d\d$/);
});

test("`jig verify` in the background: its count while it runs, its own record once it ended", async (t) => {
  const NOW = T0 + 180;
  const l = still(t, { busyIo: { now: () => NOW, pid: 1, alive: (p) => p === 77, sleep: () => Promise.resolve(), every: () => () => undefined } });
  const lines = [told(0, "Go"), mark(1, "m1"), back(2, "m1"), bash(30, "b1", "time jig verify > /x/verify.log 2>&1", "Checks it all"), sentBack(31, "b1", "p1")];
  writeMain(l.tr, lines);
  const busy = path.join(l.root, ".ai/runtime/verify/busy/run");
  writeFile(l.root, ".ai/runtime/verify/busy/run", `checkout: ${l.root}\npid: 77\nttl: 1800\nsince: ${NOW - 90}\ntests: 118 passed, 0 failed, of 96 files\n`);
  touch(busy, 170);
  let s = await seen(l);
  assert.deepEqual(s.now, ["* jig verify 1m tests: 118 passed, of 96 files", "* agent 3m T-1 / 2m thinking after: Marks the stage +1 in background"]);
  assert.equal(s.rows["tests"], "> 1m this run 1m: 118 passed");
  assert.equal(s.rows["verify"], "> 1m running", "whatever stage the journal says");
  // A check of some files says nothing of the stage, and neither does one of which nobody knows what it checks.
  const some = 'J=.ai/scripts/jig; S=/x\nwhile read f; do s=$(date +%s); $J verify --files "$f" > $S/red.log 2>&1; done < $S/reds';
  for (const command of [some, "sh /x/checks"]) {
    writeMain(l.tr, [...lines.slice(0, 3), bash(80, "b1", command, "Checks some"), sentBack(81, "b1", "p1")]);
    s = await seen(l.named("T-1"));
    assert.deepEqual([s.rows["verify"], s.rows["tests"]], [".", "> 1m this run 1m: 118 passed"], command);
  }
  // It ended: the record of the run that goes on is gone, and the output went to a file nobody reads here.
  fs.rmSync(path.dirname(busy), { recursive: true });
  writeMain(l.tr, [...lines, told(171, over("p1"))]);
  verified(l, 170, "pass", { passed: 119, failed: 0 });
  l.now += 5;
  s = await seen(l);
  assert.match(s.rows["tests"] ?? "", /^\+ 1m 119 passed at \d\d:02$/, "it is of when it ended, and as long as the record says");
  // Whether the run read what was written while it went on is not known.
  touch(path.join(l.root, "b.txt"), 100);
  assert.match((await seen(l)).rows["tests"] ?? "", /^\+ 1m 119 passed at \d\d:02, files changed while it ran$/);
  assert.match(s.steps.at(-1) ?? "", /ended: Checks it all 2m 119 passed$/);
});

test("the run ended and `jig verify` runs for the task again: its panel is back for as long as that goes on", async (t) => {
  const NOW = T0 + 180;
  const l = still(t, { busyIo: { now: () => NOW, pid: 1, alive: (p) => p === 77, sleep: () => Promise.resolve(), every: () => () => undefined } });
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

test("a run `jig verify` recorded for the task counts though no step says it ran tests; of a reviewer's the time alone does", async (t) => {
  const l = still(t);
  const agent = [told(0, "Run it"), mark(1, "m1"), back(2, "m1"), bash(10, "b1", "npm test", "Runs the tests"), back(20, "b1", "ℹ pass 7\nℹ fail 0"), use(21, "u2", "Agent", { description: "Reviews the change" }), sentBack(22, "u2", "p2"), bash(30, "b2", "sh /x/try.sh", "Tries it")];
  coordinated(l, [], agent);
  writeSub(l.tr, "a2", "u2", [told(23, "Review it"), bash(140, "r1", "jig verify", "Checks it all"), back(150, "r1", "4 passed, 0 failed")]);
  fs.writeFileSync(path.join(l.tr.project, "sess-1", "subagents", "agent-a2.meta.json"), JSON.stringify({ toolUseId: "u2", agentType: "jig-reviewer" }));
  journal(l, ["0 start attended", "0 stage implement", "100 stage verify"]);
  verified(l, 120, "fail", { passed: 3, failed: 1 }, { seconds_waiting: 60 });
  verified(l, 149, "pass", { passed: 4, failed: 0 }, { seconds: 8 });
  const { rows } = await seen(l);
  assert.match(rows["tests"] ?? "", /^! 48s 3 passed, 1 failed at \d\d:\d\d jig verify 1 \| development 1$/, "the minute it waited for the clone is no run, the 8 s of the reviewer's are in the whole time");
  assert.match(rows["verify"] ?? "", /^! 1m failed at \d\d:\d\d$/, "both rows are of the same runs");
});

test("the check a reviewer waits for is in the whole time while it goes on, as it is after it ended, and what comes of it is not the task's", async (t) => {
  const NOW = T0 + 180;
  const l = still(t, { busyIo: { now: () => NOW, pid: 1, alive: (p) => p === 77, sleep: () => Promise.resolve(), every: () => () => undefined } });
  const tests = [bash(20, "b1", "npm test", "Runs the tests"), back(30, "b1", "ℹ pass 7\nℹ fail 0"), use(41, "u2", "Agent", { description: "Reviews the change" }), sentBack(42, "u2", "p2")];
  coordinated(l, [], tests);
  const check = [told(43, "Review it"), bash(50, "r1", "jig verify", "Checks it all")];
  reviewer(l, "a2", "u2", check);
  const busy = path.join(l.root, ".ai/runtime/verify/busy/run");
  writeFile(l.root, ".ai/runtime/verify/busy/run", `checkout: ${l.root}\npid: 77\nttl: 1800\nsince: ${NOW - 120}\ntests: 5 passed, 1 failed, of 9 files\n`);
  touch(busy, 170);
  let s = await seen(l);
  assert.equal(s.now[0], "* jig verify 2m tests: 5 passed, 1 failed, of 9 files");
  assert.match(s.rows["tests"] ?? "", /^\+ 2m 7 passed at \d\d:\d\d$/);
  fs.rmSync(path.dirname(busy), { recursive: true });
  reviewer(l, "a2", "u2", [...check, back(180, "r1", "RESULT next-ts: fail")]);
  verified(l, 180, "fail", { passed: 5, failed: 1 }, { seconds: 125, seconds_waiting: 5 });
  s = await seen(l);
  assert.match(s.rows["tests"] ?? "", /^\+ 2m 7 passed at \d\d:\d\d$/);
});

test("a finished task taken up again keeps the times of the run before, the stages after the present one are ahead again", async (t) => {
  const l = still(t);
  const journal = ["0 start attended", "0 stage analyze", "10 stage plan", "15 stage implement", "45 stage review", "60 repair two findings", "70 stage verify", "80 stage consolidate", "90 end ready to ship", "150 start attended", "150 stage implement"];
  writeFile(l.root, ".ai/workspace/tasks/T-1/autopilot", journal.map((x) => x.replace(/^(\d+) (\w+) (.*)$/, (_, at: string, event: string, text: string) => `${iso(Number(at))}\t${event}\t${text}\n`)).join(""));
  coordinated(l, [], [bash(70, "b1", "npm test", "Runs the tests"), back(80, "b1", "ℹ pass 7\nℹ fail 0"), use(89, "e", "SubagentHandback", {}), told(149, "Three faults"), mark(150, "m2"), back(152, "m2"), bash(160, "b2", "make", "Mends it")]);
  const s = await seen(l);
  assert.deepEqual(s.now, ["* agent 20s Mends it", "* main 3m thinking after: Runs the task"]);
  const { tests, ...stages } = s.rows;
  // The minute between the two runs is in none of them.
  assert.deepEqual(stages, { analyze: "+ 10s", plan: "+ 5s", implement: "> 1m round 2: 30s", review: ".", verify: ".", consolidate: "." });
  assert.match(tests ?? "", /^\+ 10s 7 passed at \d\d:\d\d$/);
});

test("a task that waits for the person says so, and nothing is said to run", async (t) => {
  const l = still(t);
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
  const l = still(t, { busyIo: { now: () => NOW, pid: 1, alive: (p) => p === 77, sleep: () => Promise.resolve(), every: () => () => undefined } });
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
  assert.deepEqual((await verify(30)).slice(0, 3), ["* jig verify 30s T-1", "* agent 1m T-0: Builds the first", "* agent 1m T-1: Builds the second"]);
  // Two tasks of one branch: whose run it is cannot be told.
  begin(l.root, "T-0", "task/T-1");
  assert.equal((await verify(30))[0], "* jig verify 30s T-1", "whose run it is does not change while it goes on");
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
  let l = still(t);
  journal(l, ["0 start attended", "0 stage analyze", "10 stage implement", "90 end ready to ship", "150 start attended", "150 stage implement"]);
  coordinated(l, [use(145, "u2", "Agent", { description: "Runs it again" }), back(146, "u2", "started", { agentId: "a2" })], [...red, use(89, "e", "SubagentHandback", {})]);
  writeSub(l.tr, "a2", "u2", [told(146, "Again"), mark(150, "m2"), back(152, "m2"), bash(160, "b2", "make", "Mends it")]);
  let s = await seen(l);
  assert.deepEqual(s.now, ["* agent 20s Mends it", "* main 34s thinking after: Runs it again"]);
  assert.match(s.rows["tests"] ?? "", /^! 10s 7 passed, 2 failed at \d\d:\d\d$/);
  assert.match(s.steps.join("\n"), /test: Runs the tests 10s 7 passed, 2 failed/);

  // An ordinary task, the next session.
  l = still(t);
  fs.rmSync(path.join(l.root, ".ai/workspace/tasks/T-1/autopilot"));
  writeFile(l.root, ".ai/workspace/tasks/T-1/state", "task_id: T-1\nclass: T2\nstatus: active\nbranch: task/T-1\nbase_branch: main\n");
  writeFile(l.root, ".ai/workspace/tasks/T-1/stages", `${iso(0)}\tstage\timplement\n`);
  const enter = (at: number): string[] => [bash(at, "m1", "jig context resolve --task T-1 --stage implement", "Enters it"), back(at + 1, "m1")];
  writeMain(l.tr, [told(0, "Go"), ...enter(1), ...red, endTurn(90)]);
  writeMain(l.tr, [told(140, "Go on"), ...enter(141), bash(160, "b2", "make", "Mends it")], "sess-2");
  for (const id of ["sess-1", "sess-2"]) writeFile(l.root, `.ai/runtime/taken/T-1/${id}`, `checkout: ${l.root}\n`);
  for (const id of ["sess-1", "sess-2"]) touch(path.join(l.root, ".ai/runtime/taken/T-1", id), 100);
  s = await seen(l);
  assert.deepEqual(s.now, ["* agent 40s T-1 / 20s Mends it"]);
  assert.match(s.rows["tests"] ?? "", /^! 10s 7 passed, 2 failed at \d\d:\d\d$/);

  // The transcript of the one before is gone: what it ran is not known, which is not the same as none.
  fs.rmSync(path.join(l.tr.project, "sess-1.jsonl"));
  assert.doesNotMatch((await seen(l.named("T-1"))).all, /not run yet/);
});

test("a reviewer the coordinating session started is shown for the task it reviews, with the task named and without", async (t) => {
  const l = still(t);
  coordinated(l, [use(150, "u9", "Agent", { description: "Reviews" }), back(151, "u9", "started", { agentId: "a9" }), endTurn(152)], [use(139, "e", "SubagentHandback", {})]);
  const enter = "jig context resolve --task T-1 --stage review --files x";
  reviewer(l, "a9", "u9", [told(151, "Review T-1"), bash(153, "r0", enter, "Reads the rules"), back(154, "r0"), bash(160, "r1", "grep x", "Looks at the change")]);
  assert.deepEqual((await seen(l)).now, ["* reviewer 29s Reads the change / 20s Looks at the change"]);
  assert.deepEqual((await seen(l.named("T-1"))).now, ["* reviewer 29s Reads the change / 20s Looks at the change"]);
});

test("an agent that ended its turn and waits for its own background step still works, until its end is told", async (t) => {
  const l = still(t);
  const notice = (at: number, how: string): string => told(at, `<task-notification>\n<task-id>a1</task-id>\n<tool-use-id>u1</tool-use-id>\n<status>completed</status>\n<summary>Agent "Runs the task" ${how}</summary>\n<note>x</note>\n</task-notification>`);
  const agent = [bash(100, "b1", "npm test", "Runs the tests"), sentBack(101, "b1", "p1"), endTurn(110)];
  const waits = [notice(111, "is waiting on its own background work"), endTurn(112)];
  coordinated(l, waits, agent);
  let s = await seen(l);
  assert.deepEqual(s.now, ["* agent 1m in background: test: Runs the tests"]);
  assert.equal(s.rows["tests"], "> 1m this run 1m");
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
    const l = still(t);
    coordinated(l, [], [use(10, "u2", "Agent", { description: "Reviews" }), sentBack(11, "u2", "p2"), bash(20, "b1", "jig verify --files a", "Checks it"), back(150, "b1", "it waited for the other")]);
    reviewer(l, "a2", "u2", [told(11, "Review"), bash(began, "r1", "jig verify --files b", "Sees it go red"), back(60, "r1", "3 passed, 2 failed")]);
    verified(l, 60, "fail", { passed: 3, failed: 2 }, { seconds: 59 - began });
    verified(l, 149, "pass", { passed: 5, failed: 0 }, { seconds: 88 });
    const s = await seen(l);
    assert.match(s.rows["tests"] ?? "", /^\+ 2m 5 passed at \d\d:\d\d$/);
    assert.match(s.steps.join("\n"), /test: Checks it 2m 5 passed(\n|$)/);
  }
});

test("what `jig verify` recorded for a task is of a step of that task, though somebody of another one waits for the clone meanwhile", async (t) => {
  const l = still(t);
  begin(l.root, "T-2", "task/T-2");
  coordinated(l, [use(5, "u2", "Agent", { description: "Runs the other" }), sentBack(6, "u2", "p2")], [bash(10, "b1", "for f in a b; do jig verify --files $f; done", "Checks both"), back(170, "b1", "")]);
  writeSub(l.tr, "a2", "u2", [told(6, "Run it"), bash(7, "m1", "jig task autopilot T-2 stage implement", "Marks the stage"), back(8, "m1"), bash(20, "w1", "jig verify", "Waits")]);
  verified(l, 80, "pass", { passed: 3, failed: 0 }, { seconds: 65 });
  verified(l, 150, "pass", { passed: 4, failed: 0 }, { seconds: 65 });
  const s = await seen(l.named("T-1"));
  assert.match(s.rows["tests"] ?? "", /^\+ 2m 7 passed at \d\d:\d\d$/);
});

test("a `jig verify` stopped in the middle, which leaves no record, counts for as long as its check was seen to run", async (t) => {
  let NOW = T0 + 180;
  const l = still(t, { busyIo: { now: () => NOW, pid: 1, alive: (p) => p === 77, sleep: () => Promise.resolve(), every: () => () => undefined } });
  const lines = [told(0, "Go"), mark(1, "m1"), back(2, "m1"), bash(20, "b0", "npm test", "Runs the tests"), back(60, "b0", "ℹ pass 7\nℹ fail 0"), bash(70, "v1", "jig verify > log", "Checks it all"), sentBack(71, "v1", "p1")];
  writeMain(l.tr, lines);
  const busy = path.join(l.root, ".ai/runtime/verify/busy/run");
  writeFile(l.root, ".ai/runtime/verify/busy/run", `checkout: ${l.root}\npid: 77\nttl: 1800\nsince: ${T0 + 75}\n`);
  for (const at of [180, 210]) {
    l.now = at;
    NOW = T0 + at;
    touch(busy, at);
    await l.look();
  }
  assert.equal((await seen(l)).rows["tests"], "> 2m this run 2m, previous run: 7 passed jig verify 1 | development 1");
  fs.rmSync(path.dirname(busy), { recursive: true });
  l.now = 220;
  NOW = T0 + 220;
  // Its record may still come, for as long as the command goes on.
  assert.match((await seen(l)).rows["tests"] ?? "", /^\+ 40s 7 passed/);
  writeMain(l.tr, [...lines, use(213, "k", "TaskStop", { task_id: "p1" }), back(214, "k")]);
  assert.match((await seen(l)).rows["tests"] ?? "", /^\? 2m stopped before it finished/);
  // One that left its record after all, of whatever result, is that run and no second one.
  verified(l, 212, "pass", { passed: 9, failed: 0 }, { seconds: 137 });
  assert.match((await seen(l)).rows["tests"] ?? "", /^\+ 2m 9 passed at \d\d:\d\d jig verify 1 \| development 1$/);
});

/** A `jig verify` begun at 75 that was cut off at 210: its command, where an agent ran it; since when it checked; whether the record of the clone stays, as after `kill -9`; at which part it was. */
const CUT: ReadonlyArray<readonly [string, string, number, boolean, string, readonly unknown[]]> = [
  ["of the whole task", "jig verify > log", 75, false, "tests", [2, 1, 40 + 135, "not finished"]],
  ["killed, and its record of the clone is left", "jig verify > log", 75, true, "tests", [2, 1, 40 + 135, "not finished"]],
  ["of some files", "jig verify --files a > log", 75, false, "tests", [2, 0, 40 + 135, "not finished"]],
  ["after it had waited for the check of another task", "jig verify > log", 110, false, "tests", [2, 1, 40 + 100, "not finished"]],
  ["by a person at a terminal", "", 75, false, "tests", [2, 0, 40 + 135, "not finished"]],
  ["while it waited", "jig verify > log", 75, false, "", [1, 0, 40, "passed"]],
];

test("a `jig verify` that was cut off is one run, whether the monitor was open meanwhile or is opened after it", async (t) => {
  for (const [what, command, since, left, step, its] of CUT) {
    let NOW = T0 + 180;
    let lives = true;
    const l = still(t, { busyIo: { now: () => NOW, pid: 1, alive: (p) => lives && p === 77, sleep: () => Promise.resolve(), every: () => () => undefined } });
    const lines = [told(0, "Go"), mark(1, "m1"), back(2, "m1"), bash(20, "b0", "npm test", "Runs the tests"), back(60, "b0", "ℹ pass 7\nℹ fail 0")];
    if (command !== "") lines.push(bash(70, "v1", command, "Checks it"), sentBack(71, "v1", "p1"));
    writeMain(l.tr, lines);
    // While it waited, the check of another task held the clone.
    if (since > 75) verified(l, since - 1, "pass", { passed: 3, failed: 0 }, { task: "T-2", seconds: since - 11 });
    const busy = path.join(l.root, ".ai/runtime/verify/busy/run");
    if (step !== "") writeFile(l.root, ".ai/runtime/verify/busy/run", `checkout: ${l.root}\npid: 77\nttl: 1800\nsince: ${T0 + since}\n`);
    writeFile(l.root, ".ai/runtime/steps/77", `command: jig verify\ntask: \ncheckout: ${l.root}\npid: 77\nbegan: ${T0 + 75}\n${step === "" ? "" : `checks: ${T0 + since}\n`}step: ${step}\nwaits: ${step === "" ? "/else/where" : ""}\n`);
    for (const at of [180, 210]) {
      l.now = at;
      NOW = T0 + at;
      if (step !== "") touch(busy, at);
      touch(path.join(l.root, ".ai/runtime/steps/77"), at);
      await l.look();
    }
    lives = false;
    if (!left) fs.rmSync(path.dirname(busy), { recursive: true, force: true });
    if (command !== "") writeMain(l.tr, [...lines, use(213, "k", "TaskStop", { task_id: "p1" }), back(214, "k")]);
    l.now = 230;
    NOW = T0 + 230;
    for (const [when, looker] of [["open", l], ["opened after", l.named(undefined)]] as const) {
      // Looked at twice: what is told once more is no other run.
      await looker.look();
      const tests = (await looker.look()).tasks[0]?.tests;
      assert.deepEqual([tests?.runs, tests?.whole, tests?.seconds, tests?.last?.run], its, `${what}, ${when}`);
    }
  }
});

test("a `jig verify` that was refused before it checked anything is no run of tests", async (t) => {
  const l = still(t);
  writeMain(l.tr, [told(0, "Go"), mark(1, "m1"), back(2, "m1"), bash(60, "b0", "npm test", "Runs the tests"), back(70, "b0", "ℹ pass 7\nℹ fail 0"), bash(150, "b2", "make", "Builds it")]);
  verified(l, 101, "fail", undefined, { code: 1, seconds: 1, checked: false });
  assert.match((await seen(l)).rows["tests"] ?? "", /^\+ 10s 7 passed at \d\d:\d\d$/);
});

test("an agent that died is not at work: its transcript ends in the middle, and who started it was told", async (t) => {
  const l = still(t);
  const died = (at: number): string =>
    told(at, `<task-notification>\n<task-id>a1</task-id>\n<tool-use-id>u1</tool-use-id>\n<status>failed</status>\n<summary>Agent "Runs the task" failed: Agent terminated early due to an API error: API Error: Connection "lost".</summary>\n</task-notification>`);
  const agent = [bash(90, "b0", "npm test", "Runs the tests"), sentBack(91, "b0", "p1"), bash(100, "b1", "make", "Builds it"), back(110, "b1")];
  coordinated(l, [died(111), endTurn(112)], agent);
  assert.match((await seen(l)).now.join(), /^Nothing is running\./);
  // Started once more, it works, though the same notice comes again as a stored copy: its time goes on from its last step.
  coordinated(l, [died(111), endTurn(112), died(160), endTurn(161)], [...agent, told(150, "Go on")]);
  assert.match((await seen(l.named("T-1"))).now.join("\n"), /^\* agent 1m thinking after: Builds it \+1 in background$/m);
});

test("the repairs are those of all runs, with the limit only while it counts all of them", async (t) => {
  const l = still(t);
  const state = (repairs: number): void => writeFile(l.root, ".ai/workspace/tasks/T-1/state", `task_id: T-1\nclass: T2\nstatus: active\nbranch: task/T-1\nbase_branch: main\nautopilot: on\nautopilot_repairs: ${repairs}\n`);
  coordinated(l, [], [bash(160, "b2", "make", "Mends it")]);
  journal(l, ["0 start attended", "0 stage implement", "50 stage review", "60 repair one"]);
  state(1);
  assert.match((await seen(l)).rows["review"] ?? "", /repair 1, at most 2$/);
  journal(l, ["0 start attended", "0 stage implement", "50 stage review", "60 repair one", "70 repair two", "80 stop at the limit", "90 resume go on", "100 repair three"]);
  assert.match((await seen(l)).rows["review"] ?? "", /repair 3$/);
});

test("the first test that failed is told by its name while the check runs, and after it by the record", async (t) => {
  const NOW = T0 + 180;
  const l = still(t, { busyIo: { now: () => NOW, pid: 1, alive: (p) => p === 77, sleep: () => Promise.resolve(), every: () => () => undefined } });
  const sent = [told(0, "Go"), mark(1, "m1"), back(2, "m1"), bash(80, "b1", "jig verify", "Checks it all"), sentBack(81, "b1", "p1")];
  writeMain(l.tr, sent);
  const busy = path.join(l.root, ".ai/runtime/verify/busy/run");
  writeFile(l.root, ".ai/runtime/verify/busy/run", `checkout: ${l.root}\npid: 77\nttl: 1800\nsince: ${NOW - 90}\ntests: 118 passed, 1 failed, of 96 files\nfirst_failed: ${T0 + 130} it adds\n`);
  touch(busy, 170);
  const steps = async (): Promise<string[]> => (await seen(l)).steps.slice(1).map((x) => x.slice(6));
  assert.deepEqual(await steps(), ["test: Checks it all in background", "first failed test: it adds"]);
  fs.rmSync(path.dirname(busy), { recursive: true });
  writeMain(l.tr, [...sent, told(171, over("p1"))]);
  verified(l, 170, "fail", { passed: 119, failed: 2 }, { first_failed: "it adds", first_failed_at: T0 + 130 });
  assert.deepEqual(await steps(), ["test: Checks it all in background", "first failed test: it adds", "ended: Checks it all 1m 119 passed, 2 failed"]);
});

test("a finished task of which nothing is left to do does not wait: its request is open and what it taught is recorded", async (t) => {
  const l = still(t);
  journal(l, ["0 start attended", "0 stage analyze", "10 stage implement", "60 stage consolidate"]);
  writeMain(l.tr, [told(0, "Go"), mark(1, "m1"), back(2, "m1"), endTurn(120)]);
  const state = "task_id: T-1\nclass: T2\nstatus: active\nbranch: task/T-1\nbase_branch: main\nautopilot: on\n";
  writeFile(l.root, ".ai/workspace/tasks/T-1/plan.md", "# Plan\n");
  let s = await seen(l);
  assert.match(s.rows["consolidate"] ?? "", /^= .*waiting for you$/);
  assert.equal(s.rows["plan"], "+ written");
  writeFile(l.root, ".ai/workspace/tasks/T-1/state", `${state}pr_url: https://x/1\nknowledge_consolidated: true\n`);
  s = await seen(l);
  assert.match(s.rows["consolidate"] ?? "", /^\+/);
  assert.doesNotMatch(s.all, /waiting for you/);
});
