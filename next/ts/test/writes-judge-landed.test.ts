// What a write finds on its branch when the forge has nothing to say: its text already on the base, the base gone past it, a
// branch origin dropped, and one that still waits.

import assert from "node:assert/strict";
import { test } from "node:test";
import { BRANCH, ROADMAP, clone, dropOnOrigin, roadmap, waiting } from "./writes-kit.ts";

test("text that is on the base by a squash has landed", async (t) => {
  const c = clone(t);
  waiting(c);
  c.baseGets({ [ROADMAP]: roadmap(["First"]) }, "squashed");
  const j = await c.judged();
  assert.deepEqual([j.j, j.why], ["gone", "landed"], j.message);
});

test("a branch the base holds is fast-forwarded, and one only the default branch holds has landed", async (t) => {
  const c = clone(t);
  const tip = waiting(c);
  c.openEpic();
  c.git("push", "-q", "origin", `${tip}:refs/heads/main`, "--force");
  c.git("fetch", "-q", "origin");
  assert.equal((await c.judged()).j, "ff");
  const j = await c.judged("epic/idea-x");
  assert.deepEqual([j.j, j.why], ["gone", "landed"], j.message);
});

test("a write origin still holds waits; one it dropped is gone, and refuses edits that never reached it", async (t) => {
  const c = clone(t);
  const tip = waiting(c);
  assert.equal((await c.judged()).j, "top");
  dropOnOrigin(c);
  const gone = await c.judged();
  assert.deepEqual([gone.j, gone.why], ["gone", "dropped"], gone.message);

  const h = c.git("commit-tree", `${tip}^{tree}`, "-p", tip, "-m", "Roadmap: add Second");
  c.git("update-ref", `refs/heads/${BRANCH}`, h);
  c.putRecord({ commit: h, pushed: "0", sent: tip });
  const j = await c.judged();
  assert.equal(j.code, "write-still-waits", j.message);
  assert.ok(j.message.includes("above edits origin no longer has"), j.message);
});
