// `status ready`'s context check (adr-20261218-status-ready-waits-for-the-knowledge-the-change-binds) when there is no
// change to judge: a branch checked out nowhere skips the check with a warning; a project with nothing to read says nothing.
// Through the core (convention-test-layers, layer 2); where a change is judged is context-ready-gate-worktree.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { git } from "./kit.ts";
import { addTest, gate, project } from "./context-ready-kit.ts";

test("a branch checked out nowhere skips the check with a warning; a project with nothing to read says nothing", async (t) => {
  const dir = await project({ cls: "T1" })(t);
  addTest(dir);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "the task's test");
  git(dir, "checkout", "-q", "main");
  const g = await gate(dir);
  assert.equal(g.refused, "");
  assert.match(g.err, /jig: warning: task set: context check skipped: task\/T-1 is checked out nowhere/);

  const bare = await project({ cls: "T1", knowledge: "none" })(t);
  addTest(bare);
  assert.deepEqual(await gate(bare), { refused: "", err: "" });
});
