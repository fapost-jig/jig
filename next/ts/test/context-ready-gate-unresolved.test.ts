// `status ready`'s context check (adr-20261218-status-ready-waits-for-the-knowledge-the-change-binds) when the knowledge the
// change binds cannot be resolved — a document whose `requires:` names no active document: a task the check only warns
// (T0, filed before the check) is warned and passes; a task it refuses is refused with the resolver's own message.

import assert from "node:assert/strict";
import { test } from "node:test";
import { jigRepo, put, rawDoc } from "./context-project-helpers.ts";
import { git, jigTask, ok, state, writeFile } from "./task-helpers.ts";
import type { TestCtx } from "./task-helpers.ts";

async function broken(t: TestCtx, cls: string): Promise<string> {
  const dir = jigRepo(t);
  rawDoc(dir, "conventions/tests.md", "id: convention-tests", "type: convention", "status: active", "paths:", '  - "tests/**"', "requires:", "  - convention-gone");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "a convention that requires a document nobody wrote");
  await ok(dir, ["task", "new", "T-1", "--class", cls]);
  await ok(dir, ["task", "start", "T-1"]);
  put(dir, "tests/a.test.txt", "a test\n");
  return dir;
}

test("a T0 task, and one filed before the check, are warned when the knowledge cannot be resolved, and pass", async (t) => {
  const zero = await broken(t, "T0");
  let r = await jigTask(zero, ["set", "T-1", "status", "ready"]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.err, /jig: warning: task set: context check could not run \(.*requires unknown or inactive document: convention-gone.*\); a T0 task passes/);

  const old = await broken(t, "T1");
  writeFile(old, ".ai/workspace/tasks/T-1/state", state(old, "T-1").split("\n").filter((l) => !l.startsWith("context_guard:")).join("\n"));
  r = await jigTask(old, ["set", "T-1", "status", "ready"]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.err, /context check could not run .*; T-1 was filed before this check, so this passes/);
});

test("a task the check refuses is refused with the resolver's message", async (t) => {
  const dir = await broken(t, "T1");
  const r = await jigTask(dir, ["set", "T-1", "status", "ready"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /requires unknown or inactive document: convention-gone/);
});
