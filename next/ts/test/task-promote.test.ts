// `jig task promote`, "prepare for prod" (adr-20261111-prepare-for-prod-opens-the-promotion-from-git-alone): the pull
// request into the base opened from git and the forge alone, the refusals against the tested staging commit, the conflict
// with the base handed to a person, the merge of the promotion (adr-20261112-a-promotion-merges-itself-only-where-ci-gates-it),
// several tasks and `--all`, a CI runner with no workspace, and a person's promotion (`--by human`,
// adr-20261114-a-persons-pull-request-action-does-not-read-agent-git). Moved from tests/promote.t.sh (task
// bash-tests-to-ts-2). The forge is the fake of task-promote-helpers.ts; the project is built once and copied.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";
import { CLASSIC_PROTECTION_FILTER } from "../src/core/task/promote.ts";
import { proc } from "./helpers.ts";
import { rawCacheRows } from "./hk-tree-helpers.ts";
import { errorCode, germanGit, gitFailsOn, Promo, useTemplate } from "./task-promote-helpers.ts";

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

// --- the one test of the task set refusal and the jq filter ------------------------------------------------------------

test("promote: url is refused by task set", async (t) => {
  const p = Promo.copy(t);
  await p.ok("task", "new", "T-9");
  const r = await p.run("task", "set", "T-9", "promote_url", "https://example.invalid/1");
  assert.equal(r.code, 1, r.all);
  assert.ok(!/promote_url: https:\/\/example.invalid/.test(p.state("T-9")), "the refused key must not be written");
});

const jqHere = proc("jq", ["--version"]);
test(
  "promote: classic protection filter counts the required checks",
  { skip: jqHere.code === 0 ? false : "jq is not here to run gh's filters" },
  () => {
    has(CLASSIC_PROTECTION_FILTER, "enforcement_level");
    const count = (json: string): string => {
      const r = proc("jq", ["-r", CLASSIC_PROTECTION_FILTER], { input: json });
      assert.equal(r.code, 0, r.stderr);
      return r.stdout.replace(/\r/g, "").trim();
    };
    const rsc = (v: string): string => `{"protection":{"required_status_checks":${v}}}`;
    assert.equal(count('{"name":"m"}'), "0", "no protection key");
    assert.equal(count(rsc("null")), "0", "required_status_checks null");
    assert.equal(count(rsc('{"enforcement_level":"off","contexts":["a"],"checks":[{"context":"b"}]}')), "0", "enforcement off ignores what is listed");
    assert.equal(count(rsc('{"contexts":["a"],"checks":[{"context":"b"},{"context":"c"}]}')), "3", "contexts and checks count together");
    assert.equal(count(rsc('{"enforcement_level":"everyone","contexts":null,"checks":null}')), "0", "both null");
    assert.equal(count(rsc('{"enforcement_level":"non_admins","contexts":["a","b"],"checks":null}')), "2", "enforcement_level non_admins with contexts only");
    assert.equal(count(rsc('{"contexts":null,"checks":[{"context":"x"}]}')), "1", "contexts null, one check");
    assert.equal(count(rsc("{}")), "0", "required_status_checks empty");
  },
);

// --- opening the pull request ------------------------------------------------------------------------------------------

test("promote: opens the pull request into the base", async (t) => {
  const p = Promo.copy(t);
  const r = await p.run("task", "promote", "T-1");
  assert.equal(r.code, 0, r.all);
  has(r.all, `task promote: tested commit ${p.short("origin/staging")} of staging`);
  has(r.all, `pr ${PR7}`);
  has(r.all, "task promote: the merge is the person's (git.promote_merge: human)");
  has(p.stub.createArgv as string, "--base\nmain");
  has(p.stub.createArgv as string, "--head\ntask/T-1");
  has(p.stub.createArgv as string, "Work of T-1");
  has(p.stub.createBody as string, `Promotes task/T-1 to main, tested on staging at ${p.short("origin/staging")}.`);
  has(p.state("T-1"), `promote_url: ${PR7}`);
  lacks(p.state("T-1"), "pr_url:");
  // The board hears of the promotion's pull request at once: open, into the base.
  const row = rawCacheRows(p.dir)[0] ?? [];
  assert.deepEqual([row[0], row[1], row[2], row[6]], ["task/T-1", "main", "open", PR7]);
});

