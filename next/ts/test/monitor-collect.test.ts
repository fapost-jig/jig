// What one look of `jig monitor` gathers over a project (src/core/monitor/collect.ts): whose steps, what runs, and that a source which
// is missing takes only its own part away. Nothing in the project may change by being looked at.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { busyCores } from "../src/core/monitor/collect.ts";
import { doing, wordsOf } from "../src/core/monitor/doing.ts";
import { Transcript } from "../src/core/monitor/follow.ts";
import { readUsual } from "../src/core/monitor/route.ts";
import { folderOf } from "../src/core/monitor/sessions.ts";
import { SCHEMA_VERSION } from "../src/core/metrics/store.ts";
import { openDb } from "../src/core/storage/sqlite.ts";
import { tmpDir } from "./helpers.ts";
import { coreCtx, git, writeFile } from "./kit.ts";
import { T0, iso, touch, writeMain, writeSub } from "./metrics-helpers.ts";
import { back, bash, endTurn, movedBack, ms, over, sentBack, told, use } from "./monitor-helpers.ts";
import { Looker, begin, mark, says, still, verified } from "./monitor-project.ts";

test("the agent, its reviewer and what they do now, the stages, the files and the last steps", async (t) => {
  const l = still(t);
  // The session started the agent, and marked the task itself before the run.
  writeMain(l.tr, [told(-90, "Go"), bash(-80, "m0", "jig context resolve --task T-1 --stage analyze", "Reads"), back(-79, "m0"), use(-5, "u1", "Agent", { description: "Runs the task" })]);
  writeSub(l.tr, "a1", "u1", [told(0, "Run it"), mark(1, "m1"), back(2, "m1"), bash(70, "b1", "npm test", "Runs the tests"), back(100, "b1", "ℹ pass 7\nℹ fail 1"), use(110, "u2", "Agent", { description: "Reviews the change" })]);
  writeSub(l.tr, "a2", "u2", [told(111, "Review it"), bash(112, "r1", "jig context resolve --task T-1 --stage review", "Reads the rules"), back(120, "r1")]);
  const meta = path.join(l.tr.project, "sess-1", "subagents", "agent-a2.meta.json");
  fs.writeFileSync(meta, JSON.stringify({ toolUseId: "u2", agentType: "jig-reviewer", description: "Reviews the change" }));
  const s = await l.look();
  assert.deepEqual(says(s), ["agent 70s Reviews the change", "reviewer 69s Reviews the change / 60s thinking after: Reads the rules", "main session 185s Runs the task"]);
  const [task] = s.tasks;
  assert.deepEqual([task?.id, task?.cls, task?.autopilot, task?.files], ["T-1", "T2", true, 2]);
  assert.equal(task?.stages.find((x) => x.state === "now")?.name, "implement");
  assert.deepEqual(task?.tests, { runs: 1, seconds: 30, running: undefined, last: { at: ms(100), verdict: { passed: 7, failed: 1 }, run: "passed" } });
  assert.deepEqual(task?.steps?.map((x) => `${x.who}|${x.text}`), ["|Marks the stage", "|Runs the tests", "|Reviews the change", "reviewer|Reads the rules"]);
});

test("between two steps an agent thinks after the last one, for as long as that one is over; a new turn does not count from it", (t) => {
  const file = path.join(tmpDir(t), "a.jsonl");
  const add = (...lines: string[]): Transcript => {
    fs.appendFileSync(file, lines.map((x) => `${x}\n`).join(""));
    const tr = new Transcript(file, true);
    tr.read();
    return tr;
  };
  const at = (tr: Transcript, now: number): string[] => doing({ t: tr, over: false }, T0 + now).map((d) => `${d.seconds}s ${wordsOf(d)}`);
  assert.deepEqual(at(add(told(0, "Go")), 5), ["5s thinking"]);
  assert.deepEqual(at(add(bash(10, "b1", "make", "Builds it")), 15), ["5s Builds it"]);
  assert.deepEqual(at(add(back(20, "b1")), 50), ["30s thinking after: Builds it"]);
  // What it sent to the background goes on beside it.
  assert.deepEqual(at(add(bash(60, "b2", "npm test", "Runs the tests"), sentBack(62, "b2", "p1")), 70), ["50s thinking after: Builds it", "10s in background: test: Runs the tests"]);
  assert.deepEqual(at(add(endTurn(80)), 90), ["30s in background: test: Runs the tests"], "a session's own background process goes on between its turns");
  assert.deepEqual(at(add(told(100, "And?")), 103), ["3s thinking after: Builds it", "43s in background: test: Runs the tests"]);
  // A long silence is told as what is seen, not as thinking.
  assert.equal(at(add(), 800)[0], "700s no agent step since: Builds it");
});

