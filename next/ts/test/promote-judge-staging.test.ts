// `judgePromotion` (steps 7 to 10 of `jig task promote`) against the tested commit of the staging branch, on a repository
// built once and copied for each test (convention-test-layers, layer 2): the task already in the base, a task not on staging,
// a fix made after the tested commit (pushed, not pushed, with a promotion open). The forge is the fake one of
// test/promote-kit.ts. The rest of the judgement is in promote-judge-clean.test.ts (what a branch carries of staging, a branch
// that diverged), promote-judge-deps.test.ts, promote-judge-merged.test.ts, promote-judge-cut.test.ts (a branch that carries
// another task's work) and promote-judge-conflict.test.ts (the conflict with the base); the whole command is
// test/scenario/task-promote.test.ts. Moved from task-promote.test.ts and task-promote-several.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFile } from "./kit.ts";
import { commitTracked, Hist, has, judged, judgedRefusal, lacks, PR5, PromoForge, promoteBase, remoteRef, rev, short } from "./promote-kit.ts";

const base = promoteBase("git");

/** A fix of T-1 made after the test: its commit on the task branch, landed on staging, and the tested commit before it. */
function fixAfterTheTest(dir: string): string {
  const tested = rev(dir, "origin/staging");
  new Hist().commit("task/T-1", "Fix of T-1", { "one.txt": "work of T-1\nfix\n" }).land("T-1").apply(dir);
  return tested;
}

test("a task already in the base is nothing to do", async (t) => {
  const dir = await base(t);
  new Hist().mergeIn("main", "task/T-1", "Merge T-1").apply(dir);
  const { j, p } = await judged(dir);
  assert.equal(j.kind, "in-base");
  has(p.out(), "task promote: task/T-1 is already in main; nothing to promote");
  assert.equal(p.forge.createArgv, undefined);
});

test("a task not on staging is refused with nothing of its own in the tested commit", async (t) => {
  const dir = await base(t);
  new Hist().task("T-2", "two.txt", "work of T-2").apply(dir);
  const r = await judgedRefusal(dir, { id: "T-2" });
  assert.equal(r.code, "not-on-staging");
  has(r.message, `task promote: task/T-2 is not in the tested commit ${short(dir, "origin/staging")} of staging: none of its own commits is there.`);
  assert.equal(r.p.forge.createArgv, undefined);
});

// A fix pushed after the test run is not in the tested commit, even once it is on staging: --commit names what was tested.
test("a fix after the tested commit is refused, and without --commit the tip of staging holds it", async (t) => {
  const dir = await base(t);
  const tested = fixAfterTheTest(dir);
  const before = remoteRef(dir, "refs/heads/task/T-1");
  const r = await judgedRefusal(dir, { commit: tested });
  assert.equal(r.code, "behind-staging");
  has(r.message, `task promote: task/T-1 has commit(s) of its own that the tested commit ${short(dir, tested)} does not have:`);
  has(r.message, "Fix of T-1");
  has(r.message, "A fix made after the test must be tested before it reaches main");
  lacks(r.message, "(not pushed)");
  assert.equal(r.p.forge.createArgv, undefined);
  assert.equal(remoteRef(dir, "refs/heads/task/T-1"), before, "task/T-1 must not be pushed");
  assert.equal((await judged(dir)).j.kind, "ok");
});

// The promotion and the staging pull request share the task branch: a fix after the promotion was opened cannot reach
// staging while that one is open, so the refusal says to close it first (finding F16); its auto-merge is switched off first.
test("a fix after an open promotion says to close it first and switches its auto-merge off", async (t) => {
  const dir = await base(t);
  const tested = fixAfterTheTest(dir);
  const forge = new PromoForge();
  forge.openMain = `${PR5}\n`;
  forge.pr = "OPEN false on";
  forge.prHead = rev(dir, "origin/task/T-1");
  const r = await judgedRefusal(dir, { commit: tested, forge });
  assert.equal(r.code, "behind-staging");
  has(r.message, `The open pull request ${PR5} already carries them`);
  has(r.message, "Close it first: it comes from this same branch, so jig task ship refuses while it is open");
  has(r.message, "run jig task promote again after the test");
  has(r.message, `Auto-merge on ${PR5} was switched off`);
  has(r.p.out(), `auto-merge switched off on ${PR5}: task/T-1 is not the commit that was tested`);
  assert.deepEqual(forge.mergeLog, [`${PR5} --disable-auto`]);
});

test("a commit nobody pushed is named, and nothing is sent", async (t) => {
  const dir = await base(t);
  const before = remoteRef(dir, "refs/heads/task/T-1");
  writeFile(dir, "one.txt", "work of T-1\nfix\n");
  commitTracked(dir, "Unpushed fix");
  const r = await judgedRefusal(dir);
  assert.equal(r.code, "behind-staging");
  has(r.message, "Unpushed fix (not pushed)");
  assert.equal(r.p.forge.createArgv, undefined);
  assert.equal(remoteRef(dir, "refs/heads/task/T-1"), before);
});
