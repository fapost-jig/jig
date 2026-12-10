// `jig task promote`, the second half: a merged branch of another task and where a branch was cut, several tasks and
// `--all`, the switch-off of auto-merge and GitLab's other paths, and a person's promotion (`--by human`,
// adr-20261114-a-persons-pull-request-action-does-not-read-agent-git). Moved from tests/promote.t.sh (task
// bash-tests-to-ts-2). The first half is task-promote.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";
import { errorCode, gitFailsOn, Promo, useTemplate } from "./task-promote-helpers.ts";

useTemplate({ before, after });

const PR7 = "https://github.com/example/example/pull/7";
const PR5 = "https://github.com/example/example/pull/5";
const PR3 = "https://github.com/example/example/pull/3";
const MR99 = "https://gitlab.example/example/example/-/merge_requests/99";
const MR98 = "https://gitlab.example/example/example/-/merge_requests/98";

const has = (text: string, part: string): void => assert.ok(text.includes(part), `expected "${part}" in:\n${text}`);
const lacks = (text: string, part: string): void => assert.ok(!text.includes(part), `did not expect "${part}" in:\n${text}`);

/** A refusal to say: the run exits 1 and names `part`. */
function refused(r: { code: number; all: string }, ...parts: string[]): void {
  assert.equal(r.code, 1, r.all);
  for (const p of parts) has(r.all, p);
}

// --- a merged branch of another task (decided by the person, 2026-11-11) ----------------------------------------------

test("promote: takes a merged clean task branch with a warning", async (t) => {
  const p = Promo.copy(t);
  await p.mergeDep();
  const m = p.short("task/T-1");
  const r = await p.run("task", "promote", "T-1");
  assert.equal(r.code, 0, r.all);
  has(r.all, `task promote: warning: T-1 carries task/T-2 (merged at ${m}); it reaches main with this task`);
  has(p.stub.createBody as string, `- T-1 carries task/T-2 (merged at ${m}); it reaches main with this task`);
  has(r.all, `pr ${PR7}`);
});

// A task branch cut straight from another task's branch, with no merge: that task's work reaches main with it, and is named.
test("promote: names a task branch it is cut from", async (t) => {
  const p = Promo.copy(t);
  p.git("checkout", "-q", "-b", "task/T-2", "task/T-1");
  p.commit("two.txt", "two", "Work of T-2");
  p.land("T-2");
  const m = p.short("task/T-1");
  const r = await p.run("task", "promote", "T-2");
  assert.equal(r.code, 0, r.all);
  has(r.all, `task promote: warning: T-2 carries task/T-1 (cut from it at ${m}); it reaches main with this task`);
  has(p.stub.createBody as string, `- T-2 carries task/T-1 (cut from it at ${m})`);
});

// Its commits go to main with the task, so each must be in the tested commit.
test("promote: judges a merged task branch as its own commits", async (t) => {
  const p = Promo.copy(t);
  const tested = p.rev("origin/staging");
  await p.task("T-2", "two.txt", "work of T-2");
  p.git("checkout", "-q", "task/T-1");
  p.git("merge", "-q", "--no-ff", "-m", "Merge task/T-2 into task/T-1", "task/T-2");
  p.git("push", "-q", "origin", "task/T-1");
  p.land("T-1");
  const r = await p.run("task", "promote", "T-1", "--commit", tested);
  refused(r, "has commit(s) of its own that the tested commit", "Work of T-2");
  assert.equal(p.stub.createArgv, undefined);
});

test("promote: refuses a merged task branch that carries staging", async (t) => {
  const p = Promo.copy(t);
  await p.task("T-3", "three.txt", "work of T-3");
  p.land("T-3");
  await p.task("T-2", "two.txt", "work of T-2");
  p.git("merge", "-q", "--no-ff", "-m", "Merge staging into task/T-2", "origin/staging");
  p.git("push", "-q", "origin", "task/T-2");
  p.land("T-2");
  p.git("checkout", "-q", "task/T-1");
  p.git("merge", "-q", "--no-ff", "-m", "Merge task/T-2 into task/T-1", "task/T-2");
  p.git("push", "-q", "origin", "task/T-1");
  p.land("T-1");
  const r = await p.run("task", "promote", "T-1");
  refused(r, "a merge of staging into task/T-2", `a merge of task/T-2 into task/T-1 (${p.short("task/T-1")}), which carries the above`);
  assert.equal(p.stub.createArgv, undefined);
});

