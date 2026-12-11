// The branch of a write, between edits: after a merge the same name goes on from the new base; a person who switches to the
// branch mid-write, a writer overtaken at the claim and one refused in validation all leave the branch where it was; a branch
// only origin has is cut at the commit from its tip; after a squash merge a new name is cut (never the name of another
// spec) and the old branch is left alone; after a closed pull request its edits do not come back.
// Moved from tests/writes.t.sh, the section "the branch, between edits" (task bash-tests-to-ts-7); rests on
// adr-20261104-a-write-goes-in-jigs-own-tree.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { commitAll } from "./fixture-helpers.ts";
import { treeGone } from "./owntree-fixture-helpers.ts";
import { git } from "./task-helpers.ts";
import { ownTree, revisionOf } from "./spec-json-helpers.ts";
import { add, bare, codeOf, hasBranch, inTheWindow, mergedAndMovedOn, originRev, rev, run, sibling, withGh, writeOf } from "./writes-tree-helpers.ts";
import type { Rig } from "./writes-tree-helpers.ts";

const GONE = { tree: false, lock: false, worktrees: 1 };
const show = (dir: string, ref: string): string => git(dir, "show", `${git(dir, "rev-parse", "--verify", `${ref}^{commit}`).trim()}:.ai/specs/idea-x/roadmap.md`);

test("after a merge the next write goes on the same name from the new base", async (t) => {
  const rig = bare(ownTree(t, "push"));
  await mergedAndMovedOn(rig);
  const tip = rev(rig.dir, "main");
  const r = await add(rig, "Second");
  assert.equal(r.code, 0, r.err + r.out);
  const w = writeOf(r);
  assert.equal(w.branch, "spec/idea-x");
  assert.equal(w.commits, 1);
  assert.equal(w.pushed, true);
  assert.equal(rev(rig.dir, "spec/idea-x^"), tip);
});

test("a person switching to the branch mid-write keeps it where it was, and the write is refused", async (t) => {
  const rig = bare(ownTree(t, "push"));
  const { dir } = rig;
  await mergedAndMovedOn(rig);
  const person = sibling(t, "person");
  git(dir, "worktree", "add", "-q", "--detach", person, "HEAD");
  const old = rev(dir, "spec/idea-x");
  const w = inTheWindow(() => git(person, "switch", "-q", "spec/idea-x"));
  const r = await add(rig, "Second", { wrapExec: w.wrapExec });
  assert.ok(w.state.fired);
  assert.equal(r.code, 1);
  assert.equal(codeOf(r), "branch-checked-out");
  assert.equal(git(person, "symbolic-ref", "--short", "HEAD").trim(), "spec/idea-x");
  assert.equal(rev(dir, "spec/idea-x"), old);
  assert.equal(rev(person, "HEAD"), old);
});

test("a write overtaken at the claim leaves the branch where it was", async (t) => {
  const rig = bare(ownTree(t, "push"));
  const { dir } = rig;
  await mergedAndMovedOn(rig);
  const old = rev(dir, "spec/idea-x");
  const rv = String(await revisionOf(dir));
  const w = inTheWindow(() => {
    fs.mkdirSync(path.join(dir, ".ai/runtime/revision"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".ai/runtime/revision/99999999999"), "");
  });
  const r = await run(rig, ["spec", "item", "add", "idea-x", "--phase", "2", "--text", "Second", "--revision", rv, "--json"], { wrapExec: w.wrapExec });
  assert.ok(w.state.fired);
  assert.equal(r.code, 1);
  assert.equal(codeOf(r), "stale-revision");
  assert.equal(rev(dir, "spec/idea-x"), old);
  assert.deepEqual(treeGone(dir), GONE);
});

test("a write refused in validation leaves the branch where it was, and the next sees the new base", async (t) => {
  const rig = bare(ownTree(t, "commit"));
  const { dir } = rig;
  // A phase only the new base has: validation reads what the branch will be at.
  await add(rig, "First");
  const old = rev(dir, "spec/idea-x");
  git(dir, "merge", "-q", "--ff-only", "spec/idea-x");
  fs.appendFileSync(path.join(dir, ".ai/specs/idea-x/roadmap.md"), "\n## Phase 3 — Three\n");
  commitAll(dir, "a third phase");
  git(dir, "push", "-q", "origin", "main");
  let r = await run(rig, ["spec", "item", "add", "idea-x", "--phase", "9", "--text", "Nowhere", "--json"]);
  assert.equal(r.code, 1);
  assert.equal(rev(dir, "spec/idea-x"), old);
  assert.deepEqual(treeGone(dir), GONE);
  r = await run(rig, ["spec", "item", "add", "idea-x", "--phase", "3", "--text", "Second", "--json"]);
  assert.equal(r.code, 0, r.err + r.out);
  assert.equal(rev(dir, "main"), rev(dir, "spec/idea-x^"));
  assert.deepEqual(treeGone(dir), GONE);
});

