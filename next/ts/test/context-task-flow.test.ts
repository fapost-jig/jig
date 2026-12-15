// `jig context` driven by real tasks and a real repository: the task the call resolves (named, or the one on the
// current branch), the domains it takes from the task's state, the workspace it lists, and the files it derives from git
// (committed, staged, unstaged, untracked; the task's own base; a base branch that is gone).
//
// Moved from tests/context.t.sh (task bash-tests-to-ts-7): domains_*, workspace_*, resolves_task_via_current_branch,
// no_current_task_*, task_explicit_*, ambiguous_*, paused_task_*, git_derived_*, git_missing_base_branch_*,
// includes_staged_files_without_base_branch. Rests on ADR-0014 (the context command), ADR-0039 (a task's own base)
// and ADR-20261209 (the port is `jig`). The tasks are filed and started by the port's own `jig task`.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { context, git, jigRepo, labelled, put, rawDoc } from "./context-project-helpers.ts";
import { ok } from "./task-helpers.ts";

const ADR = ["id: adr-0007-x", "type: adr", "status: accepted", "date: 2026-01-01", "domains: [triggers]"];
const MATCHED = "matched:   .ai/knowledge/adr/0007-x.md  (domains: triggers)";

test("domains: given, taken from the task's state, overridden by an explicit list, and none means no domain match", async (t) => {
  const dir = jigRepo(t);
  rawDoc(dir, "adr/0007-x.md", ...ADR);
  const explicit = await context(dir, ["--domains", "triggers"]);
  assert.equal(explicit.code, 0, explicit.err);
  assert.ok(labelled(explicit.out, "matched").includes(MATCHED), explicit.out);
  assert.doesNotMatch((await context(dir, [])).out, /0007-x\.md/);
  await ok(dir, ["task", "new", "T-1", "--domains", "triggers,flow"]);
  await ok(dir, ["task", "new", "T-2", "--domains", "other"]);
  const fromTask = await context(dir, ["--task", "T-1"]);
  assert.equal(fromTask.code, 0, fromTask.err);
  assert.ok(labelled(fromTask.out, "matched").includes(MATCHED), fromTask.out);
  assert.doesNotMatch((await context(dir, ["--task", "T-2"])).out, /0007-x\.md/);
  const override = await context(dir, ["--task", "T-2", "--domains", "triggers"]);
  assert.ok(labelled(override.out, "matched").includes(MATCHED), override.out);
});

test("the task is the one on the current branch; none there is silent; --task wins; unknown ones die", async (t) => {
  const dir = jigRepo(t);
  await ok(dir, ["task", "new", "T-1"]);
  await ok(dir, ["task", "start", "T-1"]);
  const onBranch = await context(dir, []);
  assert.equal(onBranch.code, 0, onBranch.err);
  assert.ok(labelled(onBranch.out, "workspace").includes("workspace: .ai/workspace/tasks/T-1/task.md"), onBranch.out);
  git(dir, "checkout", "-q", "-b", "other");
  const none = await context(dir, []);
  assert.deepEqual([none.code, none.err], [0, ""]);
  assert.deepEqual(labelled(none.out, "workspace"), []);
  await ok(dir, ["task", "new", "T-2"]);
  const named = await context(dir, ["--task", "T-1"]);
  assert.deepEqual(labelled(named.out, "workspace"), ["workspace: .ai/workspace/tasks/T-1/task.md"]);
  const unknown = await context(dir, ["--task", "NOPE"]);
  assert.deepEqual([unknown.code, unknown.out, unknown.err], [1, "", "jig: error: context: unknown task: NOPE\n"]);
});

test("two tasks started on one branch: no workspace, both listed on stderr, exit 0; --task still works; a paused one leaves the other", async (t) => {
  const dir = jigRepo(t, "git.base_branch: main\ngit.branch_per_task: false\n");
  for (const id of ["T-1", "T-2"]) {
    await ok(dir, ["task", "new", id]);
    await ok(dir, ["task", "start", id]);
  }
  const both = await context(dir, []);
  assert.equal(both.code, 0, both.err);
  assert.deepEqual(labelled(both.out, "workspace"), []);
  assert.match(both.err, /^T-1 {2}\S+/m);
  assert.match(both.err, /^T-2 {2}\S+/m);
  const named = await context(dir, ["--task", "T-1"]);
  assert.deepEqual(labelled(named.out, "workspace"), ["workspace: .ai/workspace/tasks/T-1/task.md"]);
  // T-1 would win a tie by id, so pausing it is what proves the exclusion
  fs.appendFileSync(path.join(dir, ".ai/workspace/tasks/T-1/state"), "paused: true\n");
  const one = await context(dir, []);
  assert.deepEqual(labelled(one.out, "workspace"), ["workspace: .ai/workspace/tasks/T-2/task.md"]);
  assert.equal(one.err, "");
});