test("promote: refuses a merged feature branch", async (t) => {
  const p = Promo.copy(t);
  p.git("checkout", "-q", "-b", "feature/x", "main");
  p.commit("f.txt", "f", "Feature work");
  p.git("push", "-q", "origin", "feature/x");
  p.git("checkout", "-q", "staging");
  p.git("merge", "-q", "--no-ff", "-m", "Land feature/x", "feature/x");
  p.git("push", "-q", "origin", "staging");
  p.git("checkout", "-q", "task/T-1");
  p.git("merge", "-q", "--no-ff", "-m", "Merge feature/x into task/T-1", "feature/x");
  p.git("push", "-q", "origin", "task/T-1");
  p.land("T-1");
  const r = await p.run("task", "promote", "T-1");
  refused(r, `a merge of feature/x into task/T-1 (${p.short("task/T-1")})`);
  assert.equal(p.stub.createArgv, undefined);
});

// Autopilot never promotes, on a runner too.
test("promote: refuses a task on autopilot on a ci runner", async (t) => {
  const p = Promo.copy(t);
  p.rewriteState("T-1", (x) => `${x}autopilot: on\n`);
  const r = await p.runOnRunner(p.dir, "task", "promote", "T-1");
  refused(r, "runs on autopilot, which never promotes");
  assert.equal(p.stub.createArgv, undefined);
});

// --- where a branch was cut --------------------------------------------------------------------------------------------

test("promote: refuses a task cut from staging", async (t) => {
  const p = Promo.copy(t);
  await p.taskFrom("T-3", "origin/staging", "three.txt");
  p.land("T-3");
  const r = await p.run("task", "promote", "T-3");
  refused(r, "task/T-3 is cut from staging (");
  assert.equal(p.stub.createArgv, undefined);
});

test("promote: refuses a dependency cut from staging", async (t) => {
  const p = Promo.copy(t);
  await p.taskFrom("T-4", "origin/staging", "four.txt");
  p.land("T-4");
  p.git("checkout", "-q", "task/T-1");
  p.git("merge", "-q", "--no-ff", "-m", "Merge task/T-4 into task/T-1", "task/T-4");
  p.git("push", "-q", "origin", "task/T-1");
  p.land("T-1");
  const r = await p.run("task", "promote", "T-1");
  refused(r, "task/T-4 is cut from staging (", `a merge of task/T-4 into task/T-1 (${p.short("task/T-1")}), which carries the above`);
  assert.equal(p.stub.createArgv, undefined);
});

test("promote: refuses a dependency cut from a feature branch", async (t) => {
  const p = Promo.copy(t);
  p.git("checkout", "-q", "-b", "feature/x", "main");
  p.commit("f.txt", "f", "Feature work");
  p.git("push", "-q", "origin", "feature/x");
  p.git("checkout", "-q", "staging");
  p.git("merge", "-q", "--no-ff", "-m", "Land feature/x", "feature/x");
  p.git("push", "-q", "origin", "staging");
  await p.taskFrom("T-4", "origin/feature/x", "four.txt");
  p.land("T-4");
  p.git("checkout", "-q", "task/T-1");
  p.git("merge", "-q", "--no-ff", "-m", "Merge task/T-4 into task/T-1", "task/T-4");
  p.git("push", "-q", "origin", "task/T-1");
  p.land("T-1");
  const r = await p.run("task", "promote", "T-1");
  refused(r, "task/T-4 is cut from feature/x", "which carries the above");
  assert.equal(p.stub.createArgv, undefined);
});

// Staging newer than the tested commit, merged in, is named for what it is, not listed as the task's own commits.
test("promote: names a newer staging merged in", async (t) => {
  const p = Promo.copy(t);
  const tested = p.rev("origin/staging");
  await p.task("T-2", "two.txt", "work of T-2");
  p.land("T-2");
  p.git("checkout", "-q", "task/T-1");
  p.git("merge", "-q", "--no-ff", "-m", "Merge staging into task/T-1", "origin/staging");
  p.git("push", "-q", "origin", "task/T-1");
  const r = await p.run("task", "promote", "T-1", "--commit", tested);
  refused(r, `a merge of staging into task/T-1 (${p.short("task/T-1")})`);
  lacks(r.all, "has commit(s) of its own");
  lacks(r.all, "Work of T-2");
  assert.equal(p.stub.createArgv, undefined);
});

// --- merges of a dependency made after the test ------------------------------------------------------------------------

