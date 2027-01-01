// `jig task land` under agent.git_staging (convention-test-layers, layer 2): the agent's landing reads the staging level,
// and a person's reads none, asking the forge where the pull request goes. The levels themselves are staging-level.test.ts;
// the refusal below `merge` is land-asked.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { Stub } from "./forge-stub.ts";
import { PR, landBase, landCall, localSet, rewriteState } from "./land-kit.ts";
import { has } from "./promote-kit.ts";

const base = landBase("shipped");

const approved = (dir: string): Stub => {
  const stub = new Stub(dir);
  stub.review = "APPROVED|APPROVED";
  stub.base = "staging";
  return stub;
};

test("the agent lands at agent.git_staging merge, whatever lower level agent.git has", async (t) => {
  const dir = await base(t);
  localSet(dir, "agent.git", "pr");
  localSet(dir, "agent.git_staging", "merge");
  const stub = approved(dir);
  const r = await landCall(dir, ["T-1"], { stub });
  assert.equal(r.answer?.rc, 0, r.out + r.err);
  has(r.out, `landed ${PR} on staging (merged on the forge)`);
  assert.notEqual(stub.mergeArgv, undefined);
});

test("a person's landing reads no level, even a staging level of none", async (t) => {
  const dir = await base(t);
  localSet(dir, "agent.git", "none");
  localSet(dir, "agent.git_staging", "none");
  // Nothing recorded where the pull request goes: the forge says it.
  rewriteState(dir, (x) => x.replace("pr_into: staging\n", ""));
  const stub = approved(dir);
  const r = await landCall(dir, ["T-1", "--by", "human"], { stub, json: true });
  assert.equal(r.refused, undefined, JSON.stringify(r.refused));
  has(r.answer?.data ?? "", '"outcome":"landed"');
  assert.notEqual(stub.mergeArgv, undefined);
});

test("a person's landing of a pull request into the base branch is refused as the wrong flow", async (t) => {
  const dir = await base(t);
  rewriteState(dir, (x) => x.replace("pr_into: staging", "pr_into: main"));
  const stub = approved(dir);
  const r = await landCall(dir, ["T-1", "--by", "human"], { stub, json: true });
  assert.equal(r.refused?.code, "wrong-flow", JSON.stringify(r.refused));
  has(r.refused?.message ?? "", "landing is for a pull request into the staging branch; merge it: jig task merge-pr T-1 --by human");
  assert.equal(stub.mergeArgv, undefined);
});
