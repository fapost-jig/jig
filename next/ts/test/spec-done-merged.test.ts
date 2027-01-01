// `jig spec done` of a task whose spec was removed inside a merge commit (core/spec/done.ts; convention-test-layers, layer 2):
// a log that shows no diff for a merge does not see it.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { specDone } from "../src/core/spec/done.ts";
import { commitAll, coreCtx, git, repoOnce, writeFile } from "./kit.ts";
import { makeProject, tmpDir } from "./helpers.ts";

/** Spec x on main; branch `task/T-1` merged main and removed the spec in that merge. T-1 links to x. */
const scene = repoOnce("spec-done-merged", (t) => {
  const dir = makeProject(tmpDir(t), "forge: none\n");
  writeFile(dir, ".gitignore", ".ai/workspace/\n.ai/runtime/\n");
  writeFile(dir, ".ai/specs/x/spec.md", "# X\n");
  writeFile(dir, ".ai/specs/x/roadmap.md", "# Roadmap: x\n\n- [ ] `T-1` — the work\n");
  commitAll(dir, "spec x");
  git(dir, "checkout", "-q", "-b", "task/T-1");
  writeFile(dir, "work.txt", "work\n");
  commitAll(dir, "work");
  git(dir, "checkout", "-q", "main");
  writeFile(dir, "other.txt", "other\n");
  commitAll(dir, "other");
  git(dir, "checkout", "-q", "task/T-1");
  git(dir, "merge", "-q", "--no-ff", "--no-commit", "main");
  git(dir, "rm", "-rq", ".ai/specs/x");
  git(dir, "commit", "-q", "-m", "merge main, the spec goes");
  writeFile(dir, ".ai/workspace/tasks/T-1/task.md", "# T-1\n\nSpec: .ai/specs/x/\n");
  writeFile(dir, ".ai/workspace/tasks/T-1/state", "task_id: T-1\nstatus: active\nbranch: task/T-1\n");
  return dir;
});

test("a spec removed inside a merge is removed here, not missing", async (t) => {
  const dir = scene(t);
  assert.ok(!fs.existsSync(path.join(dir, ".ai", "specs", "x")));
  let out = "";
  await specDone(async () => coreCtx(dir), ["T-1"], { out: (b) => void (out += String(b)), err: () => undefined });
  assert.equal(out, "spec done: .ai/specs/x/ is removed here; nothing to check for T-1\n");
});