// A merge of a clean dependency made after the tested commit is the task's own work: whatever the merge itself changed was
// never tested.
test("promote: refuses a dependency merge made after the test", async (t) => {
  const p = Promo.copy(t);
  await p.task("T-2", "two.txt", "work of T-2");
  p.land("T-2");
  p.git("checkout", "-q", "task/T-1");
  p.gitTry(p.dir, "merge", "-q", "--no-ff", "--no-commit", "task/T-2");
  p.write("evil.txt", "evil\n");
  p.git("add", "evil.txt");
  p.git("commit", "-q", "-m", "Merge task/T-2 into task/T-1");
  const r = await p.run("task", "promote", "T-1");
  refused(r, "has commit(s) of its own that the tested commit", "Merge task/T-2 into task/T-1 (not pushed)");
  assert.equal(p.stub.createArgv, undefined);
});

test("promote: refuses a plain dependency merge made after the test", async (t) => {
  const p = Promo.copy(t);
  await p.task("T-2", "two.txt", "work of T-2");
  p.land("T-2");
  p.git("checkout", "-q", "task/T-1");
  p.git("merge", "-q", "--no-ff", "-m", "Merge task/T-2 into task/T-1", "task/T-2");
  p.git("push", "-q", "origin", "task/T-1");
  const r = await p.run("task", "promote", "T-1");
  refused(r, "Merge task/T-2 into task/T-1");
  assert.equal(p.stub.createArgv, undefined);
});

// A dependency cut from another task's branch: both tasks are named.
test("promote: names every task in a chain of dependencies", async (t) => {
  const p = Promo.copy(t);
  await p.task("T-6", "six.txt", "work of T-6");
  p.land("T-6");
  await p.taskFrom("T-7", "task/T-6", "seven.txt");
  p.land("T-7");
  p.git("checkout", "-q", "task/T-1");
  p.git("merge", "-q", "--no-ff", "-m", "Merge task/T-7 into task/T-1", "task/T-7");
  p.git("push", "-q", "origin", "task/T-1");
  p.land("T-1");
  const m = p.short("task/T-1");
  const r = await p.run("task", "promote", "T-1");
  assert.equal(r.code, 0, r.all);
  has(r.all, `task promote: warning: T-1 carries task/T-7 (merged at ${m}); it reaches main with this task`);
  has(r.all, `task promote: warning: T-1 carries task/T-6 (merged at ${m}); it reaches main with this task`);
  has(p.stub.createBody as string, "- T-1 carries task/T-6");
});

// --- several tasks, "Promote from CI" ----------------------------------------------------------------------------------
// (adr-20261111-prepare-for-prod-opens-the-promotion-from-git-alone: a CI run promotes the tasks it names, or all of them
// only when told)

test("promote: several ids each opens its pull request", async (t) => {
  const p = Promo.copy(t);
  await p.task("T-2", "two.txt", "work of T-2");
  p.land("T-2");
  const tested = p.rev("origin/staging");
  const r = await p.run("task", "promote", "--commit", tested, "T-1", "T-2");
  assert.equal(r.code, 0, r.all);
  has(r.all, "task promote: promoting T-1");
  has(r.all, "task promote: T-1: promoted");
  has(r.all, "task promote: T-2: promoted");
  has(r.all, `task promote: 2 promoted, 0 refused, 0 need a person (tested commit ${p.short(tested)} of staging)`);
  assert.ok(p.created("task/T-1"), `no pull request for task/T-1: ${p.calls()}`);
  assert.ok(p.created("task/T-2"), `no pull request for task/T-2: ${p.calls()}`);
  has(p.state("T-2"), `promote_url: ${PR7}`);
});

// One task's refusal is that task's result: the next one is still promoted, and the run exits 1. Without --commit, every
// task is judged against the one tip of origin/staging the run fetched.
test("promote: a refused task does not stop the others", async (t) => {
  const p = Promo.copy(t);
  await p.task("T-2", "two.txt", "work of T-2");
  const r = await p.run("task", "promote", "T-2", "T-1");
  refused(
    r,
    "task promote: task/T-2 is not in the tested commit",
    "task promote: T-2: refused",
    "task promote: T-1: promoted",
    "task promote: 1 promoted, 1 refused, 0 need a person",
  );
  assert.ok(p.created("task/T-1"), `T-1 must still be promoted: ${p.calls()}`);
  assert.ok(!p.created("task/T-2"), "T-2 must not be promoted");
});

// A conflict needs a person: the run exits 3 when nothing was refused, and the trial merge's worktree is gone with the
// task's subshell.
test("promote: a task that needs a person exits 3", async (t) => {
  const p = Promo.copy(t);
  await p.task("T-2", "two.txt", "work of T-2");
  p.land("T-2");
  p.conflict();
  const worktrees = p.git("worktree", "list").split("\n").length;
  const r = await p.run("task", "promote", "T-1", "T-2");
  assert.equal(r.code, 3, r.all);
  has(r.all, "task promote: task/T-1 conflicts with main in:");
  has(r.all, "task promote: T-1: needs a person");
  has(r.all, "task promote: T-2: promoted");
  has(r.all, "task promote: 1 promoted, 0 refused, 1 need a person");
  assert.equal(p.git("worktree", "list").split("\n").length, worktrees, "the trial merge's worktree must be gone");
});

