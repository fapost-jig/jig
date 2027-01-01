// What `jig task red` says of a risk test it never saw red (core/task/redfirst.ts), layer 2: a repository with one task whose
// change holds two risk tests; the record decides which of them gets the reason.

import assert from "node:assert/strict";
import { test } from "node:test";
import { taskRed } from "../src/core/task/redfirst.ts";
import { tmpDir } from "./helpers.ts";
import { commitAll, coreCtx, git, repoOnce, writeFile } from "./kit.ts";

const HINT = "  a red run counts when jig verify --files names exactly one risk test\n";

const project = repoOnce("task-red-words", (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  writeFile(dir, ".ai/config.yaml", "forge: none\ngit.base_branch: main\n");
  writeFile(dir, ".gitignore", ".ai/workspace/\n.ai/runtime/\n");
  commitAll(dir, "init");
  const base = git(dir, "rev-parse", "HEAD").trim();
  git(dir, "checkout", "-q", "-b", "task/T-1");
  writeFile(dir, ".ai/workspace/tasks/T-1/state", `task_id: T-1\nclass: T2\nstatus: active\nbranch: task/T-1\nbase_branch: main\nbase_commit: ${base}\n`);
  writeFile(dir, ".ai/workspace/tasks/T-1/plan.md", "| What can break | Test that shows it |\n|---|---|\n| a | `test/a.test.txt` |\n| b | `test/b.test.txt` |\n");
  writeFile(dir, "test/a.test.txt", "a\n");
  writeFile(dir, "test/b.test.txt", "b\n");
  return dir;
});

test("never red says why a run may not have counted; a recorded red does not get the line", async (t) => {
  const dir = project(t);
  assert.equal(await taskRed(coreCtx(dir), ["T-1"]), `test/a.test.txt: never red\n${HINT}test/b.test.txt: never red\n${HINT}`);
  writeFile(dir, ".ai/workspace/tasks/T-1/red-first", "2027-01-01T00:00:00Z\tred\ttest/a.test.txt\tblob\tchange\tfail\n2027-01-01T00:00:00Z\tgreen\ttest/b.test.txt\tblob\tchange\t-\n");
  assert.equal(await taskRed(coreCtx(dir), ["T-1"]), `test/a.test.txt: red, never green after a code change\ntest/b.test.txt: never red\n${HINT}`);
});