test("a finished agent does nothing, and one started again after it works", async (t) => {
  const l = still(t);
  writeMain(l.tr, [told(0, "Go"), use(1, "u1", "Agent", {}), back(150, "u1"), endTurn(151)]);
  const lines = [told(0, "Run it"), mark(2, "m1"), back(3, "m1"), endTurn(140)];
  writeSub(l.tr, "a1", "u1", lines);
  assert.deepEqual(says(await l.look()), []);
  writeSub(l.tr, "a1", "u1", [...lines, told(170, "One more thing")]);
  assert.deepEqual(says(await l.look()), ["agent 10s thinking after: Marks the stage"]);
});

test("an agent woken by its own command in the background goes on, and its time does not begin anew", async (t) => {
  const l = still(t);
  writeMain(l.tr, [told(0, "Go"), use(1, "u1", "Agent", {}), back(2, "u1", "started", { agentId: "a1" }), endTurn(3)]);
  const lines = [told(3, "Run it"), mark(4, "m1"), back(5, "m1"), bash(10, "b1", "make", "Builds it"), sentBack(11, "b1", "p1"), endTurn(12)];
  writeSub(l.tr, "a1", "u1", [...lines, told(170, over("p1"))]);
  fs.writeFileSync(path.join(l.tr.project, "sess-1", "subagents", "agent-a1.meta.json"), JSON.stringify({ toolUseId: "u1", agentType: "general-purpose", description: "Runs the task" }));
  assert.deepEqual(says(await l.look()), ["agent 177s Runs the task / 10s thinking after: Builds it"]);
});

test("the time the machine slept is no work, also in the middle of a step; one the screen alone was stopped for is", async (t) => {
  const night = async (more: readonly string[]): Promise<number | undefined> => {
    const l = still(t);
    const lines = [told(0, "Go"), mark(60, "m1"), back(61, "m1"), bash(100, "b1", "make", "Builds it")];
    writeMain(l.tr, lines);
    await l.look();
    l.now = 30_000;
    writeMain(l.tr, [...lines, ...more, back(29_998, "b1"), bash(29_999, "b9", "make", "Builds it again")]);
    touch(path.join(l.root, ".ai/runtime/taken/T-1/sess-1"), 29_999);
    return (await l.look()).tasks[0]?.stages.find((x) => x.state === "now")?.seconds;
  };
  assert.equal(await night([]), 120);
  assert.equal(await night([bash(9000, "b2", "ls", "Looks")]), 29_940);
});

test("a finished task that is asked for holds what was done for it, and nothing its session did after it", async (t) => {
  const l = still(t);
  writeFile(l.root, ".ai/workspace/tasks/T-1/state", "task_id: T-1\nclass: T2\nstatus: consolidated\nbranch: task/T-1\nbase_branch: main\nautopilot: done\n");
  fs.appendFileSync(path.join(l.root, ".ai/workspace/tasks/T-1/autopilot"), `${iso(100)}\tend\tmerged\n`);
  writeMain(l.tr, [told(0, "Go"), mark(1, "m1"), back(2, "m1"), bash(70, "b0", "npm test", "Tests it"), back(80, "b0", "ℹ pass 7\nℹ fail 0"), endTurn(110), told(120, "Now the other thing"), bash(130, "b1", "npm test", "Tests something else"), back(140, "b1", "ℹ pass 3\nℹ fail 9"), bash(150, "b2", "make", "Builds something else")]);
  const s = await l.named("T-1").look();
  assert.deepEqual([says(s), s.tasks[0]?.steps?.map((x) => x.text), s.tasks[0]?.tests?.last?.verdict], [[], ["Marks the stage", "Tests it"], { passed: 7, failed: 0 }]);
});

