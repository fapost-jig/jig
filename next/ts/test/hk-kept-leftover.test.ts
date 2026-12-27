// A worktree git let go of but left files of is kept as a folder: the step `jig status` names is to delete it by hand, and no git
// command, and the next housekeeping run then settles the task (core/housekeeping/worktree.ts, core/status/kept.ts;
// convention-test-layers, layer 2). A removal git refused whole is hk-kept-refused.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { NOTE, clone, keptAs, keptOnce, noLinks, removes, settles } from "./hk-kept-kit.ts";
import { git, writeFile } from "./kit.ts";
import type { CoreCtxOpts } from "./kit.ts";

test("a removal that fails at a file has let the worktree go, so the step is the folder and not a git command", { skip: process.platform === "win32" || process.getuid?.() === 0 }, async (t) => {
  let held = "";
  // Before the clone's own clean-up, which runs in the order it was asked for and cannot delete a file held.
  t.after(() => {
    if (fs.existsSync(held)) fs.chmodSync(held, 0o755);
  });
  const c = clone(t);
  held = path.join(c.wt("T-1"), "local/held");
  writeFile(held, "f", "x\n");
  fs.chmodSync(held, 0o555);
  const { item } = await keptOnce(c);
  assert.ok(!git(c.dir, "worktree", "list").includes(c.wt("T-1")), "git still lists the worktree");
  assert.equal(item.kept?.reason, "leftover");
  // Git stops at the file it cannot delete and leaves the rest too: what it said names the file, `holds` the first one left.
  assert.notEqual(item.kept?.worktrees[0]?.holds, null);
  assert.match(item.kept?.worktrees[0]?.said ?? "", /^error: .*(held|T-1)/);
  assert.ok(!item.todo.includes("git worktree"), item.todo);

  fs.chmodSync(held, 0o755);
  fs.rmSync(c.wt("T-1"), { recursive: true, force: true });
  await settles(c);
});

test("a folder git forgot but files remain in is named by its first file, and deleting the folder ends it", noLinks, async (t) => {
  const c = clone(t);
  // What a removal leaves on Windows when a file was in use.
  const leaving: CoreCtxOpts = {
    wrapExec: (inner) => async (cmd, args, o) => {
      const r = await inner(cmd, args, o);
      if (removes(cmd, args) && r.code === 0) {
        writeFile(c.wt("T-1"), "sub/b.txt", "b\n");
        writeFile(c.wt("T-1"), "sub/a.txt", "a\n");
      }
      return r;
    },
  };
  const { item } = await keptOnce(c, leaving);
  assert.equal(item.title, "A worktree is gone from git, but files remain in its folder");
  assert.equal(item.todo, `Take out what you need, then delete the folder ${c.wt("T-1")} yourself: housekeeping does not come back to it.`);
  assert.deepEqual(item.kept, keptAs(c, "leftover", { holds: "sub/a.txt" }));
  assert.equal(item.detail, `../repo.worktrees/T-1: sub/a.txt; ${NOTE}`);

  fs.rmSync(c.wt("T-1"), { recursive: true, force: true });
  await settles(c);
});
