// `status ready` waits for the knowledge the task's change binds (adr-20261218-status-ready-waits-for-the-knowledge-the-change-binds):
// what `jig context guard --task <id> --stage implement` tracks for the task's own change must be acknowledged at some stage,
// as its content is now, or a task filed with `context_guard: required` (T1-T4) is refused. Through the core
// (convention-test-layers, layer 2): `taskSet`, the sign-off, and `contextGate`, the check alone. The files beside this one:
// context-ready-gate-hook (the order against the ready hook, `context_guard` not writable), -diff (`diffAcknowledgements`, the
// rows the check reads), -warned (who is only warned), -worktree (the task's own worktree, a task never started), -checkout
// (a branch checked out nowhere, a project with nothing to read), -unresolved (knowledge that cannot be resolved).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { TESTS_DOC, ack, addTest, gate, project, ready, stateText, stateValue } from "./context-ready-kit.ts";

const t1 = project({ cls: "T1" });

test("a task filed under the check is refused while a document its change binds is unacknowledged, naming it, why and the command; it passes once acknowledged at any stage", async (t) => {
  const dir = await t1(t);
  assert.match(stateText(dir), /^context_guard: required$/m);
  addTest(dir, "a test nobody planned\n");
  let r = await ready(dir);
  assert.match(r.refused, /^task set: context: 4 of 4 document\(s\) the task's change binds are not acknowledged:\n/);
  assert.match(r.refused, /^ {2}\.ai\/knowledge\/conventions\/tests\.md {2}\(paths: tests\/\*\*\)$/m);
  assert.match(r.refused, /^ {2}\.ai\/knowledge\/RULES\.md {2}\(global\)$/m);
  assert.match(r.refused, /read them, then: jig context acknowledge --task T-1 --stage <your stage> --files <list>/);
  assert.match(r.refused, /jig context guard --task T-1 --stage implement/);
  assert.equal(stateValue(dir, "status"), "active");

  // Read at another stage: it was read.
  await ack(dir, "design");
  r = await ready(dir);
  assert.equal(r.refused, "");
  assert.doesNotMatch(r.err, /context/);
  assert.equal(stateValue(dir, "status"), "ready");
});

test("a document changed after it was acknowledged is owed again", async (t) => {
  const dir = await t1(t);
  addTest(dir);
  await ack(dir);
  fs.appendFileSync(path.join(dir, TESTS_DOC), "A new rule.\n");
  const g = await gate(dir);
  assert.match(g.refused, /^task set: context: 1 of 4 document\(s\)/);
  assert.match(g.refused, /^ {2}\.ai\/knowledge\/conventions\/tests\.md {2}\(paths: tests\/\*\*; changed since it was acknowledged\)$/m);
});