// A refusal outweighs a person needed: the run exits 1.
test("promote: a refusal outweighs a person needed", async (t) => {
  const p = Promo.copy(t);
  p.conflict();
  await p.task("T-2", "two.txt", "work of T-2");
  const r = await p.run("task", "promote", "T-1", "T-2");
  refused(r, "task promote: T-1: needs a person", "task promote: T-2: refused");
});

// What would refuse every task refuses the run before the first one.
test("promote: several refuses a tested commit off staging once", async (t) => {
  const p = Promo.copy(t);
  await p.task("T-2", "two.txt", "work of T-2");
  p.land("T-2");
  p.git("checkout", "-q", "main");
  p.commit("off.txt", "off", "Not on staging");
  const off = p.rev("HEAD");
  const r = await p.run("task", "promote", "--commit", off, "T-1", "T-2");
  refused(r, "is not a commit of origin/staging");
  lacks(r.all, "promoting");
  assert.equal(p.stub.createArgv, undefined);
});

test("promote: refuses mixed or incomplete several", async (t) => {
  const p = Promo.copy(t);
  p.write("body.md", "body\n");
  const staging = p.rev("origin/staging");
  let r = await p.run("task", "promote", "--all");
  refused(r, "task promote: --all needs --commit <sha>, the staging commit that was tested");
  r = await p.run("task", "promote", "--commit", staging, "--all", "T-1");
  refused(r, "give ids or --all, not both");
  r = await p.run("task", "promote", "--title", "One title", "T-1", "T-2");
  refused(r, "task promote: --title and --body-file are for one task");
  r = await p.run("task", "promote", "--commit", staging, "--all", "--body-file", "body.md");
  refused(r, "task promote: --title and --body-file are for one task");
  assert.equal(p.stub.createArgv, undefined);
});

// --all on a CI runner with no workspace: ids come from the branch names on origin, and only a branch whose tip the tested
// commit holds and the base does not is promoted. One tested and fixed after the test is named as skipped; one never tested
// is not mentioned.
test("promote: all takes only tested branches not in the base", async (t) => {
  const p = Promo.copy(t);
  // T-2: tested and already merged into main.
  await p.task("T-2", "two.txt", "work of T-2");
  p.land("T-2");
  p.git("checkout", "-q", "main");
  p.git("merge", "-q", "--no-ff", "-m", "Merge T-2", "task/T-2");
  p.git("push", "-q", "origin", "main");
  // T-3: pushed, never landed.
  await p.task("T-3", "three.txt", "work of T-3");
  // T-4: landed, then a fix pushed after the tested commit.
  await p.task("T-4", "four.txt", "work of T-4");
  p.land("T-4");
  const tested = p.rev("origin/staging");
  p.git("checkout", "-q", "task/T-4");
  p.write("four.txt", "work of T-4\nfix\n");
  p.commitAll("Fix of T-4 after the test");
  p.git("push", "-q", "origin", "task/T-4");
  // feature/x: on staging, not a task branch.
  p.git("checkout", "-q", "-b", "feature/x", "main");
  p.commit("x.txt", "x", "Feature x");
  p.git("push", "-q", "origin", "feature/x");
  const runner = p.clone();
  const r = await p.runOnRunner(runner, "task", "promote", "--commit", tested, "--all");
  assert.equal(r.code, 0, r.all);
  has(r.all, "task promote: promoting T-1");
  for (const x of ["promoting T-2", "promoting T-3", "promoting T-4", "promoting feature"]) lacks(r.all, x);
  // T-4 was tested, then fixed: said, not promoted, and no failure.
  has(r.all, `task promote: skipped T-4: it has commits the tested commit ${p.short(tested)} does not have; promote it after they are tested`);
  lacks(r.all, "skipped T-3");
  lacks(r.all, "skipped T-2");
  has(r.all, "task promote: 1 promoted, 0 refused, 0 need a person");
  assert.ok(p.created("task/T-1"), `no pull request for task/T-1: ${p.calls()}`);
  assert.ok(!fs.existsSync(path.join(runner, ".ai", "workspace", "tasks", "T-1")), "a runner must not get a workspace");
});

