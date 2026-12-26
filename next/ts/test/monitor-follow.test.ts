// A transcript followed as it grows (src/core/monitor/follow.ts): what runs, what ended, whether the agent works.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Transcript, marksOf } from "../src/core/monitor/follow.ts";
import type { TestCtx } from "./kit.ts";
import { tmpDir } from "./helpers.ts";
import { ENDS, back, bash, endTurn, ms, notice, over, queued, sentBack, told, use } from "./monitor-helpers.ts";

/** A transcript over a file, and a function that adds text to it and reads on. */
function following(t: TestCtx, main = false): { tr: Transcript; more: (...lines: string[]) => Transcript; file: string } {
  const file = path.join(tmpDir(t), "a.jsonl");
  fs.writeFileSync(file, "");
  const tr = new Transcript(file, main);
  const more = (...lines: string[]): Transcript => {
    fs.appendFileSync(file, lines.map((l) => `${l}\n`).join(""));
    assert.equal(tr.read(), true);
    return tr;
  };
  return { tr, more, file };
}

const running = (tr: Transcript): string[] => tr.running().map((s) => s.text);

test("an agent works from its first word until its own turn ends; a notice about another, or a stored copy of one, changes nothing", (t) => {
  const { tr, more } = following(t);
  assert.equal(tr.working, false);
  more(told(0, "Do it"), bash(10, "b1", "make", "Builds it"));
  assert.equal(tr.working, true);
  more(back(20, "b1"), told(22, notice("other", "stopped")));
  assert.equal(tr.working, true, "a notice of somebody else's end is no end of this one");
  more(queued(23, "enqueue", notice("other", "stopped")));
  assert.equal(tr.working, true, "nor is a copy of it put in the queue");
  more(endTurn(30));
  assert.equal(tr.working, false);
  // A stored copy that comes after its end does not start it.
  more(queued(31, "enqueue", notice("other", "completed")), queued(32, "remove", notice("other", "completed")));
  assert.equal(tr.working, false);
  // It was started again after it had finished.
  more(told(40, "One more thing"));
  assert.equal(tr.working, true);
  assert.equal(tr.turnAt, ms(40));
});

test("handing its report over, and being interrupted, both end an agent's turn and the steps it waited for", (t) => {
  const { tr, more } = following(t);
  more(told(0, "Do it"), use(10, "h", "SubagentHandback", { message: "x" }), back(11, "h"));
  // The result of the hand-over comes after it, and is no new turn.
  assert.equal(tr.working, false);
  more(told(20, "Again"), bash(21, "b1", "make", "Builds it"), told(25, "[Request interrupted by user]"));
  assert.equal(tr.working, false);
  assert.deepEqual(running(tr), []);
  assert.deepEqual(tr.steps().map((s) => [s.text, s.end]), [["Builds it", ms(25)]]);
});

test("a command that went to the background runs on until the runtime tells its end, and a repeated notice ends nothing else", (t) => {
  const { tr, more } = following(t);
  more(told(0, "Do it"), bash(10, "b1", "npm test", "Runs the tests"), sentBack(12, "b1", "p1"));
  assert.deepEqual(tr.running().map((s) => [s.text, s.test, s.background]), [["Runs the tests", true, true]]);
  // The same words in the output of a command are no process.
  more(bash(13, "b2", "cat log", "Reads the log"), back(14, "b2", "log: Command running in background with ID: p9."));
  more(queued(20, "enqueue", "<task-notification>\n<task-id>p1</task-id>\n<summary>still going</summary>\n</task-notification>"));
  assert.deepEqual(running(tr), ["Runs the tests"], "news of a process with no status is not its end");
  more(queued(60, "enqueue", notice("p1", "completed")), queued(61, "remove", notice("p1", "completed")));
  assert.deepEqual(running(tr), []);
  assert.equal(tr.testRuns.length, 1);
  assert.equal(tr.testRuns[0]?.end, ms(60));
});

test("a call the runtime refused before it ran is no step", (t) => {
  const { tr, more } = following(t);
  more(told(0, "Do it"), bash(10, "b1", "make", "Builds it"), back(11, "b1", "<tool_use_error>This call has not run</tool_use_error>", undefined, true), bash(12, "b2", "make", "Builds it"), back(13, "b2", "Exit code 2", undefined, true));
  assert.deepEqual(tr.steps().map((s) => s.at), [ms(12)]);
});

