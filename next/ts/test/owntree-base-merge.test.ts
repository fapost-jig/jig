// A knowledge decision whose document reached origin's base after `knowledge/decisions` was cut takes the base into the branch, as
// one merge commit that says why, or tells why git would not merge (core/knowledge/decide.ts, core/owntree/owntree.ts;
// convention-test-layers, layer 2). A changed source is owntree-base-source.test.ts; the commit the merge goes on
// owntree-base-branch.test.ts and owntree-base-cut.test.ts; the pull request owntree-base-pr.test.ts; the next decision
// owntree-base-next.test.ts; a conflict owntree-base-refusal.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { proposedJson } from "../src/core/knowledge/proposed.ts";
import { BRANCH, clone, feature } from "./owntree-base-kit.ts";

test("a proposal that reached the base after the branch was cut takes the base in, as one merge commit that names why", async (t) => {
  const c = await clone(t, "moved");
  const [before, base] = [c.tip(), c.tip("origin/main")];
  const listed = (JSON.parse(await proposedJson(c.ctx())) as { proposals: Array<{ id: string; path: string; waiting: unknown; decidable: boolean; reason: unknown }> }).proposals;
  for (const name of ["beta", "gamma"]) {
    const p = listed.find((x) => x.id === `feature-${name}`);
    assert.deepEqual([p?.path, p?.waiting, p?.decidable, p?.reason], [feature(name), null, true, null], name);
  }

  assert.equal((await c.decided("reject", "feature-gamma")).branch, BRANCH);
  assert.deepEqual(c.parents(), [before, base], "the tip it waited at, and the base");
  assert.equal(c.git("log", "-1", "--format=%B", BRANCH), `Reject knowledge: feature-gamma\n\nTakes in origin/main at ${base}: feature-gamma reached it after knowledge/decisions was cut.`);
  assert.deepEqual([c.status("gamma"), c.status("alpha")], ["rejected", "active"]);
  assert.equal(c.git("diff", "--name-only", "origin/main", BRANCH), `${feature("alpha")}\n${feature("gamma")}`, "a pull request shows the decisions alone");
  c.gone();
});

test("a merge that fails with no conflict is told in git's words, not as a conflict on no file", async (t) => {
  const c = await clone(t, "moved");
  const tip = c.tip();
  c.wrapExec = (inner) => (cmd, args, o) =>
    cmd === "git" && args.includes("merge") && args.includes("--no-commit")
      ? Promise.resolve({ code: 128, stdout: Buffer.from(""), stderr: Buffer.from("fatal: refusing to merge unrelated histories\n") })
      : inner(cmd, args, o);
  const r = await c.decide("reject", "feature-gamma");
  assert.equal(r.code, "failed");
  assert.match(r.message, /could not take main in: fatal: refusing to merge unrelated histories$/);
  assert.equal(c.tip(), tip);
  c.gone();
});
