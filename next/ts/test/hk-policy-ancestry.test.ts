// Moved from tests/housekeeping.t.sh (v0.51.2), task bash-tests-to-ts-5, block HK1: what a run says of a task whose work
// reached the base by ancestry (every merge shape, a branch only a forge could place, a deleted branch), and what it keeps
// of a closed task that never started: the doubts that make its workspace stay. `jig housekeeping` runs in-process on a
// project in a real git repository, the forge answered from a table.

import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { git, writeFile } from "./task-helpers.ts";
import { PINNED_DAY, exists } from "./fixture-helpers.ts";
import { githubForge, hkMergeProject, hkPlainProject, housekeeping, fixtureTask, outOf, runtimePath, taskPath } from "./hk-policy-helpers.ts";
import { setConfig } from "./config-helpers.ts";

test("the ancestry tier detects every merge shape: fast-forward, merge commit, squash and rebase", async (t) => {
  const dir = hkMergeProject(t);
  fixtureTask(dir, "ff", "ff-merged", "consolidated");
  fixtureTask(dir, "mc", "commit-merged", "consolidated");
  fixtureTask(dir, "sq", "squash-merged", "consolidated");
  fixtureTask(dir, "rb", "rebase-merged", "consolidated");

  const r = await housekeeping(dir, ["--dry-run", "--verbose"]);
  assert.equal(r.code, 0, outOf(r));
  const out = outOf(r);
  assert.ok(out.includes("ff status=consolidated remote=merged via=ancestry action=would-purge"), out);
  assert.ok(out.includes("mc status=consolidated remote=merged via=ancestry action=would-purge"), out);
  assert.ok(out.includes("sq status=consolidated remote=merged via=ancestry action=would-purge"), out);
  assert.ok(out.includes("rb status=consolidated remote=merged via=ancestry action=would-purge"), out);
});

test("an unmerged branch is unknown to the ancestry tier, never open", async (t) => {
  // The ancestry tier answers "landed" or "cannot tell"; only a forge knows about pull requests.
  const dir = hkMergeProject(t);
  fixtureTask(dir, "op", "still-open", "consolidated");

  const out = outOf(await housekeeping(dir, ["--dry-run", "--verbose"]));
  assert.ok(out.includes("op status=consolidated remote=unknown via=none action=preserve"), out);
  assert.ok(!out.includes("remote=open"), out);
});

test("a deleted branch is unknown, not merged, and its workspace stays", async (t) => {
  // `gone-merged` really was squash-merged, but its branch is gone: there is no tip to compare, and a guess would delete a
  // workspace on the strength of a missing ref.
  const dir = hkMergeProject(t);
  fixtureTask(dir, "gone", "gone-merged", "consolidated");

  const out = outOf(await housekeeping(dir, ["--verbose"]));
  assert.ok(out.includes("gone status=consolidated remote=unknown via=none action=preserve"), out);
  assert.ok(fs.existsSync(taskPath(dir, "gone")));
});

test("a branch recorded as detached is unknown", async (t) => {
  const dir = hkPlainProject(t);
  fixtureTask(dir, "det", "detached", "consolidated");

  const out = outOf(await housekeeping(dir, ["--verbose"]));
  assert.ok(out.includes("det status=consolidated remote=unknown via=none action=preserve"), out);
  assert.ok(fs.existsSync(taskPath(dir, "det")));
});

test("a closed task that never started is purged", async (t) => {
  const dir = hkPlainProject(t);
  fixtureTask(dir, "never", "", "consolidated");

  const r = await housekeeping(dir, ["--verbose"]);
  const out = outOf(r);
  assert.equal(r.code, 0, out);
  assert.ok(out.includes("never status=consolidated remote=unknown via=none action=purge"), out);
  assert.ok(!fs.existsSync(taskPath(dir, "never")));
  assert.ok(exists(dir, `.ai/runtime/trash/${PINNED_DAY}/never/state`));
  assert.ok(out.includes("removed (1):"), out);
  assert.ok(!out.includes("kept, cannot tell"), out);
  assert.ok(fs.readFileSync(runtimePath(dir, "housekeeping.log"), "utf8").includes("action=purge"));
});