test("the result of a test run is kept, and a run that ended at once without a word of its tests is none", (t) => {
  const { tr, more } = following(t);
  more(told(0, "Do it"), bash(10, "b1", "npm test", "Runs the tests"), back(40, "b1", "ℹ pass 7\nℹ fail 2"), bash(50, "b2", "npm test", "Runs them again"), back(51, "b2", "sh: npm: not found"));
  assert.deepEqual(tr.testRuns.map((s) => s.verdict), [{ passed: 7, failed: 2 }]);
  assert.deepEqual(tr.steps().map((s) => s.test), [true, false]);
});

test("only what was added is read; a line written in halves is read once, whole; a shorter file is a new one", (t) => {
  const { tr, more, file } = following(t);
  more(told(0, "Do it"));
  const whole = `${bash(10, "b1", "make", "Собирает 測試")}\n`;
  const bytes = Buffer.from(whole);
  // The cut falls inside a character of several bytes.
  const cut = bytes.indexOf(Buffer.from("測")) + 1;
  fs.appendFileSync(file, bytes.subarray(0, cut));
  tr.read();
  assert.deepEqual(running(tr), []);
  fs.appendFileSync(file, bytes.subarray(cut));
  tr.read();
  tr.read();
  assert.deepEqual(running(tr), ["Собирает 測試"]);
  assert.equal(tr.uses.size, 1);
  fs.writeFileSync(file, `${told(100, "New")}\n`);
  tr.read();
  assert.deepEqual(tr.steps(), []);
  assert.equal(tr.lastAt, ms(100));
});

test("broken lines and unknown kinds are passed over, and a file that is gone says so", (t) => {
  const { tr, more, file } = following(t, true);
  more("{ not json", JSON.stringify({ type: "assistant" }), JSON.stringify({ type: "novelty", timestamp: "x" }), use(5, "s", "Bash", { command: "ls", description: "Of a side chain" }, { isSidechain: true }), bash(6, "b1", "ls", "Looks"));
  assert.deepEqual(running(tr), ["Looks"]);
  fs.rmSync(file);
  assert.equal(tr.read(), false);
});

test("a mark is a command that is run, never one that is quoted, searched for or written down", () => {
  assert.deepEqual(marksOf(".ai/scripts/jig task autopilot T-1 stage review", 5), [{ task: "T-1", kind: "run", at: 5 }]);
  assert.deepEqual(marksOf("cd /x && jig context resolve --task T-1 --stage implement", 5), [{ task: "T-1", kind: "resolve", at: 5 }]);
  for (const c of ['grep -rn "jig task autopilot T-1 stage review" docs', "cat > brief.md <<'E'\njig task autopilot T-1 stage review\nE", "echo jig context resolve --task T-1 --stage review", "jig task autopilot T-1 show # stage"]) {
    assert.deepEqual(marksOf(c, 5), [], c);
  }
});

test("a task a mark names by a variable is known where the same command gave the variable a plain value, and nowhere else", () => {
  const tasks = (c: string): string[] => marksOf(c, 5).map((m) => `${m.kind} ${m.task}`);
  assert.deepEqual(tasks("cd /x; J=.ai/scripts/jig; I=fix-login; $J task start $I && $J task autopilot $I stage plan"), ["run fix-login"]);
  assert.deepEqual(tasks('export ID="T-1"\njig context resolve --task "${ID}" --stage analyze'), ["resolve T-1"]);
  assert.deepEqual(tasks("I=T-1; jig task autopilot $I stage plan; I=T-2; jig task autopilot $I stage plan"), ["run T-1", "run T-2"]);
  for (const c of ["jig task autopilot $I stage plan", "I=$(cat id); jig task autopilot $I stage plan", "I=T-1; I=$1; jig task autopilot $I stage plan", "I=T-1; I+=0; jig task autopilot $I stage plan", "I=T-1 make; jig task autopilot $I stage plan", "for I in T-1 T-2; do jig task autopilot $I stage plan; done"]) assert.deepEqual(tasks(c), [], c);
});

test("a command that was refused never ran, and tests whose time was up did not finish", (t) => {
  const file = path.join(tmpDir(t), "a.jsonl");
  const refusals = ["PreToolUse:Bash hook error: [guard]: not here", "Permission for this command was denied", "The user doesn't want to proceed with this tool use. The tool use was rejected"];
  const lines = [told(0, "Do it"), ...refusals.flatMap((words, i) => [bash(10 + i, `r${i}`, "npm test", "Runs the tests"), back(15 + i, `r${i}`, words, undefined, true)])];
  fs.writeFileSync(file, [...lines, bash(20, "b1", "npm test", "Runs the tests"), back(620, "b1", "Exit code 143\nCommand timed out after 10m 0s\nok 1", undefined, true)].map((x) => `${x}\n`).join(""));
  const tr = new Transcript(file, true);
  tr.read();
  assert.deepEqual(tr.testRuns.map((s) => [s.at, s.run]), [[ms(20), "not finished"]]);
});