test("promote: takes the title of the staging pull request", async (t) => {
  const p = Promo.copy(t);
  p.stub.stagingRow = `${PR3}\tT-1: the work\n`;
  const r = await p.run("task", "promote", "T-1");
  assert.equal(r.code, 0, r.all);
  has(p.stub.createArgv as string, "T-1: the work");
  has(p.stub.createBody as string, `Staging pull request: ${PR3}`);
});

test("promote: a second run prints the same link", async (t) => {
  const p = Promo.copy(t);
  p.stub.openMain = `${PR5}\n`;
  const r = await p.run("task", "promote", "T-1");
  assert.equal(r.code, 0, r.all);
  has(r.all, `pr ${PR5} (already open)`);
  assert.equal(p.stub.createArgv, undefined);
});

test("promote: does not take a staging pull request for the promotion", async (t) => {
  const p = Promo.copy(t);
  p.stub.headOnly = `${PR3}\n`;
  const r = await p.run("task", "promote", "T-1");
  assert.equal(r.code, 0, r.all);
  has(r.all, `pr ${PR7}`);
  lacks(r.all, "pull/3 (already open)");
  has(p.calls(), "pr list --head task/T-1 --base main");
});

test("promote: names a version raise", async (t) => {
  const p = Promo.copy(t);
  await p.task("T-2", "VERSION", "1.1.0");
  p.land("T-2");
  const r = await p.run("task", "promote", "T-2");
  assert.equal(r.code, 0, r.all);
  has(r.all, "task promote: this promotion raises the version in VERSION: 1.0.0 -> 1.1.0; it is a release, and its merge is a person's");
  has(p.stub.createBody as string, "Release: this promotion raises the version in VERSION: 1.0.0 -> 1.1.0");
  lacks(p.stub.createArgv as string, "--draft");
});

test("promote: a task already in the base is nothing to do", async (t) => {
  const p = Promo.copy(t);
  p.git("checkout", "-q", "main");
  p.git("merge", "-q", "--no-ff", "-m", "Merge T-1", "task/T-1");
  p.git("push", "-q", "origin", "main");
  const r = await p.run("task", "promote", "T-1");
  assert.equal(r.code, 0, r.all);
  has(r.all, "task promote: task/T-1 is already in main; nothing to promote");
  assert.equal(p.stub.createArgv, undefined);
});

// --- the merge of the promotion ----------------------------------------------------------------------------------------

test("promote: human leaves the merge to the person", async (t) => {
  const p = Promo.copy(t);
  p.localSet("agent.git", "merge");
  const r = await p.run("task", "promote", "T-1");
  assert.equal(r.code, 0, r.all);
  has(r.all, "task promote: the merge is the person's (git.promote_merge: human)");
  assert.deepEqual(p.stub.mergeLog, []);
});

test("promote: auto at merge switches auto merge on", async (t) => {
  const p = Promo.copy(t);
  p.auto("merge");
  const r = await p.run("task", "promote", "T-1");
  assert.equal(r.code, 0, r.all);
  has(r.all, `auto-merge on ${PR7}: it merges with a merge commit once main's required checks pass`);
  assert.deepEqual(p.stub.mergeLog, [`${PR7} --auto --merge --match-head-commit ${p.rev("origin/task/T-1")}`]);
});

test("promote: auto on a ci runner needs no agent git", async (t) => {
  const p = Promo.copy(t);
  const runner = p.clone();
  p.write(".ai/config.yaml", `${fs.readFileSync(path.join(runner, ".ai", "config.yaml"), "utf8")}git.promote_merge: auto\n`, runner);
  const r = await p.runOnRunner(runner, "task", "promote", "T-1");
  assert.equal(r.code, 0, r.all);
  has(r.all, `auto-merge on ${PR7}`);
  has(p.stub.mergeLog.join("\n"), "--auto --merge --match-head-commit");
});

test("promote: auto below merge is not switched on", async (t) => {
  const p = Promo.copy(t);
  p.auto("pr");
  const r = await p.run("task", "promote", "T-1");
  assert.equal(r.code, 0, r.all);
  has(r.all, `pr ${PR7}`);
  has(r.all, "auto-merge not switched on: agent.git is pr in this clone; switching it on needs merge; the merge is the person's");
  assert.deepEqual(p.stub.mergeLog, []);
});

test("promote: auto never merges a release", async (t) => {
  const p = Promo.copy(t);
  await p.task("T-2", "VERSION", "1.1.0");
  p.land("T-2");
  p.auto("merge");
  p.stub.prBranch = "task/T-2";
  const r = await p.run("task", "promote", "T-2");
  assert.equal(r.code, 0, r.all);
  has(r.all, "auto-merge not switched on: this promotion is a release (VERSION 1.0.0 -> 1.1.0); the merge is the person's");
  lacks(p.stub.createArgv as string, "--draft");
  assert.deepEqual(p.stub.mergeLog, []);
});

