// The completion gates of a ship (`shipGates`) that read the review receipt, through the core (convention-test-layers, layer 2).
// Moved from task-receipt.test.ts. The behaviour rests on adr-20261004-a-route-stage-is-proven-by-its-record. One
// ship runs whole, at agent.git commit, to show that the refusal comes before its commit; the rest of a ship is ship-*.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { JigError } from "../src/core/errors.ts";
import { shipGates } from "../src/core/task/actions.ts";
import { taskShip } from "../src/core/task/ship.ts";
import { coreCtx, git, writeFile } from "./kit.ts";
import { append, baseMoves, receiptRepo, setTask } from "./receipt-kit.ts";

test("a ship refuses a receipt gone stale after the knowledge decision, by the change, and commits nothing", async (t) => {
  const dir = await receiptRepo({ reviewed: true })(t);
  assert.equal(await setTask(dir, "status", "ready"), "");
  assert.equal(await setTask(dir, "knowledge_consolidated", "true"), "");
  append(dir, "work.txt", "edited after review\n");
  git(dir, "add", "work.txt");
  writeFile(dir, "msg.txt", "Ship T-1\n\nBody.\n");
  writeFile(dir, ".ai/config.local.yaml", "agent.git: commit\n");
  const head = git(dir, "rev-parse", "HEAD");
  let refused = "";
  try {
    await taskShip(coreCtx(dir), ["T-1", "--message-file", "msg.txt"], dir, () => undefined, () => undefined);
  } catch (e) {
    if (!(e instanceof JigError)) throw e;
    refused = e.message;
  }
  assert.match(refused, /^task ship: review is stale: code changed since review on/);
  assert.equal(git(dir, "rev-parse", "HEAD"), head);
  assert.match(git(dir, "status", "--porcelain", "--", "work.txt"), /^M\s+work\.txt/);
});

test("the ship's gates refuse a receipt gone stale by the knowledge: the convention under the reviewed code was rewritten", async (t) => {
  const dir = await receiptRepo({ convention: true, reviewed: true })(t);
  assert.equal(await setTask(dir, "status", "ready"), "");
  assert.equal(await setTask(dir, "knowledge_consolidated", "true"), "");
  baseMoves(dir, () => append(dir, ".ai/knowledge/rule-work.md", "v2\n"), "the base rewrites the convention");
  writeFile(dir, "msg.txt", "Ship T-1\n\nBody.\n");
  const gate = await shipGates(coreCtx(dir), "T-1");
  assert.match(gate, /review is stale/);
  assert.match(gate, /context/);
});
