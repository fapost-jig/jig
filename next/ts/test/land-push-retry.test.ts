// What `jig task land --resolved` does when the push does not go through (convention-test-layers, layer 2): origin's staging
// branch moved under it, so the merge is made again from a fresh fetch and pushed again, never forced; and a refusal for any other
// reason (a hook of origin's) is final, keeps the tree for the person and says so, until `--abort` takes it away. The resolution
// that goes through is land-push.test.ts. Moved from task-land.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { git } from "./kit.ts";
import { PR, conflicting, landBase, landRun, landTree, remoteRef, resolvedRun, shippedHead, stopThenResolve } from "./land-kit.ts";
import { Hist, has, lacks } from "./promote-kit.ts";

const base = landBase("conflict");

test("origin's staging moved since the stop: the push is refused, never forced, and retried from a fresh fetch", async (t) => {
  const dir = await base(t);
  const stub = conflicting(dir);
  const note = await stopThenResolve(dir, stub);
  new Hist("fixture").commit("staging", "staging: someone else's other.txt", { "other.txt": "someone else\n" }).apply(dir);
  const moved = remoteRef(dir, "refs/heads/staging");

  const { r, rc } = await resolvedRun(dir, stub, note);
  assert.equal(rc, 0);
  has(r.out(), "task land: origin has moved staging since the merge; merging again from a fresh fetch (push 2 of 3)");
  has(r.out(), `landed ${PR} on staging by a direct merge`);
  lacks(r.out(), "push 3 of 3");
  const merged = remoteRef(dir, "refs/heads/staging");
  assert.equal(git(dir, "log", "-1", "--format=%P", merged).trim(), `${moved} ${shippedHead(dir)}`, "the merge holds what origin moved to and the task's tip");
  assert.equal(git(dir, "show", `${merged}:ship.txt`), "ship change\nstaging change\n");
});

test("origin refuses the push for another reason: no retry, nothing forced, the tree kept, and --abort takes it", async (t) => {
  const dir = await base(t);
  const tree = landTree(dir);
  const stub = conflicting(dir);
  const note = await stopThenResolve(dir, stub);
  const hook = path.join(dir, "origin.git", "hooks", "pre-receive");
  fs.mkdirSync(path.dirname(hook), { recursive: true });
  fs.writeFileSync(hook, '#!/bin/sh\nwhile read -r old new ref; do\n  if [ "$ref" = refs/heads/staging ]; then\n    echo "protected branch: staging" >&2\n    exit 1\n  fi\ndone\nexit 0\n');
  fs.chmodSync(hook, 0o755);
  const before = remoteRef(dir, "refs/heads/staging");

  const { r, rc, code, outcome } = await resolvedRun(dir, stub, note);
  assert.equal(rc, 3);
  assert.equal(code, "forge-refused");
  assert.equal(outcome, "");
  has(r.out(), "not landed: origin refused the push to staging:");
  has(r.out(), `Nothing was forced; ${PR} stays open. The merge with the resolution is in ${tree}`);
  lacks(r.out(), "merging again");
  assert.equal(remoteRef(dir, "refs/heads/staging"), before);
  assert.ok(fs.existsSync(tree), "the tree with the resolution stays for the person");
  assert.equal(stub.commentBody, undefined);

  const a = landRun(dir);
  await a.landing().abort("task land", "T-1");
  assert.ok(!fs.existsSync(tree), "--abort removes the tree");
  assert.ok(!git(dir, "worktree", "list", "--porcelain").includes(".land-T-1"));
});