test("a branch only on origin is cut at the commit from its tip, and a refused write does not make it", async (t) => {
  const rig = bare(ownTree(t, "push"));
  const { dir } = rig;
  git(dir, "fetch", "-q", "origin");
  const other = sibling(t, "other");
  git(dir, "worktree", "add", "-q", "--detach", other, "HEAD");
  fs.writeFileSync(path.join(other, "theirs.txt"), "theirs\n");
  git(other, "add", "theirs.txt");
  git(other, "commit", "-q", "-m", "theirs");
  git(other, "push", "-q", "origin", "HEAD:refs/heads/spec/idea-x");
  const tip = rev(other, "HEAD");
  let r = await run(rig, ["spec", "item", "add", "idea-x", "--phase", "9", "--text", "Nowhere", "--json"]);
  assert.equal(r.code, 1);
  assert.equal(hasBranch(dir, "spec/idea-x"), false, "a refused write made the branch");
  r = await add(rig, "Second");
  assert.equal(r.code, 0, r.err + r.out);
  assert.equal(rev(dir, "spec/idea-x^"), tip);
  assert.equal(writeOf(r).pushed, true);
});

/** What a squash merge does to the roadmap: its text as the write branch had it, on main, as one commit. */
function squash(dir: string, from: string): void {
  fs.writeFileSync(path.join(dir, ".ai/specs/idea-x/roadmap.md"), show(dir, from));
  commitAll(dir, "squashed");
  git(dir, "push", "-q", "origin", "main");
}

test("after a squash merge a new name is cut and the old branch, here and on origin, is left alone", async (t) => {
  const rig = bare(ownTree(t, "push"));
  const { dir } = rig;
  await add(rig, "First");
  const old = rev(dir, "spec/idea-x");
  squash(dir, "spec/idea-x");
  assert.ok((await run(rig, ["writes", "--json"])).out.includes('"writes":[]'));
  let r = await add(rig, "Second");
  assert.equal(r.code, 0, r.err + r.out);
  assert.equal(writeOf(r).branch, "spec/idea-x-2");
  assert.equal(writeOf(r).commits, 1);
  assert.equal(rev(dir, "spec/idea-x"), old);
  assert.equal(originRev(dir, "spec/idea-x"), old);
  // And the record follows the new name.
  r = await add(rig, "Third");
  assert.equal(writeOf(r).branch, "spec/idea-x-2");
  assert.equal(writeOf(r).commits, 2);
});

test("after a squash merge the new name is never the name of another spec", async (t) => {
  const rig = bare(ownTree(t, "push"));
  const { dir } = rig;
  // A spec whose id is what the new name would be, its own branch merged and gone.
  fs.mkdirSync(path.join(dir, ".ai/specs/idea-x-2"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".ai/specs/idea-x-2/spec.md"), "# Idea X 2\n");
  fs.writeFileSync(path.join(dir, ".ai/specs/idea-x-2/roadmap.md"), "# Roadmap: Idea X 2\n\n## Phase 1 — One\n\n- [ ] Its own\n");
  commitAll(dir, "another spec");
  git(dir, "push", "-q", "origin", "main");
  await add(rig, "First");
  squash(dir, "spec/idea-x");
  let r = await add(rig, "Second");
  assert.equal(r.code, 0, r.err + r.out);
  assert.equal(writeOf(r).branch, "spec/idea-x-3");
  assert.equal(writeOf(r).commits, 1);
  assert.equal(hasBranch(dir, "spec/idea-x-2"), false, "a write of idea-x took the branch of spec idea-x-2");
  r = await run(rig, ["spec", "item", "add", "idea-x-2", "--phase", "1", "--text", "Next", "--json"]);
  assert.equal(r.code, 0, r.err + r.out);
  assert.equal(writeOf(r).branch, "spec/idea-x-2");
  assert.equal(writeOf(r).commits, 1);
});

test("after a closed pull request its edits do not come back on the new branch", async (t) => {
  const rig: Rig = withGh(ownTree(t, "pr"));
  const { dir, gh } = rig;
  await add(rig, "Turned down");
  gh!.state = "CLOSED";
  gh!.url = undefined;
  const r = await add(rig, "Second");
  assert.equal(r.code, 0, r.err + r.out);
  assert.equal(writeOf(r).branch, "spec/idea-x-2");
  assert.ok(!show(dir, "spec/idea-x-2").includes("Turned down"));
  assert.ok(show(dir, "spec/idea-x").includes("Turned down"));
});
