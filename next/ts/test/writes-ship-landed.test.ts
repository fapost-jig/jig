// `jig writes ship` of a write that is over: its pull request closed unmerged, its edits landed by a squash (with and without a
// pull request to say so), the branch dropped on origin — refused as not found, with what it learned kept in the record and
// nothing sent again — and of a write whose merged pull request did not hold its tip, which ships as a new pull request.
// Moved from tests/writes.t.sh as of v0.51.2 (task bash-tests-to-ts-7); rests on adr-20261104-a-write-goes-in-jigs-own-tree.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { git } from "./task-helpers.ts";
import { treeGone } from "./owntree-fixture-helpers.ts";
import { ownTree, setLevel } from "./spec-json-helpers.ts";
import { PR_URL, add, codeOf, originRev, recordOf, rev, run, withGh } from "./writes-tree-helpers.ts";
import { dropOnOrigin, mergedWithoutTheTip, onOriginMain, originHas, pullRequestIs, squashedAndDeleted, worktreeAt } from "./writes-history-helpers.ts";

const GONE = { tree: false, lock: false, worktrees: 1 };

/** The base moves on, so the paths the branch touched no longer read the same on it. */
function laterOnMain(dir: string, from: string): void {
  git(from, "switch", "-q", "--detach", "origin/main");
  fs.appendFileSync(path.join(from, ".ai/specs/idea-x/roadmap.md"), "later\n");
  git(from, "add", "-A", ".ai/specs/idea-x");
  git(from, "commit", "-q", "-m", "later");
  git(from, "push", "-q", "origin", "HEAD:refs/heads/main");
  git(dir, "fetch", "-q", "origin");
}

test("ship does not bring back a pull request closed unmerged: it learns that, keeps it, and sends nothing", async (t) => {
  const rig = withGh(ownTree(t, "pr"));
  const { dir, gh } = rig;
  await add(rig, "Turned down");
  pullRequestIs(rig, "CLOSED");
  setLevel(dir, "merge");
  const creates = gh!.creates.length;
  const before = recordOf(dir).trimEnd();
  let r = await run(rig, ["writes", "ship", "spec:idea-x", "--json"]);
  assert.equal(r.code, 1);
  assert.equal(codeOf(r), "not-found");
  assert.ok(r.out.includes("closed unmerged"), r.out);
  assert.equal(gh!.creates.length, creates);
  assert.equal(gh!.merged, undefined, "a turned-down edit merged");
  // What it learned it keeps: reads stop counting the edit, and the next ship says the same.
  assert.equal(recordOf(dir).trimEnd(), `${before}\nended: closed`);
  assert.ok((await run(rig, ["writes", "--json"])).out.includes('"writes":[]'));
  assert.ok(!(await run(rig, ["status"])).out.includes("waiting"));
  r = await run(rig, ["writes", "ship", "spec:idea-x", "--json"]);
  assert.equal(codeOf(r), "not-found");
  assert.deepEqual(treeGone(dir), GONE);
});

test("ship does not send again what a squash landed, though the file moved on and the pull request is merged", async (t) => {
  const rig = withGh(ownTree(t, "pr"));
  const { dir, gh } = rig;
  await add(rig, "First");
  laterOnMain(dir, onOriginMain(t, dir, "squash", "spec/idea-x"));
  pullRequestIs(rig, "MERGED");
  setLevel(dir, "merge");
  const creates = gh!.creates.length;
  assert.ok((await run(rig, ["writes"])).out.includes("spec:idea-x"));
  const r = await run(rig, ["writes", "ship", "spec:idea-x", "--json"]);
  assert.equal(r.code, 1);
  assert.equal(codeOf(r), "not-found");
  assert.ok(r.out.includes("merged with these edits"), r.out);
  assert.equal(gh!.creates.length, creates);
  assert.equal(gh!.merged, undefined, "what landed merged again");
});

test("ship opens a new pull request for what a merged one did not hold, and at push only pushes", async (t) => {
  const rig = withGh(ownTree(t, "pr"));
  const { dir, gh } = rig;
  await mergedWithoutTheTip(rig);
  const creates = gh!.creates.length;
  const second = rev(dir, "spec/idea-x");
  let r = await run(rig, ["writes", "ship", "spec:idea-x", "--json"]);
  assert.equal(r.code, 0, r.err + r.out);
  const w = JSON.parse(r.out).data.write;
  assert.equal(w.pushed, true);
  assert.equal(w.pr, PR_URL);
  assert.ok(gh!.creates.length > creates, "no new pull request opened");
  assert.equal(originRev(dir, "spec/idea-x"), second);
  // At push the merged pull request is forgotten, and none is opened.
  const again = withGh(ownTree(t, "pr"));
  await mergedWithoutTheTip(again);
  setLevel(again.dir, "push");
  r = await run(again, ["writes", "ship", "spec:idea-x", "--json"]);
  assert.equal(r.code, 0, r.err + r.out);
  const p = JSON.parse(r.out).data.write;
  assert.equal(p.pushed, true);
  assert.equal(p.pr, null);
});

test("ship does not bring back a branch origin dropped: the edit is ended as dropped and nothing is sent", async (t) => {
  const rig = withGh(ownTree(t, "push"));
  const { dir, gh } = rig;
  await add(rig, "Dropped");
  dropOnOrigin(dir, "spec/idea-x");
  setLevel(dir, "merge");
  const r = await run(rig, ["writes", "ship", "spec:idea-x", "--json"]);
  assert.equal(r.code, 1);
  assert.equal(codeOf(r), "not-found");
  assert.ok(r.out.includes("origin no longer has spec/idea-x"), r.out);
  assert.equal(originHas(dir, "refs/heads/spec/idea-x"), "");
  assert.equal(gh!.creates.length, 0, "a pull request opened for what origin dropped");
  assert.equal(gh!.merged, undefined, "what origin dropped merged");
  assert.ok(recordOf(dir).includes("ended: dropped"));
  assert.ok((await run(rig, ["writes", "--json"])).out.includes('"writes":[]'));
});

test("ship does not send again what a squash landed when the branch is gone with no pull request to say so", async (t) => {
  const rig = withGh(ownTree(t, "push"));
  const { dir, gh } = rig;
  await add(rig, "First");
  squashedAndDeleted(t, dir, "spec/idea-x");
  laterOnMain(dir, worktreeAt(t, dir, "later", "origin/main"));
  setLevel(dir, "pr");
  const r = await run(rig, ["writes", "ship", "spec:idea-x", "--json"]);
  assert.equal(r.code, 1);
  assert.equal(codeOf(r), "not-found");
  assert.equal(gh!.creates.length, 0, "a landed edit sent again");
});
