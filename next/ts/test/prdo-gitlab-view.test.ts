// What `jig task pr-status` makes of a GitLab merge request (convention-test-layers, layer 2): what holds the merge back
// (`detailed_merge_status`), a conflict that is one and one that is not, and CI read from the pipeline of the head commit,
// so that a job allowed to fail is no red and another commit's pipeline is no green.

import assert from "node:assert/strict";
import { test } from "node:test";
import { prStatus } from "../src/core/prdo/status.ts";
import { Stub } from "./forge-stub.ts";
import { MR, PR, configSet, landBase, programsEnv, rewriteState, stubRules } from "./land-kit.ts";
import { coreCtx, forge } from "./kit.ts";

const base = landBase("shipped");

interface Seen {
  mergeable: string;
  checks: { state: string; list: { name: string; state: string }[] };
  protection: { merge_state: string };
  blockers: string[];
}

async function status(dir: string, set: (stub: Stub) => void): Promise<Seen> {
  const stub = new Stub(dir);
  stub.approvals = '{"approved":true,"approvals_required":0,"approved_by":[]}';
  set(stub);
  const ctx = coreCtx(dir, { forge: forge(stubRules(stub)), env: programsEnv() });
  return (JSON.parse(await prStatus(ctx, ["T-1"], () => undefined)) as { pull_request: Seen }).pull_request;
}

async function project(t: Parameters<typeof base>[0]): Promise<string> {
  const dir = await base(t);
  configSet(dir, "forge", "gitlab");
  rewriteState(dir, (x) => x.replace(PR, MR));
  return dir;
}

test("a status that holds the merge back is a blocker, one no other code names as merge-blocked", async (t) => {
  const dir = await project(t);
  const blockers = async (word: string): Promise<string[]> => (await status(dir, (s) => (s.glabStatus = word))).blockers;
  assert.deepEqual(await blockers("need_rebase"), ["merge-blocked"]);
  assert.deepEqual(await blockers("discussions_not_resolved"), ["merge-blocked"]);
  assert.deepEqual(await blockers("not_approved"), ["not-approved"]);
  assert.deepEqual(await blockers("mergeable"), []);
  assert.deepEqual(await blockers("a_status_of_tomorrow"), [], "an unknown status holds nothing");
  const running = await status(dir, (s) => {
    s.glabStatus = "ci_still_running";
    s.pipeline = "running";
  });
  assert.deepEqual(running.blockers, ["ci-pending"]);
});

test("a conflict is one only when GitLab says the merge request has conflicts", async (t) => {
  const dir = await project(t);
  const real = await status(dir, (s) => {
    s.glabStatus = "conflict";
    s.conflicts = "true";
  });
  assert.deepEqual([real.mergeable, real.blockers], ["conflict", ["conflict"]]);
  const early = await status(dir, (s) => (s.glabStatus = "conflict"));
  assert.deepEqual([early.mergeable, early.blockers], ["unknown", ["mergeable-unknown"]]);
});

test("a job allowed to fail leaves the pipeline's green, and a failed pipeline is red", async (t) => {
  const dir = await project(t);
  const lint = '{"name":"lint","status":"failed","allow_failure":true}';
  const ok = await status(dir, (s) => (s.glabJobs = `[${lint}]`));
  assert.deepEqual([ok.checks.state, ok.checks.list[0]?.state, ok.blockers], ["green", "fail", []]);
  const red = await status(dir, (s) => {
    s.pipeline = "failed";
    s.glabJobs = `[${lint},{"name":"test","status":"failed","allow_failure":false}]`;
  });
  assert.deepEqual([red.checks.state, red.blockers], ["red", ["ci-red"]]);
});

test("the pipeline of another commit is no check of the head", async (t) => {
  const dir = await project(t);
  const x = await status(dir, (s) => {
    s.pipelineSha = "0".repeat(40);
    s.glabJobs = '[{"name":"test","status":"success"}]';
  });
  assert.deepEqual([x.checks.state, x.checks.list, x.blockers], ["pending", [], ["ci-pending"]]);
});
