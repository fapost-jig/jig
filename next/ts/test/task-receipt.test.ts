// `jig task receipt`: the review receipt a reviewer signs (what the review read, pinned by content), written with
// `--stage`, read back with `--check`, and the completion gates and the ship that refuse a stale one. Moved from
// tests/task.t.sh (task bash-tests-to-ts-3). The behaviour rests on adr-20260921-review-receipt-pins-what-was-reviewed,
// adr-20261003-receipt-pins-what-the-review-read (diff and context, not the tree), adr-20261004-a-route-stage-is-proven-by-its-record
// (the gates) and, for the findings a dismissal leaves current, adr-20261207-review-findings-are-decided-in-the-task (see
// findings-policy.test.ts). `--since-review` is in task-receipt-since-review.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { git, jigTask, localConfig, ok, readFile, stateValue, taskDir, taskProject, writeFile } from "./task-helpers.ts";
import { nestedProject } from "./task-worktree-helpers.ts";
import { RECEIPT, append, baseMoves, commitConvention, commitGlobals, receiptKey, receiptText, reviewed } from "./task-receipt-helpers.ts";

const DAY = "2026-11-27";
const check = async (dir: string): Promise<{ code: number; out: string }> => {
  const r = await jigTask(dir, ["receipt", "T-1", "--check"]);
  // The `reviewer:` line says who signed, which task-receipt-author.test.ts covers; these tests read the receipt's own line.
  return { code: r.code, out: r.out.split("\n").filter((l) => !l.startsWith("reviewer: ")).join("\n").trim() };
};

test("receipt writes every key, pinned to the task's own change, and prints the same text", async (t) => {
  const dir = taskProject(t);
  commitGlobals(dir);
  await ok(dir, ["task", "new", "T-1", "--class", "T2"]);
  await ok(dir, ["task", "start", "T-1"]);
  writeFile(dir, ".ai/workspace/tasks/T-1/design.md", "# design\n");
  const baseCommit = stateValue(dir, "T-1", "base_commit");

  const r = await jigTask(dir, ["receipt", "T-1", "--stage", "review"]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^stage: review$/m);
  assert.equal(r.out, receiptText(dir));
  const keys = receiptText(dir)
    .split("\n")
    .map((l) => /^([a-z_]+):/.exec(l)?.[1])
    .filter((k) => k !== undefined && k !== "context_doc");
  assert.deepEqual(keys, ["stage", "stages", "reviewed_at", "tree", "diff", "context", "merge_base", "base_commit", "head", "design", "findings", "review_session", "signed_at"]);
  assert.equal(receiptKey(dir, "reviewed_at"), DAY);
  assert.equal(receiptKey(dir, "base_commit"), baseCommit);
  assert.equal(receiptKey(dir, "findings"), "-");
  assert.notEqual(receiptKey(dir, "design"), "-");
  assert.notEqual(receiptKey(dir, "diff"), "");
  assert.notEqual(receiptKey(dir, "context"), "");
  // The merge base is a commit: the one the task's branch left its base at.
  const mb = receiptKey(dir, "merge_base") as string;
  assert.equal(git(dir, "cat-file", "-t", mb).trim(), "commit");
  assert.equal(mb, git(dir, "merge-base", "HEAD", "main").trim());
  assert.equal(receiptKey(dir, "head"), git(dir, "rev-parse", "HEAD").trim());

  // A re-review under another stage replaces the stage and keeps the stages it was written for.
  const again = await jigTask(dir, ["receipt", "T-1", "--stage", "architecture-review"]);
  assert.equal(again.code, 0, again.err);
  assert.equal(receiptKey(dir, "stage"), "architecture-review");
  assert.equal(receiptKey(dir, "stages"), "review,architecture-review");
  assert.ok(!/^stage: review$/m.test(receiptText(dir)));
});

