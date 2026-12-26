// `jig task land --asked "<words>"` (convention-test-layers, layer 2): below git level `merge` the agent lands at the person's
// word, at `pr` only (adr-20261225-the-agent-lands-below-merge-at-the-persons-word). What lands with it and what is refused
// without it, the trace it leaves with the task and in the pull request, and that it stands in for nothing else: not the
// review, the level, the target branch or a person who is not there. The conflict is land-asked-conflict.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { Stub } from "./forge-stub.ts";
import { PR, SENDS, askedLines, configSet, facts, landBase, landCall, landRun, localSet, refusal, rewriteState, sendRun, shippedHead, taskFile } from "./land-kit.ts";
import { has, lacks } from "./promote-kit.ts";
import { landCommandRefusal } from "../src/core/task/actions.ts";
import { taskShow } from "../src/core/task/show.ts";

const base = landBase("shipped");
const WORDS = "land it on staging";
const ASKED = ["T-1", "--asked", WORDS];

/** The project at git level `level`, and a forge whose pull request is approved. */
async function at(t: Parameters<typeof base>[0], level: string, key = "agent.git_staging"): Promise<{ dir: string; stub: Stub }> {
  const dir = await base(t);
  localSet(dir, key, level);
  const stub = new Stub(dir);
  stub.review = "APPROVED|APPROVED";
  return { dir, stub };
}

/** T-1's run on autopilot, in the state `autopilot: <state>`. */
function run(dir: string, state: string, mode: string): void {
  rewriteState(dir, (x) => x.replace(/^(created_at:)/m, `autopilot: ${state}\nautopilot_mode: ${mode}\n$1`));
}

test("at pr the agent lands with the person's words and is refused without them; the words stay with the task, the pull request gets a mark", async (t) => {
  const { dir, stub } = await at(t, "pr");
  const plain = await landCall(dir, ["T-1"], { stub });
  assert.deepEqual(plain.answer, { rc: 3, data: "" });
  assert.equal(
    plain.err,
    `task land: landing T-1 on staging needs agent.git_staging: merge (git level pr (agent.git_staging)); ${PR} stays open. When the person asks you to land it, add --asked "<their words>"\n`,
  );
  assert.equal(stub.mergeArgv, undefined);
  assert.deepEqual(askedLines(dir), []);

  const r = await landCall(dir, ASKED, { stub });
  assert.equal(r.answer?.rc, 0, r.out + r.err);
  has(r.out, `landed ${PR} on staging (merged on the forge)`);
  assert.deepEqual(askedLines(dir).map((l) => l.slice(1)), [[shippedHead(dir), "land", WORDS]]);
  has(stub.commentBody ?? "", "Landed at the person's word.");
  lacks(stub.commentBody ?? "", WORDS);
  let shown = "";
  await taskShow(r.run.ctx, ["T-1"], (b) => (shown += Buffer.from(b).toString("utf8")), () => undefined);
  assert.match(shown, /^land_asked: \S+Z land it on staging$/m);
});

test("the trace grants nothing: after red CI a plain land is refused again, and a new request lands", async (t) => {
  const { dir, stub } = await at(t, "pr");
  stub.checks = "fail";
  const red = await sendRun(dir, "task land", { stub, asked: WORDS });
  has(red.r.out(), "not landed: a check failed");
  assert.equal(askedLines(dir).length, 1);
  stub.checks = "pass";
  assert.equal((await landCall(dir, ["T-1"], { stub })).answer?.rc, 3);
  assert.equal(stub.mergeArgv, undefined);
  assert.equal((await sendRun(dir, "task land", { stub, asked: WORDS })).l.outcome, "landed");
  assert.equal(askedLines(dir).length, 2, "one line for each request");
});

test("a request that cannot be written down lands nothing", async (t) => {
  const { dir, stub } = await at(t, "pr");
  fs.mkdirSync(taskFile(dir, "land-asked"));
  const said = await refusal(sendRun(dir, "task land", { stub, asked: WORDS }));
  has(said.message, "task land: cannot write down the person's request in ");
  has(said.message, "nothing was sent");
  assert.equal(stub.mergeArgv, undefined);
});

test("below pr the person's word is not enough: exit 3 and the setting that would do, also once a run at a higher level has ended", async (t) => {
  for (const level of ["push", "commit", "none"]) {
    const { dir, stub } = await at(t, level);
    const r = await landCall(dir, ASKED, { stub });
    assert.deepEqual(r.answer, { rc: 3, data: "" }, level);
    assert.equal(
      r.err,
      `task land: landing T-1 on staging at the person's word needs agent.git_staging: pr or merge (git level ${level} (agent.git_staging)); ${PR} stays open, the person lands it, or sets agent.git_staging: pr\n`,
    );
    has((await landCall(dir, ["T-1"], { stub })).err, "stays open, the person lands it\n");
    assert.equal(stub.mergeArgv, undefined);
    assert.deepEqual(askedLines(dir), []);
  }
  const { dir, stub } = await at(t, "commit", "agent.git");
  localSet(dir, "autopilot.git", "pr");
  run(dir, "done", "attended");
  const r = await landCall(dir, ASKED, { stub });
  assert.equal(r.answer?.rc, 3);
  has(r.err, "needs agent.git_staging: pr or merge (git level commit (agent.git)); ");
  has(r.err, "or sets agent.git_staging: pr\n");
});

