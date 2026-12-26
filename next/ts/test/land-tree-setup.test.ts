// `worktree.setup` in the temporary tree of a conflicting landing (convention-test-layers, layer 2): it runs after the stop has
// been said, a failure never takes the stop away and leaves the task's own `setup` alone, `jig task land` runs it again, and
// a file of the merge it rewrote is named. What the tree carries is land-tree.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { git } from "./kit.ts";
import { COUNTED_SETUP, SENDS, conflicting, facts, landBase, landRun, landTree, refusal, rewriteState, sendRun, setupRuns, shippedHead, stateOf, untrackedState } from "./land-kit.ts";
import { has, lacks } from "./promote-kit.ts";
import { Landing } from "../src/core/task/land.ts";

const base = landBase("conflict");

test("a worktree.setup that fails is said, the stop stands, the task's own setup is left alone, and landing again runs it again", async (t) => {
  const dir = await base(t);
  untrackedState(dir, COUNTED_SETUP.replace(/\n$/, "; exit 3\n"));
  rewriteState(dir, (x) => x.replace(/^(created_at:)/m, "setup: ok\n$1"));
  const { r, l } = await sendRun(dir, "task land");
  const tree = landTree(dir);
  assert.equal(l.rc, 5);
  has(r.err(), "task land: worktree.setup exited 3; finish by hand in this tree what it was to do, or run `jig task land T-1` once the cause is gone (a fix to a tracked file is a change of its own)");
  lacks(r.err(), "task bootstrap");
  has(stateOf(dir), "\nsetup: ok\n");
  assert.equal(git(tree, "rev-parse", "MERGE_HEAD").trim(), shippedHead(dir));

  // The landing run again is the retry: what is missing is filled in, and the command runs again.
  fs.rmSync(path.join(tree, "vendor"), { recursive: true });
  const again = await sendRun(dir, "task land");
  assert.equal(again.l.rc, 5);
  assert.equal(setupRuns(dir), 2);
  assert.ok(fs.existsSync(path.join(tree, "vendor", "autoload.php")));
});

test("the conflicts are said before worktree.setup starts, and a file of the merge it rewrote is named", async (t) => {
  const dir = await base(t);
  untrackedState(dir, "worktree.setup: echo setup > ship.txt; echo setup > VERSION; echo setup > made.txt\n");
  const r = landRun(dir, { stub: conflicting(dir) });
  r.forge.shipSends = SENDS;
  let said = "";
  const say = (s: string): void => {
    said += s;
  };
  await new Landing(r.ctx, r.forge, say, say).send("task land", "T-1", facts(), shippedHead(dir));
  const stop = said.indexOf("  ship.txt\nResolve every conflict there");
  const setup = said.indexOf("running worktree.setup");
  assert.ok(stop >= 0 && setup > stop, said);
  has(said, "task land: worktree.setup changed files git can see; `git add` only what the merge needs, and take the rest back with `git restore` (`git restore --merge` for a file still in conflict) or delete it: VERSION made.txt ship.txt");

  // The refusal of an unfinished resolution does not send that change into the merge either.
  git(landTree(dir), "add", "ship.txt");
  fs.writeFileSync(`${dir}.note`, "note\n");
  const refused = await refusal(r.landing().resolved("task land", "T-1", facts(), shippedHead(dir), `${dir}.note`));
  has(refused.message, "still unmerged or not added:\n  VERSION\n");
  has(refused.message, "what is no part of the resolution (a file worktree.setup or a check changed) goes back with git restore");
});
