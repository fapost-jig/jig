// `jig writes ship`: carrying on what a write left waiting, as far as the level now allows (a pull request after the level
// was raised, a merge once CI passed at the shipped commit), from origin's tip when the local branch is gone, with what
// happens to the record when another write or the forge changes things meanwhile, and the refusals of its arguments.
// Moved from tests/writes.t.sh (task bash-tests-to-ts-7); rests on adr-20261104-a-write-goes-in-jigs-own-tree.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { git } from "./task-helpers.ts";
import { ownTree, setLevel } from "./spec-json-helpers.ts";
import { PR_URL, add, bare, codeOf, hasBranch, hook, holdLock, lockRun, originRev, recordOf, rev, run, withGh, writeOf } from "./writes-tree-helpers.ts";

/** A clone at merge with the fake forge, `agent.ci_timeout: 0` (no wait for CI) and one write waiting. */
async function merging(t: Parameters<typeof ownTree>[0]) {
  const rig = withGh(ownTree(t, "merge"));
  fs.appendFileSync(path.join(rig.dir, ".ai/config.local.yaml"), "agent.ci_timeout: 0\n");
  return rig;
}

test("ship opens the pull request after the level was raised", async (t) => {
  const rig = withGh(ownTree(t, "commit"));
  const r = await add(rig, "New");
  assert.equal(writeOf(r).pr, null);
  setLevel(rig.dir, "pr");
  const s = await run(rig, ["writes", "ship", "spec:idea-x"]);
  assert.equal(s.code, 0, s.err + s.out);
  assert.ok(s.out.includes(`pull request: ${PR_URL}`), s.out);
  assert.ok(s.out.includes("merged: no"), s.out);
});

test("at merge ship merges once CI passed at the shipped commit, and nothing waits after", async (t) => {
  const rig = await merging(t);
  await add(rig, "New");
  const r = await run(rig, ["writes", "ship", "spec:idea-x", "--json"]);
  assert.equal(r.code, 0, r.err + r.out);
  assert.equal(writeOf(r).merged, true);
  assert.ok(rig.gh!.merged?.includes(`--match-head-commit ${rev(rig.dir, "spec/idea-x")}`), rig.gh!.merged);
  assert.ok((await run(rig, ["writes", "--json"])).out.includes('"writes":[]'));
});

test("at merge ship goes from origin's tip after the local branch was deleted", async (t) => {
  const rig = await merging(t);
  const first = await add(rig, "New");
  assert.equal(writeOf(first).pushed, true);
  const sent = originRev(rig.dir, "spec/idea-x");
  git(rig.dir, "branch", "-q", "-D", "spec/idea-x");
  const r = await run(rig, ["writes", "ship", "spec:idea-x", "--json"]);
  assert.equal(r.code, 0, r.err + r.out);
  assert.ok(!r.out.includes("internal:"), r.out);
  const w = writeOf(r);
  assert.equal(w.commit, sent);
  assert.equal(w.commits, 1);
  assert.equal(w.merged, true);
  assert.ok(rig.gh!.merged?.includes(`--match-head-commit ${sent}`), rig.gh!.merged);
});

test("ship refuses to cut a deleted branch again below an edit that was never sent, and the edit still waits", async (t) => {
  const rig = await merging(t);
  const { dir } = rig;
  assert.equal(writeOf(await add(rig, "First")).pushed, true);
  const file = hook(dir, "pre-push", "exit 1\n");
  assert.equal(writeOf(await add(rig, "Second")).pushed, false);
  const unsent = rev(dir, "spec/idea-x");
  fs.rmSync(file);
  git(dir, "branch", "-q", "-D", "spec/idea-x");
  const r = await run(rig, ["writes", "ship", "spec:idea-x", "--json"]);
  assert.equal(r.code, 1);
  assert.equal(codeOf(r), "write-still-waits");
  assert.ok(r.out.includes(unsent), r.out);
  assert.equal(rig.gh!.merged, undefined);
  assert.equal(hasBranch(dir, "spec/idea-x"), false, "a refused ship cut the branch");
  // The edit still waits, by the record.
  assert.ok((await run(rig, ["writes", "--json"])).out.includes('"target":"spec:idea-x"'));
});

test("ship says why it could not cut the deleted branch again", async (t) => {
  const rig = withGh(ownTree(t, "push"));
  const { dir } = rig;
  assert.equal(writeOf(await add(rig, "New")).pushed, true);
  git(dir, "branch", "-q", "-D", "spec/idea-x");
  // A lock git left: the ref cannot be created, and git says why.
  fs.mkdirSync(path.join(dir, ".git/refs/heads/spec"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".git/refs/heads/spec/idea-x.lock"), "");
  const r = await run(rig, ["writes", "ship", "spec:idea-x", "--json"]);
  assert.equal(r.code, 1);
  assert.ok(r.out.includes("could not cut spec/idea-x again at origin"), r.out);
  assert.ok(r.out.includes("idea-x.lock"), r.out);
  assert.equal(hasBranch(dir, "spec/idea-x"), false, "a refused cut left the branch");
});

