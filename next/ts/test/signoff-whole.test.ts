// A whole T3 route from end to end through the core: the design, the gate, the architecture review signed after them, then
// `status ready` and the knowledge decision. Each record the route can miss is in signoff-route.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { taskGate } from "../src/core/task/gate.ts";
import { taskNew } from "../src/core/task/new.ts";
import { taskStart } from "../src/core/task/start.ts";
import { receiptKey, setTask, sign, stateValue } from "./receipt-kit.ts";
import { coreCtx, git, writeFile } from "./kit.ts";
import { makeProject, tmpDir } from "./helpers.ts";

const quiet = (): void => undefined;

test("a T3 passes ready and the knowledge decision once its design is approved and its architecture is reviewed", async (t) => {
  const dir = makeProject(tmpDir(t), "git.base_branch: main\n");
  writeFile(dir, ".gitignore", ".ai/workspace/\n.ai/runtime/\n.ai/config.local.yaml\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "config");
  await taskNew(coreCtx(dir), ["T-1", "--class", "T3", "--goal", "The goal."], async () => "", quiet);
  await taskStart(coreCtx(dir), ["T-1"], quiet);
  writeFile(dir, ".ai/workspace/tasks/T-1/design.md", "design\n");
  await taskGate(coreCtx(dir), ["T-1", "approved"], quiet);
  const receipt = await sign(dir, "architecture-review");
  assert.equal(receipt.code, 0, receipt.err);
  // A later review does not erase the architecture review: the receipt remembers every stage it was written for.
  const again = await sign(dir, "review");
  assert.equal(again.code, 0, again.err);
  assert.equal(receiptKey(dir, "stage"), "review");
  assert.equal(receiptKey(dir, "stages"), "architecture-review,review");

  assert.equal(await setTask(dir, "status", "ready"), "");
  assert.equal(await setTask(dir, "knowledge_consolidated", "true"), "");
  assert.equal(stateValue(dir, "knowledge_consolidated"), "true");
});
