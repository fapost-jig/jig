// What `agent.git` lets a write in Jig's own tree do, and what it answers at each level (`jig spec item add` is the writer
// that drives it): refused at none with nothing done, a commit and no more at commit, a push at push, a pull request at pr,
// and what a write says when it cannot go further (no forge, no origin, an account gh does not hold, a refused push).
// Moved from tests/writes.t.sh, the section "the level" (task bash-tests-to-ts-7); rests on
// adr-20261104-a-write-goes-in-jigs-own-tree.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { snapshot, treeGone } from "./owntree-fixture-helpers.ts";
import { git } from "./task-helpers.ts";
import { ownTree, writtenRoadmap } from "./spec-json-helpers.ts";
import { PR_URL, add, bare, codeOf, hasBranch, hook, originRev, recordOf, rev, run, withGh, writeOf } from "./writes-tree-helpers.ts";

test("at agent.git none a write is refused with a code and its command, and nothing is done; the project's config cannot raise it", async (t) => {
  const dir = ownTree(t, "none");
  const before = snapshot(dir);
  let r = await add(bare(dir), "New");
  assert.equal(r.code, 1);
  assert.equal(codeOf(r), "git-not-allowed");
  assert.ok(r.out.includes("jig config set --local agent.git commit"), r.out);
  assert.deepEqual(snapshot(dir), before);
  assert.equal(hasBranch(dir, "spec/idea-x"), false, "a branch was cut at none");
  assert.deepEqual(treeGone(dir), { tree: false, lock: false, worktrees: 1 });
  // The level is the person's own: the project's committed config says nothing of it.
  fs.appendFileSync(path.join(dir, ".ai", "config.yaml"), "agent.git: pr\n");
  r = await add(bare(dir), "New");
  assert.equal(codeOf(r), "git-not-allowed");
});

test("at commit a write commits on its branch and stops, leaving the checkout as it was and sending nothing", async (t) => {
  const dir = ownTree(t, "commit");
  // A person's work in progress: tracked, staged and untracked.
  fs.appendFileSync(path.join(dir, ".ai/specs/idea-x/spec.md"), "mine\n");
  fs.writeFileSync(path.join(dir, "staged.txt"), "staged\n");
  git(dir, "add", "staged.txt");
  fs.writeFileSync(path.join(dir, "loose.txt"), "loose\n");
  const before = snapshot(dir);
  const r = await add(bare(dir), "New");
  assert.equal(r.code, 0, r.err + r.out);
  assert.deepEqual(snapshot(dir), before);
  const tip = rev(dir, "spec/idea-x");
  assert.deepEqual(writeOf(r), {
    target: "spec:idea-x",
    branch: "spec/idea-x",
    base: "main",
    commit: tip,
    commits: 1,
    pushed: false,
    pr: null,
    merged: false,
    committed: true,
    level: "commit",
    note: "agent.git is commit: pushing spec/idea-x is yours",
  });
  assert.equal(git(dir, "rev-list", "--count", "main..spec/idea-x").trim(), "1");
  assert.equal(git(dir, "diff", "--name-only", "main", "spec/idea-x").trim(), ".ai/specs/idea-x/roadmap.md");
  assert.equal(hasBranch(path.join(dir, "origin.git"), "refs/heads/spec/idea-x", true), false, "pushed at commit");
  assert.deepEqual(treeGone(dir), { tree: false, lock: false, worktrees: 1 });
});

test("at push the branch is pushed and the pull request is left to the person; at pr with no forge the answer says so", async (t) => {
  const dir = ownTree(t, "push");
  const r = await add(bare(dir), "New");
  assert.equal(r.code, 0, r.err + r.out);
  const w = writeOf(r);
  assert.equal(w.pushed, true);
  assert.equal(w.pr, null);
  assert.equal(w.note, "agent.git is push: the pull request is yours");
  assert.equal(originRev(dir, "spec/idea-x"), rev(dir, "spec/idea-x"));

  const pr = ownTree(t, "pr");
  const s = await add(bare(pr), "New");
  assert.equal(s.code, 0, s.err + s.out);
  assert.equal(writeOf(s).pushed, true);
  assert.equal(writeOf(s).pr, null);
  assert.equal(writeOf(s).note, "no forge available: the pull request is yours");
});

