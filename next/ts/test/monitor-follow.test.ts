// A transcript followed as it grows (src/core/monitor/follow.ts): what runs, what ended, whether the agent works.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Transcript, marksOf } from "../src/core/monitor/follow.ts";
import { paths } from "../src/core/os/paths.ts";
import type { TestCtx } from "./kit.ts";
import { tmpDir } from "./helpers.ts";
import { ENDS, back, bash, endTurn, movedBack, ms, notice, over, queued, sentBack, told, use } from "./monitor-helpers.ts";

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

/** A plan of so many steps with these states: `d` done, `n` now, `o` open. */
const plan = (states: string): Record<string, unknown> => ({ items: [...states].map((s, i) => ({ content: `Part ${i + 1}`, status: { d: "completed", n: "in_progress" }[s] ?? "pending" })), scope: "first_task" });
let calls = 0;
/** A call of the plan that the runtime took, or refused. */
const planned = (input: Record<string, unknown>, tool = "mcp__ccd_turn__update_plan", refused = false): string[] => [use(10, `p${++calls}`, tool, input), back(11, `p${calls}`, refused ? "No such step." : "Plan updated.", undefined, refused)];
const line = (more: Record<string, unknown>, text = "Do that first"): string => JSON.stringify({ ...(JSON.parse(told(20, text)) as object), ...more });
const attached = (kind: string): string => JSON.stringify({ type: "attachment", timestamp: new Date(ms(20)).toISOString(), attachment: { type: "queued_command", commandMode: "prompt", prompt: "Do that first", origin: { kind } } });

/** The forms of the calls and of the words between them, as they stand in real transcripts, and the step the agent is at after them. */
const PLANS: ReadonlyArray<readonly [string, readonly string[], string]> = [
  ["a list", planned(plan("dno")), "step 2 of 3: Part 2"],
  ["a list with a sentence before it", planned({ ...plan("noo"), intro: "I will", advance: true, done: [1] }), "step 1 of 3: Part 1"],
  ["the list of another tool", planned({ todos: plan("dno")["items"] }, "TodoWrite"), "step 2 of 3: Part 2"],
  ["a list of tasks is no plan", planned({ subject: "Part 1" }, "TaskCreate"), ""],
  ["a text of two lines, with a colour in it", planned({ items: [{ content: "Mends\n the \u001b[31mform", status: "in_progress" }] }), "step 1 of 1: Mends the form"],
  ["on to the next", [...planned(plan("noo")), ...planned({ advance: true })], "step 2 of 3: Part 2"],
  ["the next after the present one, not the first that is open", [...planned(plan("dondo")), ...planned({ advance: true })], "step 5 of 5: Part 5"],
  ["with none after it the first that is open", [...planned(plan("odn")), ...planned({ advance: true })], "step 1 of 3: Part 1"],
  ["past the last", [...planned(plan("dn")), ...planned({ advance: true })], ""],
  ["not on", [...planned(plan("noo")), ...planned({ advance: false })], "step 1 of 3: Part 1"],
  ["some done and one begun", [...planned(plan("nooo")), ...planned({ done: [1, 2], start: 3 })], "step 3 of 4: Part 3"],
  ["one begun", [...planned(plan("doo")), ...planned({ done: [], start: 3 })], "step 3 of 3: Part 3"],
  ["some done: at none", [...planned(plan("noo")), ...planned({ done: [1] })], ""],
  ["some done, and on", [...planned(plan("nooo")), ...planned({ done: [1, 2], advance: true })], "step 3 of 4: Part 3"],
  ["one begun and the one before left open", [...planned(plan("noo")), ...planned({ start: 2 })], "step 2 of 3: Part 2"],
  ["a step there is not", [...planned(plan("no")), ...planned({ done: [7], start: 9 })], "step 1 of 2: Part 1"],
  ["a call that was refused", [...planned(plan("noo")), ...planned({ done: [1], start: 3 }, undefined, true)], "step 1 of 3: Part 1"],
  ["a call without an answer yet", [...planned(plan("noo")), use(12, "open", "mcp__ccd_turn__update_plan", { advance: true })], "step 1 of 3: Part 1"],
  ["a call that stands twice", ((c) => [...planned(plan("nooo")), ...c, ...c])(planned({ advance: true })), "step 2 of 4: Part 2"],
  ["a word of the person", [...planned(plan("noo")), told(20, "Do that first")], ""],
  ["a word of the person while the agent works", [...planned(plan("noo")), attached("human")], ""],
  ["the next call after it", [...planned(plan("noo")), told(20, "Go on"), ...planned({ advance: true })], "step 2 of 3: Part 2"],
  ["what nobody said: a notice, a skill, a reminder, another agent, the summary of the conversation", [
    ...planned(plan("noo")),
    told(20, notice("p1", "completed")),
    line({ isMeta: true }, "Base directory for this skill: /x"),
    line({}, "<system-reminder>x</system-reminder>"),
    line({ isMeta: true, origin: { kind: "peer" } }),
    line({ origin: { kind: "task-notification" } }),
    line({ isCompactSummary: true }),
    attached("peer"),
  ], "step 1 of 3: Part 1"],
];

