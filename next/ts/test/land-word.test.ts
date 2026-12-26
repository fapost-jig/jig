// The person's word to land without review, over whole landings (convention-test-layers, layer 2): `taskLand` runs every
// phase, so what the word does between them is seen. It is for one attempt: a red check ends it, a landing ends it and the
// next one asks again, and `--abort` forgets it. What it does across a conflict is land-word-conflict.test.ts. Moved from
// task-land.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { Stub } from "./forge-stub.ts";
import { PR, cacheRows, landBase, landCall, landRun, landTree, remoteRef, wordFile } from "./land-kit.ts";
import { has } from "./promote-kit.ts";

const base = landBase("shipped");
const LANDED = `landed ${PR} on staging (merged on the forge)`;

test("the person's word is for one attempt: a red check ends it, and the next landing asks again", async (t) => {
  const dir = await base(t);
  const stub = new Stub(dir);
  stub.checks = "fail";
  const staging = remoteRef(dir, "refs/heads/staging");
  let r = await landCall(dir, ["T-1", "--without-review"], { stub });
  assert.equal(r.answer?.rc, 0);
  has(r.out, "not landed: a check failed");
  assert.ok(!fs.existsSync(wordFile(dir)));
  // The direct merge is never the way around it: no temporary tree, and staging is where it was.
  assert.deepEqual([fs.existsSync(landTree(dir)), remoteRef(dir, "refs/heads/staging")], [false, staging]);

  stub.checks = "pass";
  r = await landCall(dir, ["T-1"], { stub });
  assert.equal(r.answer?.rc, 3);
  has(r.out, "Ask the person");
  assert.equal(stub.mergeArgv, undefined);
});

test("a landing at the person's word says so on the pull request, in the cache, and ends the word", async (t) => {
  const dir = await base(t);
  const stub = new Stub(dir);
  const r = await landCall(dir, ["T-1", "--without-review"], { stub });
  assert.equal(r.answer?.rc, 0);
  has(r.out, `task land: landing ${PR} without an approval (no review), at the person's word (--without-review)`);
  has(r.out, LANDED);
  assert.equal(stub.commentBody, "Landed on staging.\n\nLanded without an approval, at the person's word.\n");
  // The forge cache already says the pull request is merged, without a list call.
  const row = cacheRows(dir)[0] ?? [];
  assert.deepEqual([...row.slice(0, 3), row[6]], ["task/T-1", "staging", "merged", PR]);
  assert.ok(!fs.existsSync(wordFile(dir)), "the word is for this landing only");
});

test("--abort forgets the word, and the next attempt does not take it", async (t) => {
  const dir = await base(t);
  fs.writeFileSync(wordFile(dir), "");
  const run = landRun(dir);
  await run.landing().abort("task land", "T-1");
  assert.equal(run.out(), "task land: no landing in progress for T-1\n");
  assert.ok(!fs.existsSync(wordFile(dir)));
  // The word the file held is gone: nothing carries it to the next attempt.
  const f = await landRun(dir).landing().gates("task land", "T-1", false, false, "");
  assert.notEqual(f, "already");
  if (f !== "already") assert.deepEqual([f.without, f.wordTracked], [false, false]);
});
