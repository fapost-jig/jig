// A round on the branch of an item's pull request into an epic is an item like any other for the audit of the epic: it covers
// the commits it made since it took the branch (`base_commit`..`shipped_head`) and no earlier one (task review-round-on-open-pr; layer 2).

import assert from "node:assert/strict";
import { test } from "node:test";
import { epicReviewGaps } from "../src/core/task/epic-audit.ts";
import { taskStart } from "../src/core/task/start.ts";
import { coreCtx, git, writeFile } from "./kit.ts";
import { addState, file, quiet, roundRepo } from "./adopted-kit.ts";

const repo = roundRepo("epic-audit-adopted");

test("the commits a round made are covered by its route; the pull request's earlier commit is still a gap", async (t) => {
  const dir = repo(t);
  // finish/x plays the epic here; the item's branch is cut from it and has one commit of the pull request.
  git(dir, "switch", "-q", "-c", "task/item", "finish/x");
  writeFile(dir, "item.txt", "the item\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "item work");
  const earlier = git(dir, "rev-parse", "HEAD").trim();
  git(dir, "switch", "-q", "main");
  await file(dir, "R-1", "T0");
  await taskStart(coreCtx(dir), ["R-1", "--on-branch", "task/item", "--base", "finish/x"], quiet);
  writeFile(dir, "fix.txt", "fix\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "round fix");
  const fix = git(dir, "rev-parse", "HEAD").trim();
  addState(dir, "R-1", "status: ready", "knowledge_consolidated: true", `shipped_head: ${fix}`);
  git(dir, "switch", "-q", "finish/x");
  git(dir, "merge", "-q", "--no-ff", "-m", "Merge the item", "task/item");
  const gaps = await epicReviewGaps(coreCtx(dir), "finish/x", "HEAD", "main");
  const shas = gaps.commits.map((c) => c.sha);
  assert.ok(!shas.includes(fix), "the round's own commit is covered");
  assert.ok(shas.includes(earlier), "the commit taken with the branch is nobody's");
  assert.deepEqual(gaps.items, []);
});
