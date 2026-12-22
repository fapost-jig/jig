// `jig upgrade --land` on the base (core/install/upgrade-land.ts `Land.run`, `letGo`; convention-test-layers, layer 2): bringing an
// upgrade the forge has merged here — the base fast-forwarded to origin's, both copies of the upgrade's branch let go — from the base
// and from the upgrade's own branch after a squash merge; an upgrade not merged yet is refused with its pull request named, and so is
// a checkout with work in the way or a base with commits of its own, all at once, with nothing changed. The upgrade branch and its
// merge are made by hand (`landTiny`); the forge is a fake answering `gh` and `glab`. Moved from upgrade-land.test.ts;
// adr-20261007-a-merged-branch-leaves-with-its-work.

import assert from "node:assert/strict";
import { test } from "node:test";
import { has } from "./promote-kit.ts";
import { BRANCH, LAND_PR, branchOf, esc, hasRef, landRun, landTiny, read } from "./upgrade-kit.ts";
import { git } from "./kit.ts";

test("a merged upgrade is brought here from the base: main goes to origin's, both branches go, and a second run has nothing to land", async (t) => {
  const l = landTiny(t, "merged");
  const r = await landRun(l.dir, { rules: l.rules });
  assert.equal(r.refused, undefined, r.err);
  assert.match(r.out, new RegExp(`^upgrade: landed ${esc(BRANCH)} \\(${esc(LAND_PR)}\\); on main at `, "m"));
  assert.match(r.out, new RegExp(`^upgrade: deleted branch ${esc(BRANCH)}$`, "m"));
  assert.match(r.out, new RegExp(`^upgrade: deleted branch ${esc(BRANCH)} on origin$`, "m"));
  assert.equal(branchOf(l.dir), "main");
  assert.equal(git(l.dir, "rev-parse", "HEAD"), git(l.dir, "rev-parse", "origin/main"));
  assert.match(read(l.dir, ".ai/manifest"), /^jig\.version: 9\.9\.9$/m);
  assert.equal(hasRef(l.dir, `refs/heads/${BRANCH}`), false, "the local branch is still here");
  assert.equal(hasRef(l.remote, `refs/heads/${BRANCH}`), false, "the branch is still on origin");
  assert.match(r.ctx.forge.calls.join("\n"), /pr list --state all --base main/);

  const again = await landRun(l.dir, { rules: l.rules });
  assert.equal(again.refused, undefined, again.err);
  assert.match(again.out, /^upgrade: no merged upgrade waits to be brought here$/m);
  assert.match(again.data ?? "", /"outcome":"nothing-to-do"/);
});

test("from the upgrade's own branch after a squash merge, the base is brought here and the squashed branch goes", async (t) => {
  const l = landTiny(t, "merged", { squash: true });
  git(l.dir, "checkout", "-q", BRANCH);
  const r = await landRun(l.dir, { rules: l.rules });
  assert.equal(r.refused, undefined, r.err);
  assert.equal(branchOf(l.dir), "main");
  assert.equal(git(l.dir, "rev-parse", "origin/main"), git(l.dir, "rev-parse", "HEAD"));
  assert.match(git(l.dir, "log", "-1", "--format=%s"), /\(#12\)/);
  assert.match(r.out, new RegExp(`^upgrade: deleted branch ${esc(BRANCH)}$`, "m"));
  assert.equal(hasRef(l.dir, `refs/heads/${BRANCH}`), false, "the local branch is still here");
});

test("an upgrade not merged yet is refused with its pull request named and nothing changed", async (t) => {
  const l = landTiny(t, "open");
  const head = git(l.dir, "rev-parse", "HEAD");
  const r = await landRun(l.dir, { rules: l.rules });
  assert.equal(r.refused?.code, "not-merged");
  assert.ok(r.refused?.message.startsWith(`upgrade --land: the pull request of ${BRANCH} is not merged yet (${LAND_PR})`), r.refused?.message);
  has(r.refused?.message ?? "", "Nothing was changed");
  assert.equal(git(l.dir, "rev-parse", "HEAD"), head);
  assert.equal(hasRef(l.dir, `refs/heads/${BRANCH}`), true, "the branch was deleted");
  assert.ok(r.ctx.forge.calls.some((c) => c.includes("pr list")));
});

test("a tag of the upgrade branch's name does not hide the leftover local branch: a merged upgrade already here still lets the branch go", async (t) => {
  const l = landTiny(t, "merged");
  git(l.dir, "merge", "-q", "--ff-only", "origin/main");
  git(l.dir, "tag", BRANCH, l.sha);
  const r = await landRun(l.dir, { rules: l.rules });
  assert.equal(r.refused, undefined, r.err);
  assert.doesNotMatch(r.out, /no merged upgrade waits/);
  assert.match(r.out, new RegExp(`^upgrade: deleted branch ${esc(BRANCH)}$`, "m"));
  assert.equal(hasRef(l.dir, `refs/heads/${BRANCH}`), false, "the local branch is still here");
});
