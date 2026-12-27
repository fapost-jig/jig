// A git repository in an ignored folder keeps the worktree of a finished task while git cannot read it or it has uncommitted work, and
// the step `jig status` names lets the next housekeeping run take the worktree
// (adr-20260925-a-worktree-goes-only-when-every-git-in-it-agrees; convention-test-layers, layer 2). Work that no remote has is
// hk-kept-unpushed.test.ts; the other reasons are hk-kept-reason.test.ts and the files it names.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { AFTER, NOTE, NOTHING, NOWHERE, clone, keptAs, keptOnce, looked, noLinks, notebook, publish, settles } from "./hk-kept-kit.ts";
import { commitAll, writeFile } from "./kit.ts";

test("a repository git cannot read is said to be unreadable, not work to push, and deleting its folder lets the worktree go", noLinks, async (t) => {
  const c = clone(t);
  const local = path.join(c.wt("T-1"), "local");
  // The link points nowhere. A folder that holds nothing else is not listed as ignored: git passes `.git` by.
  writeFile(local, "recorded/.git", "gitdir: /nowhere/x\n");
  writeFile(local, "recorded/README", "a recorded project\n");
  const { item, text } = await keptOnce(c);
  assert.equal(item.title, "A worktree was kept: it has a repository git cannot read in an ignored folder");
  assert.equal(item.todo, `Take out what you need from local/, then delete that folder.${AFTER}`);
  assert.deepEqual(item.kept, keptAs(c, "nested-repository", { cause: "unreadable", ignored: "local", holds: "local/recorded" }));
  assert.equal(item.detail, `../repo.worktrees/T-1: local/recorded in the ignored local/; ${NOTE}`);
  assert.ok(text.includes(`worktree kept, an ignored folder in it holds a git repository that git cannot read (${c.wt("T-1")}/local/recorded)`), text);
  assert.ok(!text.includes("work that is nowhere else"), text);

  // An empty `.git` folder is no repository either: git walks up from it and answers for the worktree around it.
  fs.rmSync(path.join(local, "recorded/.git"));
  fs.mkdirSync(path.join(local, "recorded/.git"));
  assert.match(await looked(c), /reason=nested-repository cause=unreadable in=local holds=local\/recorded$/);

  fs.rmSync(local, { recursive: true, force: true });
  await settles(c);
});

test("a repository with uncommitted work is named, and committing and pushing it lets the worktree go", noLinks, async (t) => {
  const c = clone(t);
  const repo = notebook(c);
  writeFile(repo, "draft.txt", "draft\n");
  const { item } = await keptOnce(c);
  assert.equal(item.title, NOWHERE);
  assert.equal(item.todo, `Commit and push it from local/notebook, or delete local/ ${NOTHING}${AFTER}`);
  assert.deepEqual(item.kept, keptAs(c, "nested-repository", { cause: "uncommitted", ignored: "local", holds: "local/notebook" }));
  assert.equal(item.detail, `../repo.worktrees/T-1: local/notebook in the ignored local/; ${NOTE}`);

  commitAll(repo, "draft");
  publish(c, repo);
  await settles(c);
});