test("promote: auto opens a major release as a draft", async (t) => {
  const p = Promo.copy(t);
  await p.task("T-2", "VERSION", "2.0.0");
  p.land("T-2");
  const runner = p.clone();
  p.write(".ai/config.yaml", `${fs.readFileSync(path.join(runner, ".ai", "config.yaml"), "utf8")}git.promote_merge: auto\n`, runner);
  p.stub.prBranch = "task/T-2";
  p.stub.pr = "OPEN true off";
  const r = await p.runOnRunner(runner, "task", "promote", "T-2");
  assert.equal(r.code, 0, r.all);
  has(r.all, "task promote: a major release needs a human; the pull request is a draft");
  has(p.stub.createArgv as string, "--draft");
  assert.equal((p.stub.createBody as string).split("\n")[0], "Needs a human: major release?");
  has(r.all, "auto-merge not switched on: this promotion is a release (VERSION 1.0.0 -> 2.0.0)");
  assert.deepEqual(p.stub.mergeLog, []);
  assert.deepEqual(p.stub.readyLog, []);
});

test("promote: human opens a major release as it is", async (t) => {
  const p = Promo.copy(t);
  await p.task("T-2", "VERSION", "2.0.0");
  p.land("T-2");
  const r = await p.run("task", "promote", "T-2");
  assert.equal(r.code, 0, r.all);
  lacks(p.stub.createArgv as string, "--draft");
  lacks(p.stub.createBody as string, "Needs a human");
});

test("promote: auto makes an open major release a draft and switches it off", async (t) => {
  const p = Promo.copy(t);
  await p.task("T-2", "VERSION", "2.0.0");
  p.land("T-2");
  p.auto("merge");
  p.stub.prBranch = "task/T-2";
  p.stub.openMain = `${PR5}\n`;
  p.stub.pr = "OPEN false on";
  const r = await p.run("task", "promote", "T-2");
  assert.equal(r.code, 0, r.all);
  has(r.all, `auto-merge switched off on ${PR5}: this promotion is a release (VERSION 1.0.0 -> 2.0.0)`);
  has(r.all, `task promote: ${PR5} is now a draft: a major release needs a human`);
  has(p.stub.mergeLog.join("\n"), "--disable-auto");
  has(p.stub.readyLog.join("\n"), "--undo");
});

test("promote: auto needs auto merge allowed in the repository", async (t) => {
  const p = Promo.copy(t);
  p.auto("merge");
  p.stub.repoAnswer = "false true";
  const r = await p.run("task", "promote", "T-1");
  assert.equal(r.code, 0, r.all);
  has(r.all, "auto-merge not switched on: the repository does not allow auto-merge (Settings, General, Allow auto-merge)");
  assert.deepEqual(p.stub.mergeLog, []);
});

test("promote: auto needs merge commits", async (t) => {
  const p = Promo.copy(t);
  p.auto("merge");
  p.stub.repoAnswer = "true false";
  const r = await p.run("task", "promote", "T-1");
  assert.equal(r.code, 0, r.all);
  has(r.all, "auto-merge not switched on: the repository does not allow merge commits, and a promotion keeps its ancestry only with one");
  assert.deepEqual(p.stub.mergeLog, []);
});

// Without a required check the forge would merge at once: CI would gate nothing.
test("promote: auto needs a required check on the base", async (t) => {
  const p = Promo.copy(t);
  p.auto("merge");
  p.stub.rules = "0";
  p.stub.protection = "0\n";
  const r = await p.run("task", "promote", "T-1");
  assert.equal(r.code, 0, r.all);
  has(r.all, "auto-merge not switched on: main requires no status check, so auto-merge would merge at once and CI would gate nothing");
  assert.deepEqual(p.stub.mergeLog, []);
});

test("promote: auto takes a check classic protection requires", async (t) => {
  const p = Promo.copy(t);
  p.auto("merge");
  p.stub.rules = "0";
  p.stub.protection = "2\n";
  const r = await p.run("task", "promote", "T-1");
  assert.equal(r.code, 0, r.all);
  has(r.all, `auto-merge on ${PR7}`);
});

