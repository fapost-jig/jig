// `jig task land` as a whole (convention-test-layers, layer 2): the join of its phases that the tests of each phase do not see.
// A person's landing runs through `taskLand` with CI looked at once and answers in one JSON envelope's data or in text. What each phase decides is land-gates, land-forge, land-conflict and
// land-push; the word across a conflict is land-word-conflict. Moved from task-land.test.ts and task-land-human.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { Stub } from "./forge-stub.ts";
import { PR, landBase, landCall, localSet } from "./land-kit.ts";
import { has, lacks } from "./promote-kit.ts";

const base = landBase("shipped");
const LANDED = `landed ${PR} on staging (merged on the forge)`;

test("a person's landing looks at CI once, says so with a code, and lands in one JSON envelope when it is green", async (t) => {
  const dir = await base(t);
  localSet(dir, "agent.ci_timeout", "2");
  localSet(dir, "agent.git", "none");
  const stub = new Stub(dir);
  stub.review = "APPROVED|APPROVED";

  stub.checks = "pending";
  const pending = await landCall(dir, ["T-1", "--by", "human"], { stub, json: true });
  assert.equal(pending.refused?.code, "ci-pending");
  assert.equal(stub.mergeArgv, undefined);
  // Once: one look at the checks, not a wait for agent.ci_timeout's two minutes.
  assert.equal(pending.run.ctx.forge.calls.filter((c) => c.startsWith("gh pr checks")).length, 1, pending.run.ctx.forge.calls.join("\n"));

  stub.checks = "pass";
  const r = await landCall(dir, ["T-1", "--by", "human"], { stub, json: true });
  assert.equal(r.answer?.rc, 0, r.err);
  const data = r.answer?.data ?? "";
  has(data, `"land":{"outcome":"landed","pull_request":"${PR}","staging":"staging","without_review":null}}`);
  has(data, '"task":{"id":"T-1"');
  has(r.err, LANDED);
  lacks(r.out, LANDED);
  has(stub.mergeArgv ?? "", "--merge");
  assert.equal(stub.commentBody, undefined, "an approved landing needs no comment");

  // The text form says the same lines on stdout.
  const text = await landCall(dir, ["T-1", "--by", "human"], { stub });
  assert.equal(text.answer?.rc, 0, text.err);
  has(text.out, LANDED);
  assert.equal(text.answer?.data, "");
});
