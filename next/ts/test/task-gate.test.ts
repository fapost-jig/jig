// `jig task gate` (core/task/gate.ts): the human gate of a T3/T4 design — who may approve it, what an approval and an
// answer write, the `--json` envelope and its refusals, and how a decision answers a stopped run
// (ADR-0031, adr-20261119-a-gate-takes-an-answer). Moved from tests/task.t.sh (task bash-tests-to-ts).

import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { design, jig, jigTask, localConfig, ok, readFile, routeTask, state, stateValue, taskProject, writeFile } from "./task-helpers.ts";

test("the gate is refused for a T2 task, an unclassified one, one with no design, an unknown decision and an unknown task", async (t) => {
  const dir = await routeTask(t, "--class", "T2");
  design(dir);
  let r = await jigTask(dir, ["gate", "T-1", "approved"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /T-1 is T2; only T3 and T4 tasks have a human gate/);
  assert.equal(stateValue(dir, "T-1", "gate"), undefined);

  await ok(dir, ["task", "new", "T-2"]);
  r = await jigTask(dir, ["gate", "T-2", "approved"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /T-2 is unclassified; only T3 and T4 tasks have a human gate/);

  await ok(dir, ["task", "new", "T-3", "--class", "T3", "--goal", "The goal."]);
  r = await jigTask(dir, ["gate", "T-3", "approved"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /T-3 has no design\.md to approve/);

  design(dir, "T-3");
  r = await jigTask(dir, ["gate", "T-3", "rejected"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /unknown decision: rejected/);

  r = await jigTask(dir, ["gate", "NOPE", "approved"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /unknown task: NOPE/);
});

test("an approval writes gate and the design hash the review receipt pins", async (t) => {
  const dir = await routeTask(t, "--class", "T3");
  design(dir, "T-1", "# design\n");
  assert.equal(await ok(dir, ["task", "gate", "T-1", "approved"]), "gate: approved\n");
  assert.equal(stateValue(dir, "T-1", "gate"), "approved");
  const pin = stateValue(dir, "T-1", "gate_design");
  assert.ok(pin !== undefined && pin !== "", state(dir, "T-1"));
  await ok(dir, ["task", "receipt", "T-1", "--stage", "review"]);
  const receipt = fs.readFileSync(`${dir}/.ai/workspace/tasks/T-1/receipt`, "utf8");
  assert.equal(/^design:\s*(.*)$/m.exec(receipt)?.[1], pin);
});

// ---- the rest of the gate: keys, status page, --json / --revision, an answer, a stopped run --------------------------

const exists = (dir: string, rel: string): boolean => fs.existsSync(`${dir}/${rel}`);

/** `jig task <args> --json`'s envelope, parsed, with the process's own words. */
async function json(dir: string, args: readonly string[]) {
  const r = await jigTask(dir, [...args, "--json"]);
  const env = JSON.parse(r.out) as Record<string, any>;
  return { ...r, env, data: env.data as Record<string, any>, errCode: env.error?.code as string | undefined, errMessage: env.error?.message as string | undefined };
}

/** The tasks `jig task list --all --json` lists, and the revision it read. */
async function listed(dir: string): Promise<{ revision: number; tasks: Record<string, any>[] }> {
  const e = JSON.parse(await ok(dir, ["task", "list", "--all", "--json"]));
  return { revision: e.revision, tasks: e.data.tasks };
}
const revisionOf = async (dir: string): Promise<number> => (await listed(dir)).revision;
const gateOf = async (dir: string, id = "T-1"): Promise<Record<string, any> | null> => (await listed(dir)).tasks.find((x) => x.id === id)?.gate;
const gateStateOf = async (dir: string): Promise<string | undefined> => (await gateOf(dir))?.state;
const unattended = (dir: string): void => localConfig(dir, "autopilot.unattended: true");
const noTmp = (dir: string, id = "T-1"): boolean => !fs.readdirSync(`${dir}/.ai/workspace/tasks/${id}`).some((n) => n.startsWith("state.tmp"));

/** A started T3 task T-1 with a design to approve (`_tw_t3`). */
async function t3(t: { after(fn: () => void): void }): Promise<string> {
  const dir = await routeTask(t, "--class", "T3");
  design(dir);
  return dir;
}

const QUESTIONS = `# Design

The decision in one paragraph.

## Gate questions

### Which card is shown?
Context line one.
Context line two.
- the gate card
- the stop card
Recommended: the first, one card per situation.

### Is the limit five?
Recommended: yes.

## Alternatives

### Not a question
- not an option
`;

/** A started T3 task T-1 whose design asks two gate questions (`_ga_task`). */
async function questionsTask(t: { after(fn: () => void): void }): Promise<string> {
  const dir = await routeTask(t, "--class", "T3");
  design(dir, "T-1", QUESTIONS);
  return dir;
}

/** An attended run stopped at the gate (`_ga_stopped_run`). */
async function stoppedRun(t: { after(fn: () => void): void }): Promise<string> {
  const dir = await questionsTask(t);
  await ok(dir, ["task", "autopilot", "T-1", "start"]);
  await ok(dir, ["task", "autopilot", "T-1", "stop", "--reason", "design waits at the gate"]);
  return dir;
}

test("task set refuses the gate and pr_url keys, before an answer and after one", async (t) => {
  const dir = await routeTask(t, "--class", "T3");
  design(dir, "T-1", QUESTIONS);
  for (const key of ["gate", "gate_design", "pr_url"]) {
    const r = await jigTask(dir, ["set", "T-1", key, "x"]);
    assert.equal(r.code, 1, key);
    assert.match(r.err, /not writable/, key);
  }
  await ok(dir, ["task", "gate", "T-1", "answered", "--answer", "x"]);
  const r = await jigTask(dir, ["set", "T-1", "gate", "approved"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /not writable/);
});

test("the status page says a design waits, is approved, or changed after its approval", async (t) => {
  const dir = await routeTask(t, "--class", "T3");
  design(dir, "T-1", "# design v1\n");
  const page = ".ai/runtime/status.html";
  await ok(dir, ["status", "--html"]);
  assert.match(readFile(dir, page), /A design is waiting for your decision/);

  await ok(dir, ["task", "gate", "T-1", "approved"]);
  // The in-process run does not redraw the page when a command ends (the launcher does); `status --html` draws it.
  await ok(dir, ["status", "--html"]);
  let html = readFile(dir, page);
  assert.match(html, /design approved/);
  assert.doesNotMatch(html, /A design is waiting for your decision/);

  design(dir, "T-1", "# design v2\n");
  await ok(dir, ["task", "set", "T-1", "status", "active"]);
  await ok(dir, ["status", "--html"]);
  assert.match(readFile(dir, page), /A design changed after you approved it/);
});

test("gate --json answers with the task and the approval, as one write of two revisions", async (t) => {
  const dir = await t3(t);
  const before = await revisionOf(dir);
  const r = await json(dir, ["gate", "T-1", "approved"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.err, "");
  assert.equal(r.out.trimEnd().split("\n").length, 1, "stdout is more than the envelope");
  const pin = stateValue(dir, "T-1", "gate_design");
  assert.ok(pin);
  const task = (await listed(dir)).tasks[0] as Record<string, any>;
  assert.deepEqual(r.data, { task, gate: { state: "approved", by: "human", design: pin } });
  assert.equal(stateValue(dir, "T-1", "gate"), "approved");
  assert.equal(stateValue(dir, "T-1", "gate_by"), "human");
  assert.ok(noTmp(dir));
  // The table agrees: nothing waits at the gate now.
  const row = task.actions.find((a: any) => a.id === "approve-gate");
  assert.deepEqual({ command: row.command, offered: row.offered }, { command: "jig task gate T-1 approved", offered: false });
  assert.equal((await revisionOf(dir)) - before, 2, "one write must raise the revision by exactly two");

  // The same approval in text, with the revision it read.
  await ok(dir, ["task", "new", "T-2", "--class", "T3", "--goal", "The goal."]);
  design(dir, "T-2", "# design\n");
  let rev = await revisionOf(dir);
  const text = await jigTask(dir, ["gate", "T-2", "approved", "--revision", String(rev)]);
  assert.equal(text.code, 0);
  assert.equal(text.out, "gate: approved\n");
  assert.equal(stateValue(dir, "T-2", "gate_by"), "human");
  // --json and --revision in either order.
  await ok(dir, ["task", "new", "T-3", "--class", "T3", "--goal", "The goal."]);
  design(dir, "T-3", "# design\n");
  rev = await revisionOf(dir);
  const odd = await jigTask(dir, ["gate", "--json", "T-3", "approved", "--revision", String(rev)]);
  assert.equal(odd.code, 0, odd.err);
  assert.deepEqual(JSON.parse(odd.out).data.gate.state, "approved");
  assert.equal(JSON.parse(odd.out).data.gate.by, "human");
});

test("gate --json --by agent in an unattended run says who approved", async (t) => {
  const dir = await t3(t);
  unattended(dir);
  await ok(dir, ["task", "autopilot", "T-1", "start"]);
  const r = await json(dir, ["gate", "T-1", "approved", "--by", "agent"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.data.gate.state, "approved");
  assert.equal(r.data.gate.by, "agent");
  assert.match(r.data.gate.design, /^[0-9a-f]+$/);
  assert.equal(stateValue(dir, "T-1", "gate_by"), "agent");
});

test("gate --json refusals carry their codes and write nothing", async (t) => {
  const dir = await t3(t);
  const before = state(dir, "T-1");
  const usage: (readonly string[])[] = [
    ["gate", "T-1", "rejected"],
    ["gate", "T-1", "approved", "--by", "robot"],
    ["gate", "T-1", "approved", "--by"],
    ["gate", "T-1", "approved", "--revision", "08"],
    ["gate", "T-1", "approved", "--revision"],
    ["gate", "T-1", "approved", "--revision", ""],
    ["gate", "T-1", "approved", "--bogus"],
    ["gate", "T-1", "approved", "extra"],
    ["gate", "T-1"],
    ["gate", "bad!id", "approved"],
  ];
  for (const a of usage) {
    const r = await json(dir, a);
    assert.equal(r.errCode, "usage", a.join(" "));
    assert.equal(r.code, 1, a.join(" "));
  }
  let r = await json(dir, ["gate", "NOPE", "approved"]);
  assert.equal(r.errCode, "not-found");
  assert.match(r.errMessage ?? "", /unknown task: NOPE/);
  // The self-approval of a run, outside one, is nobody's to act on.
  r = await json(dir, ["gate", "T-1", "approved", "--by", "agent"]);
  assert.equal(r.errCode, "failed");
  assert.match(r.errMessage ?? "", /the gate is the human's/);
  assert.equal(state(dir, "T-1"), before, "a refused approval changed the state");
  assert.ok(noTmp(dir));
});

test("gate --json without a gate is no-gate", async (t) => {
  const dir = await routeTask(t, "--class", "T2");
  design(dir);
  let r = await json(dir, ["gate", "T-1", "approved"]);
  assert.equal(r.errCode, "no-gate");
  assert.match(r.errMessage ?? "", /T-1 is T2; only T3 and T4 tasks have a human gate/);
  await ok(dir, ["task", "new", "T-2", "--class", "T3", "--goal", "The goal."]);
  r = await json(dir, ["gate", "T-2", "approved"]);
  assert.equal(r.errCode, "no-gate");
  assert.match(r.errMessage ?? "", /T-2 has no design\.md to approve/);
  await ok(dir, ["task", "new", "T-3"]);
  r = await json(dir, ["gate", "T-3", "approved"]);
  assert.equal(r.errCode, "no-gate");
  assert.match(r.errMessage ?? "", /T-3 is unclassified/);
});

test("gate --json inside an unattended run is autopilot-running, then autopilot-stopped", async (t) => {
  const dir = await t3(t);
  unattended(dir);
  await ok(dir, ["task", "autopilot", "T-1", "start"]);
  let r = await json(dir, ["gate", "T-1", "approved"]);
  assert.equal(r.errCode, "autopilot-running");
  assert.match(r.errMessage ?? "", /this approval is the agent's: jig task gate T-1 approved --by agent/);
  await jigTask(dir, ["autopilot", "T-1", "stop", "--reason", "which name?"]);
  assert.match(state(dir, "T-1"), /autopilot: stopped/);
  r = await json(dir, ["gate", "T-1", "approved"]);
  assert.equal(r.errCode, "autopilot-stopped");
  assert.match(r.errMessage ?? "", /T-1 is stopped/);
  assert.doesNotMatch(state(dir, "T-1"), /gate: approved/);
});

test("gate --json at the unattended repair limit is autopilot-stopped", async (t) => {
  const dir = await routeTask(t, "--class", "T3");
  unattended(dir);
  await ok(dir, ["task", "autopilot", "T-1", "start"]);
  await ok(dir, ["task", "autopilot", "T-1", "repair", "--reason", "r1"]);
  await ok(dir, ["task", "autopilot", "T-1", "repair", "--reason", "r2"]);
  await jigTask(dir, ["autopilot", "T-1", "repair", "--reason", "r3"]);
  design(dir);
  const r = await json(dir, ["gate", "T-1", "approved"]);
  assert.equal(r.errCode, "autopilot-stopped");
  assert.match(r.errMessage ?? "", /exhausted its unattended repair limit/);
  assert.doesNotMatch(state(dir, "T-1"), /gate: approved/);
});

test("a stale --revision refuses the approval, in --json and in text, and writes nothing", async (t) => {
  const dir = await t3(t);
  const now = await revisionOf(dir);
  const old = now + 7;
  const before = state(dir, "T-1");
  let r = await json(dir, ["gate", "T-1", "approved", "--revision", String(old)]);
  assert.equal(r.code, 1);
  assert.equal(r.errCode, "stale-revision");
  assert.match(r.errMessage ?? "", new RegExp(`the clone changed since revision ${old}`));
  assert.equal(state(dir, "T-1"), before, "a refused approval changed the state");
  assert.equal(await revisionOf(dir), now, "a refused approval moved the revision");
  assert.ok(noTmp(dir));
  // A design rewritten after the read: the revision the person saw is stale.
  const seen = await revisionOf(dir);
  writeFile(dir, "d.md", "# design\n\nrewritten\n");
  await ok(dir, ["task", "artifact", "write", "T-1", "design", "--from", "d.md"]);
  r = await json(dir, ["gate", "T-1", "approved", "--revision", String(seen)]);
  assert.equal(r.errCode, "stale-revision");
  assert.doesNotMatch(state(dir, "T-1"), /gate: approved/);
  // The text form refuses the same way.
  const text = await jigTask(dir, ["gate", "T-1", "approved", "--revision", String(seen)]);
  assert.equal(text.code, 1);
  assert.match(text.err, new RegExp(`the clone changed since revision ${seen}`));
  assert.doesNotMatch(state(dir, "T-1"), /gate: approved/);
});

test("an answer writes the state, the answers journal and what task show says", async (t) => {
  const dir = await questionsTask(t);
  const r = await jigTask(dir, ["gate", "T-1", "answered", "--answer", "the stop card; limit stays"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, "gate: answered\n");
  assert.equal(stateValue(dir, "T-1", "gate"), "answered");
  assert.equal(stateValue(dir, "T-1", "gate_by"), "human");
  const hash = stateValue(dir, "T-1", "gate_design");
  assert.ok(hash);
  const lines = readFile(dir, ".ai/workspace/tasks/T-1/gate-answers").trimEnd().split("\n");
  assert.equal(lines.length, 1);
  const [at, pin, by, text] = (lines[0] as string).split("\t");
  assert.equal(pin, hash);
  assert.equal(by, "human");
  assert.equal(text, "the stop card; limit stays");
  assert.match(at as string, /T/);
  assert.equal(await gateStateOf(dir), "answered");
  // The answer pins the same design a review receipt does, as an approval does.
  await ok(dir, ["task", "receipt", "T-1", "--stage", "review"]);
  assert.equal(/^design:\s*(.*)$/m.exec(readFile(dir, ".ai/workspace/tasks/T-1/receipt"))?.[1], hash);
  // Answering again before the rewrite: a new line, and the latest is shown.
  const again = await jigTask(dir, ["gate", "T-1", "answered", "--answer", "second thoughts"]);
  assert.equal(again.code, 0, again.err);
  const journal = readFile(dir, ".ai/workspace/tasks/T-1/gate-answers").trimEnd().split("\n");
  assert.equal(journal.length, 2);
  const show = await ok(dir, ["task", "show", "T-1"]);
  assert.match(show, /gate: answered/);
  assert.match(show, /gate_state: answered/);
  assert.match(show, / second thoughts/);
  assert.doesNotMatch(show, /the stop card/);
  const lastAt = (journal[1] as string).split("\t")[0];
  assert.match(show, new RegExp(`gate_answer: ${lastAt} second thoughts`));
});

test("task show prints no gate_answer line before an answer", async (t) => {
  const dir = await questionsTask(t);
  const show = await ok(dir, ["task", "show", "T-1"]);
  assert.match(show, /gate_state: waiting/);
  assert.doesNotMatch(show, /gate_answer:/);
});

test("gate answered --json names the answer and lands as one write", async (t) => {
  const dir = await t3(t);
  const before = await revisionOf(dir);
  const r = await json(dir, ["gate", "T-1", "answered", "--answer", "use the second one"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out.trimEnd().split("\n").length, 1);
  assert.equal((await revisionOf(dir)) - before, 2, "one write must raise the revision by exactly two");
  assert.equal(r.data.gate.state, "answered");
  assert.equal(r.data.gate.by, "human");
  assert.match(r.data.gate.design, /^[0-9a-f]+$/);
  assert.equal(r.data.gate.answer, "use the second one");
  // The task in the reply is the one after the write.
  assert.deepEqual({ ...r.data.task.gate, answer: { text: r.data.task.gate.answer.text } }, { state: "answered", by: null, questions: null, answer: { text: "use the second one" } });
  assert.match(r.data.task.gate.answer.at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  assert.ok(noTmp(dir));
  // --revision before or after the answer; a stale one is refused.
  let rev = await revisionOf(dir);
  let again = await json(dir, ["gate", "T-1", "answered", "--revision", String(rev), "--answer", "again"]);
  assert.equal(again.code, 0, again.err);
  again = await json(dir, ["gate", "T-1", "answered", "--answer", "stale", "--revision", String(before)]);
  assert.equal(again.errCode, "stale-revision");
  assert.doesNotMatch(readFile(dir, ".ai/workspace/tasks/T-1/gate-answers"), /stale/);
});

test("an answer's refusals write nothing", async (t) => {
  const dir = await questionsTask(t);
  const before = state(dir, "T-1");
  const cases: [readonly string[], RegExp | undefined][] = [
    [["gate", "T-1", "answered"], /--answer is required/],
    [["gate", "T-1", "answered", "--answer", ""], undefined],
    [["gate", "T-1", "answered", "--answer", "one\ntwo"], undefined],
    [["gate", "T-1", "answered", "--answer", "one\ttwo"], /a single line with no tab/],
    [["gate", "T-1", "answered", "--answer"], undefined],
    [["gate", "T-1", "answered", "--answer", "x", "--by", "agent"], /an answer is a human's/],
    [["gate", "T-1", "approved", "--answer", "x"], undefined],
  ];
  for (const [a, msg] of cases) {
    const r = await json(dir, a);
    assert.equal(r.errCode, "usage", a.join(" "));
    if (msg !== undefined) assert.match(r.errMessage ?? "", msg, a.join(" "));
  }
  const nope = await json(dir, ["gate", "NOPE", "answered", "--answer", "x"]);
  assert.equal(nope.errCode, "not-found");
  assert.equal(state(dir, "T-1"), before, "a refused answer changed the state");
  assert.equal(exists(dir, ".ai/workspace/tasks/T-1/gate-answers"), false, "a refused answer was journalled");
  assert.ok(noTmp(dir));
});

test("an answer without a gate is no-gate", async (t) => {
  const dir = await routeTask(t, "--class", "T2");
  design(dir, "T-1", "# design\n");
  let r = await json(dir, ["gate", "T-1", "answered", "--answer", "x"]);
  assert.equal(r.errCode, "no-gate");
  await ok(dir, ["task", "new", "T-2", "--class", "T3", "--goal", "The goal."]);
  r = await json(dir, ["gate", "T-2", "answered", "--answer", "x"]);
  assert.equal(r.errCode, "no-gate");
  assert.match(r.errMessage ?? "", /T-2 has no design\.md to answer/);
});

test("an answer is refused once the design is approved, and taken again when it changed", async (t) => {
  const dir = await questionsTask(t);
  await ok(dir, ["task", "gate", "T-1", "approved"]);
  const text = await jigTask(dir, ["gate", "T-1", "answered", "--answer", "too late"]);
  assert.equal(text.code, 1);
  assert.match(text.err, /T-1's design is approved; nothing waits at its gate/);
  const r = await json(dir, ["gate", "T-1", "answered", "--answer", "too late"]);
  assert.equal(r.errCode, "failed");
  assert.equal(await gateStateOf(dir), "approved");
  assert.equal(exists(dir, ".ai/workspace/tasks/T-1/gate-answers"), false);
  // The design moved after the approval: the gate is `changed`, and takes one.
  fs.appendFileSync(`${dir}/.ai/workspace/tasks/T-1/design.md`, "\nmore\n");
  const now = await jigTask(dir, ["gate", "T-1", "answered", "--answer", "now"]);
  assert.equal(now.code, 0, now.out + now.err);
  assert.equal(await gateStateOf(dir), "answered");
});

test("an answered gate waits again when the design is rewritten, and an approval still follows an answer", async (t) => {
  const dir = await questionsTask(t);
  await ok(dir, ["task", "gate", "T-1", "answered", "--answer", "go with the first"]);
  assert.equal(await gateStateOf(dir), "answered");
  // Nothing was approved, so the rewrite is `waiting`, never `changed`.
  await ok(dir, ["task", "artifact", "write", "T-1", "design", "--from", "-"], { stdin: "# Design v2\n\n## Gate questions\n\nNone.\n" });
  assert.equal(await gateStateOf(dir), "waiting");
  // `task show` says so too: the `gate` key stays `answered`, the state does not.
  assert.match(await ok(dir, ["task", "show", "T-1"]), /gate_state: waiting/);
  // The past answer stays beside the new questions, for the board to show.
  const gate = await gateOf(dir);
  assert.equal(gate?.state, "waiting");
  assert.equal(gate?.by, null);
  assert.deepEqual(gate?.questions, []);
  assert.equal(gate?.answer.text, "go with the first");
  // Approving after an answer, without rewriting, is allowed: the human changed their mind.
  await ok(dir, ["task", "gate", "T-1", "answered", "--answer", "wait"]);
  const r = await jigTask(dir, ["gate", "T-1", "approved"]);
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(await gateStateOf(dir), "approved");
});

test("an answered gate does not pass the route", async (t) => {
  const dir = await questionsTask(t);
  await ok(dir, ["task", "gate", "T-1", "answered", "--answer", "wait"]);
  await ok(dir, ["task", "receipt", "T-1", "--stage", "architecture-review"]);
  const r = await jigTask(dir, ["set", "T-1", "status", "ready"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /human gate \(no approval recorded: jig task gate T-1 approved\)/);
});

test("the gate's questions are read from the design", async (t) => {
  const dir = await questionsTask(t);
  assert.deepEqual(await gateOf(dir), {
    state: "waiting",
    by: null,
    questions: [
      { question: "Which card is shown?", context: "Context line one. Context line two.", options: ["the gate card", "the stop card"], recommendation: "the first, one card per situation." },
      { question: "Is the limit five?", context: null, options: [], recommendation: "yes." },
    ],
    answer: null,
  });
});

test("gate questions: none, empty, escaped and fenced", async (t) => {
  const dir = await routeTask(t, "--class", "T3");
  const questions = async (): Promise<unknown> => (await gateOf(dir))?.questions;
  // A task without a design has no gate at all.
  assert.equal(await gateOf(dir), null);
  // No section: null.
  design(dir, "T-1", "# Design\n\n## Alternatives\n\n### Not a question\n");
  assert.equal(await questions(), null);
  assert.equal((await gateOf(dir))?.answer, null);
  // A section with no question: [].
  design(dir, "T-1", "# Design\n\n## Gate questions\n\nNone.\n\n## Alternatives\n");
  assert.deepEqual(await questions(), []);
  // The section at the end of the file, a question with no options, escapes.
  design(dir, "T-1", '# Design\n\n## Gate questions\n### Say "why"?\n');
  assert.deepEqual(await questions(), [{ question: 'Say "why"?', context: null, options: [], recommendation: null }]);
  // A heading and a question inside a fenced block are neither.
  design(
    dir,
    "T-1",
    "# Design\n\n```\n## Gate questions\n### Not this\n```\n\n## Gate questions\n\n### The real one\n```\n## Alternatives\n### Nor this\n- nor this\n```\n- yes\n",
  );
  assert.deepEqual(await questions(), [{ question: "The real one", context: null, options: ["yes"], recommendation: null }]);
  // Only fenced: no section at all.
  design(dir, "T-1", "# Design\n\n```\n## Gate questions\n### x\n```\n");
  assert.equal(await questions(), null);
});

const rowOf = (task: Record<string, any>, id: string): Record<string, any> => task.actions.find((a: any) => a.id === id);

test("the actions table offers answer-gate beside approve-gate, and withholds it once approved", async (t) => {
  const dir = taskProject(t);
  await ok(dir, ["task", "new", "big", "--class", "T3"]);
  await ok(dir, ["task", "artifact", "write", "big", "design", "--from", "-"], { stdin: "the design\n" });
  const next = async (): Promise<Record<string, any>> => (await listed(dir)).tasks[0] as Record<string, any>;
  let task = await next();
  const ids = task.actions.map((a: any) => a.id);
  const i = ids.indexOf("approve-gate");
  assert.deepEqual(ids.slice(i, i + 3), ["approve-gate", "answer-gate", "answer-stop"]);
  assert.deepEqual(rowOf(task, "approve-gate"), { id: "approve-gate", command: "jig task gate big approved", offered: true, reason: null });
  assert.deepEqual(rowOf(task, "answer-gate"), { id: "answer-gate", command: "jig task gate big answered --answer <text>", offered: true, reason: null });
  await ok(dir, ["task", "gate", "big", "answered", "--answer", "x"]);
  task = await next();
  assert.equal(rowOf(task, "answer-gate").offered, true);
  assert.equal(rowOf(task, "approve-gate").offered, true);
  await ok(dir, ["task", "gate", "big", "approved"]);
  task = await next();
  assert.deepEqual(rowOf(task, "answer-gate"), {
    id: "answer-gate",
    command: "jig task gate big answered --answer <text>",
    offered: false,
    reason: "task gate: big's design is approved; nothing waits at its gate",
  });
  fs.appendFileSync(`${dir}/.ai/workspace/tasks/big/design.md`, "changed\n");
  assert.equal(rowOf(await next(), "answer-gate").offered, true);
});

/** Every gate row of the task's table agrees with its command: an offered one succeeds, a withheld one refuses with its reason. */
async function gateRowsAgree(dir: string, id: string, expectOffered: boolean, order = ["answer-gate", "approve-gate"]): Promise<void> {
  const task = (await listed(dir)).tasks.find((x) => x.id === id) as Record<string, any>;
  for (const action of order) {
    const row = rowOf(task, action);
    assert.equal(row.offered, expectOffered, `${action}: ${row.reason}`);
    const argv = (row.command as string).replace(/^jig /, "").replace("<text>", "go").split(" ");
    const r = await jig(dir, argv);
    if (row.offered) assert.equal(r.code, 0, `${action} is offered but its command refused: ${r.err}`);
    else {
      assert.notEqual(r.code, 0, `${action} is withheld (${row.reason}) but its command accepted it`);
      assert.ok(r.err.includes(row.reason), `${action}: ${r.err} lacks ${row.reason}`);
    }
  }
}

test("the gate rows of the actions table agree with their commands", async (t) => {
  // Waiting: both offered, and both commands succeed.
  const dir = await questionsTask(t);
  await gateRowsAgree(dir, "T-1", true);
  // An unattended run, on and then stopped: both withheld with the reason the command refuses with.
  const run = await questionsTask(t);
  unattended(run);
  await ok(run, ["task", "autopilot", "T-1", "start"]);
  await gateRowsAgree(run, "T-1", false);
  await ok(run, ["task", "autopilot", "T-1", "stop", "--reason", "q"]);
  await gateRowsAgree(run, "T-1", false);
});

test("an answer inside an unattended run is refused with the run's codes", async (t) => {
  const dir = await questionsTask(t);
  unattended(dir);
  await ok(dir, ["task", "autopilot", "T-1", "start"]);
  let r = await json(dir, ["gate", "T-1", "answered", "--answer", "x"]);
  assert.equal(r.errCode, "autopilot-running");
  assert.match(r.errMessage ?? "", /nobody answers at its gate/);
  await ok(dir, ["task", "autopilot", "T-1", "stop", "--reason", "q"]);
  r = await json(dir, ["gate", "T-1", "answered", "--answer", "x"]);
  assert.equal(r.errCode, "autopilot-stopped");
  assert.match(r.errMessage ?? "", /jig task autopilot T-1 resume --answer <text> --by human/);
  assert.equal(exists(dir, ".ai/workspace/tasks/T-1/gate-answers"), false);
  // The table withholds the row for the same reason.
  const row = rowOf((await listed(dir)).tasks[0] as Record<string, any>, "answer-gate");
  assert.equal(row.offered, false);
  assert.ok(String(row.reason).startsWith("task gate: T-1 is stopped;"), row.reason);
});

test("an answer on an attended stopped run answers the stop", async (t) => {
  const dir = await stoppedRun(t);
  const r = await jigTask(dir, ["gate", "T-1", "answered", "--answer", "the stop card"]);
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(state(dir, "T-1"), /autopilot: stopped/);
  assert.match(state(dir, "T-1"), /autopilot_answered: /);
  assert.ok(readFile(dir, ".ai/workspace/tasks/T-1/autopilot").includes("\tanswer\tgate answered: the stop card"));
  assert.match(await ok(dir, ["queue", "next"]), /resume first: task:T-1/);
  // The run takes the answer as `resume` does.
  const resume = await jigTask(dir, ["autopilot", "T-1", "resume"]);
  assert.equal(resume.code, 0, resume.out + resume.err);
});

test("an approval on an attended stopped run answers the stop", async (t) => {
  const dir = await stoppedRun(t);
  const r = await jigTask(dir, ["gate", "T-1", "approved"]);
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(state(dir, "T-1"), /autopilot_answered: /);
  assert.ok(readFile(dir, ".ai/workspace/tasks/T-1/autopilot").includes("\tanswer\tgate approved"));
  assert.match(await ok(dir, ["queue", "next"]), /resume first: task:T-1/);
});

test("a decision does not answer a stop after a stage past the gate", async (t) => {
  for (const decision of ["approved", "answered"]) {
    const dir = await questionsTask(t);
    await ok(dir, ["task", "autopilot", "T-1", "start"]);
    await ok(dir, ["task", "autopilot", "T-1", "stage", "review"]);
    await ok(dir, ["task", "autopilot", "T-1", "stop", "--reason", "review found something"]);
    const r = await jigTask(dir, decision === "answered" ? ["gate", "T-1", "answered", "--answer", "x"] : ["gate", "T-1", "approved"]);
    assert.equal(r.code, 0, r.out + r.err);
    assert.doesNotMatch(state(dir, "T-1"), /^autopilot_answered/m, `a stop in review was answered by a gate ${decision}`);
    assert.equal(readFile(dir, ".ai/workspace/tasks/T-1/autopilot").includes("\tanswer\t"), false, `an answer line from a gate ${decision}`);
  }
});

test("a decision does not answer a stop after a resume past the gate", async (t) => {
  for (const decision of ["approved", "answered"]) {
    const dir = await questionsTask(t);
    await ok(dir, ["task", "autopilot", "T-1", "start"]);
    await ok(dir, ["task", "autopilot", "T-1", "stage", "implement"]);
    await ok(dir, ["task", "autopilot", "T-1", "stop", "--reason", "first stop"]);
    await ok(dir, ["task", "autopilot", "T-1", "resume", "--answer", "x"]);
    await ok(dir, ["task", "autopilot", "T-1", "stop", "--reason", "second stop, no new stage"]);
    const r = await jigTask(dir, decision === "answered" ? ["gate", "T-1", "answered", "--answer", "x"] : ["gate", "T-1", "approved"]);
    assert.equal(r.code, 0, r.out + r.err);
    assert.doesNotMatch(state(dir, "T-1"), /^autopilot_answered/m, `a stop after a resume past the gate was answered by ${decision}`);
    assert.equal(readFile(dir, ".ai/workspace/tasks/T-1/autopilot").includes("\tanswer\tgate "), false, `a gate answer line from ${decision}`);
  }
});

test("a decision answers a stop in the design stage, also after a resume there", async (t) => {
  const afterResume = await questionsTask(t);
  await ok(afterResume, ["task", "autopilot", "T-1", "start"]);
  await ok(afterResume, ["task", "autopilot", "T-1", "stage", "design"]);
  await ok(afterResume, ["task", "autopilot", "T-1", "stop", "--reason", "first stop"]);
  await ok(afterResume, ["task", "autopilot", "T-1", "resume", "--answer", "x"]);
  await ok(afterResume, ["task", "autopilot", "T-1", "stop", "--reason", "design waits at the gate"]);
  await ok(afterResume, ["task", "gate", "T-1", "approved"]);
  assert.match(state(afterResume, "T-1"), /autopilot_answered: /);
  assert.ok(readFile(afterResume, ".ai/workspace/tasks/T-1/autopilot").includes("\tanswer\tgate approved"));

  const plain = await questionsTask(t);
  await ok(plain, ["task", "autopilot", "T-1", "start"]);
  await ok(plain, ["task", "autopilot", "T-1", "stage", "design"]);
  await ok(plain, ["task", "autopilot", "T-1", "stop", "--reason", "design waits at the gate"]);
  await ok(plain, ["task", "gate", "T-1", "approved"]);
  assert.match(state(plain, "T-1"), /autopilot_answered: /);
  assert.ok(readFile(plain, ".ai/workspace/tasks/T-1/autopilot").includes("\tanswer\tgate approved"));
});

test("a decision without a stopped run writes no run journal, and a repeated approval answers no stop", async (t) => {
  const dir = await questionsTask(t);
  await ok(dir, ["task", "gate", "T-1", "answered", "--answer", "x"]);
  assert.equal(exists(dir, ".ai/workspace/tasks/T-1/autopilot"), false, "a run journal appeared for a task with no run");
  assert.doesNotMatch(state(dir, "T-1"), /^autopilot_answered/m);
  // A run that is on is not answered by it either.
  await ok(dir, ["task", "autopilot", "T-1", "start"]);
  await ok(dir, ["task", "gate", "T-1", "approved"]);
  assert.doesNotMatch(state(dir, "T-1"), /^autopilot_answered/m, "autopilot_answered was set for a run that is on");

  // Approving an approved design again does not answer a stop about something else.
  const again = await questionsTask(t);
  await ok(again, ["task", "gate", "T-1", "approved"]);
  await ok(again, ["task", "autopilot", "T-1", "start"]);
  await ok(again, ["task", "autopilot", "T-1", "stop", "--reason", "q"]);
  await ok(again, ["task", "gate", "T-1", "approved"]);
  assert.doesNotMatch(state(again, "T-1"), /^autopilot_answered/m, "a stop about something else was answered by a repeated approval");
});

test("writing a design warns only about a missing gate questions section", async (t) => {
  const dir = await routeTask(t, "--class", "T3");
  const write = async (id: string, kind: string, text: string): Promise<string> => {
    const r = await jig(dir, ["task", "artifact", "write", id, kind, "--from", "-"], { stdin: text });
    assert.equal(r.code, 0, r.err);
    return r.out + r.err;
  };
  assert.match(await write("T-1", "design", "# Design\nno questions section\n"), /has no `## Gate questions` section/);
  // A section, however short, is enough.
  assert.doesNotMatch(await write("T-1", "design", "# Design\n\n## Gate questions\n\nNone.\n"), /gate question/);
  const six = `# Design\n\n## Gate questions\n\n${[1, 2, 3, 4, 5, 6].map((i) => `### Question ${i}\nRecommended: yes\n\n`).join("")}`;
  assert.doesNotMatch(await write("T-1", "design", six), /gate question/i);
  assert.deepEqual(
    (await gateOf(dir))?.questions.map((q: { question: string }) => q.question),
    [1, 2, 3, 4, 5, 6].map((i) => `Question ${i}`),
  );
  // Only the design of a T3/T4 task, and only a design.
  await ok(dir, ["task", "new", "T-2", "--class", "T2", "--goal", "The goal."]);
  assert.doesNotMatch(await write("T-2", "design", "# Design\n"), /Gate questions/);
  assert.doesNotMatch(await write("T-1", "plan", "# Plan\n"), /Gate questions/);
});
