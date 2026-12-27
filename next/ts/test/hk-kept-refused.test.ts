// A worktree git refuses to remove and still lists is kept with git's words, and the forced removal `jig status` names lets the next
// housekeeping run settle the task (core/housekeeping/worktree.ts, core/status/kept.ts; convention-test-layers, layer 2). A removal
// git left half done is hk-kept-leftover.test.ts; the reasons found before a removal are hk-kept-reason.test.ts and the files it names.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { AFTER, NOTE, clone, keptAs, keptOnce, noLinks, removes, settles } from "./hk-kept-kit.ts";
import { git } from "./kit.ts";
import type { CoreCtxOpts } from "./kit.ts";

test("a removal git refuses says git's first error, and the forced removal it names lets the task go", noLinks, async (t) => {
  const c = clone(t);
  const refusing: CoreCtxOpts = {
    wrapExec: (inner) => (cmd, args, o) =>
      removes(cmd, args)
        ? Promise.resolve({ code: 128, stdout: Buffer.alloc(0), stderr: Buffer.from("warning: an aside\nerror: failed to delete 'x': Directory not empty\nfatal: more\n") })
        : inner(cmd, args, o),
  };
  const { item } = await keptOnce(c, refusing);
  const said = "error: failed to delete 'x': Directory not empty";
  assert.equal(item.title, "A worktree was kept: it could not be removed by git");
  assert.equal(item.todo, `Settle what git names. When you need nothing from it: git worktree remove --force ${c.wt("T-1")}.${AFTER}`);
  assert.deepEqual(item.kept, keptAs(c, "git-refused", { said }));
  assert.equal(item.detail, `../repo.worktrees/T-1: git said: ${said}; ${NOTE}`);

  git(c.dir, "worktree", "remove", "--force", c.wt("T-1"));
  await settles(c);
});

test("a worktree holding a submodule is refused by git itself, and the forced removal works", noLinks, async (t) => {
  const c = clone(t);
  // Where git keeps the repositories of a worktree's initialised submodules; one there is what it refuses for.
  fs.mkdirSync(path.join(c.dir, ".git/worktrees/T-1/modules/sub"), { recursive: true });
  const { item } = await keptOnce(c);
  assert.equal(item.kept?.reason, "git-refused");
  assert.match(item.kept?.worktrees[0]?.said ?? "", /submodules/);

  git(c.dir, "worktree", "remove", "--force", c.wt("T-1"));
  await settles(c);
});