test("promote: auto is not switched on when the checks cannot be read", async (t) => {
  const p = Promo.copy(t);
  p.auto("merge");
  p.stub.rulesFail = true;
  const r = await p.run("task", "promote", "T-1");
  assert.equal(r.code, 0, r.all);
  has(r.all, "auto-merge not switched on: could not tell whether main requires status checks");
  assert.deepEqual(p.stub.mergeLog, []);
});

test("promote: auto a second run finds it on", async (t) => {
  const p = Promo.copy(t);
  p.auto("merge");
  p.stub.openMain = `${PR5}\n`;
  p.stub.pr = "OPEN false on";
  const r = await p.run("task", "promote", "T-1");
  assert.equal(r.code, 0, r.all);
  has(r.all, `pr ${PR5} (already open)`);
  has(r.all, `auto-merge on ${PR5} (already on)`);
  assert.deepEqual(p.stub.mergeLog, []);
});

test("promote: auto says what the forge refused", async (t) => {
  const p = Promo.copy(t);
  p.auto("merge");
  p.stub.mergeFail = "GraphQL: Resource not accessible by integration\n";
  const r = await p.run("task", "promote", "T-1");
  assert.equal(r.code, 0, r.all);
  has(r.all, "auto-merge not switched on: the forge refused: GraphQL: Resource not accessible by integration; the merge is the person's");
});

test("promote: auto merged at once says merged", async (t) => {
  const p = Promo.copy(t);
  p.auto("merge");
  p.stub.mergeNow = true;
  const r = await p.run("task", "promote", "T-1");
  assert.equal(r.code, 0, r.all);
  has(r.all, `merged ${PR7}`);
});

test("promote: auto leaves a draft alone", async (t) => {
  const p = Promo.copy(t);
  p.auto("merge");
  p.stub.openMain = `${PR5}\n`;
  p.stub.pr = "OPEN true off";
  const r = await p.run("task", "promote", "T-1");
  assert.equal(r.code, 0, r.all);
  has(r.all, "auto-merge not switched on: the pull request is a draft");
  assert.deepEqual(p.stub.mergeLog, []);
});

// A fix pushed after the test onto a promotion whose auto-merge is on would reach the base on green CI: the refusal
// switches it off first.
test("promote: behind staging switches auto merge off", async (t) => {
  const p = Promo.copy(t);
  const tested = p.rev("origin/staging");
  p.stub.openMain = `${PR5}\n`;
  p.stub.pr = "OPEN false on";
  p.write("one.txt", "work of T-1\nfix\n");
  p.commitAll("Fix of T-1");
  p.land("T-1");
  const r = await p.run("task", "promote", "T-1", "--commit", tested);
  refused(
    r,
    `auto-merge switched off on ${PR5}: task/T-1 is not the commit that was tested`,
    `Auto-merge on ${PR5} was switched off`,
    "Close it first",
  );
  assert.deepEqual(p.stub.mergeLog, [`${PR5} --disable-auto`]);
});

// Several tasks in one run: each one's auto-merge is its own.
test("promote: auto several tasks each get their own", async (t) => {
  const p = Promo.copy(t);
  await p.task("T-2", "two.txt", "work of T-2");
  p.land("T-2");
  const runner = p.clone();
  p.write(".ai/config.yaml", `${fs.readFileSync(path.join(runner, ".ai", "config.yaml"), "utf8")}git.promote_merge: auto\n`, runner);
  const r = await p.runOnRunner(runner, "task", "promote", "--commit", p.rev("origin/staging"), "T-1", "T-2");
  assert.equal(r.code, 0, r.all);
  has(p.stub.mergeLog.join("\n"), `--match-head-commit ${p.rev("origin/task/T-1")}`);
  assert.equal(p.stub.mergeLog.filter((l) => l.includes("--auto --merge")).length, 2, p.stub.mergeLog.join("\n"));
});

test("promote: auto on gitlab sets auto merge at the tip", async (t) => {
  const p = Promo.copy(t);
  p.gitlab();
  p.auto("merge");
  const r = await p.run("task", "promote", "T-1");
  assert.equal(r.code, 0, r.all);
  has(r.all, `auto-merge on ${MR99}`);
  assert.deepEqual(p.stub.glabMergeLog, [`99 --auto-merge --sha ${p.rev("origin/task/T-1")} --yes`]);
});