test("the step of its plan an agent is at follows from its calls, and is not known after a word of the person until the next one", (t) => {
  for (const [what, lines, now] of PLANS) assert.equal(following(t, true).more(...lines).plan.now, now, what);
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

test("a command goes on in the background by the runtime's own words, which stand last, under what it had printed; the same words in an output are none", (t) => {
  const { tr, more } = following(t);
  const out = path.join(tmpDir(t), "p1.output");
  more(told(0, "Do it"), bash(10, "b1", "node --test a; node --test b", "Runs the tests"), movedBack(130, "b1", "p1", out, "ℹ pass 53\nℹ fail 0"));
  assert.deepEqual([running(tr), tr.testRuns.length, tr.running()[0]?.output], [["Runs the tests"], 0, paths.fromOs(out)]);
  fs.writeFileSync(out, "ℹ pass 53\nℹ fail 0\nℹ pass 51\nℹ fail 2\n");
  more(told(480, over("p1", `<output-file>${out}</output-file>\n`, ENDS.failed)));
  assert.deepEqual(tr.testRuns.map((s) => [s.end, s.verdict, s.run]), [[ms(480), { passed: 104, failed: 2 }, "failed"]]);
  // The file is gone: how many there were in all is not known, but a failure stays one.
  for (const [printed, run] of [["ℹ pass 53\nℹ fail 0", undefined], ["ℹ pass 53\nℹ fail 2", "failed"]] as const) {
    more(bash(500, "b2", "npm test | cat", "Runs the tests"), movedBack(620, "b2", "p2", "/gone/p2.output", printed), told(700, over("p2", "<output-file>/gone/p2.output</output-file>\n")));
    assert.deepEqual([tr.testRuns.at(-1)?.verdict, tr.testRuns.at(-1)?.run], [undefined, run]);
  }
  const goesOn = (printed: string, facts?: unknown): boolean => {
    const { tr: one, more: add } = following(t);
    return add(told(0, "Do it"), bash(10, "b1", "npm test", "Runs the tests"), back(130, "b1", printed, facts)).running().length === 1;
  };
  const end = "Output is being written to: /x/tasks/p1.output. You will be notified when it completes.";
  // Every form the runtime was seen to write.
  for (const how of ["running in background with ID: p1.", "did not complete within its 120s timeout and was moved to the background (ID: p1).", "was moved to the background (ID: p1) so that a message that arrived while it was running can reach you; it was not interrupted.", "was manually backgrounded by user with ID: p1."])
    for (const before of ["", "ℹ pass 7\n"]) assert.equal(goesOn(`${before}Command ${how} ${end}`), true, how);
  // A command that prints them: with more after it, inside a line, of another file, or where the runtime's own facts name no process.
  const words = `Command was moved to the background (ID: p1) after running for 120s. ${end}`;
  for (const quoted of [`${words}\nℹ pass 7`, `10:02 ${words}`, words.replace("p1.output", "log")]) assert.equal(goesOn(quoted), false, quoted);
  assert.equal(goesOn(words, { stdout: words }), false);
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

/** What is known of tests sent to the background, by the notice of their end and the file they printed to. */
function cameOf(t: TestCtx): (command: string, end?: readonly [string, string], printed?: string) => string {
  const out = path.join(tmpDir(t), "p1.output");
  return (command, end = ENDS.passed, printed = "") => {
    fs.writeFileSync(out, printed);
    const { tr, more } = following(t);
    more(told(0, "Go"), bash(80, "b1", command, "Checks it"), sentBack(81, "b1", "p1"), told(171, over("p1", `<output-file>${out}</output-file>\n`, end)));
    const { verdict, run } = tr.testRuns[0] ?? {};
    return `${verdict === undefined ? "" : `${verdict.passed}/${verdict.failed} `}${run ?? "not known"}`;
  };
}

test("how a run of tests ended is asked of its numbers, of a failed test it names, and of an exit status that is its own", (t) => {
  const came = cameOf(t);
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
  assert.equal(came("npm test | tail -3", ENDS.passed, "words\nℹ pass 7\nℹ fail 2\n"), "7/2 failed");
  assert.equal(came("bash -c 'npm test | head -20'", ENDS.passed, "   FAILED  Tests\\ATest > it works\n"), "failed");
  assert.equal(came("npm test | head -20", ENDS.passed, "✖ it works (3ms)\nℹ pass 7\n"), "7/0 failed");
  // One that was cut off has not passed, whatever it printed.
  assert.equal(came("npm test | tail -5", ENDS.stopped, "ℹ pass 7\nℹ fail 0\n"), "7/0 not finished");
  assert.equal(came("npm test > log", ENDS.passed, "ℹ pass 7\nℹ fail 0\n"), "7/0 passed");
});

test("where only the output tells how tests ended, they passed by a summary that would name what did not, and failed by any word of a runner for it", (t) => {
  const came = cameOf(t);
  const lines: ReadonlyArray<readonly [runner: string, printed: string, said: string]> = [
    // Each number of node's stands on a line of its own: a line that is not there may have been cut off.
    ["node", "ℹ pass 7\nℹ fail 0", "7/0 passed"],
    ["node", "ℹ pass 7", "7/0 not known"],
    ["node", "ℹ pass 7\nℹ fail 0\nℹ pass 5", "12/0 not known"],
    ["node", "ℹ pass 7\nℹ fail 0\nℹ pass 5\nℹ fail 0", "12/0 passed"],
    ["node", "ℹ pass 7\nℹ fail 0\nℹ cancelled 1", "7/0 not finished"],
    ["node", "✖ 3 problems (0 errors, 3 warnings)\nℹ pass 7\nℹ fail 0", "7/0 passed"],
    // Several runs one after another: a failure of an earlier one is not hidden by the last.
    ["node", "ℹ pass 2\nℹ fail 2\nok\nℹ pass 3\nℹ fail 0", "5/2 failed"],
    ["node", "    | ✖ it adds (3ms)\nℹ pass 7\nℹ fail 0", "7/0 failed"],
    ["TAP", "not ok 2 - it adds\n# pass 7\n# fail 1", "7/1 failed"],
    ["TAP", "not ok 2 - it adds # TODO later\n# pass 7\n# fail 0", "7/0 passed"],
    ["tests/run.sh", "12 passed, 0 failed, 1 skipped, 0 not completed", "12/0 passed"],
    ["tests/run.sh", "12 passed, 0 failed, 1 skipped, 2 not completed", "12/0 not finished"],
    ["tests/run.sh", "12 passed, 1 failed, 1 skipped, 0 not completed", "12/1 failed"],
    // The others name what did not pass in the same line: one that names nothing says that nothing did not.
    ["phpunit", "OK (12 tests, 30 assertions)", "12/0 passed"],
    ["phpunit", "OK (1 test, 1 assertion)", "1/0 passed"],
    ["phpunit", "Tests: 12, Assertions: 30, Skipped: 1.", "11/0 passed"],
    ["phpunit", "Tests: 12, Assertions: 30, PHPUnit Notices: 1.", "12/0 passed"],
    ["phpunit", "Tests: 12, Assertions: 30, Incomplete: 1.", "11/0 passed"],
    ["phpunit", "Tests: 12, Assertions: 30, Deprecations: 1.", "12/0 passed"],
    // Whether these make the run red is written in the project's own settings.
    ["phpunit", "Tests: 12, Assertions: 30, Risky: 1.", "11/0 not known"],
    ["phpunit", "Tests: 12, Assertions: 30, Warnings: 1.", "12/0 not known"],
    ["phpunit", "Tests: 12, Assertions: 30, Errors: 1.", "11/1 failed"],
    ["phpunit", "Tests: 12, Assertions: 30, Failures: 2, Risky: 1.", "9/2 failed"],
    ["phpunit", "Tests: 12, Assertions: 30, Errors: 1, Failures: 2, PHPUnit Notices: 4, Risky: 1.", "8/3 failed"],
    ["phpunit", "FAILURES!", "failed"],
    ["phpunit", "ERRORS!", "failed"],
    ["Pest", "  Tests:    3 passed (9 assertions)", "3/0 passed"],
    ["Pest", "  Tests:    2 todos, 1 skipped, 3 passed (9 assertions)", "3/0 passed"],
    ["Pest", "  Tests:    1 incomplete, 3 passed (9 assertions)", "3/0 passed"],
    ["Pest", "  Tests:    1 risky, 3 passed (9 assertions)", "3/0 not known"],
    ["Pest", "  Tests:    1 warning, 3 passed (9 assertions)", "3/0 not known"],
    ["Pest", "  Tests:    1 failed, 3 passed (9 assertions)", "3/1 failed"],
    ["Pest", "  Tests:    1 failed, 1 risky, 3 passed (9 assertions)", "3/1 failed"],
    ["Pest", "  Tests:    1 failed, 2 skipped, 3 passed (9 assertions)", "3/1 failed"],
    ["Pest", "  Tests:    2 failed, 1 warning (9 assertions)", "0/2 failed"],
    ["Pest", "  Tests:    2 failed (9 assertions)", "0/2 failed"],
    ["Pest", "   FAIL  Tests\\Unit\\ATest\n  ⨯ it adds", "failed"],
    ["Pest", "\u001b[41m FAILED \u001b[0m x", "failed"],
    ["Pest", "   3   FAILED  Tests\\A", "failed"],
    ["Pest", "  ..⨯.\n  ⨯⨯..", "failed"],
    // What another program put before the line leaves the failure in it, and not the numbers.
    ["Pest", "12:  Tests:    1 failed, 3 passed (9 assertions)", "failed"],
    ["Pest", "without the guard:   Tests:    1 failed, 3 passed (9 assertions)", "failed"],
    ["Pest", "without the guard:   Tests:    3 passed (9 assertions)", "not known"],
    ["vitest", "      Tests  12 passed (12)", "12/0 passed"],
    ["vitest", "      Tests  12 passed | 2 skipped | 1 todo (15)", "12/0 passed"],
    ["vitest", "      Tests  1 failed | 11 passed (12)", "11/1 failed"],
    ["vitest", " Test Files  1 failed | 3 passed (4)\n      Tests  12 passed (12)", "12/0 failed"],
    ["vitest", " Test Files  4 passed (4)\n      Tests  12 passed (12)\n     Errors  1 error", "12/0 failed"],
    ["vitest", " Test Files  4 passed (4)\n      Tests  12 passed (12)\nType Errors  no errors", "12/0 passed"],
    ["vitest", "Vitest caught 1 unhandled error during the test run.\n      Tests  12 passed (12)", "12/0 failed"],
    ["jest", "12: FAIL src/a.test.ts", "failed"],
    ["jest", "Test Suites: 4 passed, 4 total\nTests:       1 skipped, 12 passed, 13 total", "12/0 passed"],
    ["jest", "Test Suites: 1 failed, 3 passed, 4 total\nTests:       12 passed, 12 total", "12/0 failed"],
    ["jest", "  ● Test suite failed to run\nTests:       12 passed, 12 total", "12/0 failed"],
    ["jest", "Tests:       1 failed, 1 skipped, 11 passed, 13 total", "11/1 failed"],
    ["pytest", "==== 3 passed in 0.12s ====", "3/0 passed"],
    ["pytest", "3 passed, 2 warnings in 0.12s", "3/0 passed"],
    ["pytest", "2 skipped, 3 passed, 1 xfailed, 1 xpassed in 0.12s", "3/0 passed"],
    ["pytest", "==== 3 passed, 1 error in 0.12s ====", "3/1 failed"],
    ["pytest", "ERROR test_a.py::test_two - RuntimeError: no db\n1 passed, 1 error in 0.02s", "1/1 failed"],
    ["pytest", "1 passed, 2 errors in 0.02s", "1/2 failed"],
    ["pytest", "1 failed, 1 passed, 1 error in 0.02s", "1/2 failed"],
    ["pytest", "2 errors in 0.05s", "0/2 failed"],
    ["pytest", "2 skipped, 1 error in 0.05s", "0/1 failed"],
    ["pytest", "ERROR tests/test_a.py", "failed"],
    ["pytest", "INTERNALERROR> KeyError: 'x'\n\n3 passed in 0.12s", "3/0 failed"],
    ["pytest", "!!!!!!! Interrupted: 1 error during collection !!!!!!!", "failed"],
    ["unittest", "Ran 3 tests in 0.01s\n\nFAILED (errors=1)", "failed"],
    ["cargo", "test result: ok. 5 passed; 0 failed; 0 ignored; 0 measured", "5/0 passed"],
    ["cargo", "test result: ok. 3 passed; 0 failed; 0 ignored\n\nerror: 1 target failed:\n    `-p x --lib`", "3/0 failed"],
    ["cargo", "test result: ok. 3 passed; 0 failed; 0 ignored\nerror: test failed, to rerun pass `--lib`", "3/0 failed"],
    ["cargo", "test result: FAILED. 4 passed; 1 failed; 0 ignored", "4/1 failed"],
    ["cargo", "test result: FAILED. 5 passed; 1 failed; 0 ignored\ntest result: ok. 2 passed; 0 failed; 0 ignored", "7/1 failed"],
    ["nextest", "     Summary [   0.1s] 5 tests run: 4 passed, 1 failed, 0 skipped", "failed"],
    ["nextest", "     Summary [   0.1s] 5 tests run: 4 passed, 1 timed out, 0 skipped", "failed"],
    ["go", "--- FAIL: TestX (0.00s)", "failed"],
    ["go", "FAIL\texample.com/a\t0.1s", "failed"],
    ["go", "FAIL", "failed"],
    ["go", "FAILED", "failed"],
    ["gotestsum", "DONE 12 tests, 1 failure in 0.1s", "failed"],
    ["gotestsum", "DONE 12 tests, 1 error in 0.1s", "failed"],
    // Playwright and mocha name what failed on another line.
    ["playwright", "  3 passed (2.1s)", "3/0 not known"],
    ["playwright", "  1 failed\n    a.spec.ts:3:1 › it adds\n  3 passed (2.1s)", "3/1 failed"],
    ["playwright", "  1 interrupted\n  3 passed (2.1s)", "3/0 failed"],
    ["playwright", "  1 did not run\n  3 passed (1.2m)", "3/0 failed"],
    ["mocha", "  12 passing (30ms)\n  1 failing", "failed"],
    ["ava", "  1 test failed", "failed"],
    ["rspec", "12 examples, 1 failure, 1 pending", "failed"],
    ["rspec", "12 examples, 0 failures, 1 error occurred outside of examples", "failed"],
    ["phpspec", "12 examples (11 passed, 1 broken)", "failed"],
    ["behat", "3 scenarios (2 passed, 1 undefined)", "failed"],
    ["rails", "12 runs, 30 assertions, 0 failures, 1 errors, 0 skips", "failed"],
    ["mix", "1 doctest, 12 tests, 1 failure", "failed"],
    ["swift", "Executed 12 tests, with 1 failure (0 unexpected) in 0.1 (0.1) seconds", "failed"],
    ["xcodebuild", "** TEST FAILED **", "failed"],
    ["dotnet", "Failed!  - Failed:     1, Passed:    11, Skipped:     0, Total:    12", "failed"],
    ["mvn", "[ERROR] Tests run: 12, Failures: 0, Errors: 1, Skipped: 0", "failed"],
    ["gradle", "12 tests completed, 1 failed", "failed"],
    ["ctest", "92% tests passed, 1 tests failed out of 12", "failed"],
    ["bun", " 11 pass\n 1 fail", "failed"],
    ["bun", " 11 pass\n 2 skip\n 1 fail\n 30 expect() calls", "failed"],
    ["bun", " 1 fail\n 30 expect() calls\nRan 12 tests across 1 file. [12.00ms]", "failed"],
    // The checks of a pull request, counted by what they say.
    ["uniq -c", "ℹ pass 104\nℹ fail 0\n   1 fail\n  12 pass", "104/0 passed"],
    ["uniq -c", "ℹ pass 104\nℹ fail 0\n  12 pass\n   1 fail", "104/0 passed"],
    ["deno", "FAILED | 11 passed | 1 failed (10ms)", "failed"],
    ["flutter", "00:01 +11 -1: Some tests failed.", "failed"],
    // None of these is a failure, whatever words it has.
    ...["verify: 3 passed, 0 failed\nall good", "no failures", "grep FAILED log", "FAILURES=0", "12 examples, 0 failures", "12 tests, 0 failures", "Tests run: 12, Failures: 0, Errors: 0, Skipped: 0", "Passed!  - Failed:     0, Passed:    12", "100% tests passed, 0 tests failed out of 12", "00:01 +12: All tests passed!", "3 errors, 2 warnings", "ERROR the page was not found"].map((x) => ["no failure", x, "not known"] as const),
  ];
  assert.deepEqual(lines.map(([runner, printed]) => [runner, printed, came("npx eslint . ; npm test | tail -5", ENDS.passed, `${printed}\n`)]), lines);
});

test("the runtime's summary of a conversation it cut short is no word of anybody's: it neither begins a turn in the past nor breaks the work", (t) => {
  const { tr, more } = following(t);
  const summary = (at: number): string => JSON.stringify({ ...(JSON.parse(told(at, "This session is being continued")) as object), isCompactSummary: true });
  const work = (): number[][] => tr.work.map((w) => [w.at, w.end].map((x) => x / 1000 - ms(0) / 1000));
  more(told(0, "Do it"), bash(10, "b1", "make", "Builds it"), back(900, "b1"), summary(20), bash(960, "b2", "make", "Goes on"), back(970, "b2"));
  assert.deepEqual([tr.turnAt, tr.lastAt, tr.working], [ms(0), ms(970), true]);
  // The quarter of an hour in the command is work. A gap of ten minutes with nothing to wait for is not, a shorter one is: a long file is written in one piece.
  assert.deepEqual(work(), [[0, 970]]);
  more(bash(970 + 599, "b3", "make", "Wrote for long"), back(1570, "b3"));
  assert.deepEqual(work(), [[0, 1570]]);
  more(bash(1570 + 600, "b4", "make", "Is back"));
  assert.deepEqual(work(), [[0, 1570], [2170, 2170]]);
  // A summary after the end of a turn does not begin one.
  more(back(2171, "b4"), endTurn(2172), summary(30));
  assert.deepEqual([tr.working, tr.turnAt], [false, ms(0)]);
});
