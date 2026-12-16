// A finished task's branch leaves the checkout (adr-20261216-a-finished-branch-leaves-the-checkout): the housekeeping
// step, `jig checkout base`, the `checkout-on-finished-branch` status item and the `switch-to-base` row of the task
// actions table, on a project in a real git repository.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fixtureTask, hkProject, housekeeping, outOf, runtimePath } from "./hk-policy-helpers.ts";
import { git, jig } from "./task-helpers.ts";
import type { TestCtx } from "./task-helpers.ts";

const branchOf = (dir: string): string => git(dir, "symbolic-ref", "--short", "HEAD").trim();

/** A task's branch whose work is merged into main, checked out, with its task at `status`. */
function finishedCheckout(t: TestCtx, status = "consolidated"): string {
  const dir = hkProject(t);
  git(dir, "checkout", "-q", "-b", "task/fin-1");
  fs.writeFileSync(path.join(dir, "work.txt"), "work\n");
  git(dir, "add", "work.txt");
  git(dir, "commit", "-q", "-m", "work");
  git(dir, "checkout", "-q", "main");
  git(dir, "merge", "-q", "--ff-only", "task/fin-1");
  git(dir, "checkout", "-q", "task/fin-1");
  fixtureTask(dir, "fin-1", "task/fin-1", status);
  return dir;
}

/** A task's branch with a commit main does not have, checked out, its task still active. */
function openCheckout(t: TestCtx): string {
  const dir = hkProject(t);
  git(dir, "checkout", "-q", "-b", "task/open-1");
  fs.writeFileSync(path.join(dir, "work.txt"), "work\n");
  git(dir, "add", "work.txt");
  git(dir, "commit", "-q", "-m", "work");
  fixtureTask(dir, "open-1", "task/open-1", "active");
  return dir;
}

const data = (r: { out: string }): Record<string, unknown> => (JSON.parse(r.out) as { data: Record<string, unknown> }).data;
const failure = (r: { out: string }): { code: string; message: string } => (JSON.parse(r.out) as { error: { code: string; message: string } }).error;
const hkLog = (dir: string): string => fs.readFileSync(runtimePath(dir, "housekeeping.log"), "utf8");

// --- housekeeping ----------------------------------------------------------------------------------------------------

test("housekeeping takes a clean checkout off a finished task's branch, and says so", async (t) => {
  const dir = finishedCheckout(t);
  const r = await housekeeping(dir);
  assert.equal(branchOf(dir), "main", outOf(r));
  assert.ok(outOf(r).includes("housekeeping: switched this checkout from task/fin-1 to main (consolidated)"), outOf(r));
  assert.ok(hkLog(dir).includes(`checkout=${dir} action=switch from=task/fin-1 to=main`), hkLog(dir));
});

test("housekeeping leaves a checkout with uncommitted changes where it is, and says why", async (t) => {
  const dir = finishedCheckout(t);
  fs.writeFileSync(path.join(dir, "started.txt"), "begun\n");
  const r = await housekeeping(dir);
  assert.equal(branchOf(dir), "task/fin-1", outOf(r));
  assert.ok(outOf(r).includes("housekeeping: left this checkout on task/fin-1: this checkout has uncommitted changes"), outOf(r));
  assert.ok(hkLog(dir).includes(`checkout=${dir} action=keep-on branch=task/fin-1 reason=uncommitted-changes`), hkLog(dir));
});

test("housekeeping leaves a checkout where another session is working", async (t) => {
  const dir = finishedCheckout(t);
  fs.mkdirSync(runtimePath(dir, "working"), { recursive: true });
  fs.writeFileSync(runtimePath(dir, "working/other-session"), "command: task set other status active\n");
  const r = await housekeeping(dir);
  assert.equal(branchOf(dir), "task/fin-1", outOf(r));
  assert.ok(hkLog(dir).includes("action=keep-on branch=task/fin-1 reason=checkout-in-use"), hkLog(dir));
});

test("housekeeping leaves a branch whose commits are nowhere else", async (t) => {
  const dir = finishedCheckout(t);
  fs.writeFileSync(path.join(dir, "more.txt"), "more\n");
  git(dir, "add", "more.txt");
  git(dir, "commit", "-q", "-m", "more work after the merge");
  const r = await housekeeping(dir);
  assert.equal(branchOf(dir), "task/fin-1", outOf(r));
  assert.ok(hkLog(dir).includes("action=keep-on branch=task/fin-1 reason=unpushed-commits"), hkLog(dir));
});

