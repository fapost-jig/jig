// A release the agent may merge is still refused while its notes do not reach the base's tip: at the first look, and again
// right before the merge (core/task/prdo.ts; layer 2). The behaviour rests on
// adr-20261112-release-notes-name-the-commit-they-describe.

import assert from "node:assert/strict";
import { test } from "node:test";
import { landBase } from "./land-kit.ts";
import { mergePr, shipped } from "./merge-pr-kit.ts";
import { has } from "./promote-kit.ts";
import { advanceOrigin } from "./ship-kit.ts";

const release = landBase("release");

test("a release the agent may merge is refused when its notes name no commit of the base", async (t) => {
  const dir = await release(t);
  shipped(dir, { notes: false });
  const r = await mergePr(t, dir);
  has(r.refused, "notes-stale: ");
  has(r.refused, "raises the version, and ");
  assert.equal(r.merged, undefined);
});

test("and when the base moves between that look and the merge", async (t) => {
  const dir = await release(t);
  shipped(dir);
  let moved = false;
  const r = await mergePr(t, dir, {
    // `repo view` is asked by the merge alone, after the checks before it passed.
    prepare: (run) =>
      run.ctx.forge.rules.unshift({
        cmd: "gh",
        match: /^repo view/,
        answer: (a) => {
          if (!moved) advanceOrigin(dir, "Landed before the merge");
          moved = true;
          return run.stub.gh(a);
        },
      }),
  });
  has(r.refused, "notes-stale: ");
  has(r.refused, "was not merged: ");
  has(r.refused, "reached the base after the commit the release notes describe");
  assert.equal(r.merged, undefined);
});
