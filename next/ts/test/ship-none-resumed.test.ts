// A ship at `agent.git: none` that leaves a task taken back for a fix says why (fapost-jig/jig#1054): the gates it did not pass,
// which kept `park_resumed_at`. Through the core (convention-test-layers, layer 2). The other refusals at `none` are ship-gates.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { landBase, localSet, rewriteState, stateOf } from "./land-kit.ts";
import { has, lacks } from "./promote-kit.ts";
import { shipRun } from "./ship-kit.ts";
import { writeFile } from "./kit.ts";

test("a ship at none names the gates that keep a task taken back for a fix, and keeps its exit code; one that passes says nothing of them", async (t) => {
  const dir = await landBase("shipped")(t);
  writeFile(dir, "msg.txt", "Ship T-1\n");
  localSet(dir, "agent.git", "none");
  const mark = "park_resumed_at: 2026-11-27T10:00:00Z\n";
  rewriteState(dir, (s) => `${s.replace("knowledge_consolidated: true", "knowledge_consolidated: false")}${mark}`);
  let r = await shipRun(t, dir).ship();
  assert.equal(r.rc, 3, r.all);
  has(r.err, "requires knowledge_consolidated true");
  has(r.err, "T-1 stays taken back for a fix until this passes");
  has(r.err, "agent.git is none");
  has(stateOf(dir), mark);

  rewriteState(dir, (s) => s.replace("knowledge_consolidated: false", "knowledge_consolidated: true"));
  r = await shipRun(t, dir).ship();
  assert.equal(r.rc, 3, r.all);
  lacks(r.err, "stays taken back");
  lacks(stateOf(dir), "park_resumed_at");
});
