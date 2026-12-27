// A git repository in an ignored folder keeps the worktree of a finished task while its commits are nowhere else, with no remote or
// with commits no remote has, and pushing them lets the next housekeeping run take the worktree
// (adr-20260925-a-worktree-goes-only-when-every-git-in-it-agrees; convention-test-layers, layer 2). A
// repository git cannot read or with uncommitted work is hk-kept-nested.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { AFTER, NOTHING, NOWHERE, clone, keptAs, keptOnce, noLinks, notebook, publish, settles } from "./hk-kept-kit.ts";
import { commitAll, git, writeFile } from "./kit.ts";

test("a repository with no remote is named, and giving it one and pushing lets the worktree go", noLinks, async (t) => {
  const c = clone(t);
  const repo = notebook(c);
  const { item, text } = await keptOnce(c);
  assert.equal(item.title, NOWHERE);
  assert.equal(item.todo, `Give local/notebook a remote and push every branch to it, or delete local/ ${NOTHING}${AFTER}`);
  assert.deepEqual(item.kept, keptAs(c, "nested-repository", { cause: "no-remote", ignored: "local", holds: "local/notebook" }));
  assert.ok(text.includes(`worktree kept, an ignored folder in it holds a git repository with work that is nowhere else (${c.wt("T-1")}/local/notebook): T-1`), text);

  publish(c, repo);
  await settles(c);
});

test("a repository with commits no remote has is named, and pushing them lets the worktree go", noLinks, async (t) => {
  const c = clone(t);
  const repo = path.join(c.wt("T-1"), "vendor/dep");
  fs.mkdirSync(path.dirname(repo));
  git(c.dir, "clone", "-q", c.dir, repo);
  writeFile(repo, "patch.txt", "patched\n");
  commitAll(repo, "fix applied in the carried clone");

  const { item } = await keptOnce(c);
  assert.equal(item.title, NOWHERE);
  assert.equal(item.todo, `Push every branch of vendor/dep and drop the stashes you do not need, or delete vendor/ ${NOTHING}${AFTER}`);
  assert.deepEqual(item.kept, keptAs(c, "nested-repository", { cause: "unpushed", ignored: "vendor", holds: "vendor/dep" }));

  git(repo, "push", "-q", "origin", "HEAD:refs/heads/dep-fix");
  await settles(c);
});
