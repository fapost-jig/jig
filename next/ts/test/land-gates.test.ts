// What `jig task land` refuses before it fetches anything (convention-test-layers, layer 2): `Landing.gates` on a shipped
// project and `taskLand` as far as it reads the task, for the agent and for a person. The staging flow, a task cut from an
// epic, an external land, no pull request, the pull request's own state (merged is landed already, closed is refused), the
// person's word where nobody answers and under `require`, the word standing from the last time, the note `--resolved` needs, the
// codes a person's landing is refused with, and the rows a run on autopilot or a ship waiting for CI withhold the landing by.
// Moved from task-land.test.ts and task-land-human.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { Stub } from "./forge-stub.ts";
import { PR, SENDS, configSet, landBase, landCall, landRun, localSet, refusal, rewriteState, stateOf, wordFile } from "./land-kit.ts";
import { has, lacks } from "./promote-kit.ts";

const base = landBase("shipped");

/** T-1's run on autopilot, `unattended` or not, in the state `autopilot: <run>`; a run written before is replaced. */
function run(dir: string, state: "on" | "stopped" | "done", mode: "unattended" | "attended" = "unattended"): void {
  rewriteState(dir, (x) => x.replace(/^autopilot(_mode)?: .*\n/gm, "").replace(/^(created_at:)/m, `autopilot: ${state}\nautopilot_mode: ${mode}\n$1`));
}

test("nobody answers in the task's own unattended run, on or stopped: --without-review is refused and sends nothing", async (t) => {
  for (const state of ["on", "stopped"] as const) {
    const dir = await base(t);
    run(dir, state);
    const r = landRun(dir);
    const said = await refusal(r.landing().gates("task land", "T-1", true, false, ""));
    assert.equal(said.code, "failed");
    assert.equal(
      said.message,
      `task land: --without-review: nobody answers in an unattended run, so ${PR} waits for review; the person lands it themselves: jig task land T-1 --by human --without-review`,
    );
    assert.equal(r.stub.mergeArgv, undefined);
  }
});

test("a run that is over, an attended run and no run speak for nobody: the word is taken", async (t) => {
  const dir = await base(t);
  localSet(dir, "autopilot.unattended", "true");
  for (const setup of [() => undefined, () => run(dir, "done"), () => run(dir, "on", "attended")]) {
    setup();
    const f = await landRun(dir).landing().gates("task land", "T-1", true, false, "");
    assert.notEqual(f, "already");
    if (f !== "already") assert.equal(f.without, true);
  }
});

test("a person's own landing is somebody answering, in a run nobody else answers in", async (t) => {
  const dir = await base(t);
  run(dir, "on");
  const f = await landRun(dir).landing({ byHuman: true }).gates("task land", "T-1", true, false, "");
  assert.notEqual(f, "already");
  if (f === "already") return;
  assert.equal(f.without, true);
  assert.equal(f.wordTracked, false, "a person's word is not kept for the conflict stop");
});

test("the agent's word is tracked: it is the landing's to forget at its end", async (t) => {
  const dir = await base(t);
  const f = await landRun(dir).landing().gates("task land", "T-1", true, false, "");
  assert.notEqual(f, "already");
  if (f === "already") return;
  assert.deepEqual(f, {
    staging: "staging",
    base: "main",
    baseBranch: "main",
    branch: "task/T-1",
    pr: PR,
    into: "staging",
    recordInto: "",
    review: "ask",
    without: true,
    wordTracked: true,
  });
});

test("git.staging_review require refuses --without-review, the agent plainly and a person with the code review-required", async (t) => {
  const dir = await base(t);
  configSet(dir, "git.staging_review", "require");
  const text = `task land: --without-review: git.staging_review is require, so ${PR} waits for an approval`;
  const agent = await refusal(landRun(dir).landing().gates("task land", "T-1", true, false, ""));
  assert.deepEqual(agent, { code: "failed", message: text });
  const human = await refusal(landRun(dir).landing({ byHuman: true }).gates("task land", "T-1", true, false, ""));
  assert.deepEqual(human, { code: "review-required", message: text });
  // An unattended clone with no run waits just the same.
  localSet(dir, "autopilot.unattended", "true");
  assert.deepEqual(await refusal(landRun(dir).landing().gates("task land", "T-1", true, false, "")), { code: "failed", message: text });
});

