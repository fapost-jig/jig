// What refuses a knowledge decision that takes origin's base in, each with the branch left as it was: a conflict, a hook, an id that is
// not there (core/knowledge/decide.ts, core/owntree/owntree.ts; convention-test-layers, layer 2). A document only this checkout has is
// owntree-base-here.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { knowledgeReject } from "../src/core/knowledge/decisions.ts";
import { clone, feature, propose, publish } from "./owntree-base-kit.ts";

const quiet = { out: (): void => {}, err: (): void => {} };

test("taking the base in refuses a conflict, names the files, and writes nothing", async (t) => {
  const c = await clone(t, "waiting");
  const before = c.tip();
  // The base decides the document the branch decided, the other way, and adds one the branch lacks.
  assert.equal(await knowledgeReject(c.ctx(), ["feature-alpha"], quiet), 0);
  await propose(c.dir, "feature", "gamma");
  publish(c.dir, "alpha rejected, gamma");
  const r = await c.decide("reject", "feature-gamma");
  assert.equal(r.code, "not-on-branch");
  assert.ok(r.message.includes(`reached main after knowledge/decisions was cut, and taking main in conflicts on ${feature("alpha")};`), r.message);
  assert.equal(c.tip(), before);
  c.gone();
});

test("a refusal after the base was taken in, a hook's or an unknown id's, leaves the branch as it was", async (t) => {
  const c = await clone(t, "moved");
  const before = c.tip();
  const unknown = await c.decide("decide", "--reject", "feature-gamma", "--accept", "feature-nope");
  assert.equal(unknown.code, "not-found");
  assert.equal(c.tip(), before);
  c.gone();

  c.hook("echo needs-node-modules >&2\nexit 1");
  const hook = await c.decide("reject", "feature-gamma");
  assert.equal(hook.code, "commit-refused");
  assert.match(hook.message, /needs-node-modules/);
  assert.equal(c.tip(), before);
  c.gone();
});