// --all judges a resolved merge of the base as one task's promotion does: not untested work, so the task is promoted
// rather than skipped.
test("promote: all takes a branch with a resolved merge of the base", async (t) => {
  const p = Promo.copy(t);
  p.conflict();
  const tested = p.rev("origin/staging");
  p.gitTry(p.dir, "merge", "-q", "origin/main");
  p.write("shared.txt", "resolved\n");
  p.git("add", "shared.txt");
  p.git("commit", "-q", "--no-edit");
  p.git("push", "-q", "origin", "task/T-1");
  const runner = p.clone();
  const r = await p.runOnRunner(runner, "task", "promote", "--commit", tested, "--all");
  assert.equal(r.code, 0, r.all);
  has(r.all, "task promote: promoting T-1");
  lacks(r.all, "skipped T-1");
  has(r.all, "task promote: 1 promoted, 0 refused, 0 need a person");
});

// A branch never landed stays unmentioned by --all, a merge of the base on it included: it has nothing in the tested commit.
test("promote: all says nothing of a never landed branch with a merge of the base", async (t) => {
  const p = Promo.copy(t);
  const tested = p.rev("origin/staging");
  await p.task("T-3", "three.txt", "work of T-3");
  p.git("checkout", "-q", "main");
  p.commit("main.txt", "main moves", "Main moves");
  p.git("push", "-q", "origin", "main");
  p.git("checkout", "-q", "task/T-3");
  p.git("merge", "-q", "--no-edit", "main");
  p.git("push", "-q", "origin", "task/T-3");
  const runner = p.clone();
  const r = await p.runOnRunner(runner, "task", "promote", "--commit", tested, "--all");
  assert.equal(r.code, 0, r.all);
  lacks(r.all, "T-3");
});

test("promote: all with nothing tested is nothing to do", async (t) => {
  const p = Promo.copy(t);
  p.git("checkout", "-q", "main");
  p.git("merge", "-q", "--no-ff", "-m", "Merge T-1", "task/T-1");
  p.git("push", "-q", "origin", "main");
  const r = await p.run("task", "promote", "--commit", p.rev("origin/staging"), "--all");
  assert.equal(r.code, 0, r.all);
  has(r.all, `task promote: no task branch on origin is in the tested commit ${p.short("origin/staging")} of staging and not yet in main; nothing to promote`);
  assert.equal(p.stub.createArgv, undefined);
});

// The ids --all reads follow git.branch_template.
test("promote: all follows the branch template", async (t) => {
  const p = Promo.copy(t);
  p.cfgSet("git.branch_template", "work/{id}-x");
  p.git("add", ".ai/config.yaml");
  p.git("commit", "-q", "-m", "fixture: another branch template");
  p.git("push", "-q", "origin", "HEAD");
  p.git("checkout", "-q", "main");
  p.git("merge", "-q", "task/T-1");
  p.git("push", "-q", "origin", "main");
  p.git("checkout", "-q", "-b", "work/T-5-x");
  p.commit("five.txt", "five", "Work of T-5");
  p.git("push", "-q", "origin", "work/T-5-x");
  p.git("checkout", "-q", "staging");
  p.git("merge", "-q", "--no-ff", "-m", "Land T-5 on staging", "work/T-5-x");
  p.git("push", "-q", "origin", "staging");
  const r = await p.run("task", "promote", "--commit", p.rev("origin/staging"), "--all");
  assert.equal(r.code, 0, r.all);
  has(r.all, "task promote: promoting T-5");
  has(r.all, "task promote: 1 promoted, 0 refused, 0 need a person");
  assert.ok(p.created("work/T-5-x"), `no pull request for work/T-5-x: ${p.calls()}`);
});

// A template with nothing before {id} would make every branch whose name is a valid id a task's, staging and main
// included: --all refuses it.
test("promote: all refuses a template with no prefix", async (t) => {
  const p = Promo.copy(t);
  p.cfgSet("git.branch_template", "{id}");
  const r = await p.run("task", "promote", "--commit", p.rev("origin/staging"), "--all");
  refused(r, "task promote: --all cannot tell a task branch by git.branch_template {id}");
  lacks(r.all, "promoting");
  assert.equal(p.stub.createArgv, undefined);
});

// The same id twice is one task: the one-task path, --title included.
test("promote: a repeated id is one task", async (t) => {
  const p = Promo.copy(t);
  const r = await p.run("task", "promote", "T-1", "T-1", "--title", "The title");
  assert.equal(r.code, 0, r.all);
  lacks(r.all, "promoting T-1");
  has(p.stub.createArgv as string, "The title");
  assert.equal(p.creates(), 1);
});

