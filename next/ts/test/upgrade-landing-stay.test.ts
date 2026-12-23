// `jig upgrade --land` from a checkout that is on neither the base nor the upgrade's branch (core/install/upgrade-land.ts `Land.stay`,
// `letGo`; convention-test-layers, layer 2): the checkout is left alone, with its uncommitted work, and only the base's ref moves, with
// `git fetch .`; the way to take the upgrade is named when the checkout does not have it; a squash merge at `agent.git: commit` leaves
// origin's branch untouched. The upgrade branch and
// its merge are made by hand (`landTiny`). Moved from upgrade-land.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { has, localSet } from "./promote-kit.ts";
import { BRANCH, LAND_PR, branchOf, esc, hasRef, landRun, landTiny } from "./upgrade-kit.ts";
import { git } from "./kit.ts";

test("from another branch the checkout is left alone, with its uncommitted work: only the base's ref moves, and the way to take the upgrade is named", async (t) => {
  const l = landTiny(t, "merged");
  git(l.dir, "checkout", "-q", "-b", "task/elsewhere");
  fs.appendFileSync(path.join(l.dir, "README.md"), "work\n");
  const head = git(l.dir, "rev-parse", "HEAD");

  const r = await landRun(l.dir, { rules: l.rules });
  assert.equal(r.refused, undefined, r.err);
  assert.match(r.out, new RegExp(`^upgrade: landed ${esc(BRANCH)} \\(${esc(LAND_PR)}\\); main at .*this checkout stays on task/elsewhere$`, "m"));
  assert.match(r.out, /^next: task\/elsewhere is still at Jig 0\.50\.0; merge main into it to take the upgrade$/m);
  assert.match(r.out, new RegExp(`^upgrade: deleted branch ${esc(BRANCH)}$`, "m"));
  assert.match(r.out, new RegExp(`^upgrade: deleted branch ${esc(BRANCH)} on origin$`, "m"));
  assert.equal(branchOf(l.dir), "task/elsewhere");
  assert.equal(git(l.dir, "rev-parse", "HEAD"), head);
  assert.match(git(l.dir, "diff", "--name-only"), /README\.md/);
  assert.equal(git(l.dir, "stash", "list"), "", "something was stashed");
  assert.equal(git(l.dir, "rev-parse", "origin/main"), git(l.dir, "rev-parse", "main"));
  assert.match(git(l.dir, "show", "main:.ai/manifest"), /jig\.version: 9\.9\.9/);
  assert.equal(hasRef(l.dir, `refs/heads/${BRANCH}`), false, "the local branch is still here");
  has(r.data ?? "", '"checkout_on_base":false');

  const again = await landRun(l.dir, { rules: l.rules });
  assert.equal(again.refused, undefined, again.err);
  has(again.out, "upgrade: no merged upgrade waits to be brought here");
});

test("from another branch after a squash merge at agent.git commit, the data say the checkout is not on the base and origin's branch was not touched", async (t) => {
  const l = landTiny(t, "merged", { squash: true });
  localSet(l.dir, "agent.git", "commit");
  git(l.dir, "push", "-q", "origin", `:refs/heads/${BRANCH}`);
  git(l.dir, "fetch", "-q", "--prune", "origin");
  git(l.dir, "checkout", "-q", "-b", "task/elsewhere");

  const r = await landRun(l.dir, { rules: l.rules });
  assert.equal(r.refused, undefined, r.err);
  has(r.data ?? "", '"to":"9.9.9","outcome":"landed"');
  has(r.data ?? "", `"commit":"${git(l.dir, "rev-parse", "origin/main").trim()}"`);
  has(r.data ?? "", '"land":{"base":"main","checkout_on_base":false,"branch_deleted":true,"origin_branch_deleted":false}');
  assert.match(r.out, new RegExp(`upgrade: deleted branch ${esc(BRANCH)}`));
  assert.equal(branchOf(l.dir), "task/elsewhere");
  assert.equal(git(l.dir, "rev-parse", "origin/main"), git(l.dir, "rev-parse", "main"));
  assert.equal(hasRef(l.dir, `refs/heads/${BRANCH}`), false);
});