test("a closed task that never started but holds a commit message is kept", async (t) => {
  // A task that ran without `jig task start` before its commit: the commit message in the workspace says the change may
  // not have landed.
  const dir = hkPlainProject(t);
  fixtureTask(dir, "unshipped", "", "consolidated");
  writeFile(dir, ".ai/workspace/tasks/unshipped/commit-message.md", "Add a thing\n");

  const out = outOf(await housekeeping(dir, ["--verbose"]));
  assert.ok(out.includes("unshipped status=consolidated remote=unknown via=none action=preserve"), out);
  assert.ok(out.includes("  never started, but it holds a commit message, so its change may not have landed: unshipped"), out);
  assert.ok(fs.existsSync(taskPath(dir, "unshipped")));
});

test("a closed task named by an unchecked roadmap item is kept, and one named by a checked item is purged", async (t) => {
  const dir = hkPlainProject(t);
  writeFile(dir, ".ai/specs/s/roadmap.md", "- [ ] `rm-task` — text\n- [x] `done-task` — text\n");
  fixtureTask(dir, "rm-task", "", "consolidated");
  fixtureTask(dir, "done-task", "", "consolidated");
  writeFile(dir, ".ai/workspace/tasks/rm-task/task.md", "Spec: .ai/specs/s/\n");
  writeFile(dir, ".ai/workspace/tasks/done-task/task.md", "Spec: .ai/specs/s/\n");

  const out = outOf(await housekeeping(dir, ["--verbose"]));
  assert.ok(out.includes("  never started, but its roadmap item in s is not checked: rm-task"), out);
  assert.ok(fs.existsSync(taskPath(dir, "rm-task")));
  assert.ok(out.includes("done-task status=consolidated remote=unknown via=none action=purge"), out);
  assert.ok(!fs.existsSync(taskPath(dir, "done-task")));
});

test("a closed task linked to a spec missing here is kept", async (t) => {
  const dir = hkPlainProject(t);
  fixtureTask(dir, "linked", "", "consolidated");
  writeFile(dir, ".ai/workspace/tasks/linked/task.md", "Spec: .ai/specs/elsewhere/\n");

  const out = outOf(await housekeeping(dir, ["--verbose"]));
  assert.ok(out.includes("  never started, but its spec elsewhere is not in this checkout: linked"), out);
  assert.ok(fs.existsSync(taskPath(dir, "linked")));
});

test("a closed task with two spec links is kept", async (t) => {
  // Which roadmap names it would be a guess: a doubt, so it stays.
  const dir = hkPlainProject(t);
  fixtureTask(dir, "twice", "", "consolidated");
  writeFile(dir, ".ai/workspace/tasks/twice/task.md", "Spec: .ai/specs/a/\nSpec: .ai/specs/b/\n");

  const out = outOf(await housekeeping(dir, ["--verbose"]));
  assert.ok(out.includes("  never started, but its task.md does not link to one readable spec: twice"), out);
  assert.ok(fs.existsSync(taskPath(dir, "twice")));
});

test("a closed task named only on an open epic's roadmap is kept", async (t) => {
  // `spec plan` reads a spec with an open epic from the epic's ref; the copy in this checkout may not name the task yet.
  const dir = hkPlainProject(t);
  git(dir, "checkout", "-q", "-b", "epic/s");
  writeFile(dir, ".ai/specs/s/roadmap.md", "Epic: epic/s\n\n- [ ] `ep-task` — text\n");
  git(dir, "add", "-f", ".ai/specs/s/roadmap.md");
  git(dir, "commit", "-q", "-m", "roadmap on the epic");
  git(dir, "checkout", "-q", "-");
  writeFile(dir, ".ai/specs/s/roadmap.md", "Epic: epic/s\n\n- [ ] text\n");
  fixtureTask(dir, "ep-task", "", "consolidated");
  writeFile(dir, ".ai/workspace/tasks/ep-task/task.md", "Spec: .ai/specs/s/\n");

  const out = outOf(await housekeeping(dir, ["--verbose"]));
  assert.ok(out.includes("  never started, but its roadmap item in s is not checked: ep-task"), out);
  assert.ok(fs.existsSync(taskPath(dir, "ep-task")));
});

test("a closed task of a spec whose epic is not here is kept", async (t) => {
  const dir = hkPlainProject(t);
  writeFile(dir, ".ai/specs/s/roadmap.md", "Epic: epic/gone\n\n- [ ] text\n");
  fixtureTask(dir, "far", "", "consolidated");
  writeFile(dir, ".ai/workspace/tasks/far/task.md", "Spec: .ai/specs/s/\n");

  const out = outOf(await housekeeping(dir, ["--verbose"]));
  assert.ok(out.includes("  never started, but the epic of its spec s is not here to read its roadmap from: far"), out);
  assert.ok(fs.existsSync(taskPath(dir, "far")));
});

