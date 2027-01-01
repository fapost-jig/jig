// Where `jig task merge-pr` cannot tell whether a pull request is a release, the agent is refused, and a base behind origin
// does not make an ordinary task one (core/task/prdo.ts; layer 2).

import assert from "node:assert/strict";
import { test } from "node:test";
import { git, writeFile } from "./kit.ts";
import { configSet, landBase, localSet } from "./land-kit.ts";
import { mergePr, shipped } from "./merge-pr-kit.ts";
import { has } from "./promote-kit.ts";
import { tmpDir } from "./helpers.ts";

const release = landBase("release");
const direct = landBase("direct");

test("a pull request whose base the forge does not name is not merged by the agent", async (t) => {
  const dir = await release(t);
  shipped(dir);
  const r = await mergePr(t, dir, { base: "" });
  has(r.refused, "forge-unavailable: ");
  has(r.refused, "nothing was merged");
  assert.equal(r.merged, undefined);
});

test("a base branch this clone cannot get is not merged into by the agent", async (t) => {
  const dir = await release(t);
  shipped(dir);
  git(dir, "remote", "set-url", "origin", `${dir}/gone.git`);
  git(dir, "update-ref", "-d", "refs/remotes/origin/main");
  git(dir, "update-ref", "-d", "refs/heads/main");
  const r = await mergePr(t, dir);
  has(r.refused, "forge-unavailable: ");
  has(r.refused, "nothing was merged");
  assert.equal(r.merged, undefined);
});

test("a release that reached origin since this clone last fetched is not taken for the task's own", async (t) => {
  const dir = await direct(t);
  git(dir, "commit", "-q", "-m", "the task's work");
  const old = git(dir, "rev-parse", "origin/main").trim();
  git(dir, "switch", "-q", "main");
  writeFile(dir, "VERSION", "1.1.0\n");
  git(dir, "commit", "-q", "-am", "another task's release");
  git(dir, "push", "-q", "origin", "main");
  git(dir, "switch", "-q", "task/T-1");
  git(dir, "merge", "-q", "--no-ff", "-m", "take the base", "main");
  git(dir, "branch", "-q", "-f", "main", old);
  git(dir, "update-ref", "refs/remotes/origin/main", old);
  shipped(dir, { notes: false });
  const r = await mergePr(t, dir);
  assert.equal(r.refused, "");
  assert.notEqual(r.merged, undefined);
});

test("a release whose base was renamed on origin, a branch this clone has not seen, is held as into any base", async (t) => {
  const dir = await release(t);
  localSet(dir, "release.merge", "human");
  // Elsewhere main became trunk, whose config names it.
  const other = `${tmpDir(t)}/other`;
  git(dir, "clone", "-q", `${dir}/origin.git`, other);
  git(other, "switch", "-q", "-c", "trunk", "origin/main");
  configSet(other, "git.base_branch", "trunk");
  git(other, "commit", "-q", "-am", "main is trunk now");
  git(other, "push", "-q", "origin", "trunk");
  shipped(dir, { notes: git(other, "rev-parse", "HEAD").trim() });
  const r = await mergePr(t, dir, { base: "trunk" });
  has(r.refused, "persons-merge: ");
  assert.equal(r.merged, undefined);
});

test("a local base that already holds the head does not hide the release: the forge merges into origin's", async (t) => {
  const dir = await release(t);
  localSet(dir, "release.merge", "human");
  shipped(dir);
  git(dir, "branch", "-q", "-f", "main", "HEAD");
  const r = await mergePr(t, dir);
  has(r.refused, "persons-merge: ");
  assert.equal(r.merged, undefined);
});

test("a base git cannot fetch is not judged by the refs this clone kept", async (t) => {
  const dir = await release(t);
  localSet(dir, "release.merge", "human");
  shipped(dir);
  git(dir, "branch", "-q", "-f", "main", "HEAD");
  git(dir, "update-ref", "-d", "refs/remotes/origin/main");
  git(dir, "remote", "set-url", "origin", `${dir}/gone.git`);
  const r = await mergePr(t, dir);
  has(r.refused, "forge-unavailable: ");
  assert.equal(r.merged, undefined);
});
