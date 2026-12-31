// What the two tips and a wrong sha say where the branch holds only Jig's commits, and an origin that does not answer (core/install/upgrade.ts
// `treeBegin`, `judgeTips`; convention-test-layers, layer 2).
// adr-20261117-an-upgrade-is-built-in-jigs-own-tree-and-merges-itself, amendment of 2026-12-31.

import assert from "node:assert/strict";
import { test } from "node:test";
import { has, lacks } from "./promote-kit.ts";
import { BRANCH, LABEL, branchOn, carry, manifestText, merging, personCommit } from "./upgrade-kit.ts";
import { git } from "./kit.ts";

test("a branch behind origin's by a later run of Jig is branch-diverged, with the fetch that brings it", async (t) => {
  const { dir, gh } = merging(t, "pr");
  branchOn(dir, BRANCH);
  const first = git(dir, "rev-parse", BRANCH).trim();
  personCommit(dir, BRANCH, { message: `Upgrade Jig ${LABEL} -> ${LABEL}`, files: { ".ai/manifest": manifestText(LABEL, "copy", ["abd .ai/scripts/jig"]) } });
  git(dir, "update-ref", `refs/heads/${BRANCH}`, first);
  const { refusal } = await carry(dir, { gh });
  assert.equal(refusal?.code, "branch-diverged");
  has(refusal?.message ?? "", `git fetch origin ${BRANCH}:${BRANCH}`);
  assert.equal(gh.merges.length, 0);
});

test("an origin that does not answer refuses the flag", async (t) => {
  const { dir, gh } = merging(t, "pr");
  branchOn(dir, BRANCH);
  const tip = personCommit(dir, BRANCH);
  const { refusal } = await carry(dir, {
    gh,
    accept: tip,
    wrapExec: (inner) => async (cmd, args, o) =>
      cmd === "git" && args.includes("ls-remote") ? { code: 128, stdout: Buffer.from(""), stderr: Buffer.from("fatal: unable to access") } : inner(cmd, args, o),
  });
  assert.match(refusal?.message ?? "", /origin did not answer/);
  assert.equal(gh.merges.length, 0);
});

test("a wrong sha on a branch that holds only Jig's commits points to the plain command", async (t) => {
  const { dir, gh } = merging(t, "pr");
  branchOn(dir, BRANCH);
  const { refusal } = await carry(dir, { gh, accept: "a".repeat(40) });
  assert.equal(refusal?.code, "usage");
  has(refusal?.message ?? "", "run `jig upgrade`");
  lacks(refusal?.message ?? "", "person's decision");
  assert.equal(gh.merges.length, 0);
});
