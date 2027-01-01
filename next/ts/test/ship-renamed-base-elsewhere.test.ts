// What keeps a pull request into the base branch to the human leaves a task cut from another branch, or from an epic, as it
// was: it is sent there and merged (core/task/basebranch.ts; layer 2). Beside ship-renamed-base-since.

import assert from "node:assert/strict";
import { test } from "node:test";
import { git } from "./kit.ts";
import { landBase, rewriteState } from "./land-kit.ts";
import { has, lacks } from "./promote-kit.ts";
import { shipRun } from "./ship-kit.ts";

const staging = landBase("unshipped");

test("a task cut from another branch, or from an epic, goes into it as before", async (t) => {
  for (const other of ["release/1", "epic/x"]) {
    const dir = await staging(t);
    git(dir, "push", "-q", "origin", `main:${other}`);
    git(dir, "fetch", "-q", "origin");
    rewriteState(dir, (x) => x.replace(/^base_branch:.*$/m, `base_branch: ${other}`));
    const run = shipRun(t, dir);
    const r = await run.ship();
    assert.equal(r.rc, 0, r.all);
    has(r.out, `task ship: T-1 is cut from ${other}, not the base branch; the staging flow does not apply to it, so it ships into ${other}`);
    lacks(r.out, "the human's");
    assert.notEqual(run.stub.mergeArgv, undefined, r.all);
  }
});
