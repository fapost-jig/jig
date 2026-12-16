// What `jig task ship` does at each level of `agent.git` on GitHub: a draft is opened and never merged, `pr` never merges, and
// `merge` refuses a blocking finding or a stale review before it merges anything, and leaves the merge to the human when
// there is no forge. Moved from v0.51.2:tests/task.t.sh (task bash-tests-to-ts-3); the forge is the fake of
// task-prdo-helpers.ts. The behaviour rests on adr-20260922-unattended-runs-ask-nothing-and-merge-on-green-ci (the merge
// level), adr-20261004-a-route-stage-is-proven-by-its-record (the review receipt) and ADR-0030 (the knowledge decision).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { rawCacheRows } from "./hk-tree-helpers.ts";
import { shipSetup } from "./task-prdo-helpers.ts";
import type { Ship } from "./task-prdo-helpers.ts";

const SHIP = ["task", "ship", "T-1", "--message-file", "msg.txt"];
const PR = "https://github.com/example/example/pull/99";

/** The project of `mship_setup github` at `level`: the base flow, GitHub, the route done, a change staged. */
const setup = (t: { after(fn: () => void): void }, level = "merge"): Promise<Ship> => shipSetup(t, level, "");

test("a draft at merge opens a draft pull request and says it is never merged", async (t) => {
  const s = await setup(t);
  const r = await s.run(...SHIP, "--draft");
  assert.equal(r.code, 0, r.all);
  assert.ok((s.stub.createArgv ?? "").includes("--draft"), s.stub.createArgv);
  assert.ok(r.out.includes("not merged: a draft pull request is never merged"), r.out);
  assert.equal(s.stub.mergeArgv, undefined);
});

test("a draft ships an unfinished task with the finding that stopped its run, and is never merged", async (t) => {
  // Repairs ran out: the finding that stopped the run is still open and no knowledge decision was made.
  const s = await setup(t);
  const state = path.join(s.dir, ".ai", "workspace", "tasks", "T-1", "state");
  fs.writeFileSync(state, fs.readFileSync(state, "utf8").replace("knowledge_consolidated: true", "knowledge_consolidated: false"));
  await s.ok("task", "finding", "add", "T-1", "--severity", "P1", "--where", "-", "--summary", "still broken");
  const r = await s.run(...SHIP, "--draft");
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes(`pr ${PR}`), r.out);
  assert.ok((s.stub.createArgv ?? "").includes("--draft"), s.stub.createArgv);
  assert.ok(r.out.includes("not merged: a draft pull request is never merged"), r.out);
  assert.equal(s.stub.mergeArgv, undefined);
});

test("at pr a ship opens the pull request, as a draft when asked, and never merges", async (t) => {
  let s = await setup(t, "pr");
  let r = await s.run(...SHIP, "--draft");
  assert.equal(r.code, 0, r.all);
  assert.ok((s.stub.createArgv ?? "").includes("--draft"), s.stub.createArgv);
  assert.ok(!r.out.includes("merged"), r.out);

  s = await setup(t, "pr");
  r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes(`pr ${PR}`), r.out);
  assert.ok(!r.out.includes("merged"), r.out);
  assert.equal(s.stub.mergeArgv, undefined);
  // The board hears of the open pull request at once: its branch, base, the pushed commit and its address.
  const row = rawCacheRows(s.dir)[0] ?? [];
  assert.deepEqual([row[0], row[1], row[2], row[5], row[6]], ["task/T-1", "main", "open", s.git("rev-parse", "task/T-1").trim(), PR]);
});

test("at merge a blocking finding refuses the ship and a stale review refuses it; nothing is merged", async (t) => {
  let s = await setup(t);
  await s.ok("task", "finding", "add", "T-1", "--severity", "P1", "--where", "-", "--summary", "broken");
  let r = await s.run(...SHIP);
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes("blocking finding"), r.all);
  assert.equal(s.stub.mergeArgv, undefined);

  s = await setup(t);
  await s.ok("task", "receipt", "T-1", "--stage", "review");
  fs.appendFileSync(path.join(s.dir, "ship.txt"), "changed after review\n");
  s.git("add", "ship.txt");
  r = await s.run(...SHIP);
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes("review is stale"), r.all);
  assert.equal(s.stub.mergeArgv, undefined);
});

test("at merge with no forge the pull request and the merge are the human's", async (t) => {
  const s = await setup(t);
  s.cfg("forge", "none");
  s.git("add", ".ai/config.yaml");
  const r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("no forge available; the pull request is the human's"), r.out);
  assert.ok(r.out.includes("not merged: no forge available; the merge is the human's"), r.out);
});
