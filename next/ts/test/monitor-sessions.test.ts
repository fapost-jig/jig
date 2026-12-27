// Work no started task stands for, on the screen of `jig monitor`: a task that was only filed, and a session that has no task. The
// snapshot is gathered from records like those the runtime and Jig leave, by the code the command runs.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { SessionView, Snapshot } from "../src/core/monitor/snapshot.ts";
import { folderOf } from "../src/core/monitor/sessions.ts";
import { writeFile } from "./kit.ts";
import type { TestCtx } from "./kit.ts";
import { iso, writeMain, writeSub } from "./metrics-helpers.ts";
import type { Transcripts } from "./metrics-helpers.ts";
import { back, bash, endTurn, notice, queued, told, use } from "./monitor-helpers.ts";
import { Looker, says, still } from "./monitor-project.ts";

const enters = (at: number, id: string, task: string): string => bash(at, id, `jig context resolve --task ${task} --stage analyze`, `Enters ${task}`);
const titled = (title: string, kind: "custom" | "ai" = "custom"): string => JSON.stringify({ type: `${kind}-title`, [`${kind}Title`]: title });
const home = (l: Looker): Transcripts => ({ ...l.tr, project: path.join(l.tr.config, "projects", folderOf(l.root)) });

/** The transcript of a session started in the clone, `began` seconds after T0. */
function session(l: Looker, id: string, lines: readonly string[], began = 0): void {
  fs.mkdirSync(home(l).project, { recursive: true });
  writeMain(home(l), [JSON.stringify({ type: "user", timestamp: iso(began), cwd: l.root, message: { role: "user", content: "Go" } }), ...lines], id);
}

/** A project whose task T-1 has the state given, and no run. */
function project(t: TestCtx, state: string, opts: ConstructorParameters<typeof Looker>[1] = {}): Looker {
  const l = still(t, opts);
  fs.rmSync(path.join(l.root, ".ai/workspace/tasks/T-1/autopilot"));
  fs.rmSync(path.join(l.root, ".ai/runtime/taken"), { recursive: true });
  writeFile(l.root, ".ai/workspace/tasks/T-1/state", `task_id: T-1\nclass: T2\nbase_branch: main\n${state}`);
  return l;
}
const DONE = "status: consolidated\nbranch: task/T-1\n";
const marks = (l: Looker, ...lines: string[]): void => writeFile(l.root, ".ai/workspace/tasks/T-1/stages", lines.map((x) => `${x}\n`).join(""));
const taken = (l: Looker, id: string): void => writeFile(l.root, `.ai/runtime/taken/T-1/${id}`, `checkout: ${l.root}\ncommand: context resolve\n`);
const steps = (v: Pick<SessionView, "steps"> | undefined): string[] => (v?.steps ?? []).map((x) => x.text);
const names = (s: Snapshot): string[] => s.sessions.map((v) => v.title);

test("a task that was only filed is shown once a stage of it was entered, and not before", async (t) => {
  const l = project(t, "status: active\n");
  session(l, "sess-1", [bash(20, "b1", "cat a", "Reads the code"), back(25, "b1"), bash(100, "b2", "make", "Builds it")]);
  let s = await l.look();
  assert.deepEqual([s.tasks.length, s.quiet, steps(s.sessions[0])], [0, [], ["Reads the code", "Builds it"]]);

  marks(l, `${iso(10)}\tstage\tanalyze`);
  taken(l, "sess-1");
  fs.appendFileSync(path.join(home(l).project, "sess-1.jsonl"), `${enters(110, "m", "T-1")}\n${back(111, "m")}\n`);
  s = await l.look();
  assert.deepEqual(s.tasks.map((x) => [x.id, x.started, x.files, x.stages[0]?.state]), [["T-1", false, undefined, "now"]]);
  assert.deepEqual(says(s), ["agent 180s T-1 / 80s Builds it"]);
  // It stands for the session's work: that has no second place.
  assert.deepEqual(s.sessions, []);
});

test("a session with no task has its own place: its name, its steps and those of its helpers", async (t) => {
  const l = project(t, DONE);
  session(l, "sess-2", [titled("Header fix"), use(20, "u1", "Agent", { description: "Looks around" }), bash(100, "b1", "make", "Builds it")]);
  writeSub(home(l), "a1", "u1", [told(21, "Look for the styles"), bash(50, "h1", "grep x", "Searches"), back(60, "h1")], "sess-2");
  const s = await l.look();
  assert.deepEqual(names(s), ["Header fix"]);
  assert.deepEqual(steps(s.sessions[0]), ["Looks around", "Searches", "Builds it"]);
  assert.equal(s.sessions[0]?.waiting, false);
  assert.deepEqual([...new Set(s.active.map((a) => a.session?.title))], ["Header fix"]);
  assert.deepEqual((await l.named("T-1").look()).sessions, []);
});

