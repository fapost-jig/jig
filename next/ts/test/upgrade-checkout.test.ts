// The checks before a real run and the branch of a run in the checkout (core/install/upgrade.ts `useTree`, `stopReasons`, `preflight`,
// `openBranch`, `fallBack`; convention-test-layers, layer 2): a project with no origin works in its checkout, so a dirty checkout refuses
// the run, and a dry run says what a real one would stop at; a run in Jig's tree asks nothing of the checkout; `core.autocrlf true` without
// the LF pin is a reason to stop; the branch is cut from the base, never from another version's branch; a project that ignores a framework
// path is worked in the checkout, and an upgrade waiting there for its merge is refused the next time like any other. Moved from
// upgrade-merge.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { has, lacks, localSet } from "./promote-kit.ts";
import { BRANCH, LABEL, branchOf, branchOn, fakeSource, listed, refusal, tiny, upgradeRun, merging, treeGone } from "./upgrade-kit.ts";
import { git, writeFile } from "./kit.ts";
import type { TestCtx } from "./kit.ts";

const github = tiny("github");

/** The tiny project with no origin: what a run does in the checkout. */
function noOrigin(t: TestCtx): string {
  const dir = github(t);
  git(dir, "remote", "remove", "origin");
  return dir;
}

const dirty = (dir: string): void => fs.appendFileSync(path.join(dir, "README.md"), "\n# local edit\n");

test("with no origin the run works in the checkout, so a dirty checkout refuses it, and a dry run says it would", async (t) => {
  const dir = noOrigin(t);
  dirty(dir);
  const r = upgradeRun(dir);
  assert.equal(await r.u.useTree(), false);
  const dry = upgradeRun(dir);
  await dry.u.preflight(fakeSource(t), true, "checkout");
  has(dry.out(), "note: a real upgrade would stop: the working tree has uncommitted changes");
  assert.equal(dry.u.d.stops.length, 1);
  const e = await refusal(r.u.preflight(fakeSource(t), false, "checkout"));
  assert.equal(e.code, "upgrade-blocked");
  has(e.message, "uncommitted changes; commit them, stash them (`git stash`)");
});

test("a run in Jig's tree asks nothing of the checkout: a dirty one, or one on an older version's branch, is no reason to stop", async (t) => {
  const dir = github(t);
  dirty(dir);
  git(dir, "checkout", "-q", "-b", "jig/upgrade-0.41.0");
  localSet(dir, "agent.git", "push");
  localSet(dir, "upgrade.merge", "human");
  const r = upgradeRun(dir);
  assert.equal(await r.u.useTree(), true, "a level that pushes, with an origin, works in Jig's tree");
  const src = fakeSource(t);
  assert.deepEqual(await r.u.stopReasons(src, "tree"), []);
  const dry = upgradeRun(dir);
  await dry.u.preflight(src, true, "tree");
  assert.deepEqual(dry.u.d.stops, []);
  lacks(dry.out(), "a real upgrade would stop");
  // In the checkout the same dirty tree stops it, unless the run stands on the branch of this very upgrade (a repeat).
  assert.equal((await r.u.stopReasons(src, "checkout")).length, 1);
  // (The fake source is no release, so the version it takes carries a build.)
  git(dir, "checkout", "-q", "-b", `${BRANCH}+unknown`);
  assert.deepEqual(await upgradeRun(dir).u.stopReasons(src, "checkout"), []);
});

test("a task that holds the checkout is a reason to stop there, by the rule `jig task start` asks: not once it is paused", async (t) => {
  const dir = noOrigin(t);
  git(dir, "checkout", "-q", "-b", "task/T-1");
  const state = "task_id: T-1\nclass: T1\nstatus: active\nbranch: task/T-1\ncreated_at: 2026-11-27\n";
  writeFile(dir, ".ai/workspace/tasks/T-1/state", state);
  writeFile(dir, ".ai/runtime/working/T-1", "command: verify\n");
  const src = fakeSource(t);
  const reasons = await upgradeRun(dir).u.stopReasons(src, "checkout");
  assert.equal(reasons.length, 1, reasons.join("\n"));
  has(reasons[0] as string, "task T-1 is started and its branch task/T-1 is checked out here");
  assert.deepEqual(await upgradeRun(dir).u.stopReasons(src, "tree"), []);
  writeFile(dir, ".ai/workspace/tasks/T-1/state", `${state}paused: true\n`);
  assert.deepEqual(await upgradeRun(dir).u.stopReasons(src, "checkout"), []);
});