test("promote: auto on gitlab needs a pipeline to succeed", async (t) => {
  const p = Promo.copy(t);
  p.gitlab();
  p.auto("merge");
  p.stub.glabProjectJson = '{"merge_method":"merge","squash_option":"default_off","only_allow_merge_if_pipeline_succeeds":false}\n';
  const r = await p.run("task", "promote", "T-1");
  assert.equal(r.code, 0, r.all);
  has(r.all, "auto-merge not switched on: the project does not require a successful pipeline to merge, so auto-merge would merge at once");
  assert.deepEqual(p.stub.glabMergeLog, []);
});

// --- against the tested commit -----------------------------------------------------------------------------------------

test("promote: refuses a task not on staging", async (t) => {
  const p = Promo.copy(t);
  await p.task("T-2", "two.txt", "work of T-2");
  const r = await p.run("task", "promote", "T-2");
  refused(r, `task promote: task/T-2 is not in the tested commit ${p.short("origin/staging")} of staging: none of its own commits is there.`);
  assert.equal(p.stub.createArgv, undefined);
});

// A fix pushed after the test run is not in the tested commit, even once it is on staging: --commit names what was tested.
test("promote: refuses a fix after the tested commit", async (t) => {
  const p = Promo.copy(t);
  const tested = p.rev("origin/staging");
  p.write("one.txt", "work of T-1\nfix\n");
  p.commitAll("Fix of T-1");
  p.land("T-1");
  const before = p.rev("origin/task/T-1");
  let r = await p.run("task", "promote", "T-1", "--commit", tested);
  refused(
    r,
    `task promote: task/T-1 has commit(s) of its own that the tested commit ${p.short(tested)} does not have:`,
    "Fix of T-1",
    "A fix made after the test must be tested before it reaches main",
  );
  p.assertNothingSent(before);
  r = await p.run("task", "promote", "T-1");
  assert.equal(r.code, 0, r.all);
});

// The promotion and the staging pull request share the task branch: a fix after the promotion was opened cannot reach
// staging while that one is open, so the refusal says to close it first (finding F16).
test("promote: a fix after an open promotion says to close it first", async (t) => {
  const p = Promo.copy(t);
  const tested = p.rev("origin/staging");
  p.stub.openMain = `${PR5}\n`;
  p.write("one.txt", "work of T-1\nfix\n");
  p.commitAll("Fix of T-1");
  p.land("T-1");
  const before = p.rev("origin/task/T-1");
  const r = await p.run("task", "promote", "T-1", "--commit", tested);
  refused(
    r,
    `The open pull request ${PR5} already carries them`,
    "Close it first: it comes from this same branch, so jig task ship refuses while it is open",
    "run jig task promote again after the test",
  );
  p.assertNothingSent(before);
});

test("promote: refuses a commit nobody pushed", async (t) => {
  const p = Promo.copy(t);
  const before = p.rev("origin/task/T-1");
  p.write("one.txt", "work of T-1\nfix\n");
  p.commitAll("Unpushed fix");
  const r = await p.run("task", "promote", "T-1");
  refused(r, "Unpushed fix (not pushed)");
  p.assertNothingSent(before);
});

test("promote: refuses a branch staging was merged into", async (t) => {
  const p = Promo.copy(t);
  await p.task("T-2", "two.txt", "work of T-2");
  p.land("T-2");
  p.git("checkout", "-q", "task/T-1");
  p.git("merge", "-q", "--no-ff", "-m", "Merge staging into task/T-1", "origin/staging");
  p.git("push", "-q", "origin", "task/T-1");
  p.land("T-1");
  const before = p.rev("origin/task/T-1");
  const r = await p.run("task", "promote", "T-1");
  refused(
    r,
    "task promote: task/T-1 is not a clean task branch: it carries work that main does not have and that is not its own:",
    `  a merge of staging into task/T-1 (${p.short("origin/task/T-1")})`,
    "Rebuild the branch from main with its own commits only",
  );
  p.assertNothingSent(before);
});

test("promote: refuses a tested commit off staging", async (t) => {
  const p = Promo.copy(t);
  const before = p.rev("origin/task/T-1");
  // main is on staging but holds nothing of T-1: a commit of staging, tested before T-1 landed.
  let r = await p.run("task", "promote", "T-1", "--commit", "main");
  refused(r, "task/T-1 is not in the tested commit");
  p.git("checkout", "-q", "-b", "elsewhere", "main");
  p.commit("x.txt", "x", "elsewhere");
  r = await p.run("task", "promote", "T-1", "--commit", "elsewhere");
  refused(r, "task promote: elsewhere is not a commit of origin/staging");
  p.assertNothingSent(before);
  r = await p.run("task", "promote", "T-1", "--commit", "0123456789abcdef0123456789abcdef01234567");
  refused(r, "names no commit here; fetch it and run again");
});

