// Where there is no branch to accept (core/install/upgrade.ts `treeBegin`, `judgeTips`; convention-test-layers, layer 2): no
// branch waiting, a pull request closed, merged or unknown is refused and never builds or opens another upgrade; a base already
// on the version is nothing to do, also after the merged branch is gone.
// adr-20261117-an-upgrade-is-built-in-jigs-own-tree-and-merges-itself, amendment of 2026-12-31.

import assert from "node:assert/strict";
import { test } from "node:test";
import { has } from "./promote-kit.ts";
import { BRANCH, LABEL, branchOn, bumpManifest, carry, listed, merging, personCommit, refusal } from "./upgrade-kit.ts";
import { git } from "./kit.ts";

const SHA = "a".repeat(40);

test("with no upgrade branch of this version waiting the flag is refused, and no upgrade is built", async (t) => {
  const { dir, remote, gh } = merging(t, "pr");
  const { run, refusal: r } = await carry(dir, { gh, accept: SHA });
  assert.match(r?.message ?? "", /no upgrade branch of 9\.9\.9 waits/);
  assert.equal(run.u.tree, "");
  assert.equal(listed(dir, "jig/*"), "");
  assert.equal(git(remote, "for-each-ref", "refs/heads/jig/"), "");
});

test("a closed or merged pull request refuses the flag, and so does a forge that does not answer: nothing is opened again", async (t) => {
  const { dir, gh } = merging(t, "pr");
  branchOn(dir, BRANCH);
  const tip = personCommit(dir, BRANCH);
  for (const [state, words] of [
    ["closed", /was closed without a merge/],
    ["merged", /already merged/],
    ["down", /could not say/],
  ] as const) {
    gh.pr = state;
    const { run, refusal: r } = await carry(dir, { gh, accept: tip });
    assert.match(r?.message ?? "", words);
    assert.equal(r?.code, state === "down" ? "forge-unavailable" : "failed");
    assert.equal(run.u.d.pushed, false);
  }
  assert.equal(gh.merges.length, 0);
  assert.ok(!gh.forge.calls.some((c) => c.startsWith("gh pr create")));
});

test("a repeat of the command after the merge, the branch gone, is nothing to do", async (t) => {
  const { dir, gh } = merging(t, "pr");
  bumpManifest(dir, LABEL);
  git(dir, "commit", "-q", "-am", "the upgrade is merged");
  git(dir, "push", "-q", "origin", "main");
  const { run, refusal: r } = await carry(dir, { gh, accept: SHA });
  assert.equal(r, undefined, r?.message);
  assert.equal(run.u.done, true);
  assert.equal(run.u.d.outcome, "nothing-to-do");
  has(run.out(), `main already has Jig ${LABEL}`);
  assert.equal(listed(dir, "jig/*"), "");
});