test("core.autocrlf true stops a run until the project pins Jig's files to LF", async (t) => {
  const dir = github(t);
  git(dir, "config", "core.autocrlf", "true");
  const src = fakeSource(t);
  const r = upgradeRun(dir);
  const reasons = await r.u.stopReasons(src, "tree");
  assert.equal(reasons.length, 1, reasons.join("\n"));
  assert.equal(
    reasons[0],
    "core.autocrlf is true here and Jig's files are not pinned to LF, so they would be checked out with CRLF; add these lines to .gitattributes, commit, and run again: .ai/** text eol=lf; *.sh text eol=lf",
  );
  // The lines of an older `jig init` pin the scripts and not `.ai/manifest`: not enough.
  writeFile(dir, ".gitattributes", ".ai/scripts/** text eol=lf\n");
  assert.equal((await upgradeRun(dir).u.stopReasons(src, "tree")).length, 1);
  writeFile(dir, ".gitattributes", ".ai/** text eol=lf\n");
  assert.deepEqual(await upgradeRun(dir).u.stopReasons(src, "tree"), []);
  git(dir, "config", "core.autocrlf", "false");
  fs.rmSync(path.join(dir, ".gitattributes"));
  assert.deepEqual(await upgradeRun(dir).u.stopReasons(src, "tree"), []);
});

test("in the checkout a run does not stay on another version's branch: the upgrade is cut from the base", async (t) => {
  const dir = noOrigin(t);
  git(dir, "checkout", "-q", "-b", "jig/upgrade-0.41.0");
  git(dir, "commit", "-q", "--allow-empty", "-m", "an older upgrade");
  const r = upgradeRun(dir);
  await r.u.openBranch(LABEL, LABEL);
  has(r.out(), `upgrade: working on branch ${BRANCH}, cut from main`);
  assert.equal(branchOf(dir), BRANCH);
  assert.equal(r.u.created, true);
  assert.equal(r.u.prev, "jig/upgrade-0.41.0");
  assert.equal(git(dir, "rev-parse", "HEAD"), git(dir, "rev-parse", "main"));
});

test("a project that ignores a framework path is worked in the checkout, and the path is named", async (t) => {
  const { dir, gh } = merging(t, "pr");
  localSet(dir, "upgrade.merge", "human");
  const ignored = ".codex/skills/jig-newthing/SKILL.md";
  const r = upgradeRun(dir, { gh });
  r.u.effective();
  await r.u.treeBegin(LABEL, LABEL);
  await r.u.fallBack(fakeSource(t), LABEL, LABEL, "gitignored", [ignored]);
  has(
    r.out(),
    `note: this project's .gitignore ignores framework files the upgrade places (${ignored}), so a commit made in Jig's tree could not carry them; the upgrade works in your checkout instead`,
  );
  assert.equal(r.u.d.path, "checkout");
  assert.deepEqual(r.u.d.ignored, [ignored]);
  assert.equal(r.u.d.fellBack, "gitignored");
  assert.equal(branchOf(dir), BRANCH);
  assert.deepEqual(treeGone(dir), { tree: false, lock: false });
  // Several paths are named with commas.
  const two = upgradeRun(dir, { gh });
  git(dir, "checkout", "-q", "main");
  git(dir, "branch", "-q", "-D", BRANCH);
  two.u.effective();
  await two.u.treeBegin(LABEL, LABEL);
  await two.u.fallBack(fakeSource(t), LABEL, LABEL, "gitignored", ["a/b.md", "c/d.md"]);
  has(two.out(), "ignores framework files the upgrade places (a/b.md, c/d.md)");
});

test("a rerun in the checkout of an upgrade waiting unmerged on its branch is the usual refusal", async (t) => {
  const dir = noOrigin(t);
  branchOn(dir, BRANCH, { local: true });
  const r = upgradeRun(dir);
  const e = await refusal(r.u.openBranch(LABEL, LABEL));
  assert.equal(e.code, "failed");
  has(e.message, "has not been merged into main yet");
  lacks(e.message, "not committed");
  assert.equal(listed(dir, `${BRANCH}-*`), "", "a second upgrade branch was cut");
  assert.equal(branchOf(dir), "main");
});