test("a task cut from an epic is not landed on staging, whoever's word it is", async (t) => {
  const dir = await base(t);
  rewriteState(dir, (x) => x.replace(/^base_branch:.*$/m, "base_branch: epic/x"));
  for (const without of [false, true]) {
    const r = await refusal(landRun(dir).landing().gates("task land", "T-1", without, false, ""));
    assert.deepEqual(r, { code: "failed", message: "task land: T-1 is cut from epic/x, not main; the staging flow does not apply to it" });
  }
  const human = await refusal(landRun(dir).landing({ byHuman: true }).gates("task land", "T-1", false, false, ""));
  assert.equal(human.code, "wrong-flow");
});

test("a project off the staging flow, an external land, no branch and no pull request are each refused with their code", async (t) => {
  const code = async (dir: string, who = "task land"): Promise<{ code: string; message: string }> => refusal(landRun(dir).landing({ byHuman: true }).gates(who, "T-1", false, false, ""));

  let dir = await base(t);
  configSet(dir, "git.flow", "direct");
  assert.deepEqual(await code(dir), { code: "wrong-flow", message: "task land: T-1 is not on the staging flow (git.flow: direct); a task in this project lands with jig task ship" });

  dir = await base(t);
  configSet(dir, "git.staging_land", "external");
  assert.deepEqual(await code(dir), { code: "wrong-flow", message: "task land: git.staging_land is external, so CI lands task/T-1 on staging; Jig merges nothing there" });

  dir = await base(t);
  rewriteState(dir, (x) => x.replace(/^branch:.*\n/m, ""));
  assert.deepEqual(await code(dir), { code: "not-shipped", message: "task land: T-1 has not been started (no branch); run jig task start T-1 first" });

  dir = await base(t);
  rewriteState(dir, (x) => x.replace(/^pr_url:.*\n/m, "").replace(/^pr_into:.*\n/m, ""));
  assert.deepEqual(await code(dir), { code: "no-pull-request", message: "task land: T-1 has no pull request into staging; run jig task ship T-1 first" });
});

test("a pull request into another branch is not landed, and one into the base names the way to merge it", async (t) => {
  const dir = await base(t);
  rewriteState(dir, (x) => x.replace(/^pr_into:.*$/m, "pr_into: epic/x"));
  assert.deepEqual(await refusal(landRun(dir).landing().gates("task land", "T-1", false, false, "")), {
    code: "failed",
    message: `task land: ${PR} goes into epic/x, not staging; landing is for a pull request into the staging branch`,
  });
  rewriteState(dir, (x) => x.replace(/^pr_into:.*$/m, "pr_into: main"));
  const r = await refusal(landRun(dir).landing({ byHuman: true }).gates("task land", "T-1", false, false, ""));
  assert.equal(r.code, "wrong-flow");
  has(r.message, "; merge it: jig task merge-pr T-1 --by human");
});

test("a pull request a ship of an older Jig opened is placed by the forge: the agent records where it goes, a person's landing waits to send", async (t) => {
  let dir = await base(t);
  rewriteState(dir, (x) => x.replace(/^pr_into:.*\n/m, ""));
  const placed = new Stub(dir);
  placed.base = "staging";
  let r = landRun(dir, { stub: placed });
  let f = await r.landing().gates("task land", "T-1", false, false, "");
  assert.notEqual(f, "already");
  if (f !== "already") assert.equal(f.recordInto, "");
  has(stateOf(dir), "pr_into: staging");

  dir = await base(t);
  rewriteState(dir, (x) => x.replace(/^pr_into:.*\n/m, ""));
  r = landRun(dir, { stub: placed });
  f = await r.landing({ byHuman: true }).gates("task land", "T-1", false, false, "");
  assert.notEqual(f, "already");
  if (f !== "already") assert.equal(f.recordInto, "staging");
  lacks(stateOf(dir), "pr_into:");

  dir = await base(t);
  rewriteState(dir, (x) => x.replace(/^pr_into:.*\n/m, ""));
  const stub = new Stub(dir);
  stub.base = "main";
  const other = await refusal(landRun(dir, { stub }).landing({ byHuman: true }).gates("task land", "T-1", false, false, ""));
  assert.equal(other.code, "wrong-flow");
  has(other.message, `${PR} goes into main, not staging`);
  lacks(stateOf(dir), "pr_into:");

  dir = await base(t);
  rewriteState(dir, (x) => x.replace(/^pr_into:.*\n/m, ""));
  const down = new Stub(dir);
  down.viewFails = true;
  const gone = await refusal(landRun(dir, { stub: down }).landing().gates("task land", "T-1", false, false, ""));
  assert.equal(gone.code, "failed");
  has(gone.message, `task land: the forge could not say which branch ${PR} goes into`);
  has(gone.message, "nothing was merged. Run again");
});

