// `status ready`'s context check (adr-20261218-status-ready-waits-for-the-knowledge-the-change-binds) only warns a task filed
// before the check (no `context_guard` in its state) and a T0 task: they are told the same list, and pass. Through the core
// (convention-test-layers, layer 2); the refusal itself is context-ready-gate.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { addTest, fileBeforeTheCheck, gate, project, ready, stateText, stateValue } from "./context-ready-kit.ts";

test("a task filed before the check is warned with the same list and passes to ready", async (t) => {
  const dir = await project({ cls: "T1" })(t);
  fileBeforeTheCheck(dir);
  addTest(dir);
  const r = await ready(dir);
  assert.equal(r.refused, "");
  assert.match(r.err, /jig: warning: task set: context: 4 of 4 document\(s\) the task's change binds are not acknowledged; T-1 was filed before this check, so this passes:\n/);
  assert.match(r.err, /conventions\/tests\.md {2}\(paths: tests\/\*\*\)/);
  assert.equal(stateValue(dir, "status"), "ready");
});

test("a T0 task, filed under the check, is warned with the same list and passes", async (t) => {
  const dir = await project({ cls: "T0" })(t);
  // The check knows this T0 task was filed under it: the warning is for its class, not its age.
  assert.match(stateText(dir), /^context_guard: required$/m);
  addTest(dir);
  const g = await gate(dir);
  assert.equal(g.refused, "");
  assert.match(g.err, /jig: warning: task set: context: 4 of 4 document\(s\) the task's change binds are not acknowledged; a T0 task passes:\n/);
});
