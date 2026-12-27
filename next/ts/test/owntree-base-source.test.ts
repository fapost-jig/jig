// A knowledge decision about a source that changed on origin's base: it takes the base in when the branch `knowledge/decisions` has the
// old source, and a drop after a review that waits finds nothing to drop (core/knowledge/decide.ts; convention-test-layers, layer 2).
// A proposal that reached the base is owntree-base-merge.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { sourcesJson } from "../src/core/knowledge/sources.ts";
import { clone, publish } from "./owntree-base-kit.ts";
import { writeFile } from "./kit.ts";

test("a source change that reached the base after the branch was cut takes the base in", async (t) => {
  const c = await clone(t, "waiting");
  const before = c.tip();
  writeFile(c.dir, "docs/x.md", "second text\n");
  publish(c.dir, "source changed");
  const sources = await sourcesJson(c.ctx());
  assert.match(sources, /"decidable":true/);
  assert.doesNotMatch(sources, /"reason":"not-on-branch"/);
  await c.decided("reject", "convention-stub");
  assert.deepEqual(c.parents(), [before, c.tip("origin/main")]);
  c.gone();
});

test("a drop after a review that waits is not proposed: there is nothing left on the branch to drop", async (t) => {
  const c = await clone(t, "fresh");
  writeFile(c.dir, "docs/x.md", "second text\n");
  publish(c.dir, "source changed");
  await c.decided("reviewed", "convention-stub");
  const r = await c.decide("reject", "convention-stub");
  assert.equal(r.code, "not-proposed");
  assert.match(r.message, /source: ok/);
  c.gone();
});
