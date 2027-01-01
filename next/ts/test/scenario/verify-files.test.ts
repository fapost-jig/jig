// `--files a b` through the whole CLI (convention-test-layers, layer 3): the run, the red-first record and the metrics
// store are given the same words, so both files are checked and both are recorded. Which words join is
// test/file-words.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { tmpDir } from "../helpers.ts";
import { commitAll, git, readFile, repoOnce, writeFile } from "../kit.ts";
import { jig } from "../task-helpers.ts";
import type { Result } from "../task-helpers.ts";
import { NO_DOCKER_PATH } from "../verify-gate-helpers.ts";

const project = repoOnce("scenario-verify-files", (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  writeFile(dir, ".ai/config.yaml", "forge: none\ngit.base_branch: main\nprofiles: [probe]\n");
  writeFile(dir, ".gitignore", ".ai/workspace/\n.ai/runtime/\n");
  writeFile(dir, ".ai/profiles/generic/profile.yaml", "detect: always\nverifies: nothing\n");
  writeFile(dir, ".ai/profiles/generic/verify.sh", "#!/usr/bin/env bash\nexit 0\n");
  writeFile(dir, ".ai/profiles/probe/profile.yaml", "detect: always\nscope: [changed]\n");
  writeFile(dir, ".ai/profiles/probe/verify.sh", '#!/usr/bin/env bash\n[ -n "${JIG_VERIFY_FILES:-}" ] && sed "s/^/given: /" "$JIG_VERIFY_FILES"\necho "probe: tests: pass"\n');
  writeFile(dir, "src/x.txt", "x\n");
  commitAll(dir, "init");
  const base = git(dir, "rev-parse", "HEAD").trim();
  git(dir, "checkout", "-q", "-b", "task/T-1");
  writeFile(dir, ".ai/workspace/tasks/T-1/state", `task_id: T-1\nclass: T2\nstatus: active\nbranch: task/T-1\nbase_branch: main\nbase_commit: ${base}\n`);
  writeFile(dir, ".ai/workspace/tasks/T-1/plan.md", "| What can break | Test that shows it |\n|---|---|\n| a | `test/a.test.txt` |\n| b | `test/b.test.txt` |\n");
  writeFile(dir, "test/a.test.txt", "a\n");
  writeFile(dir, "test/b.test.txt", "b\n");
  return dir;
});

const run = (dir: string, ...words: string[]): Promise<Result> => jig(dir, words, { env: { PATH: NO_DOCKER_PATH } });

test("verify --files a b checks both files and records a green run for both risk tests", async (t) => {
  const dir = project(t);
  const r = await run(dir, "verify", "--files", "test/a.test.txt", "test/b.test.txt");
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /given: test\/a\.test\.txt\ngiven: test\/b\.test\.txt\n/);
  const record = readFile(dir, ".ai/workspace/tasks/T-1/red-first").split("\n").filter((l) => l !== "");
  assert.deepEqual(record.map((l) => l.split("\t").slice(1, 3).join(" ")), ["green test/a.test.txt", "green test/b.test.txt"]);
});

test("a folder in a spaced list and a spaced acknowledge are refused, and nothing runs or is recorded", async (t) => {
  const dir = project(t);
  const folder = await run(dir, "verify", "--files", "test/a.test.txt", "src");
  assert.equal(folder.code, 1, folder.out);
  assert.match(folder.err, /src is a folder/);
  assert.equal(folder.out, "");
  assert.equal(fs.existsSync(path.join(dir, ".ai/workspace/tasks/T-1/red-first")), false);
  const ack = await run(dir, "context", "acknowledge", "--task", "T-1", "--files", ".ai/config.yaml", "src/x.txt");
  assert.equal(ack.code, 1, ack.out);
  assert.match(ack.err, /comma-separated/);
  assert.equal(fs.existsSync(path.join(dir, ".ai/workspace/tasks/T-1/context")), false);
  // From below the root a shell expands a pattern to paths the root does not know.
  const below = await run(path.join(dir, "src"), "context", "--no-task", "--files", "x.txt", "y.txt");
  assert.equal(below.code, 1, below.out);
  assert.match(below.err, /x\.txt is relative to the current directory/);
  // One word and a comma list are no different: a pattern may match one file.
  for (const words of [["context", "--no-task", "--files", "x.txt"], ["verify", "--files", "x.txt,y.txt"]]) {
    const one = await run(path.join(dir, "src"), ...words);
    assert.equal(one.code, 1, one.out);
    assert.match(one.err, /x\.txt is relative to the current directory: --files takes paths from the repository's root/);
  }
  // A refusal names the whole command.
  const changes = await run(dir, "task", "changes", "T-1", "--base", "main", "--files", "test/a.test.txt", "src");
  assert.equal(changes.code, 1, changes.out);
  assert.match(changes.err, /task changes: src is a folder/);
});