// Origin's branches that cannot be listed refuse the run: --all cannot tell what the tested commit holds.
test("promote: all refuses when origin cannot be listed", async (t) => {
  const p = Promo.copy(t);
  const r = await p.runHooked(gitFailsOn("ls-remote"), "task", "promote", "--commit", p.rev("origin/staging"), "--all");
  refused(
    r,
    "task promote: could not list the branches on origin, so --all cannot tell which tasks the tested commit holds.",
    "could not read from remote repository",
  );
  lacks(r.all, "promoting");
  assert.equal(p.stub.createArgv, undefined);
});

// --- the switch-off, and GitLab's other paths --------------------------------------------------------------------------

// Staging merged into the task branch after the promotion opened: the refusal switches its auto-merge off and says so.
test("promote: carries staging switches auto merge off", async (t) => {
  const p = Promo.copy(t);
  await p.task("T-2", "two.txt", "work of T-2");
  p.land("T-2");
  p.git("checkout", "-q", "task/T-1");
  p.git("merge", "-q", "--no-ff", "-m", "Merge staging into task/T-1", "origin/staging");
  p.git("push", "-q", "origin", "task/T-1");
  p.land("T-1");
  p.stub.openMain = `${PR5}\n`;
  p.stub.pr = "OPEN false on";
  const r = await p.run("task", "promote", "T-1");
  refused(
    r,
    `auto-merge switched off on ${PR5}: task/T-1 is not the commit that was tested`,
    `Auto-merge on ${PR5} was switched off: it would have merged this into main on green CI.`,
  );
  assert.deepEqual(p.stub.mergeLog, [`${PR5} --disable-auto`]);
});

// The open pull request at another head than the promoted one, auto-merge on: switched off, not left to merge that head.
test("promote: auto at another head switches it off", async (t) => {
  const p = Promo.copy(t);
  p.auto("merge");
  p.stub.openMain = `${PR5}\n`;
  p.stub.pr = "OPEN false on";
  p.stub.prBranch = "staging";
  const r = await p.run("task", "promote", "T-1");
  assert.equal(r.code, 0, r.all);
  has(r.all, `auto-merge switched off on ${PR5}: the pull request is at ${p.rev("origin/staging")}, not at the promoted ${p.rev("origin/task/T-1")}`);
  has(r.all, `auto-merge not switched on: the pull request is at ${p.rev("origin/staging")}`);
  assert.deepEqual(p.stub.mergeLog, [`${PR5} --disable-auto`]);
});

test("promote: a failed switch off is a warning", async (t) => {
  const p = Promo.copy(t);
  await p.task("T-2", "VERSION", "1.1.0");
  p.land("T-2");
  p.auto("merge");
  p.stub.prBranch = "task/T-2";
  p.stub.openMain = `${PR5}\n`;
  p.stub.pr = "OPEN false on";
  p.stub.disableFail = "HTTP 403: forbidden\n";
  const r = await p.run("task", "promote", "T-2");
  assert.equal(r.code, 0, r.all);
  has(
    r.all,
    `could not switch auto-merge off on ${PR5} (this promotion is a release (VERSION 1.0.0 -> 1.1.0)): HTTP 403: forbidden; switch it off by hand`,
  );
  has(r.all, "auto-merge not switched on: this promotion is a release (VERSION 1.0.0 -> 1.1.0)");
});

test("promote: auto on gitlab needs skipped pipelines not to count", async (t) => {
  const p = Promo.copy(t);
  p.gitlab();
  p.auto("merge");
  p.stub.glabProjectJson =
    '{"merge_method":"merge","squash_option":"default_off","only_allow_merge_if_pipeline_succeeds":true,"allow_merge_on_skipped_pipeline":true}\n';
  const r = await p.run("task", "promote", "T-1");
  assert.equal(r.code, 0, r.all);
  has(r.all, "auto-merge not switched on: the project lets a skipped pipeline count as a success, so auto-merge could merge with nothing checked");
  assert.deepEqual(p.stub.glabMergeLog, []);
});

test("promote: auto on gitlab needs merge commits not semi linear history", async (t) => {
  const p = Promo.copy(t);
  p.gitlab();
  p.auto("merge");
  p.stub.glabProjectJson =
    '{"merge_method":"rebase_merge","squash_option":"default_off","only_allow_merge_if_pipeline_succeeds":true,"allow_merge_on_skipped_pipeline":false}\n';
  const r = await p.run("task", "promote", "T-1");
  assert.equal(r.code, 0, r.all);
  has(r.all, "auto-merge not switched on: the repository does not allow merge commits, and a promotion keeps its ancestry only with one");
  assert.deepEqual(p.stub.glabMergeLog, []);
});