test("a task whose run ended and that waits to be merged holds what was still done for it then, and nothing its session is at later", async (t) => {
  const l = still(t);
  writeFile(l.root, ".ai/workspace/tasks/T-1/state", "task_id: T-1\nclass: T2\nstatus: ready\nbranch: task/T-1\nbase_branch: main\nautopilot: done\n");
  fs.appendFileSync(path.join(l.root, ".ai/workspace/tasks/T-1/autopilot"), `${iso(100)}\tend\tready to ship\n`);
  touch(path.join(l.root, ".ai/runtime/taken/T-1/sess-1"), 3660);
  const run = [told(0, "Go"), mark(1, "m1"), back(2, "m1"), bash(70, "b0", "npm test", "Tests it"), back(80, "b0", "ℹ pass 7\nℹ fail 0"), bash(105, "b1", "make", "Says how it went"), back(106, "b1"), endTurn(110)];
  const later = [told(3600, "Now the other thing"), bash(3610, "b2", "npm test", "Tests something else"), back(3620, "b2", "ℹ pass 3\nℹ fail 9"), bash(3630, "b3", "make", "Builds something else")];
  l.now = 3660;
  const look = async (...lines: string[]): Promise<unknown[]> => {
    writeMain(l.tr, [...run, ...lines]);
    const s = await l.named("T-1").look();
    return [says(s), s.tasks[0]?.steps?.map((x) => x.text), s.tasks[0]?.tests?.last?.verdict];
  };
  const its = ["Marks the stage", "Tests it", "Says how it went"];
  assert.deepEqual(await look(...later), [[], its, { passed: 7, failed: 0 }]);
  // Nor is anything else the session enters: only this task, entered again, has its steps from there on.
  const enter = (task: string): string[] => [bash(3625, "m2", `jig context resolve --task ${task} --stage implement`, `Enters ${task}`), back(3626, "m2")];
  assert.deepEqual(await look(...later.slice(0, 3), ...enter("T-1"), bash(3630, "b3", "npm test", "Tests it again")), [["agent 30s test: Tests it again"], [...its, "Enters T-1", "Tests it again"], { passed: 7, failed: 0 }]);
  assert.deepEqual(await look(...later.slice(0, 3), ...enter("T-9"), bash(3630, "b3", "npm test", "Tests that")), [[], its, { passed: 7, failed: 0 }]);
  // What is done in the task's worktree is the task's whenever it is done.
  assert.deepEqual(await look(...later.slice(0, 3), bash(3630, "b3", `cd ${l.root}.worktrees/T-1 && npm test`, "Tests it once more")), [["agent 30s test: Tests it once more"], [...its, "Tests it once more"], { passed: 7, failed: 0 }]);
  // What an agent of the run is told later, while the one that started it is at another task, is of no use to this one.
  writeSub(l.tr, "a1", "u1", [told(50, "Help"), mark(51, "h1"), back(52, "h1"), endTurn(60), told(3627, "And that"), bash(3630, "h2", "npm test", "Tests that too")]);
  assert.deepEqual((await look(use(49, "u1", "Agent", { description: "Helps" }), back(61, "u1"), ...later.slice(0, 3), ...enter("T-9")))[0], []);
});

