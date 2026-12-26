// What one look of `jig monitor` gathers over a project (src/core/monitor/collect.ts): whose steps, what runs, and that a source which
// is missing takes only its own part away. Nothing in the project may change by being looked at.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { busyCores, doing } from "../src/core/monitor/collect.ts";
import { Transcript } from "../src/core/monitor/follow.ts";
import { readUsual } from "../src/core/monitor/route.ts";
import { SCHEMA_VERSION } from "../src/core/metrics/store.ts";
import { openDb } from "../src/core/storage/sqlite.ts";
import { tmpDir } from "./helpers.ts";
import { coreCtx, git, writeFile } from "./kit.ts";
import { T0, iso, touch, writeMain, writeSub } from "./metrics-helpers.ts";
import { back, bash, endTurn, ms, sentBack, told, use } from "./monitor-helpers.ts";
import { Looker, begin, mark, says } from "./monitor-project.ts";

test("the agent, its reviewer and what they do now, the stages, the files and the last steps", async (t) => {
  const l = new Looker(t);
  // The session started the agent, and marked the task itself before the run.
  writeMain(l.tr, [told(-90, "Go"), bash(-80, "m0", "jig context resolve --task T-1 --stage analyze", "Reads"), back(-79, "m0"), use(-5, "u1", "Agent", { description: "Runs the task" })]);
  writeSub(l.tr, "a1", "u1", [told(0, "Run it"), mark(1, "m1"), back(2, "m1"), bash(70, "b1", "npm test", "Runs the tests"), back(100, "b1", "ℹ pass 7\nℹ fail 1"), use(110, "u2", "Agent", { description: "Reviews the change" })]);
  writeSub(l.tr, "a2", "u2", [told(111, "Review it"), bash(112, "r1", "jig context resolve --task T-1 --stage review", "Reads the rules"), back(120, "r1")]);
  const meta = path.join(l.tr.project, "sess-1", "subagents", "agent-a2.meta.json");
  fs.writeFileSync(meta, JSON.stringify({ toolUseId: "u2", agentType: "jig-reviewer" }));
  const s = await l.look();
  assert.deepEqual(says(s), ["agent 70s Reviews the change", "reviewer 60s thinking after: Reads the rules", "main session 185s Runs the task"]);
  const [task] = s.tasks;
  assert.deepEqual([task?.id, task?.cls, task?.autopilot, task?.files], ["T-1", "T2", true, 2]);
  assert.equal(task?.stages.find((x) => x.state === "now")?.name, "implement");
  assert.deepEqual(task?.tests, { runs: 1, running: undefined, last: { at: ms(70), verdict: { passed: 7, failed: 1 }, run: "passed" } });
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
  const at = (tr: Transcript, now: number): string[] => doing({ t: tr, over: false }, T0 + now).map((d) => `${d.seconds}s ${d.text}`);
  assert.deepEqual(at(add(told(0, "Go")), 5), ["5s thinking"]);
  assert.deepEqual(at(add(bash(10, "b1", "make", "Builds it")), 15), ["5s Builds it"]);
  assert.deepEqual(at(add(back(20, "b1")), 50), ["30s thinking after: Builds it"]);
  // What it sent to the background goes on beside it.
  assert.deepEqual(at(add(bash(60, "b2", "npm test", "Runs the tests"), sentBack(62, "b2", "p1")), 70), ["50s thinking after: Builds it", "10s Runs the tests"]);
  assert.deepEqual(doing({ t: add(), over: false }, T0 + 70).map((d) => d.background), [false, true]);
  assert.deepEqual(at(add(endTurn(80)), 90), ["30s Runs the tests"], "a session's own background process goes on between its turns");
  assert.deepEqual(at(add(told(100, "And?")), 103), ["3s thinking after: Builds it", "43s Runs the tests"]);
  // A long silence is told as what is seen, not as thinking.
  assert.equal(at(add(), 500)[0], "400s no new records after: Builds it");
});

test("a finished agent does nothing, and one started again after it works", async (t) => {
  const l = new Looker(t);
  writeMain(l.tr, [told(0, "Go"), use(1, "u1", "Agent", {}), back(150, "u1"), endTurn(151)]);
  const lines = [told(0, "Run it"), mark(2, "m1"), back(3, "m1"), endTurn(140)];
  writeSub(l.tr, "a1", "u1", lines);
  assert.deepEqual(says(await l.look()), []);
  writeSub(l.tr, "a1", "u1", [...lines, told(170, "One more thing")]);
  assert.deepEqual(says(await l.look()), ["agent 10s thinking after: Marks the stage"]);
});