test("promote: refuses a branch that diverged from origin", async (t) => {
  const p = Promo.copy(t);
  p.git("checkout", "-q", "main");
  const other = p.clone("other");
  p.git("-C", other, "checkout", "-q", "task/T-1");
  p.write("b.txt", "b\n", other);
  p.git("-C", other, "add", "b.txt");
  p.git("-C", other, "commit", "-q", "-m", "theirs");
  p.git("-C", other, "push", "-q", "origin", "task/T-1");
  p.git("fetch", "-q", "origin");
  const before = p.rev("origin/task/T-1");
  p.git("checkout", "-q", "task/T-1");
  p.commit("a.txt", "a", "ours");
  const r = await p.run("task", "promote", "T-1");
  refused(r, "task promote: task/T-1 here and on origin have diverged; nothing is forced.");
  p.assertNothingSent(before);
});

// --- the conflict with the base ----------------------------------------------------------------------------------------

test("promote: hands a conflict with the base to a person", async (t) => {
  const p = Promo.copy(t);
  p.conflict();
  const before = p.rev("origin/task/T-1");
  const head = p.rev("HEAD");
  const worktrees = p.git("worktree", "list").split("\n").length;
  const r = await p.run("task", "promote", "T-1");
  assert.equal(r.code, 3, r.all);
  has(r.all, "task promote: task/T-1 conflicts with main in:");
  has(r.all, "  shared.txt");
  has(r.all, "Nothing was pushed. Merge main into the task branch");
  p.assertNothingSent(before);
  assert.equal(p.rev("HEAD"), head);
  assert.equal(p.git("worktree", "list").split("\n").length, worktrees, "the trial merge's worktree must be gone");
  assert.ok(!fs.existsSync(path.join(p.dir, ".git", "MERGE_HEAD")));
  assert.equal(p.git("status", "--porcelain", "--untracked-files=no"), "");
});

// The person's rerere, with a resolution recorded and autoupdate on, would stage the conflicting path in the trial merge:
// the conflict is still named.
test("promote: names a conflict rerere has a resolution for", async (t) => {
  const p = Promo.copy(t);
  p.conflict();
  p.git("config", "rerere.enabled", "true");
  p.git("config", "rerere.autoupdate", "true");
  p.gitTry(p.dir, "merge", "-q", "origin/main");
  p.write("shared.txt", "resolved\n");
  p.git("add", "shared.txt");
  p.git("commit", "-q", "--no-edit");
  p.git("reset", "-q", "--hard", "HEAD~1");
  const r = await p.run("task", "promote", "T-1");
  assert.equal(r.code, 3, r.all);
  has(r.all, "task promote: task/T-1 conflicts with main in:");
  has(r.all, "  shared.txt");
});

// Run again with a promotion open, the conflict still prints its link.
test("promote: a conflict on an open promotion keeps its link", async (t) => {
  const p = Promo.copy(t);
  p.conflict();
  p.stub.openMain = `${PR5}\n`;
  const r = await p.run("task", "promote", "T-1");
  assert.equal(r.code, 3, r.all);
  has(r.all, `pr ${PR5} (already open)`);
});

// The merge of the base a person resolved is pushed, and it is not the task's own work: the task stays on staging.
test("promote: pushes the resolved merge of the base", async (t) => {
  const p = Promo.copy(t);
  p.conflict();
  p.gitTry(p.dir, "merge", "-q", "origin/main");
  p.write("shared.txt", "resolved\n");
  p.git("add", "shared.txt");
  p.git("commit", "-q", "--no-edit");
  const r = await p.run("task", "promote", "T-1");
  assert.equal(r.code, 0, r.all);
  has(r.all, "pushed task/T-1");
  has(r.all, `pr ${PR7}`);
  assert.equal(p.rev("HEAD"), p.remoteRef("refs/heads/task/T-1"));
  const list = await p.run("task", "list", "--json");
  has(list.out, '"staging":"on"');
});

// --- dependencies ------------------------------------------------------------------------------------------------------

