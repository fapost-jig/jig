// What a landing makes of GitLab's first seconds after a push (convention-test-layers, layer 2): it works mergeability out
// only when asked, and for about a second says `conflict` with no conflict behind it. The landing asks again, by the wait
// of its forge, which a test sets to no seconds.

import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { Stub } from "./forge-stub.ts";
import { MR, SENDS, configSet, facts, landBase, landRun, landTree, shippedHead } from "./land-kit.ts";
import { has } from "./promote-kit.ts";

const base = landBase("shipped");

async function land(dir: string, stub: Stub, byHuman: boolean): Promise<{ out: string; outcome: string; code: string; asked: number }> {
  const r = landRun(dir, { stub });
  r.forge.mergeWait = { step: 0, tries: 3 };
  // A person's landing looks at CI once; an agent's clone here is at a timeout of 0 as well.
  r.forge.ciTimeoutOverride = "0";
  const l = r.landing({ byHuman });
  r.forge.shipSends = SENDS;
  await l.send("task land", "T-1", facts({ pr: MR }), shippedHead(dir));
  return { out: r.out(), outcome: l.outcome, code: l.code, asked: r.ctx.forge.calls.filter((c) => c.startsWith("glab mr view")).length };
}

test("the second of a false conflict after a push starts no merge of its own", async (t) => {
  const dir = await base(t);
  configSet(dir, "forge", "gitlab");
  const stub = new Stub(dir);
  stub.glabViews = [{ status: "conflict" }, { status: "unchecked" }];
  const x = await land(dir, stub, false);
  assert.equal(x.outcome, "landed");
  assert.equal(fs.existsSync(landTree(dir)), false);
});

test("a person who lands right after a push is not refused, and a forge that never settles is asked a bounded number of times", async (t) => {
  const dir = await base(t);
  configSet(dir, "forge", "gitlab");
  const stub = new Stub(dir);
  stub.glabViews = [{ status: "unchecked" }, { status: "checking" }];
  assert.equal((await land(dir, stub, true)).outcome, "landed");

  const never = new Stub(dir);
  never.glabStatus = "unchecked";
  const x = await land(dir, never, true);
  has(x.out, "could not say whether");
  assert.equal(x.code, "mergeable-unknown");
  assert.equal(x.asked, 4, "the first look and three more");
  assert.equal(never.glabMergeArgv, undefined);
});
