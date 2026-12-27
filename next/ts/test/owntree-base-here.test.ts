// A knowledge decision about a document as only this checkout has it: a proposal never committed, an id changed here
// (core/knowledge/decide.ts, core/knowledge/decidable.ts; convention-test-layers, layer 2). What refuses a document the base has is
// owntree-base-refusal.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { decidesInOwnTree } from "../src/core/knowledge/decide.ts";
import { knowledgeAccept } from "../src/core/knowledge/decisions.ts";
import { proposedJson } from "../src/core/knowledge/proposed.ts";
import { clone, feature, propose } from "./owntree-base-kit.ts";
import type { Clone } from "./owntree-base-kit.ts";
import { readFile, writeFile } from "./kit.ts";

const quiet = { out: (): void => {}, err: (): void => {} };

/** `[decidable, reason]` of the proposal at `path`, as `jig knowledge proposed --json` lists it. */
async function listed(c: Clone, path: string): Promise<unknown[]> {
  const p = (JSON.parse(await proposedJson(c.ctx())) as { proposals: Array<{ path: string; decidable: boolean; reason: unknown }> }).proposals.find((x) => x.path === path);
  return [p?.decidable, p?.reason];
}

test("an uncommitted proposal in a clone without origin is not on the base, and the text form writes the working tree where it is", async (t) => {
  const c = await clone(t, "fresh");
  c.git("remote", "remove", "origin");
  await propose(c.dir, "feature", "delta");
  assert.deepEqual(await listed(c, feature("alpha")), [true, null]);
  assert.deepEqual(await listed(c, feature("delta")), [false, "not-on-base"]);
  const r = await c.decide("accept", "feature-delta");
  assert.equal(r.code, "not-on-base");
  assert.match(r.message, /is not on main as main has it/);

  assert.equal(decidesInOwnTree(["accept", "feature-delta"]), false);
  assert.equal(await knowledgeAccept(c.ctx(), ["feature-delta"], quiet), 0);
  assert.match(readFile(c.dir, feature("delta")), /^status: active$/m);
});

test("an id changed only here, at a path the tree has, is judged on the path and then not found", async (t) => {
  const c = await clone(t, "fresh");
  writeFile(c.dir, feature("beta"), readFile(c.dir, feature("beta")).replace(/^id: feature-beta$/m, "id: feature-beta2"));
  assert.deepEqual(await listed(c, feature("beta")), [true, null]);
  assert.equal((await c.decide("accept", "feature-beta2")).code, "not-found");
  c.gone();
});