test("receipt reads through a throwaway index: what is staged stays staged, byte for byte", async (t) => {
  const dir = taskProject(t);
  await ok(dir, ["task", "new", "T-1", "--class", "T2"]);
  await ok(dir, ["task", "start", "T-1"]);
  writeFile(dir, "staged.txt", "staged\n");
  git(dir, "add", "staged.txt");
  const cached = git(dir, "diff", "--cached", "--name-only");
  const index = git(dir, "ls-files", "-s");
  await ok(dir, ["task", "receipt", "T-1", "--stage", "review"]);
  assert.equal(git(dir, "diff", "--cached", "--name-only"), cached);
  assert.equal(git(dir, "ls-files", "-s"), index);
});

test("receipt refuses a task whose branch is checked out nowhere, and --check counts the unreadable tree as changed", async (t) => {
  const dir = taskProject(t);
  await ok(dir, ["task", "new", "T-1", "--class", "T2"]);
  await ok(dir, ["task", "start", "T-1"]);
  git(dir, "checkout", "-q", "main");
  const r = await jigTask(dir, ["receipt", "T-1", "--stage", "review"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /task receipt: task\/T-1 is not checked out in any worktree; review the task where its branch is/);
  assert.equal(fs.existsSync(path.join(dir, RECEIPT)), false);

  git(dir, "checkout", "-q", "task/T-1");
  await ok(dir, ["task", "receipt", "T-1", "--stage", "review"]);
  git(dir, "checkout", "-q", "main");
  const c = await check(dir);
  assert.equal(c.code, 1);
  assert.match(c.out, /^receipt: stale \(diff/);
});

test("receipt refuses an unknown task, a missing stage or value, a bad stage or argument, and options that exclude each other", async (t) => {
  const dir = taskProject(t);
  await ok(dir, ["task", "new", "T-1", "--class", "T2"]);
  await ok(dir, ["task", "start", "T-1"]);
  const refuse = async (args: readonly string[], message: RegExp): Promise<void> => {
    const r = await jigTask(dir, ["receipt", ...args]);
    assert.equal(r.code, 1, args.join(" "));
    assert.match(r.err, message);
  };
  await refuse(["nope", "--stage", "review"], /task receipt: unknown task: nope/);
  await refuse(["T-1"], /usage: jig task receipt/);
  await refuse(["T-1", "--stage"], /task receipt: --stage requires a value/);
  await refuse(["T-1", "--stage", "bogus"], /task receipt: invalid stage: bogus \(expected review\|architecture-review\)/);
  await refuse(["T-1", "--bogus"], /task receipt: unknown argument: --bogus/);
  await refuse(["T-1", "--check", "--stage", "review"], /task receipt: --stage and --check are mutually exclusive/);
  await refuse(["T-1", "--since-review", "--stage", "review"], /--since-review takes no --stage or --check/);
  await refuse(["T-1", "--since-review", "--check"], /--since-review takes no --stage or --check/);
  await refuse(["T-1", "--check", "--format", "paths"], /--format goes with --since-review/);
  assert.equal(fs.existsSync(path.join(dir, RECEIPT)), false);
});

test("check says none for a task without a receipt, none required and exit 1 for T4, and current right after writing", async (t) => {
  const dir = taskProject(t);
  await ok(dir, ["task", "new", "T-1", "--class", "T2"]);
  await ok(dir, ["task", "start", "T-1"]);
  assert.deepEqual(await check(dir), { code: 0, out: "receipt: none" });
  await ok(dir, ["task", "receipt", "T-1", "--stage", "review"]);
  assert.deepEqual(await check(dir), { code: 0, out: "receipt: current" });

  const t4 = taskProject(t);
  await ok(t4, ["task", "new", "T-1", "--class", "T4", "--goal", "The goal."]);
  await ok(t4, ["task", "start", "T-1"]);
  assert.deepEqual(await check(t4), { code: 1, out: "receipt: none (required for T4)" });
});

test("check goes stale on the task's own change, by content, and not on knowledge, specs or a commit of the reviewed content", async (t) => {
  const dir = taskProject(t);
  writeFile(dir, "AGENTS.md", "# agents\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "agents");
  await ok(dir, ["task", "new", "T-1", "--class", "T2"]);
  await ok(dir, ["task", "start", "T-1"]);
  writeFile(dir, "work.txt", "work in progress\n");
  await ok(dir, ["task", "receipt", "T-1", "--stage", "review"]);

  // A tracked file edited, and a new untracked file: both are the task's change.
  append(dir, "AGENTS.md", "# edited\n");
  let c = await check(dir);
  assert.equal(c.code, 1);
  assert.equal(c.out, `receipt: stale (diff, reviewed ${DAY})`);
  git(dir, "checkout", "--", "AGENTS.md");
  assert.equal((await check(dir)).out, "receipt: current");
  writeFile(dir, "untracked.txt", "new\n");
  c = await check(dir);
  assert.equal(c.code, 1);
  assert.match(c.out, /^receipt: stale \(diff/);
  fs.rmSync(path.join(dir, "untracked.txt"));

  // The task's own knowledge and specs are written after the review (consolidation): not a change to review.
  writeFile(dir, ".ai/knowledge/domains/foo/OVERVIEW.md", "x\n");
  writeFile(dir, ".ai/specs/bar/roadmap.md", "x\n");
  assert.equal((await check(dir)).out, "receipt: current");

  // Committing the reviewed content changes nothing; amending it to other content does.
  git(dir, "add", "work.txt");
  git(dir, "commit", "-q", "-m", "commit the reviewed content");
  assert.equal((await check(dir)).out, "receipt: current");
  writeFile(dir, "work.txt", "different content\n");
  git(dir, "add", "work.txt");
  git(dir, "commit", "-q", "--amend", "-m", "amended");
  c = await check(dir);
  assert.equal(c.code, 1);
  assert.match(c.out, /^receipt: stale \(diff/);
});

test("check leaves what a merge of the base brought in out of the task's change, and not a file the task also touches", async (t) => {
  const dir = taskProject(t);
  await ok(dir, ["task", "new", "T-1", "--class", "T2"]);
  await ok(dir, ["task", "start", "T-1"]);
  writeFile(dir, "work.txt", "the task work\n");
  git(dir, "add", "work.txt");
  git(dir, "commit", "-q", "-m", "task work");
  await ok(dir, ["task", "receipt", "T-1", "--stage", "review"]);

  baseMoves(dir, () => writeFile(dir, "other.txt", "someone else\n"), "unrelated change on the base");
  assert.ok(fs.existsSync(path.join(dir, "other.txt")));
  assert.deepEqual(await check(dir), { code: 0, out: "receipt: current" });
  // The same merge, and the task's own file changes after the review.
  writeFile(dir, "work.txt", "the task work, changed\n");
  const c = await check(dir);
  assert.equal(c.code, 1);
  assert.match(c.out, /^receipt: stale \(diff, reviewed/);

  // A base change to a file the task also edited changes the task's diff once merged: the review did not see that.
  const d2 = taskProject(t);
  writeFile(d2, "shared.txt", "line one\nline two\nline three\n");
  git(d2, "add", "-A");
  git(d2, "commit", "-q", "-m", "shared file");
  await ok(d2, ["task", "new", "T-1", "--class", "T2"]);
  await ok(d2, ["task", "start", "T-1"]);
  writeFile(d2, "shared.txt", "line one\nline two\nline three\ntask line\n");
  git(d2, "add", "-A");
  git(d2, "commit", "-q", "-m", "task edit");
  await ok(d2, ["task", "receipt", "T-1", "--stage", "review"]);
  baseMoves(d2, () => writeFile(d2, "shared.txt", "base line\nline one\nline two\nline three\n"), "base edits the same file");
  const c2 = await check(d2);
  assert.equal(c2.code, 1);
  assert.match(c2.out, /^receipt: stale \(diff, reviewed/);
});

test("check follows the knowledge the review resolved, not the task's own edits of it, and the gate says it is not the code", async (t) => {
  const dir = taskProject(t);
  commitGlobals(dir);
  commitConvention(dir);
  await ok(dir, ["task", "new", "T-1", "--class", "T2"]);
  await ok(dir, ["task", "start", "T-1"]);
  writeFile(dir, "work.txt", "the task work\n");
  git(dir, "add", "work.txt");
  git(dir, "commit", "-q", "-m", "task work");
  await ok(dir, ["task", "receipt", "T-1", "--stage", "review"]);

  // The task's own knowledge, written at consolidation: a new document, and an edit of the one the review resolved.
  writeFile(dir, ".ai/knowledge/adr-own.md", "---\nid: adr-own\ntype: adr\nstatus: accepted\npaths:\n  - work.txt\nsummary: The task's own decision.\n---\n# The task decided this\n");
  assert.equal((await check(dir)).out, "receipt: current");
  append(dir, ".ai/knowledge/rule-work.md", "the task adds a note\n");
  assert.equal((await check(dir)).out, "receipt: current");
  const since = await jigTask(dir, ["receipt", "T-1", "--since-review"]);
  assert.ok(!since.out.includes("knowledge the review relied on changed"), since.out);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "the task's knowledge");
  assert.equal((await check(dir)).out, "receipt: current");

  // The convention changes by another hand, merged in: the knowledge under the same diff moved.
  baseMoves(
    dir,
    () => writeFile(dir, ".ai/knowledge/rule-work.md", readFile(dir, ".ai/knowledge/rule-work.md").replace(/^summary: .*$/m, "summary: Work files follow this, revised.")),
    "the base revises the convention",
  );
  const c = await check(dir);
  assert.equal(c.code, 1);
  assert.match(c.out, /^receipt: stale \(context, reviewed/);
  await ok(dir, ["task", "set", "T-1", "status", "ready"]).then(
    () => assert.fail("status ready passed a receipt stale in context"),
    (e: Error) => assert.match(e.message, /the knowledge the review relied on, not the code/),
  );
});

test("a receipt with no merge base pins the whole tree, and one from before `diff` is compared by tree", async (t) => {
  const dir = taskProject(t);
  await ok(dir, ["task", "new", "T-1", "--class", "T2"]);
  await ok(dir, ["task", "start", "T-1"]);
  const statePath = path.join(taskDir(dir, "T-1"), "state");
  fs.writeFileSync(
    statePath,
    readFile(dir, ".ai/workspace/tasks/T-1/state")
      .replace(/^base_branch:.*$/m, "base_branch: no-such-branch")
      .replace(/^base_commit:.*$/m, `base_commit: ${"0".repeat(40)}`),
  );
  await ok(dir, ["task", "receipt", "T-1", "--stage", "review"]);
  assert.match(receiptKey(dir, "diff") as string, /^tree:/);
  assert.equal(receiptKey(dir, "context"), "-");
  assert.equal((await check(dir)).out, "receipt: current");
  writeFile(dir, "unrelated.txt", "unrelated\n");
  let c = await check(dir);
  assert.equal(c.code, 1);
  assert.match(c.out, /^receipt: stale \(diff/);

  // A receipt written before `diff` and `context` existed is compared by `tree`.
  const d2 = taskProject(t);
  await ok(d2, ["task", "new", "T-1", "--class", "T2"]);
  await ok(d2, ["task", "start", "T-1"]);
  await ok(d2, ["task", "receipt", "T-1", "--stage", "review"]);
  const old = receiptText(d2)
    .split("\n")
    .filter((l) => !l.startsWith("diff:") && !l.startsWith("context:"))
    .join("\n");
  writeFile(d2, RECEIPT, old);
  assert.equal((await check(d2)).out, "receipt: current");
  writeFile(d2, "untracked.txt", "new\n");
  c = await check(d2);
  assert.equal(c.code, 1);
  assert.match(c.out, /^receipt: stale \(tree, reviewed/);
});

test("check names the design, the T4 spec and alternatives it covers, and the findings ledger when they change", async (t) => {
  const dir = taskProject(t);
  await ok(dir, ["task", "new", "T-1", "--class", "T2"]);
  await ok(dir, ["task", "start", "T-1"]);
  const designFile = ".ai/workspace/tasks/T-1/design.md";
  writeFile(dir, designFile, "# design v1\n");
  await ok(dir, ["task", "receipt", "T-1", "--stage", "review"]);
  writeFile(dir, designFile, "# design v2\n");
  let c = await check(dir);
  assert.equal(c.code, 1);
  assert.match(c.out, /^receipt: stale \(design/);

  const d2 = taskProject(t);
  await ok(d2, ["task", "new", "T-1", "--class", "T2"]);
  await ok(d2, ["task", "start", "T-1"]);
  await ok(d2, ["task", "receipt", "T-1", "--stage", "review"]);
  await ok(d2, ["task", "finding", "add", "T-1", "--severity", "P2", "--where", "-", "--summary", "minor"]);
  c = await check(d2);
  assert.equal(c.code, 1);
  assert.match(c.out, /^receipt: stale \(findings/);

  // For a T4 task the design hash covers the spec and the alternatives too.
  const t4 = taskProject(t);
  await ok(t4, ["task", "new", "T-1", "--class", "T4", "--goal", "The goal."]);
  await ok(t4, ["task", "start", "T-1"]);
  writeFile(t4, designFile, "# design\n");
  writeFile(t4, ".ai/workspace/tasks/T-1/spec.md", "# spec\n");
  writeFile(t4, ".ai/workspace/tasks/T-1/alternatives.md", "# alt\n");
  await ok(t4, ["task", "receipt", "T-1", "--stage", "review"]);
  writeFile(t4, ".ai/workspace/tasks/T-1/spec.md", "# spec v2\n");
  c = await check(t4);
  assert.equal(c.code, 1);
  assert.match(c.out, /^receipt: stale \(design/);
});

test("status ready and the knowledge decision refuse a stale receipt, naming what moved, and a T4 task with none", async (t) => {
  const dir = taskProject(t);
  writeFile(dir, "AGENTS.md", "# agents\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "agents");
  await ok(dir, ["task", "new", "T-1", "--class", "T2"]);
  await ok(dir, ["task", "start", "T-1"]);
  await ok(dir, ["task", "receipt", "T-1", "--stage", "review"]);
  append(dir, "AGENTS.md", "# edited\n");
  let r = await jigTask(dir, ["set", "T-1", "status", "ready"]);
  assert.equal(r.code, 1);
  assert.match(
    r.err,
    new RegExp(
      `task set: review is stale: code changed since review on ${DAY} \\(diff; diff: the task's own change\\); re-review and run: jig task receipt T-1 --stage review`,
    ),
  );
  assert.equal(stateValue(dir, "T-1", "status"), "active");

  // The knowledge decision re-checks the receipt: it went stale after the status was set.
  git(dir, "checkout", "--", "AGENTS.md");
  await ok(dir, ["task", "set", "T-1", "status", "ready"]);
  append(dir, "AGENTS.md", "# edited again\n");
  r = await jigTask(dir, ["set", "T-1", "knowledge_consolidated", "true"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /review is stale: code changed since review on/);
  assert.equal(stateValue(dir, "T-1", "knowledge_consolidated"), "false");

  const t4 = taskProject(t);
  await ok(t4, ["task", "new", "T-1", "--class", "T4", "--goal", "The goal."]);
  await ok(t4, ["task", "start", "T-1"]);
  r = await jigTask(t4, ["set", "T-1", "status", "ready"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /task set: T4 needs a review receipt; run the independent review, then: jig task receipt T-1 --stage review/);
});

test("task ship refuses a receipt gone stale after the knowledge decision, by the change or by the knowledge, and commits nothing", async (t) => {
  const dir = await reviewed(t);
  localConfig(dir, "agent.git: pr");
  await ok(dir, ["task", "set", "T-1", "status", "ready"]);
  await ok(dir, ["task", "set", "T-1", "knowledge_consolidated", "true"]);
  append(dir, "work.txt", "edited after review\n");
  git(dir, "add", "work.txt");
  writeFile(dir, "msg.txt", "Ship T-1\n\nBody.\n");
  const head = git(dir, "rev-parse", "HEAD");
  let r = await jigTask(dir, ["ship", "T-1", "--message-file", "msg.txt"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /review is stale: code changed since review on/);
  assert.equal(git(dir, "rev-parse", "HEAD"), head);
  assert.match(git(dir, "status", "--porcelain", "--", "work.txt"), /^M\s+work\.txt/);

  // The code is as reviewed, but the convention under it was rewritten on the base and merged in.
  const d2 = await reviewed(t, { convention: true });
  localConfig(d2, "agent.git: pr");
  await ok(d2, ["task", "set", "T-1", "status", "ready"]);
  await ok(d2, ["task", "set", "T-1", "knowledge_consolidated", "true"]);
  baseMoves(d2, () => append(d2, ".ai/knowledge/rule-work.md", "v2\n"), "the base rewrites the convention");
  writeFile(d2, "msg.txt", "Ship T-1\n\nBody.\n");
  r = await jigTask(d2, ["ship", "T-1", "--message-file", "msg.txt"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /review is stale/);
  assert.match(r.err, /context/);
});

test("a task in its own worktree is reviewed where its branch is: the filing checkout's changes are not its change", async (t) => {
  const dir = nestedProject(t);
  commitGlobals(dir);
  commitConvention(dir);
  await ok(dir, ["task", "new", "T-1", "--class", "T2"]);
  await ok(dir, ["task", "start", "T-1", "--worktree"]);
  const porcelain = git(dir, "worktree", "list", "--porcelain");
  const block = porcelain.split("\n\n").find((b) => b.includes("branch refs/heads/task/T-1")) ?? "";
  const wt = /^worktree (.*)$/m.exec(block)?.[1] as string;
  assert.ok(wt !== undefined && wt !== "", porcelain);
  // A commit of its own, so the worktree's HEAD differs from the filing checkout's.
  fs.writeFileSync(path.join(wt, "work.txt"), "the task work\n");
  git(wt, "add", "work.txt");
  git(wt, "commit", "-q", "-m", "task commit");
  await ok(dir, ["task", "receipt", "T-1", "--stage", "review"]);
  assert.equal(receiptKey(dir, "head"), git(wt, "rev-parse", "HEAD").trim());

  // A change in the filing checkout is not the task's change, and nor is an edit of the convention there.
  writeFile(dir, "unrelated.txt", "unrelated\n");
  append(dir, ".ai/knowledge/rule-work.md", "v2\n");
  assert.deepEqual(await check(dir), { code: 0, out: "receipt: current" });
  // A change in the task's own worktree is.
  fs.writeFileSync(path.join(wt, "more.txt"), "task work\n");
  let c = await check(dir);
  assert.equal(c.code, 1);
  assert.match(c.out, /^receipt: stale \(diff/);
  fs.rmSync(path.join(wt, "more.txt"));
  assert.equal((await check(dir)).out, "receipt: current");

  // Committed on the base and merged into the task's branch in its worktree, the convention is.
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "the base rewrites the convention");
  git(wt, "merge", "-q", "--no-edit", "main");
  c = await check(dir);
  assert.equal(c.code, 1);
  assert.match(c.out, /^receipt: stale \(context, reviewed/);
});