// On GitLab too: the open merge request at another head than the promoted one, auto-merge on, is switched off, never
// reported as already on.
test("promote: auto on gitlab at another head switches it off", async (t) => {
  const p = Promo.copy(t);
  p.gitlab();
  p.auto("merge");
  const other = p.rev("origin/staging");
  p.stub.glabList = `[{"iid":98,"web_url":"${MR98}","title":"T-1"}]`;
  p.stub.glabMr = `{"iid":98,"state":"opened","draft":false,"merge_when_pipeline_succeeds":true,"sha":"${other}","head_pipeline":{"sha":"0000000"}}`;
  const r = await p.run("task", "promote", "T-1");
  assert.equal(r.code, 0, r.all);
  has(r.all, `auto-merge switched off on ${MR98}: the pull request is at ${other}, not at the promoted ${p.rev("origin/task/T-1")}`);
  lacks(r.all, "(already on)");
  has(p.stub.glabApiLog.join("\n"), "projects/:id/merge_requests/98/cancel_merge_when_pipeline_succeeds");
  assert.deepEqual(p.stub.glabMergeLog, []);
});

// A major release found on an open merge request with auto-merge on: switched off and made a draft, through glab.
test("promote: auto on gitlab switches a major release off and drafts it", async (t) => {
  const p = Promo.copy(t);
  await p.task("T-2", "VERSION", "2.0.0");
  p.land("T-2");
  p.gitlab();
  p.auto("merge");
  p.stub.glabList = `[{"iid":98,"web_url":"${MR98}","title":"T-2"}]`;
  p.stub.glabMr = '{"iid":98,"state":"opened","draft":false,"merge_when_pipeline_succeeds":true}';
  const r = await p.run("task", "promote", "T-2");
  assert.equal(r.code, 0, r.all);
  has(r.all, `auto-merge switched off on ${MR98}: this promotion is a release (VERSION 1.0.0 -> 2.0.0)`);
  has(p.stub.glabApiLog.join("\n"), "projects/:id/merge_requests/98/cancel_merge_when_pipeline_succeeds");
  assert.deepEqual(p.stub.glabUpdateLog, ["98 --draft"]);
  assert.deepEqual(p.stub.glabMergeLog, []);
});

// --- a person's promotion: jig task promote --by human -----------------------------------------------------------------
// (adr-20261114-a-persons-pull-request-action-does-not-read-agent-git)

// The refusal of a person's promotion is coded wrong-flow for a task the staging flow does not apply to.
test("promote: by human codes a task of an epic as wrong flow", async (t) => {
  const p = Promo.copy(t);
  p.byHuman();
  p.rewriteState("T-1", (x) => x.replace(/^base_branch:.*$/m, "base_branch: epic/x"));
  const r = await p.run("task", "promote", "T-1", "--by", "human", "--json");
  assert.equal(r.code, 1, r.all);
  has(r.out, '"code":"wrong-flow"');
  has(r.out, "is cut from epic/x");
  assert.equal(p.stub.createArgv, undefined);
});

test("promote: by human opens the pull request at agent git none", async (t) => {
  const p = Promo.copy(t);
  p.byHuman();
  const r = await p.run("task", "promote", "T-1", "--by", "human", "--json");
  assert.equal(r.code, 0, r.err);
  has(r.out, '"task":{"id":"T-1"');
  has(
    r.out,
    `"promote":{"pull_request":"${PR7}","already_open":false,"pushed":false,"tested_commit":"${p.rev("origin/staging")}","in_base":false,"merge":{"outcome":"person","reason":"git.promote_merge: human"}}}`,
  );
  has(r.err, "task promote: tested commit");
  lacks(r.out, "tested commit");
  has(p.stub.createArgv as string, "--base\nmain");
  has(p.state("T-1"), `promote_url: ${PR7}`);
});

test("promote: by human text form needs no agent git", async (t) => {
  const p = Promo.copy(t);
  p.byHuman();
  const r = await p.run("task", "promote", "T-1", "--by", "human");
  assert.equal(r.code, 0, r.all);
  has(r.all, `pr ${PR7}`);
});

test("promote: by human says the pull request was open already", async (t) => {
  const p = Promo.copy(t);
  p.byHuman();
  p.stub.openMain = `${PR5}\n`;
  const r = await p.run("task", "promote", "T-1", "--by", "human", "--json");
  assert.equal(r.code, 0, r.err);
  has(r.out, `"pull_request":"${PR5}","already_open":true`);
  assert.equal(p.stub.createArgv, undefined);
});

