// When `jig task park <id>` refuses, and that `jig task start` then does not offer it (fapost-jig/jig#1054): the fix not landed or
// landed in part, work still going on, work on its way to the base, a project off the staging flow. The parking itself:
// park-landed-by-hand.test.ts. Through the core (convention-test-layers, layer 2).

import assert from "node:assert/strict";
import { test } from "node:test";
import { git, writeFile } from "./kit.ts";
import { RESUMED, busy, fix, reason, refused, takenBack } from "./park-kit.ts";
import { configSet, has, lacks, rewriteState } from "./promote-kit.ts";

test("a task is not parked before its fix is landed, nor with half of it, and a start then offers no park", async (t) => {
  const dir = await takenBack(t, fix());
  has(await refused(dir), "not all of the work of T-1 is on origin/staging as last fetched");
  has(await busy(dir), "not all of its work on origin/staging as last fetched");
  lacks(await busy(dir), "jig task park");
  // The first commit of the fix is landed, the second is not.
  const half = await takenBack(t, fix().land("T-1", "task/T-1", "Merge half").commit("task/T-1", "Second of the fix", { "more.txt": "more\n" }));
  has(await refused(half), "not all of the work of T-1 is on origin/staging as last fetched");
  assert.equal(await reason(half), undefined);
});

test("a task is not parked in the middle of the work: not ready, files uncommitted, an autopilot run on, or its work going to the base", async (t) => {
  const dir = await takenBack(t);
  rewriteState(dir, "T-1", (s) => s.replace("status: ready", "status: active"));
  has(await refused(dir), "T-1 is active; run jig verify, then jig task set T-1 status ready");
  has(await busy(dir), "T-1 is active, taken back for a fix");
  lacks(await busy(dir), "jig task park");
  rewriteState(dir, "T-1", (s) => s.replace("status: active", "status: ready"));

  writeFile(dir, "half-done.txt", "x\n");
  has(await refused(dir), "1 uncommitted file(s)");
  git(dir, "clean", "-q", "-f", "half-done.txt");

  rewriteState(dir, "T-1", (s) => `${s}autopilot: on\n`);
  has(await refused(dir), "its autopilot run is on");
  rewriteState(dir, "T-1", (s) => s.replace("autopilot: on\n", ""));

  writeFile(dir, ".ai/runtime/forge-cache", ["task/T-1", "main", "open", "-", "2026-11-27T10:00:00Z", "-", "https://github.com/example/example/pull/9", "mergeable", "-", "-"].join("\t") + "\n");
  has(await refused(dir), "on its way into main");
});

test("off the staging flow nothing is parked, and a start names only what it knows of the task", async (t) => {
  const dir = await takenBack(t);
  configSet(dir, "git.flow", "direct");
  git(dir, "commit", "-q", "-am", "the direct flow");
  has(await refused(dir), "no staging branch in use");
  rewriteState(dir, "T-1", (s) => s.replace(RESUMED, ""));
  const said = await busy(dir);
  has(said, "T-1 is ready; ");
  lacks(said, "staging");
  lacks(said, "taken back");
});