test("a session that went from one task to the next: each task has its own steps and runs of tests, and what runs is the second one's", async (t) => {
  const l = still(t);
  begin(l.root, "T-2", "task/T-2");
  for (const id of ["T-1", "T-2"]) {
    fs.rmSync(path.join(l.root, ".ai/workspace/tasks", id, "autopilot"));
    writeFile(l.root, `.ai/workspace/tasks/${id}/state`, `task_id: ${id}\nclass: T2\nstatus: active\nbranch: task/${id}\nbase_branch: main\n`);
    writeFile(l.root, `.ai/workspace/tasks/${id}/stages`, `${iso(id === "T-1" ? 1 : 60)}\tstage\timplement\n`);
  }
  const enter = (at: number, id: string, task: string): string => bash(at, id, `jig context resolve --task ${task} --stage implement --files x`, `Enters ${task}`);
  const lines = [told(0, "Go"), enter(1, "m1", "T-1"), back(2, "m1"), bash(10, "b1", "npm test", "Tests the first"), back(20, "b1", "ℹ pass 7\nℹ fail 0"), use(25, "u1", "Agent", { description: "Finds the callers" }), back(26, "u1"), enter(60, "m2", "T-2"), back(61, "m2"), bash(70, "b2", "npm test", "Tests the second"), sentBack(72, "b2", "p2"), bash(80, "b3", "make", "Builds it")];
  writeMain(l.tr, lines);
  writeSub(l.tr, "a1", "u1", [told(26, "Find them"), bash(30, "h1", "grep x", "Searches")]);
  let s = await l.look();
  assert.deepEqual(says(s).map((x, i) => `${s.active[i]?.task} ${x}`), ["T-1 helper 150s Searches", "T-2 agent 100s Builds it +1 in background"]);
  assert.deepEqual(s.tasks.map((x) => x.steps?.map((y) => y.text)), [["Enters T-1", "Tests the first", "Finds the callers", "Searches"], ["Enters T-2", "Tests the second", "Builds it"]]);
  assert.deepEqual(s.tasks.map((x) => [x.tests?.runs, x.tests?.running]), [[1, undefined], [1, { seconds: 110, verdict: undefined }]]);
  // Its turn is over, and what it sent to the background for the second task goes on: nobody waits for the person yet.
  writeMain(l.tr, [...lines, back(90, "b3"), endTurn(95)]);
  s = await l.look();
  assert.deepEqual(s.tasks.map((x) => x.waiting), ["", ""]);
  // And now that is over too: the second task waits, the first one has been left.
  writeSub(l.tr, "a1", "u1", [told(26, "Find them"), bash(30, "h1", "grep x", "Searches"), back(31, "h1"), endTurn(32)]);
  writeMain(l.tr, [...lines, back(90, "b3"), endTurn(95), told(100, `<task-notification>\n<task-id>p2</task-id>\n<status>completed</status>\n</task-notification>`), endTurn(101)]);
  s = await l.look();
  assert.deepEqual(s.tasks.map((x) => x.waiting), ["", "waiting for you"]);
});

test("a run of tests is of the task whose worktree it runs in, whoever runs it, and one in a copy elsewhere is no task's", async (t) => {
  const l = new Looker(t);
  const [tree, copy] = [path.join(tmpDir(t), "T-2"), path.join(tmpDir(t), "copy")];
  begin(l.root, "T-2", "task/T-2");
  git(l.root, "worktree", "add", "-q", "-b", "task/T-2", tree, "main");
  fs.mkdirSync(path.join(copy, "code"), { recursive: true });
  const run = (at: number, id: string, command: string, printed: string): string[] => [bash(at, id, command, `Runs ${id}`), back(at + 5, id, printed)];
  // The session leads T-1. It runs the tests of T-2 in the worktree of that one, and tries things out in a copy.
  writeMain(l.tr, [told(0, "Go"), mark(1, "m1"), back(2, "m1"), ...run(70, "own", `cd ${l.root} && npm test`, "ℹ pass 7\nℹ fail 0"), ...run(80, "other", `cd ${tree} && npm test`, "ℹ pass 31\nℹ fail 0"), ...run(90, "copied", `S=${copy}; cd $S/code; npm test`, "ℹ pass 5\nℹ fail 4"), bash(120, "b1", "make", "Builds it")]);
  const s = await l.look();
  assert.deepEqual(s.tasks.map((x) => [x.id, x.tests?.runs, x.tests?.last?.verdict]), [["T-1", 1, { passed: 7, failed: 0 }], ["T-2", 1, { passed: 31, failed: 0 }]]);
  assert.deepEqual(s.tasks.map((x) => x.steps?.map((y) => y.text)), [["Marks the stage", "Runs own", "Runs copied", "Builds it"], ["Runs other"]]);
});

