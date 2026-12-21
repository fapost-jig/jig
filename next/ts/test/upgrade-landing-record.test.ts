// What `jig upgrade --land` believes of origin (core/install/upgrade-land.ts `Land.run`, `label`; convention-test-layers, layer 2): the
// forge says an upgrade is merged, but origin's base here is only as new as the last fetch that worked, so a base that does not record the
// upgrade yet — whether it still holds the old release or took the unreleased build of the release the branch returns to — is refused,
// and nothing moves. The upgrade branch is made by hand (`landTiny`), its pull request open and then merged on the forge's side only.
// Moved from upgrade-land.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { has } from "./promote-kit.ts";
import { BRANCH, bumpManifest, hasRef, landRun, landTiny } from "./upgrade-kit.ts";
import { git } from "./kit.ts";

test("an origin whose base does not record the upgrade yet is refused when it still holds the old release", async (t) => {
  // The forge says merged, but origin/main here has not heard of it.
  const l = landTiny(t, "open");
  l.setState("merged");
  const head = git(l.dir, "rev-parse", "HEAD");
  const r = await landRun(l.dir, { rules: l.rules });
  assert.equal(r.refused?.code, "upgrade-blocked");
  has(r.refused?.message ?? "", "origin/main here does not record Jig 9.9.9 yet");
  assert.equal(git(l.dir, "rev-parse", "HEAD"), head);
  assert.equal(hasRef(l.dir, `refs/heads/${BRANCH}`), true, "the branch was deleted");
});

test("an origin whose base took the unreleased build of the release is refused: that build is not the release", async (t) => {
  // The base took unreleased code built on the release the branch returns to.
  const l = landTiny(t, "open");
  bumpManifest(l.dir, "9.9.9+abc1234");
  git(l.dir, "commit", "-q", "-am", "took unreleased 9.9.9+abc1234");
  git(l.dir, "push", "-q", "origin", "main");
  git(l.dir, "fetch", "-q", "origin");
  l.setState("merged");
  const tip = git(l.dir, "rev-parse", "HEAD");
  const r = await landRun(l.dir, { rules: l.rules });
  assert.equal(r.refused?.code, "upgrade-blocked");
  has(r.refused?.message ?? "", "origin/main here does not record Jig 9.9.9 yet");
  assert.equal(git(l.dir, "rev-parse", "HEAD"), tip);
  assert.equal(hasRef(l.dir, `refs/heads/${BRANCH}`), true, "the branch was deleted");
});