test("promote: by human switches auto merge on without agent git merge", async (t) => {
  const p = Promo.copy(t);
  p.byHuman();
  p.cfgAppend("git.promote_merge: auto");
  let r = await p.run("task", "promote", "T-1", "--by", "human", "--json");
  assert.equal(r.code, 0, r.err);
  has(r.out, `"merge":{"outcome":"auto-merge-on","reason":"it merges with a merge commit once main's required checks pass"}`);
  has(p.stub.mergeLog.join("\n"), "--auto --merge --match-head-commit");
  // Without --by human the level still decides: below merge it stays off.
  p.localSet("agent.git", "pr");
  p.stub.mergeLog = [];
  p.stub.pr = undefined;
  r = await p.run("task", "promote", "T-1", "--json");
  assert.equal(r.code, 0, r.err);
  has(r.out, '"outcome":"not-switched-on"');
});

test("promote: by human a task already in the base says so", async (t) => {
  const p = Promo.copy(t);
  p.byHuman();
  p.git("checkout", "-q", "main");
  p.git("merge", "-q", "--no-ff", "-m", "Merge T-1", "task/T-1");
  p.git("push", "-q", "origin", "main");
  p.git("checkout", "-q", "task/T-1");
  p.git("fetch", "-q", "origin");
  p.localSet("agent.git", "pr");
  const r = await p.run("task", "promote", "T-1", "--json");
  assert.equal(r.code, 0, r.err);
  has(r.out, '"promote":{"pull_request":null,"already_open":false,"pushed":false,');
  has(r.out, '"in_base":true,"merge":null}}');
  assert.equal(p.stub.createArgv, undefined);
});

test("promote: json without by human below pr is refused git level", async (t) => {
  const p = Promo.copy(t);
  p.byHuman();
  let r = await p.run("task", "promote", "T-1", "--json");
  assert.equal(r.code, 1, r.err);
  assert.equal(errorCode(r.out), "git-level", r.out);
  assert.equal(p.stub.createArgv, undefined);
  // The text form keeps its exit 3.
  r = await p.run("task", "promote", "T-1");
  assert.equal(r.code, 3, r.all);
});

test("promote: json takes exactly one task", async (t) => {
  const p = Promo.copy(t);
  p.byHuman();
  const staging = p.rev("origin/staging");
  for (const argv of [
    ["T-1", "T-2", "--by", "human", "--json"],
    ["--all", "--commit", staging, "--by", "human", "--json"],
    ["--by", "human", "--json"],
    ["T-1", "--by", "bob", "--json"],
  ]) {
    const r = await p.run("task", "promote", ...argv);
    assert.equal(errorCode(r.out), "usage", `${argv.join(" ")}: ${r.all}`);
  }
  assert.equal(p.stub.createArgv, undefined);
});

test("promote: by human refuses while autopilot runs", async (t) => {
  const p = Promo.copy(t);
  p.byHuman();
  p.rewriteState("T-1", (x) => `${x}autopilot: on\n`);
  let r = await p.run("task", "promote", "T-1", "--by", "human", "--json");
  assert.equal(r.code, 1, r.err);
  assert.equal(errorCode(r.out), "autopilot-running", r.out);
  // Without --by human too, on the path that has always refused it.
  r = await p.run("task", "promote", "T-1", "--json");
  assert.equal(errorCode(r.out), "autopilot-running", r.out);
  assert.equal(p.stub.createArgv, undefined);
});

test("promote: by human refuses a task not waiting at staging", async (t) => {
  const p = Promo.copy(t);
  p.byHuman();
  p.rewriteState("T-1", (x) => x.replace(/^status: .*$/m, "status: active"));
  const r = await p.run("task", "promote", "T-1", "--by", "human", "--json");
  assert.equal(r.code, 1, r.err);
  has(r.out, "is not waiting at the staging branch for a test signal");
  assert.equal(p.stub.createArgv, undefined);
});

test("promote: by human conflict is refused base conflict", async (t) => {
  const p = Promo.copy(t);
  p.byHuman();
  p.conflict();
  const before = p.rev("origin/task/T-1");
  const r = await p.run("task", "promote", "T-1", "--by", "human", "--json");
  assert.equal(r.code, 1, r.err);
  assert.equal(errorCode(r.out), "base-conflict", r.out);
  has(r.out, "shared.txt");
  p.assertNothingSent(before);
});

test("promote: by human with a stale revision sends nothing", async (t) => {
  const p = Promo.copy(t);
  p.byHuman();
  const rev = await p.revision();
  const before = p.rev("origin/task/T-1");
  let r = await p.run("task", "promote", "T-1", "--by", "human", "--revision", String(rev + 7), "--json");
  assert.equal(r.code, 1, r.err);
  assert.equal(errorCode(r.out), "stale-revision", r.out);
  p.assertNothingSent(before);
  r = await p.run("task", "promote", "T-1", "--by", "human", "--revision", String(rev), "--json");
  assert.equal(r.code, 0, r.err);
});