test("at merge ship does not merge when its own steps stopped", async (t) => {
  const rig = await merging(t);
  const { dir } = rig;
  assert.equal(writeOf(await add(rig, "First")).pr, PR_URL);
  hook(dir, "pre-push", "echo refused-by-hook >&2\nexit 1\n");
  assert.equal(writeOf(await add(rig, "Second")).pushed, false);
  const r = await run(rig, ["writes", "ship", "spec:idea-x", "--json"]);
  assert.equal(r.code, 0, r.err + r.out);
  assert.ok(r.out.includes("refused-by-hook"), r.out);
  assert.equal(writeOf(r).merged, false);
  assert.equal(rig.gh!.merged, undefined);
});

test("a write that landed while ship waited for CI is kept, not marked merged", async (t) => {
  const rig = await merging(t);
  const { dir } = rig;
  await add(rig, "New");
  // While `writes ship` holds no lock: another edit lands on the branch.
  rig.gh!.onMerge = () => {
    const next = git(dir, "commit-tree", "-p", "spec/idea-x", "-m", "later", "spec/idea-x^{tree}").trim();
    git(dir, "update-ref", "refs/heads/spec/idea-x", next);
  };
  const r = await run(rig, ["writes", "ship", "spec:idea-x", "--json"]);
  assert.equal(r.code, 0, r.err + r.out);
  assert.equal(writeOf(r).merged, true);
  const l = await run(rig, ["writes", "--json"]);
  assert.ok(l.out.includes('"target":"spec:idea-x"'), l.out);
  assert.ok(l.out.includes(`"commit":"${rev(dir, "spec/idea-x")}"`), l.out);
});

test("the record of a write that took a new name while the forge merged is kept", async (t) => {
  const rig = await merging(t);
  const { dir } = rig;
  await add(rig, "New");
  // While `writes ship` holds no lock the forge merged, and the next edit, finding the branch spent, went on a new name.
  rig.gh!.onMerge = () => {
    const file = path.join(dir, ".ai/runtime/writes/spec-idea-x");
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/^branch: .*$/m, "branch: spec/idea-x-2"));
  };
  const r = await run(rig, ["writes", "ship", "spec:idea-x", "--json"]);
  assert.equal(r.code, 0, r.err + r.out);
  assert.equal(writeOf(r).merged, true);
  assert.ok(recordOf(dir).includes("branch: spec/idea-x-2"), recordOf(dir));
  assert.ok(recordOf(dir).includes("merged: 0"), recordOf(dir));
});

test("ship leaves the record to a write that holds the lock after the merge", async (t) => {
  const rig = await merging(t);
  const { dir } = rig;
  await add(rig, "New");
  rig.gh!.onMerge = () => holdLock(dir);
  const r = await run(rig, ["writes", "ship", "spec:idea-x", "--json"]);
  assert.equal(r.code, 0, r.err + r.out);
  assert.equal(writeOf(r).merged, true);
  assert.ok(r.out.includes("another write held the lock"), r.out);
  assert.ok(recordOf(dir).includes("merged: 0"), recordOf(dir));
  assert.ok(fs.readFileSync(lockRun(dir), "utf8").includes(`pid: ${process.ppid}`));
});

test("at merge ship leaves a red pull request open", async (t) => {
  const rig = await merging(t);
  await add(rig, "New");
  rig.gh!.checks = "fail";
  const r = await run(rig, ["writes", "ship", "spec:idea-x", "--json"]);
  assert.equal(r.code, 0, r.err + r.out);
  assert.equal(writeOf(r).merged, false);
  assert.equal(rig.gh!.merged, undefined);
  assert.ok((await run(rig, ["writes", "--json"])).out.includes('"target":"spec:idea-x"'));
});

test("ship refuses what is not waiting and what is not a target, in JSON with a code", async (t) => {
  const rig = bare(ownTree(t, "push"));
  let r = await run(rig, ["writes", "ship", "spec:idea-x", "--json"]);
  assert.equal(r.code, 1);
  assert.equal(codeOf(r), "not-found");
  r = await run(rig, ["writes", "ship", "bogus", "--json"]);
  assert.equal(codeOf(r), "usage");
  r = await run(rig, ["writes", "ship", "--json"]);
  assert.equal(codeOf(r), "usage");
  r = await run(rig, ["writes", "bogus", "--json"]);
  assert.equal(codeOf(r), "usage");
});
