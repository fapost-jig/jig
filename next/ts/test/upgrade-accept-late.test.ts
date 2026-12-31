// A commit made after an upgrade branch was judged (core/install/upgrade.ts `shipBranch`, core/forge/forge.ts `shipPush`;
// convention-test-layers, layer 2) is never published or merged: the judged commit is pushed by its id.
// adr-20261117-an-upgrade-is-built-in-jigs-own-tree-and-merges-itself, amendment of 2026-12-31.

import assert from "node:assert/strict";
import { test } from "node:test";
import { has } from "./promote-kit.ts";
import { BRANCH, branchOn, carry, merging, personCommit, refusal } from "./upgrade-kit.ts";
import { git } from "./kit.ts";

test("a commit made here after the branch was judged is neither published nor lost", async (t) => {
  const { dir, remote, gh } = merging(t, "merge");
  gh.checks = "pending\n";
  branchOn(dir, BRANCH, { local: true });
  const judged = git(dir, "rev-parse", BRANCH).trim();
  let late = "";
  const { run, refusal } = await carry(dir, {
    gh,
    wrapExec: (inner) => (cmd, args, o) => {
      if (late === "" && cmd === "git" && args.includes("push")) late = personCommit(dir, BRANCH, { where: "local" });
      return inner(cmd, args, o);
    },
  });
  assert.equal(refusal, undefined, refusal?.message);
  assert.equal(git(remote, "rev-parse", BRANCH).trim(), judged, "the late commit was published");
  assert.equal(git(dir, "rev-parse", BRANCH).trim(), late);
  assert.equal(git(dir, "rev-parse", "--abbrev-ref", `${BRANCH}@{upstream}`).trim(), `origin/${BRANCH}`);
  assert.equal(run.u.d.merged, false);
});

test("a commit that reaches origin after the judgement is not merged, and the way on names the flag", async (t) => {
  const { dir, remote, gh } = merging(t, "pr");
  branchOn(dir, BRANCH);
  const tip = personCommit(dir, BRANCH);
  gh.onCreate = () => void personCommit(dir, BRANCH, { where: "origin", message: "too late", files: { "late.txt": "late\n" } });
  const main = git(remote, "rev-parse", "main");
  const { run, refusal } = await carry(dir, { gh, accept: tip });
  assert.equal(refusal, undefined, refusal?.message);
  assert.equal(run.u.d.merged, false);
  assert.equal(gh.merges.length, 0);
  assert.equal(git(remote, "rev-parse", "main"), main);
  has(run.out(), `\`jig upgrade --accept-commits ${tip}\``);
});
