// What `jig task merge-pr` does with a GitLab merge request (convention-test-layers, layer 2): it waits out the seconds in
// which GitLab has not worked mergeability out, merges the head it settled on, sends nothing GitLab would refuse, and
// names the reason of a merge GitLab refused anyway.

import assert from "node:assert/strict";
import { test } from "node:test";
import { Forge } from "../src/core/forge/forge.ts";
import { taskMergePr } from "../src/core/task/prdo.ts";
import { GL_405, Stub } from "./forge-stub.ts";
import { MR, PR, SENDS, landBase, programsEnv, rewriteState, shippedHead, stubRules } from "./land-kit.ts";
import { has, refusal } from "./promote-kit.ts";
import { coreCtx, forge, writeFile } from "./kit.ts";
import type { CoreCtx } from "./kit.ts";

const base = landBase("shipped");

async function project(t: Parameters<typeof base>[0]): Promise<string> {
  const dir = await base(t);
  // The direct flow: the pull request goes into main.
  writeFile(dir, ".ai/config.yaml", "git.base_branch: main\nforge: gitlab\n");
  rewriteState(dir, (x) => x.replace(PR, MR).replace("pr_into: staging", "pr_into: main"));
  return dir;
}

function run(dir: string, stub: Stub): { ctx: CoreCtx; merge(): Promise<string> } {
  const ctx = coreCtx(dir, { forge: forge(stubRules(stub)), env: programsEnv() });
  let said = "";
  return {
    ctx,
    merge: async () => {
      await taskMergePr(ctx, ["T-1", "--by", "human"], false, (s) => (said += s), () => undefined, { step: 0, tries: 3 });
      return said;
    },
  };
}

const stubFor = (dir: string): Stub => {
  const stub = new Stub(dir);
  stub.base = "main";
  stub.head = shippedHead(dir);
  return stub;
};

test("a merge right after a push waits for GitLab and merges the head it settled on", async (t) => {
  const dir = await project(t);
  const stub = stubFor(dir);
  stub.glabViews = [{ status: "conflict", sha: "1".repeat(40) }, { status: "unchecked" }];
  has(await run(dir, stub).merge(), `merged ${MR}`);
  has(stub.glabMergeArgv ?? "", `--sha\n${shippedHead(dir)}\n`);
});

test("a GitLab that never settles is asked a bounded number of times and sent nothing", async (t) => {
  const dir = await project(t);
  const stub = stubFor(dir);
  stub.glabStatus = "unchecked";
  const r = run(dir, stub);
  assert.equal((await refusal(r.merge())).code, "mergeable-unknown");
  assert.equal(r.ctx.forge.calls.filter((c) => c.startsWith("glab mr view")).length, 4);
  assert.equal(stub.glabMergeArgv, undefined);
});

test("what GitLab would refuse is not sent, with the reason, and a refusal after sending names it too", async (t) => {
  const dir = await project(t);
  const stub = stubFor(dir);
  stub.glabStatus = "need_rebase";
  const held = await refusal(run(dir, stub).merge());
  assert.equal(held.code, "merge-blocked");
  has(held.message, "rebase");
  stub.glabStatus = "not_approved";
  assert.equal((await refusal(run(dir, stub).merge())).code, "not-approved");
  assert.equal(stub.glabMergeArgv, undefined);

  // GitLab changes its mind between the look and the merge: its own answer is a bare 405.
  stub.glabStatus = "mergeable";
  const r = run(dir, stub);
  r.ctx.forge.rules.unshift({
    cmd: "glab",
    match: /^mr merge/,
    answer: () => {
      stub.glabStatus = "discussions_not_resolved";
      return { code: 1, stderr: GL_405 };
    },
  });
  const refused = await refusal(r.merge());
  assert.equal(refused.code, "forge-refused");
  has(refused.message, "discussions");
});

test("a merge into the base, as a spec's, leaves the removal of the branch to the merge request", async (t) => {
  const dir = await project(t);
  const stub = stubFor(dir);
  stub.glabRemoveBranch = true;
  const ctx = run(dir, stub).ctx;
  const f = new Forge(ctx, { at: undefined }, () => undefined);
  f.shipSends = SENDS;
  f.ciTimeoutOverride = "0";
  assert.equal((await f.shipMerge("spec ship", MR, shippedHead(dir), "merge-commit", () => undefined)).merged, true);
  assert.deepEqual(stub.glabPuts, []);
  assert.equal(stub.glabBranchGone, true);
});