test("promote: warns of a dependency still on staging", async (t) => {
  const p = Promo.copy(t);
  await p.task("T-2", "two.txt", "work of T-2");
  p.land("T-2");
  await p.ok("queue", "depend", "T-2", "--on", "T-1", "--reason", "needs one.txt");
  const r = await p.run("task", "promote", "T-2");
  assert.equal(r.code, 0, r.all);
  has(
    r.all,
    "task promote: warning: T-2 depends on T-1 (queue: needs one.txt), which is on staging but not in main; promote T-1 with this task or before it",
  );
  has(p.stub.createBody as string, "Depends on");
  has(p.stub.createBody as string, "- T-2 depends on T-1 (queue: needs one.txt)");
});

test("promote: says nothing of a dependency in the base", async (t) => {
  const p = Promo.copy(t);
  await p.task("T-2", "two.txt", "work of T-2");
  p.land("T-2");
  await p.ok("queue", "depend", "T-2", "--on", "T-1", "--reason", "needs one.txt");
  p.git("checkout", "-q", "main");
  p.git("merge", "-q", "--no-ff", "-m", "Merge T-1", "task/T-1");
  p.git("push", "-q", "origin", "main");
  p.git("checkout", "-q", "task/T-2");
  const r = await p.run("task", "promote", "T-2");
  assert.equal(r.code, 0, r.all);
  lacks(r.all, "warning");
  lacks(p.stub.createBody as string, "Depends on");
});

// --- a CI runner -------------------------------------------------------------------------------------------------------

// A clone of origin with no workspace, no queue and no agent.git.
test("promote: runs on a ci runner with no workspace", async (t) => {
  const p = Promo.copy(t);
  const runner = p.clone();
  const r = await p.runOnRunner(runner, "task", "promote", "T-1");
  assert.equal(r.code, 0, r.all);
  has(r.all, `pr ${PR7}`);
  has(p.stub.createArgv as string, "--head\ntask/T-1");
  assert.ok(!fs.existsSync(path.join(runner, ".ai", "workspace", "tasks", "T-1")), "a runner must not get a workspace");
});

test("promote: in a checkout needs agent git pr", async (t) => {
  const p = Promo.copy(t);
  const runner = p.clone();
  let r = await p.runAt(runner, {}, undefined, "task", "promote", "T-1");
  assert.equal(r.code, 3, r.all);
  has(r.all, "task promote: agent.git is none in this clone; opening the pull request into main is the person's. Nothing was pushed.");
  assert.equal(p.stub.createArgv, undefined);
  r = await p.runAt(runner, { CI: "false" }, undefined, "task", "promote", "T-1");
  assert.equal(r.code, 3, r.all);
});

// CI set in a person's checkout (some tools export it) is no runner where the task's workspace is: the person's agent.git
// still decides.
test("promote: with ci set in a checkout with the workspace needs agent git", async (t) => {
  const p = Promo.copy(t);
  p.localSet("agent.git", "none");
  const r = await p.runAt(p.dir, { CI: "1" }, undefined, "task", "promote", "T-1");
  assert.equal(r.code, 3, r.all);
  has(r.all, "task promote: agent.git is none in this clone; opening the pull request into main is the person's. Nothing was pushed.");
  assert.equal(p.stub.createArgv, undefined);
});

test("promote: refuses a shallow clone", async (t) => {
  const p = Promo.copy(t);
  const runner = path.join(p.root, "shallow");
  p.git("-C", p.root, "clone", "-q", "--depth", "1", "--no-single-branch", `file://${p.origin.replaceAll("\\", "/")}`, "shallow");
  const r = await p.runOnRunner(runner, "task", "promote", "T-1");
  refused(r, "task promote: this clone is shallow");
  assert.equal(p.stub.createArgv, undefined);
});

// --- refused before anything is sent -----------------------------------------------------------------------------------

test("promote: refuses off the staging flow", async (t) => {
  const p = Promo.copy(t);
  p.cfgSet("git.flow", "direct");
  const r = await p.run("task", "promote", "T-1");
  refused(r, "task promote: the git flow is direct, not staging; a task reaches main by jig task ship");
  assert.equal(p.stub.createArgv, undefined);
});

test("promote: refuses a task of an epic", async (t) => {
  const p = Promo.copy(t);
  p.rewriteState("T-1", (x) => x.replace(/^base_branch:.*$/m, "base_branch: epic/x"));
  const r = await p.run("task", "promote", "T-1");
  refused(r, "task promote: T-1 is cut from epic/x, not main; the staging flow does not apply to it");
});

test("promote: refuses a task on autopilot", async (t) => {
  const p = Promo.copy(t);
  p.rewriteState("T-1", (x) => `${x}autopilot: on\n`);
  const r = await p.run("task", "promote", "T-1");
  refused(r, "runs on autopilot, which never promotes");
  assert.equal(p.stub.createArgv, undefined);
});

