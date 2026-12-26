// A raise of the version merged into a task from a fresher main is main's, and `jig task ship` merges it as an ordinary change
// (adr-20261026-a-task-that-raises-the-version-is-a-release). Which files declare a version, what is a raise and why a release is
// not merged by the agent are task-ship, ship-decide, ship-release-draft and ship-release-sent (.test.ts). Moved from
// tests/task.t.sh (task bash-tests-to-ts); the fake forge is the one of task-prdo-helpers.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { releaseSetup, versionWrite } from "./task-prdo-helpers.ts";

const SHIP = ["task", "ship", "T-1", "--message-file", "msg.txt"];
const MERGED = "merged https://github.com/example/example/pull/99";

test("a raise merged in from a fresher main is main's, not the task's", async (t) => {
  // origin/main is stale here, the local main is not, and the task merged the local main with its raise.
  const s = await releaseSetup(t, "scripts/VERSION", "0.33.0", "0.33.0");
  s.local("release.merge", "human");
  const stale = s.git("rev-parse", "refs/remotes/origin/main").trim();
  s.git("checkout", "-q", "main");
  versionWrite(s.dir, "scripts/VERSION", "0.34.0");
  s.git("commit", "-q", "-am", "release 0.34.0");
  s.git("push", "-q", "origin", "main");
  s.git("update-ref", "refs/remotes/origin/main", stale);
  s.git("checkout", "-q", "task/T-1");
  s.git("merge", "-q", "--no-edit", "main");
  s.stageChange();
  const r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(!r.out.includes("raises the version"), r.out);
  assert.ok(r.out.includes(MERGED), r.out);
});
