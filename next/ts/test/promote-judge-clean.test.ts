// `judgePromotion` on the shapes a task branch can have against staging and origin (convention-test-layers, layer 2): a
// tested commit that is not the one the task landed in, a branch that diverged from origin, a newer staging merged into the
// branch, and a branch staging was merged into (the open promotion's auto-merge is switched off before the refusal). The
// first half of the judgement is promote-judge-staging.test.ts. Moved from task-promote.test.ts and
// task-promote-several.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { git, writeFile } from "./kit.ts";
import { Hist, has, head, judgedRefusal, lacks, PR5, PromoForge, promoteBase, remoteRef, rev, short } from "./promote-kit.ts";

const base = promoteBase("git");

test("a tested commit that is not the one the task landed in is refused", async (t) => {
  const dir = await base(t);
  // main is on staging but holds nothing of T-1: a commit of staging, tested before T-1 landed.
  const r = await judgedRefusal(dir, { commit: "main" });
  assert.equal(r.code, "not-on-staging");
  has(r.message, "task/T-1 is not in the tested commit");
  assert.equal(r.p.forge.createArgv, undefined);
});

test("a branch that diverged from origin is refused, nothing forced", async (t) => {
  const dir = await base(t);
  // Origin has a commit of someone else on the task branch; this checkout has one of its own.
  new Hist().commit("task/T-1", "theirs", { "b.txt": "b\n" }).apply(dir);
  git(dir, "reset", "-q", "--hard", "HEAD~1");
  writeFile(dir, "a.txt", "a\n");
  git(dir, "add", "a.txt");
  git(dir, "commit", "-q", "-m", "ours");
  assert.equal(head(dir), "task/T-1");
  const before = remoteRef(dir, "refs/heads/task/T-1");
  const r = await judgedRefusal(dir);
  assert.equal(r.code, "branch-diverged");
  has(r.message, "task promote: task/T-1 here and on origin have diverged; nothing is forced.");
  assert.equal(remoteRef(dir, "refs/heads/task/T-1"), before);
});

// Staging newer than the tested commit, merged in, is named for what it is, not listed as the task's own commits.
test("a newer staging merged into the branch is named as that, not as the task's commits", async (t) => {
  const dir = await base(t);
  const tested = rev(dir, "origin/staging");
  new Hist().task("T-2", "two.txt", "work of T-2").land("T-2").mergeIn("task/T-1", "staging", "Merge staging into task/T-1").apply(dir);
  const r = await judgedRefusal(dir, { commit: tested });
  has(r.message, `a merge of staging into task/T-1 (${short(dir, "task/T-1")})`);
  lacks(r.message, "has commit(s) of its own");
  lacks(r.message, "Work of T-2");
  assert.equal(r.p.forge.createArgv, undefined);
});

// Staging merged into the task branch after the promotion opened: the refusal switches its auto-merge off and says so.
test("a branch staging was merged into is not clean, and the open promotion's auto-merge is switched off", async (t) => {
  const dir = await base(t);
  new Hist().task("T-2", "two.txt", "work of T-2").land("T-2").mergeIn("task/T-1", "staging", "Merge staging into task/T-1").land("T-1").apply(dir);
  const plain = await judgedRefusal(dir);
  assert.equal(plain.code, "carries-staging");
  has(plain.message, "task promote: task/T-1 is not a clean task branch: it carries work that main does not have and that is not its own:");
  has(plain.message, `  a merge of staging into task/T-1 (${short(dir, "origin/task/T-1")})`);
  has(plain.message, "Rebuild the branch from main with its own commits only");
  assert.equal(plain.p.forge.createArgv, undefined);
  const forge = new PromoForge();
  forge.openMain = `${PR5}\n`;
  forge.pr = "OPEN false on";
  const off = await judgedRefusal(dir, { forge });
  has(off.p.out(), `auto-merge switched off on ${PR5}: task/T-1 is not the commit that was tested`);
  has(off.message, `Auto-merge on ${PR5} was switched off: it would have merged this into main on green CI.`);
  assert.deepEqual(forge.mergeLog, [`${PR5} --disable-auto`]);
});