test("tests the agent stopped itself did not finish", (t) => {
  const { tr, more } = following(t);
  more(told(0, "Do it"), bash(10, "b1", "npm test > log", "Runs the tests"), sentBack(11, "b1", "p1"), use(50, "k", "TaskStop", { task_id: "p1" }), back(51, "k"));
  assert.deepEqual(tr.testRuns.map((s) => [s.end, s.run]), [[ms(50), "not finished"]]);
});

test("how a run of tests ended is asked of its numbers, of a failed test it names, and of an exit status that is its own", (t) => {
  const out = path.join(tmpDir(t), "p1.output");
  /** What is known of tests sent to the background, by the notice of their end and the file they printed to. */
  const came = (command: string, end: readonly [string, string] = ENDS.passed, printed = ""): string => {
    fs.writeFileSync(out, printed);
    const { tr, more } = following(t);
    more(told(0, "Go"), bash(80, "b1", command, "Checks it"), sentBack(81, "b1", "p1"), told(171, over("p1", `<output-file>${out}</output-file>\n`, end)));
    const { verdict, run } = tr.testRuns[0] ?? {};
    return `${verdict === undefined ? "" : `${verdict.passed}/${verdict.failed} `}${run ?? "not known"}`;
  };
  // One run of tests and nothing else: its exit status, in the runtime's own words.
  for (const c of ["npm test", "cd /x/y && A=1 npm test -- --grep 'a|b' > log 2>&1", "docker compose exec -T app php artisan test", "bash tests/run.sh one"]) assert.equal(came(c), "passed", c);
  assert.equal(came("npm test > log", ENDS.failed), "failed");
  for (const cut of [ENDS.signal, ENDS.stopped, ENDS.timeout, ENDS.urgent, ENDS.lost]) assert.equal(came("timeout 30 npm test > log", cut), "not finished", cut[1]);
  // `jig verify` asks to be run again by its exit status, which is red for any other command.
  assert.equal(came("jig verify > log", ENDS.again), "not finished");
  assert.equal(came("npm test > log", ENDS.again), "failed");
  // Whose exit status it is, is not asked of any other command.
  for (const c of [
    "npm test | tail -3",
    "docker exec app bash -lc 'cd /x && php artisan test --filter Foo 2>&1 | head -20'",
    "bash -c 'npm test'",
    "npm test -w a > a.log 2>&1; npm test -w b > b.log 2>&1",
    "npm test -w a && npm test -w b",
    "npm test || true",
    "npm test > log &",
    "npm test $(cat list)",
    'npm test "$(cat list)"',
    "! npm test",
    "echo a\nnpm test",
    "npm test # it's all\necho it's done",
  ])
    assert.equal(came(c), "not known", c);
  // A failed test in the output is a failure, whatever else was cut from it.
  assert.equal(came("npm test | tail -3", ENDS.passed, "words\nℹ pass 7\nℹ fail 2\n"), "7/2 not known");
  assert.equal(came("bash -c 'npm test | head -20'", ENDS.passed, "   FAILED  Tests\\ATest > it works\n"), "failed");
  assert.equal(came("npm test | head -20", ENDS.passed, "✖ it works (3ms)\nℹ pass 7\n"), "7/0 failed");
  // Numbers alone do not say that the run passed: a summary may have been cut, or say in other words what failed.
  for (const [printed, said] of [
    [" Test Files  1 failed | 3 passed (4)\n      Tests  12 passed (12)\n", "12/0"],
    ["Test Suites: 1 failed, 3 passed, 4 total\nTests:       12 passed, 12 total\n", "12/0"],
    ["==== 3 passed, 1 error in 0.12s ====\n", "3/0"],
    ["ℹ pass 7\nℹ fail 0\nℹ cancelled 1\n", "7/0"],
    ["✖ 3 problems (0 errors, 3 warnings)\nℹ pass 7\nℹ fail 0\n", "7/0"],
  ] as const)
    assert.equal(came("npx eslint . ; npm test | tail -5", ENDS.passed, printed), `${said} not known`);
  assert.equal(came("npm test > log", ENDS.passed, "ℹ pass 7\nℹ fail 0\n"), "7/0 passed");
});
