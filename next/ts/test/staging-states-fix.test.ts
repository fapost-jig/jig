// A fix of a task after staging has the task by a squash (convention-test-layers, layer 2; `stagingStates` and `judgePromotion`
// by content): a fix of whitespace alone, a fix squashed too, the same edit at another place of the file, before the squash and
// after it. Every history here is made in one second: no time says that a fix came after the squash. What looks different and
// is the task's work is staging-states-again.test.ts, the plain fix staging-states-squash.test.ts. Moved from
// staging-content.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { Hist, has, judged, judgedRefusal, promoteBase, stanzas, stateOnStaging } from "./promote-kit.ts";

const base = promoteBase("git");
const SECOND = { "two.txt": "first\nsecond\n" };
const FIXED = { "two.txt": "first\nsecond\nfix\n" };

const squashedTask = (): Hist => new Hist().atOnce().task("T-2", "two.txt", "first").commit("task/T-2", "Second of T-2", SECOND).commit("staging", "T-2 (#2)", SECOND);

test("a fix that only changes whitespace is still a fix to test", async (t) => {
  const dir = await base(t);
  squashedTask().commit("task/T-2", "Fix after the test", { "two.txt": "first\n  second\n" }).apply(dir);
  const r = await judgedRefusal(dir, { id: "T-2" });
  assert.equal(r.code, "behind-staging");
  has(r.message, "Fix after the test");
});

test("the fix squashed into staging too puts the task on staging again", async (t) => {
  const dir = await base(t);
  squashedTask().commit("task/T-2", "Fix after the test", FIXED).commit("staging", "Fix of T-2 (#3)", FIXED).colleague("staging", "other.txt", "staging moves on").apply(dir);
  assert.equal((await judged(dir, { id: "T-2" })).j.kind, "ok");
});

/** Staging has the file of two stanzas from main, and T-2 changes the first. */
const oneStanza = (): Hist =>
  new Hist().atOnce().colleague("main", "conf.txt", stanzas("5", "5")).mergeIn("staging", "main", "Merge main").task("T-2", "conf.txt", stanzas("30", "5"));
const FIRST_SQUASHED = { "conf.txt": `${stanzas("30", "5")}\n` };
const BOTH = { "conf.txt": `${stanzas("30", "30")}\n` };

test("the same edit at another place of the file is a fix to test", async (t) => {
  const dir = await base(t);
  oneStanza().commit("staging", "T-2 (#2)", FIRST_SQUASHED).commit("task/T-2", "The second stanza too", BOTH).apply(dir);
  const r = await judgedRefusal(dir, { id: "T-2" });
  assert.equal(r.code, "behind-staging");
  has(r.message, "The second stanza too");
});

test("the same edit at another place, committed before the squash of the first was made, is a fix to test", async (t) => {
  const dir = await base(t);
  oneStanza().commit("task/T-2", "The second stanza too", BOTH).commit("staging", "T-2 (#2)", FIRST_SQUASHED).apply(dir);
  assert.equal(await stateOnStaging(dir), "behind");
});
