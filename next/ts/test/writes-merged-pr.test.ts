// What a write does after the pull request of its branch is over: merged without the tip (the later edit's push failed),
// merged with it by squash, merged by a fast-forward, closed, and a base that changed to an epic meanwhile. The name goes on
// where the edits still wait and is cut anew where they landed or were turned down; a write that waits for another base is
// refused. Moved from tests/writes.t.sh (task bash-tests-to-ts-7); rests on adr-20261104-a-write-goes-in-jigs-own-tree.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { git } from "./task-helpers.ts";
import { showAt, treeGone } from "./owntree-fixture-helpers.ts";
import { ownTree, setLevel } from "./spec-json-helpers.ts";
import { add, codeOf, originRev, recordOf, rev, run, withGh, writeOf } from "./writes-tree-helpers.ts";
import { breakPush, dropOnOrigin, localHas, mendPush, mergedWithoutTheTip, onOriginMain, openEpic, pullRequestIs, squashedAndDeleted, worktreeAt } from "./writes-history-helpers.ts";

const GONE = { tree: false, lock: false, worktrees: 1 };
const roadmap = (dir: string, ref: string): string => showAt(dir, ref, ".ai/specs/idea-x/roadmap.md");

test("a write keeps what a merged pull request did not hold on the same branch, and when origin dropped the branch too", async (t) => {
  const rig = withGh(ownTree(t, "pr"));
  const { dir } = rig;
  await mergedWithoutTheTip(rig);
  const second = rev(dir, "spec/idea-x");
  let r = await add(rig, "Third");
  assert.equal(r.code, 0, r.err + r.out);
  assert.equal(writeOf(r).branch, "spec/idea-x");
  assert.equal(rev(dir, "spec/idea-x^"), second);
  assert.equal(localHas(dir, "refs/heads/spec/idea-x-2"), "");
  assert.ok((await run(rig, ["writes"])).out.includes("spec:idea-x  spec/idea-x -> main  2 commit(s)"));
  assert.equal(originRev(dir, "spec/idea-x"), rev(dir, "spec/idea-x"));
  // Origin dropped the branch: what the first pull request held is in the base, so the edit above it is still no stranding.
  const again = withGh(ownTree(t, "pr"));
  await mergedWithoutTheTip(again);
  dropOnOrigin(again.dir, "spec/idea-x");
  const held = rev(again.dir, "spec/idea-x");
  r = await add(again, "Third");
  assert.equal(r.code, 0, r.err + r.out);
  assert.equal(writeOf(r).branch, "spec/idea-x");
  assert.equal(rev(again.dir, "spec/idea-x^"), held);
});

test("after a merged pull request that held the tip a new name is cut, also when the tracking ref has gone", async (t) => {
  for (const pruned of [false, true]) {
    const rig = withGh(ownTree(t, "pr"));
    const { dir } = rig;
    await add(rig, "First");
    // Squashed: the base has moved on, and the branch is no ancestor of it.
    const other = worktreeAt(t, dir, "other", "origin/main");
    fs.writeFileSync(path.join(other, "squashed.txt"), "squashed\n");
    git(other, "add", "squashed.txt");
    git(other, "commit", "-q", "-m", "squashed");
    git(other, "push", "-q", "origin", "HEAD:refs/heads/main");
    git(dir, "fetch", "-q", "origin");
    if (pruned) {
      // Somebody's `fetch --prune`: only the record says origin held the tip.
      dropOnOrigin(dir, "spec/idea-x");
      git(dir, "update-ref", "-d", "refs/remotes/origin/spec/idea-x");
    }
    pullRequestIs(rig, "MERGED");
    const r = await add(rig, "Second");
    assert.equal(r.code, 0, r.err + r.out);
    assert.equal(writeOf(r).branch, "spec/idea-x-2", `tracking ref pruned: ${pruned}`);
  }
});

test("after a fast-forward the merged pull request is left behind, and the next edits share the branch", async (t) => {
  const rig = withGh(ownTree(t, "pr"));
  const { dir } = rig;
  await add(rig, "First");
  git(dir, "push", "-q", "origin", `${rev(dir, "spec/idea-x")}:refs/heads/main`);
  git(dir, "fetch", "-q", "origin");
  rig.gh!.state = "MERGED";
  setLevel(dir, "push");
  let r = await add(rig, "Second");
  assert.equal(r.code, 0, r.err + r.out);
  assert.equal(writeOf(r).branch, "spec/idea-x");
  assert.equal(writeOf(r).pr, null);
  r = await add(rig, "Third");
  assert.equal(r.code, 0, r.err + r.out);
  assert.equal(writeOf(r).branch, "spec/idea-x");
  assert.equal(writeOf(r).commits, 2);
});

