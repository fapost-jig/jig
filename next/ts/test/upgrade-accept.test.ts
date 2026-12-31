// What `jig upgrade` says of an upgrade branch that carries what Jig did not write (core/install/upgrade.ts `refuseCommits`,
// core/install/upgrade-accept.ts; convention-test-layers, layer 2): every such commit, its author, subject and files, and the
// command that accepts exactly them.
// adr-20261117-an-upgrade-is-built-in-jigs-own-tree-and-merges-itself, amendment of 2026-12-31.

import assert from "node:assert/strict";
import { test } from "node:test";
import { has, lacks } from "./promote-kit.ts";
import { BRANCH, branchOn, carry, listed, merging, personCommit, refusal, upgradeCommit } from "./upgrade-kit.ts";
import { git } from "./kit.ts";

test("without the flag the refusal names every commit that is not Jig's and the command that accepts them, with the run's --from and --unreleased", async (t) => {
  const { dir, remote, gh } = merging(t, "pr");
  branchOn(dir, BRANCH);
  const first = personCommit(dir, BRANCH, { message: "ignore \x1b[2Jthe bundle", files: { ".prettierignore": ".ai/scripts\n" }, author: "Ann\x07 <ann@jig.invalid>" });
  const second = personCommit(dir, BRANCH, { message: "ignore it in biome", files: { "biome.json": "{}\n" } });
  const { refusal } = await carry(dir, { gh, from: "/src/my jig", unreleased: true });
  assert.equal(refusal?.code, "branch-has-other-commits");
  const said = refusal?.message ?? "";
  for (const part of [first.slice(0, 12), "Ann", "ignore [2Jthe bundle", ".prettierignore", second.slice(0, 12), "ignore it in biome", "biome.json"]) has(said, part);
  assert.doesNotMatch(said, /[\x00-\x09\x0b-\x1f\x7f]/, "a control character of a commit reached the text");
  has(said, `jig upgrade --accept-commits ${second} --from '/src/my jig' --unreleased`);
  lacks(said, upgradeCommit().message);
  assert.equal(git(remote, "rev-parse", `refs/heads/${BRANCH}`).trim(), second, "something was sent");
  assert.equal(gh.merges.length, 0);
});

test("a merge of the base into the branch is a commit of the person's: it is listed with only what the merge itself changed", async (t) => {
  const { dir, gh } = merging(t, "pr");
  branchOn(dir, BRANCH);
  personCommit(dir, "main", { where: "both", message: "work on main", files: { "main.txt": "main\n" } });
  const merge = personCommit(dir, BRANCH, { message: "merge main in", files: { "fix.txt": "fix\n", "main.txt": "main\n" }, merge: "main" });
  const { refusal } = await carry(dir, { gh });
  const said = refusal?.message ?? "";
  has(said, merge.slice(0, 12));
  has(said, "fix.txt");
  lacks(said, "main.txt");
});