test("housekeeping leaves a checkout where a jig verify is running", async (t) => {
  const dir = finishedCheckout(t);
  fs.mkdirSync(runtimePath(dir, "verify/busy"), { recursive: true });
  fs.writeFileSync(runtimePath(dir, "verify/busy/run"), `checkout: ${dir}\npid: ${process.ppid}\n`);
  const r = await housekeeping(dir);
  assert.equal(branchOf(dir), "task/fin-1", outOf(r));
  assert.ok(hkLog(dir).includes("reason=verify-running"), hkLog(dir));
});

test("a dry run says what it would do and does nothing", async (t) => {
  const dir = finishedCheckout(t);
  const r = await housekeeping(dir, ["--dry-run"]);
  assert.equal(branchOf(dir), "task/fin-1", outOf(r));
  assert.ok(outOf(r).includes("would switch this checkout from task/fin-1 to main"), outOf(r));
  assert.ok(!fs.existsSync(runtimePath(dir, "housekeeping.log")) || !hkLog(dir).includes("action=switch"));
});

test("an open task's branch stays where it is", async (t) => {
  const dir = openCheckout(t);
  const r = await housekeeping(dir);
  assert.equal(branchOf(dir), "task/open-1", outOf(r));
  assert.ok(!outOf(r).includes("this checkout"), outOf(r));
});

// --- jig checkout base ----------------------------------------------------------------------------------------------

test("jig checkout base goes back to main and answers what it did", async (t) => {
  const dir = finishedCheckout(t);
  const r = await jig(dir, ["checkout", "base", "--from", "task/fin-1", "--json"]);
  assert.equal(r.code, 0, r.err + r.out);
  const d = data(r);
  assert.deepEqual({ ...d, head: typeof d["head"] }, { from: "task/fin-1", to: "main", task: "fin-1", finished: "consolidated", head: "string", fast_forwarded: false });
  assert.equal(d["head"], git(dir, "rev-parse", "HEAD").trim());
  assert.equal(branchOf(dir), "main");
  assert.ok(fs.existsSync(path.join(dir, "work.txt")));
});