test("a merged pull request is landed already, a closed one is refused, and neither sends anything", async (t) => {
  const dir = await base(t);
  const stub = new Stub(dir);
  stub.state = "MERGED";
  const r = landRun(dir, { stub });
  const l = r.landing();
  assert.equal(await l.gates("task land", "T-1", false, false, ""), "already");
  assert.equal(r.out(), `T-1 is already on staging (${PR} merged)\n`);
  assert.equal(l.outcome, "already-landed");
  assert.equal(stub.mergeArgv, undefined);

  stub.state = "CLOSED";
  const closed = await refusal(landRun(dir, { stub }).landing().gates("task land", "T-1", false, false, ""));
  assert.deepEqual(closed, { code: "failed", message: `task land: ${PR} is closed; ship T-1 again to open a new pull request into staging` });
  const human = await refusal(landRun(dir, { stub }).landing({ byHuman: true }).gates("task land", "T-1", false, false, ""));
  assert.equal(human.code, "pull-request-closed");
  assert.equal(stub.mergeArgv, undefined);
});

test("a landing says what it sends: no commit, the pull request a ship already sent", async (t) => {
  const dir = await base(t);
  const r = landRun(dir);
  assert.equal(r.forge.shipSends, "");
  await r.landing().gates("task land", "T-1", false, false, "");
  assert.equal(r.forge.shipSends, SENDS);
});

test("--resolved needs a note with something in it, and it names why", async (t) => {
  const dir = await base(t);
  const need = "task land: --resolved needs --note-file with how each conflict was resolved; it goes into the merge commit and the pull request";
  const empty = `${dir}.empty`;
  fs.writeFileSync(empty, "");
  const blank = `${dir}.note`;
  fs.writeFileSync(blank, " \n\t\n");
  for (const note of ["", `${dir}.missing`, empty, blank]) {
    assert.deepEqual(await refusal(landRun(dir).landing().gates("task land", "T-1", false, true, note)), { code: "failed", message: need }, note);
  }
  fs.writeFileSync(blank, "how it was resolved\n");
  assert.notEqual(await landRun(dir).landing().gates("task land", "T-1", false, true, blank), "already");
});

test("the person's word given before a conflict stands: the next attempt takes it, a person's landing and require do not", async (t) => {
  const dir = await base(t);
  fs.writeFileSync(wordFile(dir), "");
  const standing = await landRun(dir).landing().gates("task land", "T-1", false, false, "");
  assert.notEqual(standing, "already");
  if (standing !== "already") assert.deepEqual([standing.without, standing.wordTracked], [true, true]);

  const human = await landRun(dir).landing({ byHuman: true }).gates("task land", "T-1", false, false, "");
  assert.notEqual(human, "already");
  if (human !== "already") assert.equal(human.without, true, "the file stands for whoever lands, but is not tracked");

  run(dir, "on");
  const waiting = await landRun(dir).landing().gates("task land", "T-1", false, false, "");
  assert.notEqual(waiting, "already");
  if (waiting !== "already") assert.equal(waiting.without, false, "where nobody answers a word from before does not stand");

  // Under require a word from before does not stand either, with no run on the task.
  rewriteState(dir, (x) => x.replace(/^autopilot(_mode)?: .*\n/gm, ""));
  configSet(dir, "git.staging_review", "require");
  const required = await landRun(dir).landing().gates("task land", "T-1", false, false, "");
  assert.notEqual(required, "already");
  if (required !== "already") assert.equal(required.without, false);
});

// --- `taskLand` as far as the task is read -------------------------------------------------------------------------------