test("the name is the person's, else the runtime's, the newest of each, in one line with nothing that moves the cursor", async (t) => {
  const l = project(t, DONE);
  const name = async (...lines: string[]): Promise<string | undefined> => {
    session(l, "sess-2", [...lines, bash(100, "b1", "make", "Builds it")]);
    return names(await still(t).look.call(Object.assign(Object.create(Looker.prototype) as Looker, l, { c: undefined })))[0];
  };
  assert.equal(await name(), "");
  assert.equal(await name(titled("Made up", "ai")), "Made up");
  assert.equal(await name(titled("Mine"), titled("Made up", "ai")), "Mine");
  assert.equal(await name(titled("Mine"), titled("Mine too")), "Mine too");
  assert.equal(await name(titled("a\n\u001b[2Jb\u202ec")), "a bc");
});

test("a session goes on after its task is closed: what it did for the task is not told as work without one", async (t) => {
  const l = project(t, DONE);
  marks(l, `${iso(10)}\tstage\tanalyze`, `${iso(60)}\tend\tshipped`);
  taken(l, "sess-1");
  session(l, "sess-1", [enters(10, "m", "T-1"), back(11, "m"), bash(20, "b1", "cat a", "Reads the code"), back(25, "b1"), bash(100, "b2", "make", "Builds something else")]);
  assert.deepEqual(steps((await l.look()).sessions[0]), ["Builds something else"]);
  // Nor is a helper it starts then the closed task's, in NOW as in the panel.
  fs.appendFileSync(path.join(home(l).project, "sess-1.jsonl"), `${use(120, "u1", "Agent", { description: "Asks around" })}\n${back(121, "u1")}\n`);
  writeSub(home(l), "a1", "u1", [told(122, "Look around"), bash(150, "h1", "grep x", "Searches")]);
  const s = await l.look();
  assert.deepEqual(s.active.map((a) => [a.who, a.task, a.operation?.text]).filter(([who]) => who === "helper"), [["helper", undefined, "Searches"]]);
  assert.deepEqual(steps(s.sessions[0]), ["Builds something else", "Asks around", "Searches"]);
});

test("a session that leads a task on the screen by its agent has no place of its own while the run is on", async (t) => {
  const l = still(t);
  session(l, "sess-1", [use(5, "u1", "Agent", { description: "Runs the task" }), bash(100, "b1", "git diff", "Reads the change")]);
  writeSub(home(l), "a1", "u1", [told(6, "Run T-1"), bash(60, "m", "jig task autopilot T-1 stage implement", "Marks the stage"), back(61, "m"), bash(90, "w", "make", "Works")], "sess-1");
  let s = await l.look();
  assert.deepEqual([s.tasks.length, s.sessions.length], [1, 0]);
  // The run waits for the person, the session goes on with something else.
  const state = path.join(l.root, ".ai/workspace/tasks/T-1/state");
  fs.writeFileSync(state, fs.readFileSync(state, "utf8").replace("autopilot: on", "autopilot: stopped"));
  s = await l.look();
  assert.deepEqual(steps(s.sessions[0]), ["Runs the task", "Reads the change"]);
});

test("a session keeps its place beside a task that a helper of it, long over, once entered", async (t) => {
  const l = project(t, "status: active\n");
  marks(l, `${iso(25)}\tstage\tanalyze`);
  taken(l, "sess-1");
  session(l, "sess-1", [titled("Header fix"), use(20, "u1", "Agent", { description: "Asks around" }), back(40, "u1"), bash(150, "b1", "make", "Builds it")]);
  writeSub(home(l), "a1", "u1", [told(21, "Look at it"), enters(25, "m", "T-1"), back(26, "m"), endTurn(35)]);
  const s = await l.look();
  assert.deepEqual([s.tasks.map((x) => x.id), names(s), steps(s.sessions[0])], [["T-1"], ["Header fix"], ["Asks around", "Builds it"]]);
  assert.deepEqual(s.active.map((a) => [a.session?.title, a.operation?.text]), [["Header fix", "Builds it"]]);
});