test("jig checkout base says it in one line without --json", async (t) => {
  const dir = finishedCheckout(t, "abandoned");
  const r = await jig(dir, ["checkout", "base"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, "checkout: switched from task/fin-1 to main (abandoned)\n");
});

test("jig checkout base refuses a branch that is not finished", async (t) => {
  const dir = openCheckout(t);
  const r = await jig(dir, ["checkout", "base", "--json"]);
  assert.equal(r.code, 1);
  assert.equal(failure(r).code, "not-finished");
  assert.equal(branchOf(dir), "task/open-1");
});

test("jig checkout base refuses a card for another branch", async (t) => {
  const dir = finishedCheckout(t);
  const r = await jig(dir, ["checkout", "base", "--from", "task/old-0", "--json"]);
  assert.equal(failure(r).code, "checkout-moved");
  assert.equal(branchOf(dir), "task/fin-1");
});

test("jig checkout base refuses over uncommitted changes, an untracked file included", async (t) => {
  const dir = finishedCheckout(t);
  fs.writeFileSync(path.join(dir, "new.txt"), "x\n");
  const r = await jig(dir, ["checkout", "base", "--json"]);
  assert.equal(failure(r).code, "uncommitted-changes");
  assert.equal(branchOf(dir), "task/fin-1");
});

test("jig checkout base refuses while a jig verify runs here", async (t) => {
  const dir = finishedCheckout(t);
  fs.mkdirSync(runtimePath(dir, "verify/busy"), { recursive: true });
  fs.writeFileSync(runtimePath(dir, "verify/busy/run"), `checkout: ${dir}\npid: ${process.ppid}\n`);
  const r = await jig(dir, ["checkout", "base", "--json"]);
  assert.equal(failure(r).code, "verify-running");
});

test("jig checkout base refuses when another worktree has the base", async (t) => {
  const dir = finishedCheckout(t);
  git(dir, "worktree", "add", "-q", `${dir}-main`, "main");
  t.after(() => fs.rmSync(`${dir}-main`, { recursive: true, force: true }));
  const r = await jig(dir, ["checkout", "base", "--json"]);
  assert.equal(failure(r).code, "base-elsewhere");
});

test("jig checkout base refuses when there is no local base", async (t) => {
  const dir = finishedCheckout(t);
  git(dir, "branch", "-m", "main", "trunk");
  const r = await jig(dir, ["checkout", "base", "--json"]);
  assert.equal(failure(r).code, "base-missing");
});

test("jig checkout base takes its words strictly", async (t) => {
  const dir = finishedCheckout(t);
  assert.equal(failure(await jig(dir, ["checkout", "base", "--from", "--json"])).code, "usage");
  assert.equal(failure(await jig(dir, ["checkout", "now", "--json"])).code, "usage");
});

// --- jig status and jig task list -------------------------------------------------------------------------------------

type Item = { kind: string; tasks: string[]; todo: string; checkout?: Record<string, unknown>; actions?: Array<Record<string, unknown>> };
const items = (r: { out: string }): Item[] => ((data(r) as { attention: Item[] }).attention ?? []) as Item[];

test("status names a checkout on a finished branch, with the move and what stops it", async (t) => {
  const dir = finishedCheckout(t);
  const clear = items(await jig(dir, ["status", "--json"])).find((i) => i.kind === "checkout-on-finished-branch");
  assert.ok(clear !== undefined);
  assert.deepEqual(clear.tasks, ["fin-1"]);
  assert.equal(clear.todo, "jig checkout base --from task/fin-1");
  assert.deepEqual(clear.checkout, { branch: "task/fin-1", base: "main", task: "fin-1", finished: "consolidated", blocked: null });
  assert.deepEqual(clear.actions, [{ id: "switch-to-base", command: "jig checkout base --from task/fin-1", offered: true, reason: null }]);

  fs.writeFileSync(path.join(dir, "new.txt"), "x\n");
  const held = items(await jig(dir, ["status", "--json"])).find((i) => i.kind === "checkout-on-finished-branch");
  assert.equal(held?.checkout?.["blocked"], "uncommitted-changes");
  assert.equal(held?.actions?.[0]?.["offered"], false);
  assert.ok(String(held?.actions?.[0]?.["reason"]).includes("uncommitted changes"));
});

test("status says nothing of a finished branch on the base or on an open task's branch", async (t) => {
  for (const dir of [openCheckout(t), hkProject(t)]) {
    const r = await jig(dir, ["status", "--json"]);
    assert.ok(!items(r).some((i) => i.kind === "checkout-on-finished-branch"), r.out);
  }
});

test("task list offers switch-to-base on the task whose finished branch is checked out here", async (t) => {
  const dir = finishedCheckout(t);
  fixtureTask(dir, "other-1", "task/other-1", "active");
  const r = await jig(dir, ["task", "list", "--all", "--json"]);
  const tasks = (data(r) as { tasks: Array<{ id: string; actions: Array<{ id: string; command: string; offered: boolean; reason: string | null }> }> }).tasks;
  const row = (id: string) => tasks.find((x) => x.id === id)?.actions.find((a) => a.id === "switch-to-base");
  assert.deepEqual(row("fin-1"), { id: "switch-to-base", command: "jig checkout base --from task/fin-1", offered: true, reason: null });
  assert.equal(row("other-1")?.offered, false);
  assert.equal(row("other-1")?.reason, "checkout base: this checkout is on task/fin-1, not task/other-1");
});

// --- whose a working record is (architecture review F1, F2) ----------------------------------------------------------

/** A live task whose pull request merged into main at the branch's tip, the branch checked out. */
function mergedOpenCheckout(t: TestCtx): string {
  const dir = finishedCheckout(t, "active");
  const tip = git(dir, "rev-parse", "HEAD").trim();
  fs.mkdirSync(runtimePath(dir, ""), { recursive: true });
  fs.writeFileSync(runtimePath(dir, "forge-cache"), `task/fin-1\tmain\tmerged\tgreen\t2026-12-16T00:00:00Z\t${tip}\t-\n`);
  return dir;
}

test("a merged task's own working record stops neither the button nor housekeeping", async (t) => {
  const dir = mergedOpenCheckout(t);
  // A read in the checkout writes a record named after the live task on HEAD.
  const it = items(await jig(dir, ["status", "--json"])).find((i) => i.kind === "checkout-on-finished-branch");
  assert.equal(it?.checkout?.["finished"], "merged");
  assert.equal(it?.checkout?.["blocked"], null);
  assert.equal(it?.actions?.[0]?.["offered"], true);
  const r = await housekeeping(dir);
  assert.equal(branchOf(dir), "main", outOf(r));
});

test("another session's record stops housekeeping whatever command it ran", async (t) => {
  const dir = finishedCheckout(t);
  fs.mkdirSync(runtimePath(dir, "working"), { recursive: true });
  fs.writeFileSync(runtimePath(dir, "working/other-session"), "command: housekeeping\n");
  const r = await housekeeping(dir);
  assert.equal(branchOf(dir), "task/fin-1", outOf(r));
  assert.ok(hkLog(dir).includes("reason=checkout-in-use"), hkLog(dir));
});