test("a command of a helper that has finished is still told while it is alive, and one of somebody at work, or that has ended, is not", async (t) => {
  let alive: string[] = [];
  const l = still(t, { written: () => alive });
  // As deep as the runtime has it: the folders of the sessions beside this one are looked through too.
  const dir = path.join(tmpDir(t), "project", "sess-1", "tasks");
  fs.mkdirSync(dir, { recursive: true });
  const out = (id: string): string => path.join(dir, `${id}.output`);
  for (const id of ["p1", "p2", "p3", "p4"]) fs.writeFileSync(out(id), "waits\n");
  alive = ["p1", "p2", "p3", "p4"].map(out);
  const sleeps = (at: number, id: string, text: string): string[] => [bash(at, `b${id}`, "sleep 9000", text), sentBack(at + 1, `b${id}`, id, out(id))];
  writeMain(l.tr, [told(-90, "Go"), use(-5, "u1", "Agent", { description: "Runs the task" }), ...sleeps(100, "p2", "Waits for CI"), endTurn(110)]);
  writeSub(l.tr, "a1", "u1", [told(0, "Run it"), mark(1, "m1"), back(2, "m1"), ...sleeps(70, "p1", "Waits for the result"), use(139, "e", "SubagentHandback", {})]);
  // One that finished before the task began is followed no more: its transcript is looked into for the command's sake.
  touch(writeSub(l.tr, "a0", "u0", [told(-9000, "Look"), bash(-8000, "b4", "sleep 9999", "Watches the log"), movedBack(-7880, "b4", "p4", out("p4"), "a line"), use(-7870, "e", "SubagentHandback", {})]), -7870);
  // Nobody knows the third: no transcript names it.
  assert.deepEqual(says(await l.look()), ["main session 80s in background: Waits for CI", "command 8180s left running: Watches the log, by a helper that has finished", "command 110s left running: Waits for the result, by an agent that has finished"]);
  l.now += 4 * 3600;
  const s = await l.look();
  assert.equal(says(s).at(-1), "command 14510s left running: Waits for the result, by an agent that has finished");
  assert.notEqual(s.tasks[0]?.atWork, true, "it is no work");
  for (const id of ["p1", "p4"]) fs.appendFileSync(out(id), "\n[killed]\n");
  l.now += 60;
  assert.doesNotMatch(says(await l.look()).join(), /left running/);
});

test("with no record of the agent, or a broken one, the rest of the picture stays and nothing says that work stopped", async (t) => {
  const l = new Looker(t);
  let [task] = (await l.look()).tasks;
  assert.deepEqual([task?.steps, task?.tests, task?.waiting, task?.noSteps], [undefined, undefined, "", "unknown, no Claude Code session of this task was found"]);
  assert.equal(task?.stages.find((x) => x.state === "now")?.name, "implement");
  assert.equal(task?.files, 2);
  // Later the transcript is there but broken, the store is no store and git cannot tell what the task changed.
  l.now += 700;
  writeMain(l.tr, ["{ broken", "null", "[]"]);
  writeFile(l.root, ".ai/runtime/jig.db", "no database at all");
  git(l.root, "branch", "-D", "main");
  const s = await l.look();
  [task] = s.tasks;
  assert.deepEqual([task?.files, task?.noSteps, task?.waiting], [undefined, "unknown, no session here marked a stage of this task", ""]);
  assert.equal(task?.stages.find((x) => x.state === "now")?.name, "implement");
  assert.equal(s.cores, undefined);
});

