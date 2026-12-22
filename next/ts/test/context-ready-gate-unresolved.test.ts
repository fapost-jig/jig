// `status ready`'s context check (adr-20261218-status-ready-waits-for-the-knowledge-the-change-binds) when the knowledge the
// change binds cannot be resolved — a document whose `requires:` names no active document: a task the check only warns
// (T0, filed before the check) is warned and passes; a task it refuses is refused with the resolver's own message.
// Through the core (convention-test-layers, layer 2).

import assert from "node:assert/strict";
import { test } from "node:test";
import { addTest, fileBeforeTheCheck, gate, project } from "./context-ready-kit.ts";

const broken = (cls: string) => project({ cls, knowledge: "broken" });

test("a T0 task, and one filed before the check, are warned when the knowledge cannot be resolved, and pass", async (t) => {
  const zero = await broken("T0")(t);
  addTest(zero);
  let g = await gate(zero);
  assert.equal(g.refused, "");
  assert.match(g.err, /jig: warning: task set: context check could not run \(.*requires unknown or inactive document: convention-gone.*\); a T0 task passes/);

  const old = await broken("T1")(t);
  fileBeforeTheCheck(old);
  addTest(old);
  g = await gate(old);
  assert.equal(g.refused, "");
  assert.match(g.err, /context check could not run .*; T-1 was filed before this check, so this passes/);
});

test("a task the check refuses is refused with the resolver's message", async (t) => {
  const dir = await broken("T1")(t);
  addTest(dir);
  assert.match((await gate(dir)).refused, /requires unknown or inactive document: convention-gone/);
});
