// What `jig task land --resolved` commits and sends once the agent has resolved a conflict (convention-test-layers, layer 2):
// `Landing.resolved` commits the resolution on origin's staging branch and pushes it without force, the merge commit, the line,
// the comment and the cache name it, the task's branch is left as it was; origin moving under the push is retried from a fresh
// fetch, and a refusal for any other reason is final and keeps the tree; on GitLab the merge request is noted and its state
// said. The stop itself is land-conflict.test.ts. Moved from task-land.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { git } from "./kit.ts";
import { MR, PR, cacheRows, configSet, conflicting, landBase, landTree, remoteRef, resolvedRun, rev, rewriteState, shippedHead, stopThenResolve, taskFile } from "./land-kit.ts";
import { Stub } from "./forge-stub.ts";
import { has, lacks } from "./promote-kit.ts";

const base = landBase("conflict");

test("the resolution is committed on staging and pushed without force, the merge commit and the pull request name it", async (t) => {
  const dir = await base(t);
  const tree = landTree(dir);
  const stub = conflicting(dir);
  const before = rev(dir, "origin/staging");
  const tip = shippedHead(dir);
  const note = await stopThenResolve(dir, stub);
  const { r, rc, outcome } = await resolvedRun(dir, stub, note);
  assert.equal(rc, 0);
  assert.equal(outcome, "landed");
  const merged = remoteRef(dir, "refs/heads/staging");
  assert.equal(
    r.out(),
    `landed ${PR} on staging by a direct merge ${merged}: the pull request conflicted with staging\n` +
      "conflicts resolved in: ship.txt\nresolution:\n  Kept both lines of ship.txt: the task's and staging's.\n",
  );
  assert.equal(git(dir, "log", "-1", "--format=%P", merged).trim(), `${before} ${tip}`);
  const body = git(dir, "log", "-1", "--format=%B", merged);
  has(body, "Merge task/T-1 into staging");
  has(body, "Conflicts resolved:\n  ship.txt\n");
  has(body, "Kept both lines of ship.txt");
  assert.equal(git(dir, "show", `${merged}:ship.txt`), "ship change\nstaging change\n");
  const c = stub.commentBody ?? "";
  has(c, `Landed on staging by a direct merge ${merged}: this pull request conflicted with staging.`);
  has(c, "Conflicts resolved in: ship.txt");
  has(c, "Kept both lines of ship.txt");
  assert.ok(!fs.existsSync(tree), "the tree goes once the merge is pushed");
  assert.equal(rev(dir, "task/T-1"), tip);
  assert.equal(remoteRef(dir, "refs/heads/task/T-1"), tip);
  assert.equal(git(dir, "symbolic-ref", "--short", "HEAD").trim(), "task/T-1");
  assert.equal(rev(dir, "origin/staging"), merged, "origin's staging branch, as this push left it");
  assert.ok(!fs.existsSync(taskFile(dir, "land-note.md")));
  assert.ok(!fs.existsSync(taskFile(dir, "land-conflicts")));
  assert.equal(stub.mergeArgv, undefined);
  // A direct merge is a landing too: the cache says merged.
  const row = cacheRows(dir)[0] ?? [];
  assert.deepEqual([...row.slice(0, 3), row[6]], ["task/T-1", "staging", "merged", PR]);
});

test("under a git.branch_template of the project's own the merge commit names the task's real branch", async (t) => {
  const dir = await base(t);
  git(dir, "branch", "-q", "-m", "task/T-1", "wip/T-1");
  rewriteState(dir, (x) => x.replace(/^branch: task\/T-1$/m, "branch: wip/T-1"));
  configSet(dir, "git.branch_template", "wip/{id}");
  const stub = conflicting(dir);
  const note = await stopThenResolve(dir, stub, { branch: "wip/T-1" });
  const { rc } = await resolvedRun(dir, stub, note, { branch: "wip/T-1" });
  assert.equal(rc, 0);
  const msg = git(dir, "log", "-1", "--format=%B", "origin/staging");
  has(msg, "Merge wip/T-1 into staging");
  lacks(msg, "task/T-1");
});

test("GitLab: a direct merge notes the merge request and says it still reads open", async (t) => {
  const dir = await base(t);
  configSet(dir, "forge", "gitlab");
  const stub = new Stub(dir);
  stub.approvals = '{"approved":true,"approved_by":[{"user":{"id":7}}]}';
  stub.conflicts = "true";
  stub.pipeline = "null";
  const note = await stopThenResolve(dir, stub, { pr: MR });
  const { r, rc } = await resolvedRun(dir, stub, note, { pr: MR });
  assert.equal(rc, 0);
  has(r.out(), `landed ${MR} on staging by a direct merge`);
  has(stub.noteArgv ?? "", "Kept both lines of ship.txt");
  has(r.out(), `task land: ${MR} still reads open on the forge though its head is in staging; close it by hand`);
  assert.equal(stub.glabMergeArgv, undefined);
});