test("a clone with no origin keeps the write committed and says there is no origin", async (t) => {
  const dir = ownTree(t, "push");
  git(dir, "remote", "remove", "origin");
  const r = await add(bare(dir), "New");
  assert.equal(r.code, 0, r.err + r.out);
  const w = writeOf(r);
  assert.equal(w.committed, true);
  assert.equal(w.pushed, false);
  assert.ok(w.note?.includes("no origin"), r.out);
});

test("writes in a row share one branch and one pull request, opened once into the default branch", async (t) => {
  const rig = withGh(ownTree(t, "pr"));
  const { dir, gh } = rig;
  assert.ok(gh !== undefined);
  let r = await add(rig, "First");
  assert.equal(r.code, 0, r.err + r.out);
  assert.equal(writeOf(r).pr, PR_URL);
  r = await add(rig, "Second");
  assert.equal(r.code, 0, r.err + r.out);
  assert.equal(writeOf(r).commits, 2);
  assert.equal(writeOf(r).pr, PR_URL);
  assert.equal(gh.bases, 1);
  assert.deepEqual(gh.creates[0]?.slice(0, 4), ["--base", "main", "--head", "spec/idea-x"]);
  assert.ok(gh.creates[0]?.join("\n").includes("--title\nRoadmap edits: idea-x"), gh.creates.join("|"));
  assert.ok(writtenRoadmap(dir).includes("- [ ] Second"));
});

test("the pull request is what gh answers, not the warning it prints beside it", async (t) => {
  // Under the lock the call is bounded and read as stderr then stdout: gh's warning about a dirty checkout is not the pull request.
  const rig = withGh(ownTree(t, "pr"));
  rig.gh!.warn = true;
  const r = await add(rig, "First");
  assert.equal(r.code, 0, r.err + r.out);
  assert.equal(writeOf(r).pr, PR_URL);
  assert.ok(recordOf(rig.dir).includes(`pr: ${PR_URL}`), recordOf(rig.dir));
});

test("at pr the GitHub account is named before the push: one gh does not hold is an answer, with the write committed and nothing sent", async (t) => {
  const rig = withGh(ownTree(t, "pr"));
  const { dir, gh } = rig;
  // A GitHub name for origin that resolves nowhere, and the bare repository for whatever does get pushed.
  git(dir, "remote", "set-url", "origin", "https://github.com.invalid/example/example.git");
  git(dir, "remote", "set-url", "--push", "origin", path.join(dir, "origin.git"));
  fs.appendFileSync(path.join(dir, ".ai/config.local.yaml"), "github.account: dave\n");
  const r = await add(rig, "New");
  assert.equal(r.code, 0, r.err + r.out);
  const w = writeOf(r);
  assert.equal(w.committed, true);
  assert.equal(w.pushed, false);
  assert.ok(w.note?.includes("github.account is dave"), r.out);
  assert.equal(hasBranch(path.join(dir, "origin.git"), "refs/heads/spec/idea-x", true), false, "spec/idea-x was pushed before the account was named");
  assert.equal(gh!.creates.length, 0);
});

test("at merge a write does not wait for CI and says how to merge", async (t) => {
  const rig = withGh(ownTree(t, "merge"));
  const r = await add(rig, "New");
  assert.equal(r.code, 0, r.err + r.out);
  assert.equal(writeOf(r).merged, false);
  assert.ok(r.out.includes("jig writes ship spec:idea-x"), r.out);
  assert.equal(rig.gh!.merged, undefined);
});

test("a push a hook refuses is an answer, and writes ship carries it on", async (t) => {
  const dir = ownTree(t, "push");
  const file = hook(dir, "pre-push", "echo refused-by-hook >&2\nexit 1\n");
  const r = await add(bare(dir), "New");
  assert.equal(r.code, 0, r.err + r.out);
  assert.equal(writeOf(r).committed, true);
  assert.equal(writeOf(r).pushed, false);
  assert.ok(r.out.includes("refused-by-hook"), r.out);
  fs.rmSync(file);
  const s = await run(bare(dir), ["writes", "ship", "spec:idea-x", "--json"]);
  assert.equal(s.code, 0, s.err + s.out);
  assert.ok(s.out.includes('"pushed":true'), s.out);
  assert.equal(originRev(dir, "spec/idea-x"), rev(dir, "spec/idea-x"));
});