test("the workspace lists task.md by default, then the artifacts that exist in their fixed order; none without a task", async (t) => {
  const dir = jigRepo(t);
  assert.deepEqual(labelled((await context(dir, [])).out, "workspace"), []);
  await ok(dir, ["task", "new", "T-1"]);
  assert.deepEqual(labelled((await context(dir, ["--task", "T-1"])).out, "workspace"), ["workspace: .ai/workspace/tasks/T-1/task.md"]);
  for (const f of ["verification", "plan", "discovery"]) put(dir, `.ai/workspace/tasks/T-1/${f}.md`, `# ${f}\n`);
  const r = await context(dir, ["--task", "T-1"]);
  assert.deepEqual(
    labelled(r.out, "workspace").map((l) => l.replace("workspace: .ai/workspace/tasks/T-1/", "")),
    ["task.md", "discovery.md", "plan.md", "verification.md"],
  );
  assert.doesNotMatch(r.out, /spec\.md|design\.md|review\.md/);
});

test("git-derived files are the union of committed, staged, unstaged and untracked changes", async (t) => {
  const dir = jigRepo(t);
  for (const [n, p] of [["committed", "committed.php"], ["modified", "README.md"], ["untracked", "new.php"], ["staged", "staged.php"]] as const) {
    rawDoc(dir, `features/${n}.md`, `id: feature-${n}`, "type: feature", "status: active", "paths:", `  - "${p}"`);
  }
  put(dir, "README.md", "r\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "docs");
  git(dir, "checkout", "-q", "-b", "feature");
  put(dir, "committed.php", "<?php\n");
  git(dir, "add", "committed.php");
  git(dir, "commit", "-q", "-m", "add committed.php");
  fs.appendFileSync(path.join(dir, "README.md"), "unstaged change\n");
  put(dir, "new.php", "<?php\n");
  put(dir, "staged.php", "<?php\n");
  git(dir, "add", "staged.php");
  const r = await context(dir, ["--format", "paths"]);
  assert.equal(r.code, 0, r.err);
  for (const n of ["committed", "modified", "untracked", "staged"]) assert.ok(r.out.split("\n").includes(`.ai/knowledge/features/${n}.md`), `${n}: ${r.out}`);
});

test("a base branch that is gone: only the working tree is read, and staged files still count", async (t) => {
  const dir = jigRepo(t, "git.base_branch: does-not-exist\n");
  rawDoc(dir, "features/committed.md", "id: feature-committed", "type: feature", "status: active", "paths:", '  - "committed.php"');
  rawDoc(dir, "features/untracked.md", "id: feature-untracked", "type: feature", "status: active", "paths:", '  - "new.php"');
  rawDoc(dir, "features/flow.md", "id: feature-flow", "type: feature", "status: active", 'paths: ["src/Flow/**"]');
  git(dir, "checkout", "-q", "-b", "feature");
  put(dir, "committed.php", "<?php\n");
  git(dir, "add", "committed.php");
  git(dir, "commit", "-q", "-m", "add committed.php");
  put(dir, "new.php", "<?php\n");
  put(dir, "src/Flow/A.php", "x\n");
  git(dir, "add", "src/Flow/A.php");
  const r = await context(dir, ["--format", "paths"]);
  assert.equal(r.code, 0, r.err);
  // committed.php is reachable only through the merge-base diff, which a missing base skips
  assert.doesNotMatch(r.out, /committed\.md/);
  assert.match(r.out, /features\/untracked\.md/);
  assert.match(r.out, /features\/flow\.md/);
});

test("a task cut from an epic branch sees its own commits and not the epic's; with no task named the configured base answers", async (t) => {
  const dir = jigRepo(t);
  rawDoc(dir, "features/epiconly.md", "id: feature-epiconly", "type: feature", "status: active", "paths:", '  - "epic.php"');
  rawDoc(dir, "features/ownonly.md", "id: feature-ownonly", "type: feature", "status: active", "paths:", '  - "own.php"');
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "docs");
  git(dir, "checkout", "-q", "-b", "epic/x");
  put(dir, "epic.php", "<?php\n");
  git(dir, "add", "epic.php");
  git(dir, "commit", "-q", "-m", "epic work");
  git(dir, "checkout", "-q", "-b", "task/kt", "epic/x");
  put(dir, "own.php", "<?php\n");
  git(dir, "add", "own.php");
  git(dir, "commit", "-q", "-m", "own work");
  await ok(dir, ["task", "new", "T-1"]);
  fs.appendFileSync(path.join(dir, ".ai/workspace/tasks/T-1/state"), "base_branch: epic/x\n");
  const own = await context(dir, ["--task", "T-1", "--format", "paths"]);
  assert.equal(own.code, 0, own.err);
  assert.match(own.out, /ownonly\.md/);
  assert.doesNotMatch(own.out, /epiconly\.md/);
  const bare = await context(dir, ["--format", "paths"]);
  assert.match(bare.out, /ownonly\.md/);
  assert.match(bare.out, /epiconly\.md/);
});
