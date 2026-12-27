// Two answers of git keep the worktree of a finished task: that it is locked, and none about its ignored files. The step `jig status`
// names lets the next housekeeping run take it (core/housekeeping/worktree.ts, core/status/kept.ts; convention-test-layers, layer 2).
// The other reasons are hk-kept-reason.test.ts and the files it names.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { AFTER, NOTE, clone, keptAs, keptOnce, looked, noLinks, settles } from "./hk-kept-kit.ts";
import { git } from "./kit.ts";

test("a lock keeps the worktree with its reason or without one, and unlocking lets it go", noLinks, async (t) => {
  const c = clone(t);
  git(c.dir, "worktree", "lock", "--reason", "a session is running here", c.wt("T-1"));
  const { item } = await keptOnce(c);
  assert.equal(item.title, "A worktree was kept: it is locked");
  assert.equal(item.todo, `When no session works in it any more, run git worktree unlock ${c.wt("T-1")}.${AFTER}`);
  assert.deepEqual(item.kept, keptAs(c, "locked", { said: "a session is running here" }));
  assert.equal(item.detail, `../repo.worktrees/T-1: a session is running here; ${NOTE}`);

  git(c.dir, "worktree", "unlock", c.wt("T-1"));
  git(c.dir, "worktree", "lock", c.wt("T-1"));
  assert.match(await looked(c), /reason=locked$/);

  git(c.dir, "worktree", "unlock", c.wt("T-1"));
  await settles(c);
});

test("ignored files git will not list keep the worktree with what git said, and mending it lets it go", noLinks, async (t) => {
  const c = clone(t);
  const file = path.join(c.wt("T-1"), ".git");
  const link = fs.readFileSync(file, "utf8");
  fs.writeFileSync(file, "gitdir: /nowhere/at/all\n");

  const { item, text } = await keptOnce(c);
  // Git's own words, which change with its version.
  const said = item.kept?.worktrees[0]?.said ?? "";
  assert.match(said, /^fatal: /);
  assert.equal(item.title, "A worktree was kept: it has ignored files git would not list");
  assert.equal(item.todo, `Run git -C ${c.wt("T-1")} status --ignored and settle the error it prints.${AFTER}`);
  assert.deepEqual(item.kept, keptAs(c, "ignored-unknown", { said }));
  assert.equal(item.detail, `../repo.worktrees/T-1: git said: ${said}; ${NOTE}`);
  assert.ok(text.includes("worktree kept, git would not say which of its files are ignored"), text);

  fs.writeFileSync(file, link);
  await settles(c);
});
