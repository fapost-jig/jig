// `jig task start <id> --on-branch` against origin: a branch only there is made here from it, and one behind is fast-forwarded (task
// review-round-on-open-pr; layer 2).

import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { stateGet } from "../src/core/task/read.ts";
import { taskStart } from "../src/core/task/start.ts";
import { coreCtx, git } from "./kit.ts";
import { file, originAhead, originRepo, quiet } from "./adopted-kit.ts";

const repo = originRepo("on-branch-origin");

test("a branch only origin has is made here from it, and one behind origin is fast-forwarded", async (t) => {
  const dir = repo(t);
  git(dir, "branch", "-q", "-D", "finish/x");
  await file(dir, "R-1");
  await taskStart(coreCtx(dir), ["R-1", "--on-branch", "finish/x", "--base", "main"], quiet);
  assert.equal(git(dir, "rev-parse", "HEAD").trim(), git(dir, "rev-parse", "origin/finish/x").trim());
  assert.equal(git(dir, "branch", "--show-current").trim(), "finish/x");

  const behind = repo(t);
  const tip = originAhead(behind);
  await file(behind, "R-2");
  await taskStart(coreCtx(behind), ["R-2", "--on-branch", "finish/x", "--base", "main"], quiet);
  assert.equal(git(behind, "rev-parse", "finish/x").trim(), tip);
  assert.equal(stateGet(coreCtx(behind), "R-2", "base_commit"), tip);

  // Behind, and checked out here: the files are fast-forwarded with it.
  const here = repo(t);
  const there = originAhead(here);
  git(here, "switch", "-q", "finish/x");
  await file(here, "R-3");
  await taskStart(coreCtx(here), ["R-3", "--on-branch", "finish/x", "--base", "main"], quiet);
  assert.equal(git(here, "rev-parse", "HEAD").trim(), there);
  assert.ok(fs.existsSync(`${here}/upstream.txt`));
});