/** The code and message of the refusal `jig task land <args> --json` makes, before it starts a landing. */
async function codeOf(dir: string, ...args: string[]): Promise<{ code: string; message: string }> {
  const r = await landCall(dir, args, { json: true });
  assert.ok(r.refused !== undefined, `refusal expected: ${JSON.stringify(r.answer)} ${r.err}`);
  return r.refused;
}

test("a person's landing of what is no landing has its code before anything is asked of origin", async (t) => {
  const dir = await base(t);
  assert.equal((await codeOf(dir, "nosuch", "--by", "human")).code, "not-found");
  assert.equal((await codeOf(dir, "T-1", "--by", "bob")).code, "usage");
  assert.equal((await codeOf(dir, "T-1", "--by", "human", "--resolved", "--note-file", "msg.txt")).code, "usage");
  assert.equal((await codeOf(dir, "T-1")).code, "usage");
  assert.equal((await codeOf(dir, "T-1", "--by", "human", "--revision", "x")).code, "usage");
  assert.equal((await codeOf(dir, "bad id", "--by", "human")).code, "usage");

  configSet(dir, "git.flow", "direct");
  assert.equal((await codeOf(dir, "T-1", "--by", "human")).code, "wrong-flow");
});

test("a person's landing is coded by the guard that refuses it: no pull request, an epic, an external land", async (t) => {
  let dir = await base(t);
  rewriteState(dir, (x) => x.replace(/^pr_url:.*\n/m, "").replace(/^pr_into:.*\n/m, ""));
  assert.equal((await codeOf(dir, "T-1", "--by", "human")).code, "no-pull-request");

  dir = await base(t);
  rewriteState(dir, (x) => x.replace(/^base_branch:.*$/m, "base_branch: epic/x"));
  const epic = await codeOf(dir, "T-1", "--by", "human");
  assert.equal(epic.code, "wrong-flow");
  has(epic.message, "is cut from epic/x");

  dir = await base(t);
  configSet(dir, "git.staging_land", "external");
  const external = await codeOf(dir, "T-1", "--by", "human");
  assert.equal(external.code, "wrong-flow");
  has(external.message, "git.staging_land is external");
});

test("a person's landing is refused while the agent is on the task or a ship waits for CI, and a record of a ship that is gone is no ship", async (t) => {
  let dir = await base(t);
  rewriteState(dir, (x) => x.replace(/^(created_at:)/m, `autopilot: on\n$1`));
  assert.equal((await codeOf(dir, "T-1", "--by", "human")).code, "autopilot-running");

  dir = await base(t);
  fs.mkdirSync(`${dir}/.ai/runtime/shipping`, { recursive: true });
  fs.writeFileSync(`${dir}/.ai/runtime/shipping/T-1`, `pid: ${process.pid}\nsince: 2026-11-13T10:00:00Z\ndeadline: ${Math.floor(Date.now() / 1000) + 3600}\n`);
  const busy = await codeOf(dir, "T-1", "--by", "human");
  assert.equal(busy.code, "ship-running");
  has(busy.message, "since 2026-11-13T10:00:00Z");
});

test("the agent's landing below agent.git merge waits for the person's word: exit 3, the pull request stays open", async (t) => {
  const dir = await base(t);
  localSet(dir, "agent.git", "pr");
  const r = await landCall(dir, ["T-1"]);
  assert.deepEqual(r.answer, { rc: 3, data: "" });
  has(r.err, `task land: landing T-1 on staging needs agent.git: merge (git level pr (agent.git))`);
  has(r.err, `${PR} stays open. When the person asks you to land it, add --asked "<their words>"`);
  const abort = await landCall(dir, ["T-1", "--without-review", "--abort"]);
  has(abort.refused?.message ?? "", "usage: jig task land");
});

test("--note-file goes with --resolved and must name a file", async (t) => {
  const dir = await base(t);
  assert.deepEqual((await landCall(dir, ["T-1", "--note-file", "msg.txt"])).refused, { code: "failed", message: "task land: --note-file goes with --resolved" });
  const missing = await landCall(dir, ["T-1", "--resolved", "--note-file", `${dir}.missing`]);
  assert.deepEqual(missing.refused, { code: "failed", message: `task land: --note-file: no such file: ${dir}.missing` });
});