test("after a closed pull request and a new epic its edits do not come back, and the pull request goes into the epic", async (t) => {
  const rig = withGh(ownTree(t, "pr"));
  const { dir, gh } = rig;
  await add(rig, "Turned down");
  pullRequestIs(rig, "CLOSED");
  openEpic(t, dir);
  const r = await add(rig, "After the epic");
  assert.equal(r.code, 0, r.err + r.out);
  const w = writeOf(r);
  assert.equal(w.branch, "spec/idea-x-2");
  assert.equal(w.base, "epic/idea-x");
  assert.equal(w.commits, 1);
  assert.ok(!roadmap(dir, "spec/idea-x-2").includes("Turned down"));
  assert.ok(roadmap(dir, "spec/idea-x").includes("Turned down"));
  const last = (gh!.creates.at(-1) ?? []).join("\n");
  assert.ok(last.includes("--base\nepic/idea-x\n--head\nspec/idea-x-2"), last);
});

test("after a squash merge and a new epic what landed is not sent again", async (t) => {
  const rig = withGh(ownTree(t, "pr"));
  const { dir } = rig;
  await add(rig, "First");
  // The epic changes the file again, so only the pull request can say that it landed.
  git(dir, "worktree", "remove", "--force", onOriginMain(t, dir, "squash", "spec/idea-x"));
  pullRequestIs(rig, "MERGED");
  openEpic(t, dir);
  const r = await add(rig, "After the epic");
  assert.equal(r.code, 0, r.err + r.out);
  const w = writeOf(r);
  assert.equal(w.branch, "spec/idea-x-2");
  assert.equal(w.base, "epic/idea-x");
  assert.equal(w.commits, 1);
});

test("a write that still waits for another base is refused and left as it was, and still ships where it was going", async (t) => {
  const rig = withGh(ownTree(t, "pr"));
  const { dir } = rig;
  await add(rig, "Waiting for main");
  const tip = rev(dir, "spec/idea-x");
  const before = recordOf(dir);
  openEpic(t, dir);
  let r = await add(rig, "After the epic");
  assert.equal(r.code, 1);
  assert.equal(codeOf(r), "write-still-waits");
  assert.ok(r.out.includes("spec/idea-x still waits to go into main (https://github.com/example/example/pull/42), and this edit goes into epic/idea-x"), r.out);
  assert.equal(rev(dir, "spec/idea-x"), tip);
  assert.equal(originRev(dir, "spec/idea-x"), tip);
  assert.equal(recordOf(dir), before);
  assert.equal(localHas(dir, "refs/heads/spec/idea-x-2"), "");
  assert.deepEqual(treeGone(dir), GONE);
  // What waits still ships where it was going.
  r = await run(rig, ["writes", "ship", "spec:idea-x", "--json"]);
  assert.equal(r.code, 0, r.err + r.out);
  assert.equal(JSON.parse(r.out).data.write.base, "main");
});

test("after a base change a write keeps to the branch its record names: refused while it waits, a new name once turned down", async (t) => {
  const rig = withGh(ownTree(t, "pr"));
  const { dir, gh } = rig;
  await add(rig, "First");
  squashedAndDeleted(t, dir, "spec/idea-x");
  pullRequestIs(rig, "MERGED");
  let r = await add(rig, "Second");
  assert.equal(writeOf(r).branch, "spec/idea-x-2");
  gh!.state = "OPEN";
  openEpic(t, dir);
  // Still waiting: refused, and the message names the branch that waits.
  r = await add(rig, "After the epic");
  assert.equal(r.code, 1);
  assert.equal(codeOf(r), "write-still-waits");
  assert.ok(r.out.includes("spec/idea-x-2 still waits to go into main"), r.out);
  assert.ok(!r.out.includes("branch-has-other-commits"), r.out);
  // Turned down: a new name, from the epic, with neither edit on it.
  pullRequestIs(rig, "CLOSED");
  r = await add(rig, "After the epic");
  assert.equal(r.code, 0, r.err + r.out);
  const w = writeOf(r);
  assert.equal(w.branch, "spec/idea-x-3");
  assert.equal(w.base, "epic/idea-x");
  assert.equal(w.commits, 1);
});

test("a write refuses to strand edits that never reached origin above a closed pull request, and ship does too", async (t) => {
  const rig = withGh(ownTree(t, "pr"));
  const { dir } = rig;
  await add(rig, "First");
  breakPush(dir);
  await add(rig, "Second");
  mendPush(dir);
  pullRequestIs(rig, "CLOSED");
  let r = await add(rig, "Third");
  assert.equal(r.code, 1);
  assert.equal(codeOf(r), "write-still-waits");
  assert.ok(r.out.includes("above edits whose pull request was closed unmerged"), r.out);
  r = await run(rig, ["writes", "ship", "spec:idea-x", "--json"]);
  assert.equal(r.code, 1);
  assert.equal(codeOf(r), "write-still-waits");
});