test("looking changes nothing: the store is only read, and no file of the project is written", async (t) => {
  const l = new Looker(t);
  const db = openDb(path.join(l.root, ".ai/runtime/jig.db"));
  db.exec("CREATE TABLE stage (stage TEXT, seconds INTEGER, extra TEXT); PRAGMA user_version = 1");
  for (const n of [100, 200, 300]) db.prepare("INSERT INTO stage VALUES ('implement', ?, NULL)").run(n);
  db.close();
  writeMain(l.tr, [told(0, "Go"), mark(1, "m1"), back(2, "m1")]);
  // Git would write its index anew for a file whose time alone changed, under a lock the agent's own git may want.
  touch(path.join(l.root, "a.txt"), 0);
  const files = (): string[] =>
    fs
      .readdirSync(l.root, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile() && !/jig\.db-(shm|wal)$/.test(e.name))
      .map((e) => path.join(e.parentPath, e.name))
      .map((f) => `${path.relative(l.root, f)} ${createHash("sha256").update(fs.readFileSync(f)).digest("hex")} ${fs.statSync(f).mtimeMs}`)
      .sort();
  const before = files();
  const s = await l.look();
  assert.equal(s.tasks[0]?.stages.find((x) => x.name === "implement")?.usual, 200);
  assert.deepEqual(files(), before);
});

test("a store of a newer Jig says nothing of what is usual", (t) => {
  const l = still(t);
  const db = openDb(path.join(l.root, ".ai/runtime/jig.db"));
  db.exec(`CREATE TABLE stage (stage TEXT, seconds INTEGER, extra TEXT); PRAGMA user_version = ${SCHEMA_VERSION}`);
  for (const n of [100, 200, 300]) db.prepare("INSERT INTO stage VALUES ('review', ?, NULL)").run(n);
  assert.deepEqual([...readUsual(coreCtx(l.root))], [["review", 200]]);
  db.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
  db.close();
  assert.equal(readUsual(coreCtx(l.root)).size, 0);
});

test("a task that waits for CI, and a run of the checks with its count, are shown as what runs", async (t) => {
  const NOW = T0 + 180;
  const l = still(t, { busyIo: { now: () => NOW, pid: 1, alive: (p) => p === 77, sleep: () => Promise.resolve(), every: () => () => undefined } });
  assert.deepEqual(says(await l.look()), []);
  // The two times of this record are the real clock's: it is a live wait.
  const real = Math.floor(Date.now() / 1000);
  writeFile(l.root, ".ai/runtime/shipping/T-1", `pid: ${process.pid}\nsince: ${iso(60)}\ndeadline: ${real + 600}\n`);
  assert.deepEqual(says(await l.look()), ["jig task ship 120s waits for CI"]);
  const verifying = async (record: string): Promise<unknown[]> => {
    writeFile(l.root, ".ai/runtime/verify/busy/run", `${record}pid: 77\nttl: 1800\nsince: ${NOW - 30}\n`);
    touch(path.join(l.root, ".ai/runtime/verify/busy/run"), 170);
    const [a] = (await l.look()).active;
    return [a?.who, a?.task, a?.what, a?.seconds, a?.tests];
  };
  assert.deepEqual(await verifying(`checkout: ${l.root}\ntests: 5 passed, 0 failed, of 9 files\n`), ["jig verify", "T-1", "", 30, { passed: 5, failed: 0, files: 9 }]);
  assert.deepEqual(await verifying("checkout: /else/where\nby: tests/run.sh\n"), ["tests/run.sh", undefined, "in where", 30, undefined]);
});

test("where a run of the checks leaves no record, that none is seen is not said to be none", async (t) => {
  const l = still(t);
  writeFile(l.root, ".ai/config.local.yaml", "verify.busy_ttl: 0\n");
  writeMain(l.tr, [told(0, "Go"), mark(1, "m1"), back(2, "m1"), bash(100, "v1", "jig verify", "Checks it")]);
  const s = await l.look();
  assert.deepEqual(s.unknown, ["jig verify: unknown, a run leaves no record here (verify.busy_ttl is 0)"]);
  // Nor does one wait for another here: all its time is that of tests.
  assert.deepEqual([s.tasks[0]?.tests?.seconds, s.tasks[0]?.tests?.running], [80, { seconds: 80, verdict: undefined }]);
});

