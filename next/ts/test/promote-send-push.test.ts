// `sendPromotion` and what leaves the machine (convention-test-layers, layer 2): a branch ahead of origin pushed before the pull
// request opens, and the refusals that send nothing — no forge (a person is needed, or the branch is to be pushed first), a
// person's promotion with no forge that claims no revision, a revision gone stale. The plain pull request is
// promote-send.test.ts. Moved from task-promote.test.ts and task-promote-several.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { NeedsPerson } from "../src/core/task/promote.ts";
import { revisionRead } from "../src/core/storage/revision.ts";
import { git } from "./kit.ts";
import { commit, configSet, has, PR7, promoteBase, promoteRun, refusal, remoteRef, rev, send, sendInput } from "./promote-kit.ts";

const base = promoteBase("git");

/** A commit of T-1 that origin lacks: the local branch is ahead, so the promotion would have to push it. */
function ahead(dir: string): { osha: string; tip: string } {
  const osha = remoteRef(dir, "refs/heads/task/T-1");
  commit(dir, "later.txt", "later", "Later work of T-1");
  return { osha, tip: rev(dir, "HEAD") };
}

// The merge of the base a person resolved is pushed, and it is not the task's own work.
test("a branch ahead of origin is pushed before the pull request opens", async (t) => {
  const dir = await base(t);
  const { osha, tip } = ahead(dir);
  const p = promoteRun(dir);
  const sent = await send(p, sendInput(dir, { push: true, osha, tip }));
  has(p.out(), "pushed task/T-1");
  assert.equal(remoteRef(dir, "refs/heads/task/T-1"), tip);
  assert.equal(p.m.pushed, true);
  assert.equal(p.m.priorHead, osha);
  assert.equal(sent.url, PR7);
});

test("with no forge a person is needed, and nothing is sent", async (t) => {
  const dir = await base(t);
  configSet(dir, "forge", "none");
  const p = promoteRun(dir);
  await assert.rejects(send(p, sendInput(dir)), NeedsPerson);
  has(p.err(), "task promote: no forge available; open the pull request from task/T-1 into main by hand");
  assert.equal(p.forge.createArgv, undefined);
});

// A branch origin lacks or is behind is pushed by the promotion; with no forge the refusal tells the person to push it
// first, and nothing was pushed.
test("with no forge and a branch to push, the refusal says push first and nothing was pushed", async (t) => {
  const dir = await base(t);
  configSet(dir, "forge", "none");
  const { osha, tip } = ahead(dir);
  const originBefore = git(dir, "ls-remote", "origin");
  const p = promoteRun(dir, { json: true });
  const r = await refusal(send(p, sendInput(dir, { push: true, osha, tip })));
  assert.equal(r.code, "forge-unavailable");
  has(r.message, "push task/T-1 to the remote first");
  has(r.message, "Nothing was pushed.");
  assert.equal(git(dir, "ls-remote", "origin"), originBefore);
});

// No forge is found out before the clone's revision is claimed and before anything is pushed: the refusal of a person's
// promotion leaves both alone.
test("a person's promotion with no forge claims no revision and pushes nothing", async (t) => {
  const dir = await base(t);
  configSet(dir, "forge", "none");
  const { osha, tip } = ahead(dir);
  const originBefore = git(dir, "ls-remote", "origin");
  const before = revisionRead(dir);
  const p = promoteRun(dir, { json: true, byHuman: true, expected: String(before) });
  const r = await refusal(send(p, sendInput(dir, { push: true, osha, tip, level: "" })));
  assert.equal(r.code, "forge-unavailable");
  has(r.message, "Nothing was pushed.");
  assert.equal(revisionRead(dir), before, "the refusal claimed the revision");
  assert.equal(git(dir, "ls-remote", "origin"), originBefore);
});

test("a revision gone stale sends nothing; the right one goes on", async (t) => {
  const dir = await base(t);
  const { osha, tip } = ahead(dir);
  const before = revisionRead(dir);
  const stale = promoteRun(dir, { json: true, byHuman: true, expected: String(before + 7) });
  const r = await refusal(send(stale, sendInput(dir, { push: true, osha, tip, level: "" })));
  assert.equal(r.code, "stale-revision");
  assert.equal(stale.forge.createArgv, undefined, "a pull request was opened");
  assert.equal(remoteRef(dir, "refs/heads/task/T-1"), osha, "task/T-1 must not be pushed");
  const right = promoteRun(dir, { json: true, byHuman: true, expected: String(before) });
  const sent = await send(right, sendInput(dir, { push: true, osha, tip, level: "" }));
  assert.equal(sent.url, PR7);
});