test("in an attended run the person's word lands at the run's level; an unattended run, on or stopped, has nobody to give it", async (t) => {
  const on = await at(t, "none", "agent.git");
  localSet(on.dir, "autopilot.git", "pr");
  run(on.dir, "on", "attended");
  assert.equal(await landCommandRefusal(landRun(on.dir).ctx, "T-1", false, true), "");

  for (const state of ["on", "stopped"]) {
    for (const level of ["commit", "pr", "merge"]) {
      const { dir, stub } = await at(t, level);
      run(dir, state, "unattended");
      const r = await landCall(dir, ASKED, { stub });
      assert.equal(r.refused?.message, `task land: --asked: nobody answers in an unattended run, so ${PR} waits; the person lands it themselves: jig task land T-1 --by human`);
      assert.equal(stub.mergeArgv, undefined);
      assert.deepEqual(askedLines(dir), []);
      if (level !== "merge") lacks((await landCall(dir, ["T-1"], { stub })).err, "--asked");
    }
  }
});

test("the person's word is not a review: ask still asks, with a command that will run, require waits, and neither is written down", async (t) => {
  const { dir, stub } = await at(t, "pr");
  stub.review = "|";
  const gate = async (review: string, without = false): Promise<{ l: ReturnType<ReturnType<typeof landRun>["landing"]>; lands: boolean; out: string }> => {
    const r = landRun(dir, { stub });
    r.forge.shipSends = SENDS;
    const l = r.landing({ asked: WORDS });
    return { l, lands: await l.approvalGate("task land", "T-1", facts({ review, without })), out: r.out() };
  };
  const ask = await gate("ask");
  assert.deepEqual([ask.lands, ask.l.rc], [false, 3]);
  has(ask.out, 'land without review — jig task land T-1 --without-review --asked "<their words>" — or wait');
  const waits = await gate("require");
  assert.equal(waits.lands, false);
  has(waits.out, "git.staging_review is require; T-1 waits for review");
  assert.equal(stub.mergeArgv, undefined);
  assert.deepEqual(askedLines(dir), []);

  const both = await gate("ask", true);
  assert.equal(both.lands, true);
  await both.l.send("task land", "T-1", facts(), shippedHead(dir));
  assert.equal(both.l.outcome, "landed");
  has(stub.commentBody ?? "", "Landed at the person's word.");
  has(stub.commentBody ?? "", "Landed without an approval, at the person's word.");
});

test("never where CI lands, never into the main branch; a forge that cannot answer is asked again with the words", async (t) => {
  const { dir, stub } = await at(t, "pr");
  stub.mergeable = "UNKNOWN";
  has((await sendRun(dir, "task land", { stub, asked: WORDS })).r.out(), 'run jig task land T-1 --asked "<their words>" again');
  lacks((await sendRun(dir, "task land", { stub, byHuman: true })).r.out(), "--asked");
  stub.mergeable = "MERGEABLE";
  configSet(dir, "git.staging_land", "external");
  has((await landCall(dir, ASKED, { stub })).refused?.message ?? "", "git.staging_land is external, so CI lands T-1 on staging");
  configSet(dir, "git.staging_land", "pr");
  rewriteState(dir, (x) => x.replace(/^pr_into: staging$/m, "pr_into: main"));
  has((await landCall(dir, ASKED, { stub })).refused?.message ?? "", "goes into main, not staging");
  assert.equal(stub.mergeArgv, undefined);
  assert.deepEqual(askedLines(dir), []);
});

test("at merge nothing asks for the words, and given they are kept and marked all the same", async (t) => {
  const { dir, stub } = await at(t, "merge");
  fs.writeFileSync(taskFile(dir, "land-agreed"), "an agreement of an earlier conflict\n");
  assert.equal(await landCommandRefusal(landRun(dir).ctx, "T-1", false), "");
  assert.equal((await sendRun(dir, "task land", { stub })).l.outcome, "landed");
  assert.equal(stub.commentBody, undefined, "an approved landing the person did not ask for needs no comment");
  assert.equal((await sendRun(dir, "task land", { stub, asked: WORDS })).l.outcome, "landed");
  has(stub.commentBody ?? "", "Landed at the person's word.");
  assert.deepEqual(askedLines(dir).map((l) => l.slice(1)), [[shippedHead(dir), "land", WORDS]]);
  assert.ok(!fs.existsSync(taskFile(dir, "land-agreed")), "the agreement goes with the landing, on the forge too");
});
