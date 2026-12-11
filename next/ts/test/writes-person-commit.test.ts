// A person's commits on the branch of a write: with no record of a write, on top of one, after its pull request merged (by a
// merge commit or a squash) or was closed, on the knowledge branch too; a write and `writes ship` refuse them and leave them
// where they are, and a branch of a person's own is not a write that waits. Moved from tests/writes.t.sh (task
// bash-tests-to-ts-7); rests on adr-20261104-a-write-goes-in-jigs-own-tree.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { git, writeFile } from "./task-helpers.ts";
import { treeGone } from "./owntree-fixture-helpers.ts";
import { ownTree, setLevel } from "./spec-json-helpers.ts";
import { add, bare, codeOf, run, rev, withGh } from "./writes-tree-helpers.ts";
import { commitAll } from "./fixture-helpers.ts";
import { mergedThenWip, originHas, personBranch, pullRequestIs, wipOn } from "./writes-history-helpers.ts";

const GONE = { tree: false, lock: false, worktrees: 1 };
const recordPath = (dir: string): string => path.join(dir, ".ai/runtime/writes/spec-idea-x");

test("a write refuses a branch with a person's commits and no record, and goes on once they are on origin", async (t) => {
  const rig = bare(ownTree(t, "push"));
  const { dir } = rig;
  const tip = personBranch(dir, "spec/idea-x");
  let r = await add(rig, "New");
  assert.equal(r.code, 1);
  assert.equal(codeOf(r), "branch-has-other-commits");
  assert.ok(r.out.includes("spec/idea-x has commits"), r.out);
  assert.equal(rev(dir, "spec/idea-x"), tip);
  assert.equal(fs.existsSync(recordPath(dir)), false, "a refused write left a record");
  assert.equal(originHas(dir, "refs/heads/spec/idea-x"), "");
  assert.deepEqual(treeGone(dir), GONE);
  // Once it is theirs on origin, there is nothing of theirs to publish.
  git(dir, "push", "-q", "origin", "spec/idea-x");
  r = await add(rig, "New");
  assert.equal(r.code, 0, r.err + r.out);
  assert.equal(rev(dir, "spec/idea-x^"), tip);
});

test("a write and ship refuse a person's commit on top of a write, and change nothing", async (t) => {
  const rig = bare(ownTree(t, "commit"));
  const { dir } = rig;
  await add(rig, "First");
  wipOn(t, dir, "spec/idea-x");
  const tip = rev(dir, "spec/idea-x");
  let r = await add(rig, "Second");
  assert.equal(r.code, 1);
  assert.equal(codeOf(r), "branch-has-other-commits");
  assert.equal(rev(dir, "spec/idea-x"), tip);
  setLevel(dir, "push");
  r = await run(rig, ["writes", "ship", "spec:idea-x", "--json"]);
  assert.equal(r.code, 1);
  assert.equal(codeOf(r), "branch-has-other-commits");
  assert.ok(r.out.includes("spec/idea-x has commits"), r.out);
  assert.equal(rev(dir, "spec/idea-x"), tip);
  assert.equal(originHas(dir, "refs/heads/spec/idea-x"), "");
  assert.equal(treeGone(dir).lock, false, "the lock outlives the write");
  assert.equal(treeGone(dir).tree, false);
});

test("a person's commit on a branch whose pull request merged by a merge commit is refused, and stays here", async (t) => {
  const rig = withGh(ownTree(t, "pr"));
  await add(rig, "First");
  await mergedThenWip(t, rig, "merge", "spec/idea-x", ["spec", "item", "add", "idea-x", "--phase", "2", "--text", "Second", "--json"]);
});

test("a person's commit on a branch whose pull request was squashed is refused, and stays here", async (t) => {
  const rig = withGh(ownTree(t, "pr"));
  await add(rig, "First");
  await mergedThenWip(t, rig, "squash", "spec/idea-x", ["spec", "item", "add", "idea-x", "--phase", "2", "--text", "Second", "--json"]);
});

test("a person's commit on the knowledge branch is refused too", async (t) => {
  const rig = withGh(ownTree(t, "pr"));
  const { dir } = rig;
  writeFile(
    dir,
    ".ai/knowledge/features/alpha.md",
    ["---", "id: feature-alpha", "type: feature", "status: proposed", "domains: [one]", 'paths: ["src/**"]', 'summary: "Alpha."', "---", "# Alpha", ""].join("\n"),
  );
  commitAll(dir, "a proposal");
  git(dir, "push", "-q", "origin", "main");
  const r = await run(rig, ["knowledge", "accept", "feature-alpha", "--json"]);
  assert.equal(r.code, 0, r.err + r.out);
  await mergedThenWip(t, rig, "squash", "knowledge/decisions", ["knowledge", "accept", "feature-alpha", "--json"]);
});

test("a person's commit on a branch whose pull request was closed is refused", async (t) => {
  const rig = withGh(ownTree(t, "pr"));
  const { dir } = rig;
  await add(rig, "First");
  pullRequestIs(rig, "CLOSED");
  wipOn(t, dir, "spec/idea-x");
  const r = await add(rig, "Second");
  assert.equal(r.code, 1);
  assert.equal(codeOf(r), "branch-has-other-commits");
});

test("a person on a branch of that name is not a write that waits", async (t) => {
  const rig = bare(ownTree(t, "commit"));
  const { dir } = rig;
  git(dir, "branch", "spec/idea-x");
  git(dir, "switch", "-q", "spec/idea-x");
  git(dir, "commit", "-q", "--allow-empty", "-m", "mine");
  git(dir, "switch", "-q", "main");
  const r = await run(rig, ["writes", "--json"]);
  assert.ok(r.out.includes('"writes":[]'), r.out);
});
