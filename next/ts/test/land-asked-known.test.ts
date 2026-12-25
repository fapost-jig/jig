// A resolution sent at git level `merge`, where nobody was asked, and refused by origin (convention-test-layers, layer 2;
// adr-20261225-the-agent-lands-below-merge-at-the-persons-word): once the level is `pr` it waits for the person's word, and the
// one they gave holds for a later landing of the same change. What else a word does not cover is land-asked-replay.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { conflicting, landBase, localSet, remoteRef, resolve, resolvedRun, sendRun, taskFile } from "./land-kit.ts";
import { has } from "./promote-kit.ts";

const base = landBase("conflict");
const STAGING = "refs/heads/staging";

test("a known resolution is sent again on a new request only when the person's word covered it", async (t) => {
  const dir = await base(t);
  const stub = conflicting(dir);
  const hook = path.join(dir, "origin.git", "hooks", "pre-receive");
  fs.mkdirSync(path.dirname(hook), { recursive: true });
  fs.writeFileSync(hook, '#!/bin/sh\necho "protected branch: staging" >&2\nexit 1\n');
  fs.chmodSync(hook, 0o755);
  const before = remoteRef(dir, STAGING);

  // Resolved at merge, where nobody was asked, and refused by origin; then the level goes down.
  await sendRun(dir, "task land", { stub });
  const note = resolve(dir);
  assert.equal((await resolvedRun(dir, stub, note)).rc, 3);
  localSet(dir, "agent.git_staging", "pr");
  const stop = await sendRun(dir, "task land", { stub, asked: "land it" });
  assert.equal(stop.l.rc, 5, stop.r.out());
  has(stop.r.out(), "(none left: an earlier resolution was replayed; check it)");

  // The person agrees, origin refuses once more, then takes it: the resolution they saw is not asked about again.
  assert.equal((await resolvedRun(dir, stub, note, {}, "yes")).rc, 3);
  assert.equal(remoteRef(dir, STAGING), before);
  fs.rmSync(hook);
  const r = await sendRun(dir, "task land", { stub, asked: "land it now" });
  assert.equal(r.l.outcome, "landed", r.r.out());
  assert.notEqual(remoteRef(dir, STAGING), before);
  assert.ok(!fs.existsSync(taskFile(dir, "land-agreed")), "the agreement goes with the landing");
});
