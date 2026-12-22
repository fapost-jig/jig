// `diffAcknowledgements` (core/context/diff.ts), what `status ready`'s context check reads
// (adr-20261218-status-ready-waits-for-the-knowledge-the-change-binds): each document the task's change binds with its
// acknowledgement and the stage it was made at, kept for a policy that needs the stage. Through the core
// (convention-test-layers, layer 2).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { diffAcknowledgements } from "../src/core/context/diff.ts";
import { coreCtx } from "./kit.ts";
import { TESTS_DOC, ack, addTest, project } from "./context-ready-kit.ts";

test("diffAcknowledgements gives each tracked document of the change its acknowledgement and the stage it was made at", async (t) => {
  const dir = await project({ cls: "T1" })(t);
  addTest(dir);
  const silent = { out: () => undefined, err: () => undefined };
  // A context of its own for each read: one context is one run, and a run remembers git's answers.
  const row = async () => (await diffAcknowledgements(coreCtx(dir), "T-1", "implement", silent)).find((r) => r.path === TESTS_DOC);
  assert.deepEqual(await row(), { path: TESTS_DOC, reason: "paths: tests/**", ack: "none", ackStage: "" });
  await ack(dir, "design");
  assert.deepEqual(await row(), { path: TESTS_DOC, reason: "paths: tests/**", ack: "current", ackStage: "design" });
  fs.appendFileSync(path.join(dir, TESTS_DOC), "More.\n");
  const stale = await row();
  assert.equal(stale?.ack, "stale");
  assert.equal(stale?.ackStage, "design");
});