test("a session resumed in another folder of the clone is one: with its name, when it began and the task it is at", async (t) => {
  const l = project(t, "status: active\n");
  const inFolder = (folder: string, id: string, lines: readonly string[]): void => {
    const dir = path.join(l.tr.config, "projects", folderOf(path.join(l.root, folder)));
    fs.mkdirSync(dir, { recursive: true });
    writeMain({ ...l.tr, project: dir }, lines, id);
  };
  const goesOn = JSON.stringify({ type: "user", timestamp: iso(100), cwd: path.join(l.root, "docs"), message: { role: "user", content: "Go on" } });
  session(l, "sess-2", [bash(20, "b1", "make", "Builds it"), back(25, "b1")]);
  inFolder("docs", "sess-2", [goesOn, titled("Header fix"), bash(150, "b2", "make docs", "Builds the docs")]);
  inFolder("src", "sess-2", [titled("Header fix")]);
  // This one is at T-1, which it entered before it was resumed.
  marks(l, `${iso(10)}\tstage\tanalyze`);
  taken(l, "sess-1");
  session(l, "sess-1", [enters(10, "m", "T-1"), back(11, "m")]);
  inFolder("docs", "sess-1", [goesOn, bash(150, "b3", "make", "Builds the page")]);
  const s = await l.look();
  assert.deepEqual(s.tasks.map((x) => x.id), ["T-1"]);
  assert.deepEqual(s.sessions.map((v) => [v.title, v.began]), [["Header fix", Date.parse(iso(0))]]);
});

test("a session that ended its turn waits for the person, for ten minutes", async (t) => {
  const l = project(t, DONE);
  session(l, "sess-2", [titled("Header fix"), bash(20, "b1", "make", "Builds it"), back(25, "b1"), endTurn(30)]);
  let s = await l.look();
  assert.deepEqual([s.active, s.sessions[0]?.waiting, steps(s.sessions[0])], [[], true, ["Builds it"]]);
  l.now = 30 + 600;
  assert.equal((await l.look()).sessions.length, 1);
  l.now = 30 + 601;
  s = await l.look();
  assert.deepEqual([s.sessions.length, s.moreSessions], [0, 0]);
});

test("of more than three sessions the newest have a place, in the order they began, and the others are counted", async (t) => {
  const l = project(t, DONE);
  for (const [id, began, last] of [["a", 1, 150], ["b", 2, 50], ["c", 3, 160], ["d", 4, 170], ["e", 5, 40]] as const) session(l, `sess-${id}`, [titled(id), bash(last, "b1", "make", "Builds it")], began);
  const s = await l.look();
  assert.deepEqual([names(s), s.moreSessions], [["a", "c", "d"], 2]);
  // What the others do is still said, and whose it is.
  assert.deepEqual(s.active.map((a) => a.session?.title).toSorted(), ["a", "b", "c", "d", "e"]);
  // One of the others wrote last now: the places stay, until one of the three has nothing to do.
  const add = (id: string, line: string): void => fs.appendFileSync(path.join(home(l).project, `sess-${id}.jsonl`), `${line}\n`);
  add("b", bash(175, "b2", "make", "Builds more"));
  assert.deepEqual(names(await l.look()), ["a", "c", "d"]);
  add("c", endTurn(178));
  assert.deepEqual(names(await l.look()), ["a", "b", "d"]);
});

test("helpers started for a filed task by a session at another one: the filed task is on the screen with what they do", async (t) => {
  // As it was on 2026-12-26: the brief names the worktree to read in, another task's, and the folder of the task it is for.
  const l = project(t, "status: active\nbranch: task/T-1\n");
  marks(l, `${iso(10)}\tstage\tverify`);
  taken(l, "sess-1");
  writeFile(l.root, ".ai/workspace/tasks/drop-tests/state", "task_id: drop-tests\nclass: T2\nstatus: active\n");
  session(l, "sess-1", [enters(10, "m", "T-1"), back(11, "m"), use(20, "u1", "Agent", { description: "Asks around" }), back(21, "u1"), bash(170, "b1", "make", "Builds it")]);
  writeSub(home(l), "a1", "u1", [told(22, "Repository: /x/jig.worktrees/T-1\nRead the task at /x/.ai/workspace/tasks/drop-tests/task.md"), bash(150, "h1", "grep x", "Searches")], "sess-1");
  for (const [look, ids] of [[l, ["T-1", "drop-tests"]], [l.named("drop-tests"), ["drop-tests"]]] as const) {
    const s = await look.look();
    assert.deepEqual(s.tasks.map((x) => x.id), ids);
    const view = s.tasks.find((x) => x.id === "drop-tests");
    assert.deepEqual([view?.started, steps({ steps: view?.steps ?? [] })], [false, ["Searches"]]);
    assert.deepEqual(s.active.filter((a) => a.who === "helper").map((a) => [a.task, a.operation?.text]), [["drop-tests", "Searches"]]);
    assert.deepEqual(s.sessions, []);
  }
  // Once the helper is done nothing of the filed task goes on.
  fs.appendFileSync(path.join(home(l).project, "sess-1/subagents/agent-a1.jsonl"), `${endTurn(160)}\n`);
  assert.deepEqual((await l.look()).tasks.map((x) => x.id), ["T-1"]);
  // Asked for alone it says that nothing runs for it, whatever the session that started the helper does.
  const alone = await l.named("drop-tests").look();
  assert.deepEqual([alone.active, alone.tasks[0]?.steps?.map((x) => x.text)], [[], ["Searches"]]);
});

