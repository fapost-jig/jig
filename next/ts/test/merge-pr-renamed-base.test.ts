// `jig task merge-pr` from a branch that renames `git.base_branch` still checks a release's notes against the branch the
// pull request goes into (core/task/basebranch.ts; layer 2).

import assert from "node:assert/strict";
import { test } from "node:test";
import { JigError } from "../src/core/errors.ts";
import { taskMergePr } from "../src/core/task/prdo.ts";
import { git, writeFile } from "./kit.ts";
import { PR, configSet, landBase, rewriteState } from "./land-kit.ts";
import { has } from "./promote-kit.ts";
import { shipRun } from "./ship-kit.ts";

const direct = landBase("direct");

test("merge-pr does not merge a release past its notes because the branch calls the base branch otherwise", async (t) => {
  const dir = await direct(t);
  writeFile(dir, "VERSION", "2.0.0\n");
  configSet(dir, "git.base_branch", "develop");
  git(dir, "add", "VERSION", ".ai/config.yaml");
  git(dir, "commit", "-q", "-m", "raise the version and rename the base branch");
  git(dir, "push", "-q", "origin", "task/T-1");
  rewriteState(dir, (x) => x.replace(/^(created_at:)/m, `pr_url: ${PR}\npr_into: main\n$1`));
  const run = shipRun(t, dir);
  await assert.rejects(
    taskMergePr(run.ctx, ["T-1", "--by", "human"], false, () => undefined, () => undefined),
    (e) => {
      assert.ok(e instanceof JigError && e.code === "notes-stale", String(e));
      has(e.message, "raises the version");
      return true;
    },
  );
  assert.equal(run.stub.mergeArgv, undefined);
});