test("a session that leads the task and ended its turn waits for the person", async (t) => {
  const l = new Looker(t);
  writeMain(l.tr, [told(0, "Go"), mark(1, "m1"), back(2, "m1"), endTurn(120)]);
  const s = await l.look();
  assert.equal(s.tasks[0]?.waiting, "waiting for you");
  assert.deepEqual(s.last, { seconds: 80, text: "jig task autopilot" }, "the last thing recorded names the command, never its arguments");
});

test("a session that went from one task to the next: each task has its own steps and runs of tests, and what runs is the second one's", async (t) => {
  const l = new Looker(t);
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
  assert.deepEqual(s.active.map((a) => `${a.task} ${a.who}: ${a.background ? "in background: " : ""}${a.text}`), ["T-1 helper: Searches", "T-2 agent: in background: Tests the second", "T-2 agent: Builds it"]);
  assert.deepEqual(s.tasks.map((x) => x.steps?.map((y) => y.text)), [["Enters T-1", "Tests the first", "Finds the callers", "Searches"], ["Enters T-2", "Tests the second", "Builds it"]]);
  assert.deepEqual(s.tasks.map((x) => [x.tests?.runs, x.tests?.running]), [[1, undefined], [1, 110]]);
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
  const l = new Looker(t);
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
  const l = new Looker(t, { busyIo: { now: () => NOW, pid: 1, alive: (p) => p === 77, sleep: () => Promise.resolve(), every: () => () => undefined } });
  assert.deepEqual(says(await l.look()), []);
  // The two times of this record are the real clock's: it is a live wait.
  const real = Math.floor(Date.now() / 1000);
  writeFile(l.root, ".ai/runtime/shipping/T-1", `pid: ${process.pid}\nsince: ${iso(60)}\ndeadline: ${real + 600}\n`);
  assert.deepEqual(says(await l.look()), ["jig task ship 120s waits for CI"]);
  const verifying = async (record: string): Promise<unknown[]> => {
    writeFile(l.root, ".ai/runtime/verify/busy/run", `${record}pid: 77\nttl: 1800\nsince: ${NOW - 30}\n`);
    touch(path.join(l.root, ".ai/runtime/verify/busy/run"), 170);
    const [a] = (await l.look()).active;
    return [a?.who, a?.task, a?.text, a?.seconds, a?.tests];
  };
  assert.deepEqual(await verifying(`checkout: ${l.root}\ntests: 5 passed, 0 failed, of 9 files\n`), ["jig verify", "T-1", "", 30, { passed: 5, failed: 0, files: 9 }]);
  assert.deepEqual(await verifying("checkout: /else/where\nby: tests/run.sh\n"), ["tests/run.sh", undefined, "in where", 30, undefined]);
});

test("where a run of the checks leaves no record, that none is seen is not said to be none", async (t) => {
  const l = new Looker(t);
  writeFile(l.root, ".ai/config.local.yaml", "verify.busy_ttl: 0\n");
  assert.deepEqual((await l.look()).unknown, ["jig verify: unknown, a run leaves no record here (verify.busy_ttl is 0)"]);
});

test("a task begun after the first look is in the next one, one whose run ended is not, and one untouched for long is only named", async (t) => {
  const l = new Looker(t);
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
  const l = new Looker(t, { steps: 3 });
  writeMain(l.tr, [told(0, "Go"), mark(1, "m1"), back(2, "m1"), ...[1, 2, 3, 4, 5].flatMap((n) => [bash(n * 10, `b${n}`, "make", `Step ${n}`), back(n * 10 + 5, `b${n}`)])]);
  assert.deepEqual((await l.look()).tasks[0]?.steps?.map((x) => x.text), ["Step 3", "Step 4", "Step 5"]);
});

test("the busy cores are those between two readings, and unknown without two that differ", () => {
  const cpu = (busy: number, total: number): { cores: number; busy: number; total: number } => ({ cores: 8, busy, total });
  assert.deepEqual(busyCores(cpu(100, 1000), cpu(150, 1200)), { busy: 2, of: 8 });
  assert.equal(busyCores(cpu(100, 1000), cpu(100, 1000)), undefined);
  assert.equal(busyCores(undefined, cpu(1, 2)), undefined);
});