test("that nobody is at work is said only where it is known: not beside a command in the background or a check, not for Codex, not without records", async (t) => {
  let NOW = T0 + 180;
  const l = still(t, { busyIo: { now: () => NOW, pid: 1, alive: (p) => p === 77, sleep: () => Promise.resolve(), every: () => () => undefined } });
  const at = async (now: number, look = l): Promise<unknown[]> => {
    look.now = now;
    const [x] = (await look.look()).tasks;
    return [x?.atWork === true, x?.idle, x?.stages.find((y) => y.state === "now")?.seconds];
  };
  // No transcript at all: the journal's time, and no word of anybody.
  assert.deepEqual(await at(180), [false, "unknown", 120]);
  const agent = [told(0, "Run it"), mark(60, "m1"), back(61, "m1"), bash(100, "b1", "make all", "Builds it all"), sentBack(101, "b1", "p1"), endTurn(110)];
  const lead = [told(-90, "Go"), use(-5, "u1", "Agent", { description: "Runs the task" }), sentBack(-4, "u1", "a1"), endTurn(-3)];
  writeMain(l.tr, lead);
  writeSub(l.tr, "a1", "u1", agent);
  // A command in the background for 20 minutes, then half an hour of nothing.
  assert.deepEqual(await at(1300, l.named(undefined)), [true, undefined, 1240]);
  writeSub(l.tr, "a1", "u1", [...agent, told(1400, over("p1")), endTurn(1410)]);
  writeMain(l.tr, [...lead, told(1411, over("a1")), endTurn(1412)]);
  const other = l.named("T-1");
  // Where nothing runs at all, the stage does not go on either, however short that is.
  assert.deepEqual((await at(1430, other)).slice(0, 2), [false, { seconds: 20, silent: false }]);
  assert.deepEqual((await at(3210, other)).slice(0, 2), [false, { seconds: 1800, silent: false }]);
  // Only a check runs: work again, and seen once, by its record alone.
  NOW = T0 + 3300;
  writeFile(l.root, ".ai/runtime/verify/busy/run", `checkout: ${l.root}\npid: 77\nttl: 1800\nsince: ${NOW - 60}\n`);
  touch(path.join(l.root, ".ai/runtime/verify/busy/run"), 3290);
  assert.deepEqual((await at(3300, other)).slice(0, 2), [true, undefined]);
  const s = await other.look();
  assert.deepEqual([says(s).filter((x) => x.startsWith("jig")).length, s.tasks[0]?.tests?.runs], [1, 1]);
  fs.rmSync(path.join(l.root, ".ai/runtime/verify"), { recursive: true });
  // Codex implements it: its sessions are not read.
  fs.appendFileSync(path.join(l.root, ".ai/workspace/tasks/T-1/state"), "executor_implement_runtime: codex\n");
  assert.deepEqual((await at(3400, other)).slice(0, 2), [false, undefined]);
});

test("a review goes on while a reviewer works: marked with none it stands without a time, and after the last one with theirs", async (t) => {
  const l = still(t);
  fs.appendFileSync(path.join(l.root, ".ai/workspace/tasks/T-1/autopilot"), `${iso(100)}\tstage\treview\n`);
  const lead = [told(0, "Go"), bash(1, "m1", "jig task autopilot T-1 stage review", "Marks the stage"), back(2, "m1")];
  const review = async (now: number, ticks = false): Promise<unknown[]> => {
    const look = Object.assign(l.named("T-1"), { ticks });
    look.now = now;
    const [x] = (await look.look()).tasks;
    const row = x?.stages.find((y) => y.name === "review");
    return [row?.state, row?.seconds, row?.away, x?.atWork];
  };
  // Whoever leads the task runs tests meanwhile: that is no review.
  writeMain(l.tr, [...lead, bash(110, "b1", "npm test", "Runs the tests")]);
  assert.deepEqual(await review(180), ["now", undefined, { silent: undefined, finished: false }, true]);
  // Codex reviews: its sessions are not read, and the journal is all there is.
  const state = path.join(l.root, ".ai/workspace/tasks/T-1/state");
  const before = fs.readFileSync(state, "utf8");
  fs.appendFileSync(state, "executor_review_runtime: codex\n");
  assert.deepEqual(await review(180), ["now", 80, undefined, true]);
  fs.writeFileSync(state, before);
  // A reviewer from 120 on, silent since 160, then done, while the session goes on.
  writeMain(l.tr, [...lead, use(119, "u2", "Agent", { description: "Reviews the change" }), sentBack(120, "u2", "a2"), bash(125, "b1", "npm test", "Runs the tests")]);
  const read = [told(120, "Review it"), bash(130, "r1", "grep x", "Reads the change"), back(160, "r1")];
  writeSub(l.tr, "a2", "u2", read);
  fs.writeFileSync(path.join(l.tr.project, "sess-1", "subagents", "agent-a2.meta.json"), JSON.stringify({ toolUseId: "u2", agentType: "jig-reviewer", description: "Reviews the change" }));
  assert.deepEqual(await review(180), ["now", 60, undefined, true]);
  assert.deepEqual(await review(180, true), ["now", 60, undefined, true], "a look is of one moment, however long it takes");
  assert.deepEqual(await review(860), ["now", 40, { silent: 700, finished: true }, true]);
  writeSub(l.tr, "a2", "u2", [...read, use(170, "e", "SubagentHandback", {})]);
  fs.writeFileSync(path.join(l.tr.project, "sess-1", "subagents", "agent-a2.meta.json"), JSON.stringify({ toolUseId: "u2", agentType: "jig-reviewer", description: "Reviews the change" }));
  assert.deepEqual(await review(860), ["now", 50, { silent: undefined, finished: true }, true]);
});