test("a helper that died is not shown at work, on the screen of all tasks or of the one it was started for", async (t) => {
  const l = project(t, "status: active\nbranch: task/T-1\n");
  marks(l, `${iso(10)}\tstage\tverify`);
  taken(l, "sess-1");
  writeFile(l.root, ".ai/workspace/tasks/drop-tests/state", "task_id: drop-tests\nclass: T2\nstatus: active\n");
  const main = [enters(10, "m", "T-1"), back(11, "m"), use(20, "u1", "Agent", { description: "Asks around" }), back(21, "u1")];
  session(l, "sess-1", main);
  writeSub(home(l), "a1", "u1", [told(22, "Read the task at /x/.ai/workspace/tasks/drop-tests/task.md"), bash(150, "h1", "grep x", "Searches")], "sess-1");
  const helpers = async (look: Looker): Promise<string[]> => (await look.look()).active.filter((a) => a.who === "helper").map((a) => a.operation?.text ?? "");
  assert.deepEqual([await helpers(l), await helpers(l.named("drop-tests"))], [["Searches"], ["Searches"]]);
  fs.appendFileSync(path.join(home(l).project, "sess-1.jsonl"), `${queued(155, "enqueue", notice("a1", "failed"))}\n${bash(170, "b1", "make", "Builds it")}\n`);
  assert.deepEqual([await helpers(l), await helpers(l.named("drop-tests"))], [[], []]);
  // Nor does it bring the task it was started for to the screen, at the very first look either.
  assert.deepEqual((await l.named(undefined).look()).tasks.map((x) => x.id), ["T-1"]);
});

test("a screen that was asked for a task nobody works on does not take what another session did for its last activity", async (t) => {
  const l = project(t, "status: active\nbranch: task/T-1\n");
  marks(l, `${iso(10)}\tstage\tverify`);
  taken(l, "sess-1");
  writeFile(l.root, ".ai/workspace/tasks/drop-tests/state", "task_id: drop-tests\nclass: T2\nstatus: active\n");
  session(l, "sess-1", [enters(10, "m", "T-1"), back(11, "m"), bash(150, "b1", "make", "Builds T-1"), back(170, "b1")]);
  const s = await l.named("drop-tests").look();
  assert.deepEqual([s.active, s.last], [[], undefined]);
});

test("a filed task that was looked at once and left is not said to be in progress", async (t) => {
  const l = project(t, "status: active\n");
  marks(l, `${iso(10)}\tstage\tanalyze`);
  l.now = 13 * 3600;
  const s = await l.look();
  assert.deepEqual([s.tasks.length, s.quiet], [0, []]);
});

test("a helper whose brief names another task is shown for that one, and one that is over takes nobody", async (t) => {
  const l = project(t, DONE);
  writeFile(l.root, ".ai/workspace/tasks/fix-login/state", "task_id: fix-login\nclass: T1\nstatus: active\n");
  session(l, "sess-2", [use(20, "u1", "Agent", { description: "Looks around" }), back(21, "u1")]);
  writeSub(home(l), "a1", "u1", [told(22, "Analyse the task fix-login"), bash(150, "h1", "grep x", "Searches")], "sess-2");
  assert.deepEqual((await l.look()).active.filter((a) => a.who === "helper").map((a) => [a.task, a.operation?.text]), [["fix-login", "Searches"]]);
  writeFile(l.root, ".ai/workspace/tasks/fix-login/state", "task_id: fix-login\nclass: T1\nstatus: consolidated\n");
  assert.deepEqual((await l.named(undefined).look()).active.filter((a) => a.who === "helper").map((a) => a.task), [undefined]);
});
