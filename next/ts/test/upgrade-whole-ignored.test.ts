// The whole `jig upgrade` of a project that ignores a path the framework places (core/install/upgrade.ts `run` over `install`,
// `fallBack`; convention-test-layers, layer 2), run through `cmdUpgrade`: a dry run says the run would work in the checkout and
// touches nothing; a real run works there, says which path is ignored, opens the pull request on a branch cut in the checkout and, at
// `upgrade.merge: human`, never merges it; the file is there. The fall-back and its words are tested alone in upgrade-checkout.test.ts;
// this is the join with the install's check of what git ignores. Moved from upgrade-merge.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { upgradePending } from "../src/core/install/upgrade.ts";
import { has, lacks, localSet } from "./promote-kit.ts";
import { PR, WHOLE_BRANCH, branchOf, exists, mergingGh, runCtx, said, treeGone, wholeOnce, wholeRun } from "./upgrade-kit.ts";
import { git } from "./kit.ts";

const IGNORED = ".codex/skills/jig-newthing/SKILL.md";

test("a project that ignores a framework path is worked in the checkout: a dry run says so and touches nothing, a real run opens the pull request and never merges at upgrade.merge human", async (t) => {
  const { dir, src } = await wholeOnce(t);
  const gh = mergingGh(dir, path.join(dir, "origin.git"));
  fs.appendFileSync(path.join(dir, ".gitignore"), ".codex/skills/jig-newthing/\n");
  git(dir, "add", ".gitignore");
  git(dir, "commit", "-q", "-m", "ignore a path");
  git(dir, "push", "-q", "origin", "main");
  localSet(dir, "upgrade.merge", "human");
  const head = git(dir, "rev-parse", "HEAD");
  git(dir, "checkout", "-q", "-b", "task/x");
  const branchesBefore = git(dir, "branch", "--list");

  // Read-only: a dry run touches nothing.
  const dry = await wholeRun(dir, ["--dry-run", "--from", src], { gh, json: true });
  assert.equal(dry.refused, undefined, said(dry));
  has(said(dry), "a real upgrade would work in your checkout, not in Jig's tree");
  assert.equal(branchOf(dir), "task/x");
  assert.equal(git(dir, "branch", "--list"), branchesBefore);
  assert.equal(exists(dir, IGNORED), false);
  assert.deepEqual(treeGone(dir), { tree: false, lock: false });
  // The reads that ask the same question (`jig status` and `jig verify`) touch nothing either.
  await upgradePending(runCtx(dir, { gh }));
  assert.equal(branchOf(dir), "task/x");
  assert.equal(git(dir, "branch", "--list"), branchesBefore);
  assert.equal(exists(dir, IGNORED), false);

  git(dir, "checkout", "-q", "main");
  const r = await wholeRun(dir, ["--from", src], { gh });
  assert.equal(r.refused, undefined, said(r));
  has(said(r), `note: this project's .gitignore ignores framework files the upgrade places (${IGNORED})`);
  has(said(r), `working on branch ${WHOLE_BRANCH}, cut from main`);
  lacks(said(r), "shipping at merge");
  lacks(said(r), "not committed");
  lacks(said(r), "merged https://");
  has(said(r), `pr ${PR}`);
  assert.equal(gh.merges.length, 0);
  assert.equal(exists(dir, IGNORED), true);
  assert.notEqual(head, git(dir, "rev-parse", WHOLE_BRANCH).trim(), "nothing was committed");
  assert.deepEqual(treeGone(dir), { tree: false, lock: false });
  const data = JSON.parse(r.data ?? "{}") as { git: { path: string; ignored: string[]; fell_back: string; merged: boolean; merge_by: string } };
  assert.deepEqual([data.git.path, data.git.ignored, data.git.fell_back, data.git.merged, data.git.merge_by], ["checkout", [IGNORED], "gitignored", false, "human"]);
});