test("promote: refuses a call with no task", async (t) => {
  const p = Promo.copy(t);
  const r = await p.run("task", "promote");
  refused(r, "usage: jig task promote <id>", "jig task promote --commit <sha> --all");
  assert.equal(p.stub.createArgv, undefined);
});

test("promote: refuses a task with no branch", async (t) => {
  const p = Promo.copy(t);
  const r = await p.run("task", "promote", "T-9");
  refused(r, "task promote: origin has no branch task/T-9; what was not pushed was not tested");
});

// git translates its messages: a missing branch is told in any language. The git here speaks German unless LC_ALL is C,
// as a git with translations does.
test("promote: refuses a task with no branch in another language", async (t) => {
  const p = Promo.copy(t);
  const r = await p.runHooked(germanGit, "task", "promote", "T-9");
  refused(r, "task promote: origin has no branch task/T-9; what was not pushed was not tested");
});

test("promote: with no forge needs a person", async (t) => {
  const p = Promo.copy(t);
  p.cfgSet("forge", "none");
  const r = await p.run("task", "promote", "T-1");
  assert.equal(r.code, 3, r.all);
  has(r.all, "task promote: no forge available; open the pull request from task/T-1 into main by hand");
});

// A branch origin lacks or is behind is pushed by the promotion; with no forge the refusal tells the person to push it
// first, and nothing was pushed.
test("promote: with no forge and an unpushed branch says push first", async (t) => {
  const p = Promo.copy(t);
  p.cfgSet("forge", "none");
  // A commit of T-1 that reached staging but not origin's task/T-1: the local branch is ahead of origin's, so the
  // promotion would have to push it.
  p.commit("later.txt", "later", "Later work of T-1");
  p.git("checkout", "-q", "staging");
  p.git("merge", "-q", "--no-ff", "-m", "Land T-1 again on staging", "task/T-1");
  p.git("push", "-q", "origin", "staging");
  p.git("checkout", "-q", "task/T-1");
  const originBefore = p.git("ls-remote", "origin");
  const r = await p.run("task", "promote", "T-1", "--json");
  assert.equal(r.code, 1, r.all);
  assert.equal(errorCode(r.out), "forge-unavailable", r.out);
  has(r.out, "push task/T-1 to the remote first");
  has(r.out, "Nothing was pushed.");
  assert.equal(p.git("ls-remote", "origin"), originBefore);
});

// No forge is found out before the clone's revision is claimed and before anything is pushed: the refusal of a person's
// promotion leaves both alone.
test("promote: by human without a forge claims and pushes nothing", async (t) => {
  const p = Promo.copy(t);
  p.byHuman();
  p.cfgSet("forge", "none");
  const rev = await p.revision();
  const originBefore = p.git("ls-remote", "origin");
  const r = await p.run("task", "promote", "T-1", "--by", "human", "--json");
  assert.equal(r.code, 1, r.all);
  assert.equal(errorCode(r.out), "forge-unavailable", r.out);
  has(r.out, "Nothing was pushed.");
  assert.equal(await p.revision(), rev, "the refusal claimed the revision");
  assert.equal(p.git("ls-remote", "origin"), originBefore);
});

// A fetch that fails is a refusal, not a warning: judged on a stale origin/task/T-1, the pull request would open on origin's
// real branch, which here holds a fix pushed from another clone after the test.
test("promote: refuses when a branch cannot be fetched", async (t) => {
  const p = Promo.copy(t);
  const other = p.clone("other");
  p.git("-C", other, "checkout", "-q", "task/T-1");
  p.write("late.txt", "late\n", other);
  p.git("-C", other, "add", "late.txt");
  p.git("-C", other, "commit", "-q", "-m", "Untested fix");
  p.git("-C", other, "push", "-q", "origin", "task/T-1");
  const theirs = p.remoteRef("refs/heads/task/T-1");
  let r = await p.runHooked(gitFailsOn("fetch"), "task", "promote", "T-1");
  refused(
    r,
    "task promote: could not fetch main from origin, so it cannot be judged as origin has it now. Nothing was pushed and no pull request opened",
    "could not read from remote repository",
  );
  assert.equal(p.stub.createArgv, undefined);
  assert.equal(p.remoteRef("refs/heads/task/T-1"), theirs);
  r = await p.run("task", "promote", "T-1");
  refused(r, "Untested fix");
  assert.equal(p.stub.createArgv, undefined);
});