test("a closed task that never started is kept when the branch template has no id", async (t) => {
  const dir = hkPlainProject(t);
  setConfig(dir, "git.branch_template", "work");
  fixtureTask(dir, "nameless", "", "consolidated");

  const out = outOf(await housekeeping(dir, ["--verbose"]));
  assert.ok(out.includes("  never started, but git.branch_template names no branch for it: nameless"), out);
  assert.ok(fs.existsSync(taskPath(dir, "nameless")));
});

test("a closed task with no branch recorded but a template branch that exists is kept", async (t) => {
  // No `branch:` key, but a branch named by the template exists: something was started, so its landing is unknown.
  const dir = hkPlainProject(t);
  git(dir, "branch", "task/started");
  fixtureTask(dir, "started", "", "consolidated");

  const out = outOf(await housekeeping(dir, ["--verbose"]));
  assert.ok(out.includes("started status=consolidated remote=unknown via=none action=preserve"), out);
  assert.ok(out.includes("  never started, but its branch task/started exists: started"), out);
  assert.ok(fs.existsSync(taskPath(dir, "started")));
});

test("a closed task with a pull request from its template branch is kept", async (t) => {
  // No ref anywhere, but the forge knows a pull request from the template branch: the work was started and shipped from
  // elsewhere.
  const dir = hkPlainProject(t);
  const { o } = githubForge(t, dir, ["task/shipped", "main", "OPEN"]);
  fixtureTask(dir, "shipped", "", "consolidated");

  const out = outOf(await housekeeping(dir, ["--verbose"], o));
  assert.ok(out.includes("shipped status=consolidated remote=unknown via=none action=preserve"), out);
  assert.ok(out.includes("  never started, but a pull request from task/shipped exists: shipped"), out);
  assert.ok(fs.existsSync(taskPath(dir, "shipped")));
});

test("a closed task with a pull request into another base is kept", async (t) => {
  // A pull request from the template branch counts whatever its base and state.
  const dir = hkPlainProject(t);
  const { o } = githubForge(t, dir, ["task/elsewhere", "epic/other", "CLOSED"]);
  fixtureTask(dir, "elsewhere", "", "consolidated");

  const out = outOf(await housekeeping(dir, ["--verbose"], o));
  assert.ok(out.includes("elsewhere status=consolidated remote=unknown via=none action=preserve"), out);
  assert.ok(out.includes("  never started, but a pull request from task/elsewhere exists: elsewhere"), out);
  assert.ok(fs.existsSync(taskPath(dir, "elsewhere")));
});

test("a closed task that never started is kept when the forge does not answer", async (t) => {
  // A forge that failed has not said there is no pull request.
  const dir = hkPlainProject(t);
  const { o } = githubForge(t, dir, "failing");
  fixtureTask(dir, "never", "", "consolidated");

  const out = outOf(await housekeeping(dir, ["--verbose"], o));
  assert.ok(out.includes("never status=consolidated remote=unknown via=none action=preserve"), out);
  assert.ok(out.includes("the forge did not answer whether task/never had a pull request: never"), out);
  assert.ok(fs.existsSync(taskPath(dir, "never")));
});

test("a closed triage task stays while its source is here", async (t) => {
  // The source's next ship reads the triage workspace to hand its findings over only once.
  const dir = hkPlainProject(t);
  fixtureTask(dir, "src", "no-such-branch", "active");
  fixtureTask(dir, "src-findings", "", "consolidated", "triage_of:src");
  fixtureTask(dir, "gone-findings", "", "consolidated", "triage_of:gone");

  const out = outOf(await housekeeping(dir, ["--verbose"]));
  assert.ok(out.includes("src-findings status=consolidated remote=unknown via=none action=preserve"), out);
  assert.ok(out.includes("  triage of src, kept while src is here: src-findings"), out);
  assert.ok(fs.existsSync(taskPath(dir, "src-findings")));
  assert.ok(out.includes("gone-findings status=consolidated remote=unknown via=none action=purge"), out);
  assert.ok(!fs.existsSync(taskPath(dir, "gone-findings")));
});