test("the last activity is remembered of a session that has been silent for hours", async (t) => {
  const l = still(t);
  writeFile(l.root, ".ai/workspace/tasks/T-1/state", "task_id: T-1\nclass: T2\nstatus: consolidated\nbranch: task/T-1\nbase_branch: main\n");
  const project = path.join(l.tr.config, "projects", folderOf(l.root));
  fs.mkdirSync(project, { recursive: true });
  const file = writeMain({ ...l.tr, project }, [JSON.stringify({ type: "user", timestamp: iso(0), cwd: l.root, message: { role: "user", content: "Go" } }), bash(150, "b1", "make", "Builds it"), back(170, "b1"), endTurn(175)]);
  touch(file, 175);
  assert.equal((await l.look()).last?.text, "Builds it");
  l.now = 170 + 3 * 3600;
  assert.deepEqual((await l.look()).last, { seconds: 3 * 3600, text: "Builds it" });
});

test("a task begun after the first look is in the next one, one whose run ended is not, and one untouched for long is only named", async (t) => {
  const l = still(t);
  assert.deepEqual((await l.look()).tasks.map((x) => x.id), ["T-1"]);
  begin(l.root, "T-2", "task/T-2");
  let s = await l.look();
  assert.deepEqual(s.tasks.map((x) => [x.id, x.files]), [["T-1", 2], ["T-2", undefined]]);
  fs.appendFileSync(path.join(l.root, ".ai/workspace/tasks/T-1/autopilot"), `${iso(170)}\tend\tdone\n`);
  l.now += 13 * 3600;
  s = await l.look();
  assert.deepEqual([s.tasks.map((x) => x.id), s.quiet], [[], ["T-2"]]);
});

test("only as many last steps as asked for, the newest", async (t) => {
  const l = still(t, { steps: 3 });
  writeMain(l.tr, [told(0, "Go"), mark(1, "m1"), back(2, "m1"), ...[1, 2, 3, 4, 5].flatMap((n) => [bash(n * 10, `b${n}`, "make", `Step ${n}`), back(n * 10 + 5, `b${n}`)])]);
  assert.deepEqual((await l.look()).tasks[0]?.steps?.map((x) => x.text), ["Step 3", "Step 4", "Step 5"]);
});

test("the busy cores are those between two readings, and unknown without two that differ", () => {
  const cpu = (busy: number, total: number): { cores: number; busy: number; total: number } => ({ cores: 8, busy, total });
  assert.deepEqual(busyCores(cpu(100, 1000), cpu(150, 1200)), { busy: 2, of: 8 });
  assert.equal(busyCores(cpu(100, 1000), cpu(100, 1000)), undefined);
  assert.equal(busyCores(undefined, cpu(1, 2)), undefined);
});
