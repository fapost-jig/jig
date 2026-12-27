// `jig task pause` and `jig task resume` (core/task/pause.ts): what a pause writes, the stash it may take and a resume
// applies, what a resume finds in the task's checkout, the `--json` envelope and `--revision` of both, the pause request a
// pause by hand takes with it, and the actions table's word on a task nobody started. Moved from tests/task.t.sh and, for
// the rows that only the 0.51.2 replay held, from v0.51.2:tests/task.t.sh (task bash-tests-to-ts-3). The behaviour rests on
// ADR-0012 (pause is a field; resume is deterministic), adr-20261016-the-clone-revision-is-a-claimed-name (a write is checked
// against a revision), adr-20261015-a-read-is-one-json-envelope and adr-20261019-a-pause-request-is-honoured-at-the-stage-
// boundary (a pause by hand takes the request with it).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { ExecFn } from "../src/core/exec.ts";
import { physicalDir } from "../src/core/os/files.ts";
import { stateValue as flatStateValue } from "../src/core/storage/flat.ts";
import { stateSet } from "../src/core/task/write.ts";
import { git, jig, jigTask, ok, readFile, started, state, stateValue, taskDir, taskProject, writeFile } from "./task-helpers.ts";
import type { Result, TestCtx } from "./task-helpers.ts";
import { listed, revisionOf, stateTmp } from "./task-archive-helpers.ts";
import { commitAll, nestedProject, startFiled } from "./task-worktree-helpers.ts";

const TODAY = "2026-11-27";

/** A clean project with a README: what the `--stash` scenarios make their own dirty change against. */
function project(t: TestCtx): string {
  const dir = taskProject(t);
  writeFile(dir, "README.md", "# fixture\n");
  commitAll(dir, "readme");
  return dir;
}

interface Env {
  readonly code: number;
  readonly err: string;
  readonly out: string;
  readonly env: Record<string, any>;
  readonly data: Record<string, any>;
  readonly errCode: string | undefined;
  readonly errMessage: string | undefined;
}

/** `jig task <args> --json`, its envelope parsed. */
async function json(dir: string, args: readonly string[]): Promise<Env> {
  const r = await jigTask(dir, [...args, "--json"]);
  const env = JSON.parse(r.out) as Record<string, any>;
  return { ...r, env, data: env.data as Record<string, any>, errCode: env.error?.code as string | undefined, errMessage: env.error?.message as string | undefined };
}

const queueRows = (dir: string): string[] => fs.readFileSync(path.join(dir, ".ai", "runtime", "queue"), "utf8").split("\n").filter((l) => l !== "");

/** A started T-1, paused, on its branch with a clean tree and no stash (`_tr_paused_task`). */
async function pausedTask(t: TestCtx): Promise<string> {
  const dir = project(t);
  await started(dir, "T-1");
  await ok(dir, ["task", "pause", "T-1"]);
  return dir;
}

/** T-1 filed, one tracked file changed and paused with its stash; `conflict.txt` is what the stash and the base disagree on. */
async function stashedConflict(t: TestCtx, whileAway: "base-commit" | "uncommitted"): Promise<string> {
  const dir = project(t);
  await ok(dir, ["task", "new", "T-1"]);
  writeFile(dir, "conflict.txt", "line one\n");
  commitAll(dir, "add conflict.txt");
  writeFile(dir, "conflict.txt", "task change\n");
  await ok(dir, ["task", "pause", "T-1", "--stash"]);
  writeFile(dir, "conflict.txt", whileAway === "base-commit" ? "base change\n" : "different change\n");
  if (whileAway === "base-commit") git(dir, "commit", "-q", "-am", "change conflict.txt while paused");
  return dir;
}

const pausedStash = (dir: string): string => stateValue(dir, "T-1", "paused_stash") ?? "";

// --- pause -------------------------------------------------------------------------------------------------------------

test("a pause writes paused, paused_at and the reason as typed; an unknown task and a paused one are refused; a listing marks the paused task and no other", async (t) => {
  const dir = project(t);
  await started(dir, "T-1");
  await ok(dir, ["task", "new", "T-2"]);
  const r = await jigTask(dir, ["pause", "T-1"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(stateValue(dir, "T-1", "paused"), "true");
  assert.equal(stateValue(dir, "T-1", "paused_at"), TODAY);
  assert.equal(stateValue(dir, "T-1", "paused_reason"), undefined);

  const lines = (await ok(dir, ["task", "list"])).split("\n");
  assert.ok(lines.some((l) => l.includes("T-1 class=- status=active branch=task/T-1 paused")), lines.join("\n"));
  // A task nobody started has no branch and is not marked paused.
  assert.ok(lines.includes("T-2 class=- status=active not-started"), lines.join("\n"));

  const unknown = await jigTask(dir, ["pause", "NOPE"]);
  assert.equal(unknown.code, 1);
  assert.ok(unknown.err.includes("unknown task"), unknown.err);
  const again = await jigTask(dir, ["pause", "T-1"]);
  assert.equal(again.code, 1);
  assert.ok(again.err.includes("already paused"), again.err);

  // The reason is written as typed: no escape is read, and a line of it never becomes a key of the state.
  const reason = await jigTask(dir, ["pause", "T-2", "--reason", "waiting on design review"]);
  assert.equal(reason.code, 0, reason.err);
  assert.equal(stateValue(dir, "T-2", "paused_reason"), "waiting on design review");
  await ok(dir, ["task", "new", "T-3"]);
  const before = stateValue(dir, "T-3", "base_commit");
  const odd = await jigTask(dir, ["pause", "T-3", "--reason", "C:\\temp\\nbase_commit: x"]);
  assert.equal(odd.code, 0, odd.err);
  assert.equal(stateValue(dir, "T-3", "paused_reason"), "C:\\temp\\nbase_commit: x");
  assert.equal(state(dir, "T-3").split("\n").filter((l) => l.startsWith("paused_reason:")).length, 1);
  assert.equal(stateValue(dir, "T-3", "base_commit"), before);
});

test("pause --stash records the stash commit and leaves the tree clean; on a clean tree it records nothing; resume applies the stash, keeps its entry and ends the record of it", async (t) => {
  const dir = project(t);
  await ok(dir, ["task", "new", "T-0"]);
  const clean = await jigTask(dir, ["pause", "T-0", "--stash"]);
  assert.equal(clean.code, 0, clean.err);
  assert.equal(stateValue(dir, "T-0", "paused_stash"), undefined);
  assert.equal(git(dir, "stash", "list"), "");

  await ok(dir, ["task", "new", "T-1"]);
  fs.appendFileSync(path.join(dir, "README.md"), "dirty change\n");
  const modified = readFile(dir, "README.md");
  const r = await jigTask(dir, ["pause", "T-1", "--stash"]);
  assert.equal(r.code, 0, r.err);
  const sha = pausedStash(dir);
  assert.ok(sha !== "", "paused_stash was not recorded");
  assert.equal(git(dir, "cat-file", "-t", sha).trim(), "commit");
  assert.equal(git(dir, "status", "--porcelain"), "");
  assert.ok(!readFile(dir, "README.md").includes("dirty change"));

  const back = await jigTask(dir, ["resume", "T-1"]);
  assert.equal(back.code, 0, back.err);
  assert.equal(readFile(dir, "README.md"), modified, "resume did not restore content byte-for-byte");
  // apply, never pop: the entry survives as a backup, while the state forgets it with the pause.
  assert.ok(git(dir, "stash", "list").includes("jig: T-1"));
  const after = state(dir, "T-1");
  assert.ok(!after.includes("paused: true") && !after.includes("paused_at:"), after);
  assert.equal(pausedStash(dir), "");

  // A resume of a task that is not paused is refused.
  const none = await jigTask(dir, ["resume", "T-1"]);
  assert.equal(none.code, 1);
  assert.ok(none.err.includes("not paused"), none.err);
  // paused_stash_applied belongs to the resume alone.
  const set = await jigTask(dir, ["set", "T-1", "paused_stash_applied", "abc"]);
  assert.equal(set.code, 1);
  assert.ok(set.err.includes("not writable"), set.err);
});

// --- resume: where it is run ----------------------------------------------------------------------------------------------

test("a resume with a stash refuses off the task's branch and changes nothing, as text and as --json; without a stash it succeeds from any branch", async (t) => {
  const dir = project(t);
  await started(dir, "T-1");
  fs.appendFileSync(path.join(dir, "README.md"), "dirty change\n");
  await ok(dir, ["task", "pause", "T-1", "--stash"]);
  git(dir, "checkout", "-q", "-b", "other");
  const rev = await revisionOf(dir);

  const text = await jigTask(dir, ["resume", "T-1"]);
  assert.equal(text.code, 1);
  assert.ok(text.err.includes("switch to task/T-1 first: jig checkout task T-1"), text.err);
  const j = await json(dir, ["resume", "T-1"]);
  assert.equal(j.code, 1);
  assert.equal(j.errCode, "wrong-checkout");
  assert.ok(j.errMessage?.includes("switch to task/T-1 first"), j.errMessage);
  assert.equal(stateValue(dir, "T-1", "paused"), "true");
  assert.ok(!readFile(dir, "README.md").includes("dirty change"));
  assert.equal(await revisionOf(dir), rev, "a refused resume moved the revision");

  // Without a stash nothing needs this checkout: the resume is made from where it is.
  const free = project(t);
  await started(free, "T-1");
  await ok(free, ["task", "pause", "T-1"]);
  git(free, "checkout", "-q", "-b", "other");
  const r = await jigTask(free, ["resume", "T-1"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes("resumed T-1"), r.out);
  assert.ok(r.out.includes("checkout: this checkout is on other, not on task/T-1; to work on it here: jig checkout task T-1"), r.out);
  assert.equal(stateValue(free, "T-1", "paused"), undefined);
  assert.equal(git(free, "symbolic-ref", "--short", "HEAD").trim(), "other");
});

test("a task in a worktree: a resume from the main checkout counts the worktree's changes, and one with a stash names the worktree", async (t) => {
  const dir = nestedProject(t);
  await ok(dir, ["task", "new", "T-1"]);
  const { wt } = await startFiled(dir, "T-1");
  writeFile(wt, "wt-one.txt", "a\n");
  writeFile(wt, "wt-two.txt", "b\n");
  await ok(dir, ["task", "pause", "T-1"]);
  assert.equal(git(dir, "symbolic-ref", "--short", "HEAD").trim(), "main");
  const r = await json(dir, ["resume", "T-1"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.data.task.paused, false);
  assert.equal(r.data.resume.stash, null);
  assert.equal(r.data.resume.uncommitted, 2);
  assert.equal(stateValue(dir, "T-1", "paused"), undefined);

  // A stash recorded by hand (this checkout holds no work of its own to stash): its branch is checked out elsewhere.
  await ok(dir, ["task", "pause", "T-1"]);
  fs.appendFileSync(path.join(dir, "README.md"), "dirty\n");
  const sha = git(dir, "stash", "create").trim();
  git(dir, "checkout", "-q", "README.md");
  fs.appendFileSync(path.join(taskDir(dir, "T-1"), "state"), `paused_stash: ${sha}\n`);
  const w = await json(dir, ["resume", "T-1"]);
  assert.equal(w.code, 1);
  assert.equal(w.errCode, "wrong-checkout");
  assert.ok(w.errMessage?.includes("checked out in"), w.errMessage);
  // Either separator: on Windows the worktree path is spelt as git lists it.
  assert.match(w.errMessage ?? "", /repo\.worktrees[\\/]T-1/);
  assert.equal(stateValue(dir, "T-1", "paused"), "true");
});

// --- resume --json and --revision -------------------------------------------------------------------------------------------

test("resume --json answers with the task as the listing reports it and what the resume found, as one write of two revisions", async (t) => {
  const dir = await pausedTask(t);
  const before = await revisionOf(dir);
  const r = await json(dir, ["resume", "T-1"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.err, "");
  assert.equal(r.data.task.id, "T-1");
  assert.equal(r.data.task.paused, false);
  // No stash, a clean tree on the task's branch, the overlap checked and empty.
  const checkout = { branch: "task/T-1", task_branch: "task/T-1", path: physicalDir(dir), ready: true };
  assert.deepEqual(r.data.resume, { paused_days: 0, stash: null, uncommitted: 0, overlap: [], parked: null, checkout });
  assert.ok(!state(dir, "T-1").includes("paused: true"));
  const { task, ...rest } = r.data;
  assert.deepEqual(Object.keys(rest), ["resume"]);
  assert.deepEqual(task, (await listed(dir)).tasks[0]);
  assert.equal((await revisionOf(dir)) - before, 2, "a resume must raise the clone revision by exactly two");
  assert.deepEqual(stateTmp(dir), []);
});

test("resume --json refusals carry their codes: an unknown task, one not paused, bad arguments", async (t) => {
  const dir = project(t);
  let r = await json(dir, ["resume", "NOPE"]);
  assert.equal(r.code, 1);
  assert.equal(r.errCode, "not-found");
  assert.ok(r.errMessage?.includes("unknown task: NOPE"), r.errMessage);

  await started(dir, "T-1");
  r = await json(dir, ["resume", "T-1"]);
  assert.equal(r.code, 1);
  assert.equal(r.errCode, "not-paused");
  assert.ok(r.errMessage?.includes("not paused or parked: T-1"), r.errMessage);

  await ok(dir, ["task", "pause", "T-1"]);
  for (const [args, what] of [
    [["T-1", "--revision", "08"], "08"],
    [["T-1", "--revision", "x"], "x"],
    [["T-1", "--revision"], "no value"],
    [["T-1", "--revision", ""], "empty"],
    [["T-1", "--bogus"], "unknown argument"],
    [["bad!id"], "bad id"],
  ] as const) {
    r = await json(dir, ["resume", ...args]);
    assert.equal(r.code, 1, what);
    assert.equal(r.errCode, "usage", `${what}: ${r.out}`);
  }
  assert.equal(stateValue(dir, "T-1", "paused"), "true");
});

test("resume --revision: the current one succeeds in either order of --json; a stale one is refused as text and as --json and changes nothing", async (t) => {
  const dir = await pausedTask(t);
  let r = await json(dir, ["resume", "T-1", "--revision", String(await revisionOf(dir))]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.data.task.paused, false);
  await ok(dir, ["task", "pause", "T-1"]);
  const odd = await jigTask(dir, ["resume", "--json", "T-1", "--revision", String(await revisionOf(dir))]);
  assert.equal(odd.code, 0, odd.err);
  assert.equal((JSON.parse(odd.out) as { data: { task: { paused: boolean } } }).data.task.paused, false);

  await ok(dir, ["task", "pause", "T-1"]);
  const now = await revisionOf(dir);
  const old = now + 7;
  const stateBefore = state(dir, "T-1");
  r = await json(dir, ["resume", "T-1", "--revision", String(old)]);
  assert.equal(r.code, 1);
  assert.equal(r.errCode, "stale-revision");
  assert.ok(r.errMessage?.includes(`the clone changed since revision ${old}`), r.errMessage);
  assert.equal(state(dir, "T-1"), stateBefore, "a refused resume changed the state");
  assert.equal(await revisionOf(dir), now, "a refused resume moved the revision");
  assert.deepEqual(stateTmp(dir), [], "a refused --json resume left its new state behind");

  const text = await jigTask(dir, ["resume", "T-1", "--revision", String(old)]);
  assert.equal(text.code, 1);
  assert.ok(text.err.includes(`the clone changed since revision ${old}`), text.err);
  assert.equal(stateValue(dir, "T-1", "paused"), "true");
  assert.deepEqual(stateTmp(dir), [], "a refused resume left its new state behind");
});

// --- resume: the stash ---------------------------------------------------------------------------------------------------------

test("resume --json names the stash it applied by its sha", async (t) => {
  const dir = project(t);
  await ok(dir, ["task", "new", "T-1"]);
  fs.appendFileSync(path.join(dir, "README.md"), "dirty change\n");
  await ok(dir, ["task", "pause", "T-1", "--stash"]);
  const sha = pausedStash(dir);
  assert.ok(sha !== "", "paused_stash was not recorded");
  const r = await json(dir, ["resume", "T-1"]);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.data.resume.stash, { sha, applied: true });
  assert.ok(readFile(dir, "README.md").includes("dirty change"));
});

test("a stash that cannot be applied leaves the task paused, as --json and as text, and leaves no new state behind", async (t) => {
  const dir = await stashedConflict(t, "uncommitted");
  const r = await json(dir, ["resume", "T-1"]);
  assert.equal(r.code, 1);
  assert.equal(r.errCode, "stash-conflict");
  assert.ok(r.errMessage?.includes("stash apply failed"), r.errMessage);
  assert.equal(stateValue(dir, "T-1", "paused"), "true");
  // Refused after the claim, with the new state already built: it goes too.
  assert.deepEqual(stateTmp(dir), [], "a stash-conflict resume left its new state behind");

  // The text form, run where the producer is no subshell, cleans up as well.
  writeFile(dir, "conflict.txt", "different change\n");
  const text = await jigTask(dir, ["resume", "T-1"]);
  assert.equal(text.code, 1);
  assert.ok(text.err.includes("stash apply failed"), text.err);
  assert.equal(stateValue(dir, "T-1", "paused"), "true");
  assert.deepEqual(stateTmp(dir), [], "a stash-conflict text resume left its new state behind");
});

test("a resume whose apply conflicts records it and stays paused; still conflicted it refuses and writes nothing; once staged it ends the pause without applying again", async (t) => {
  const dir = await stashedConflict(t, "base-commit");
  const r = await jigTask(dir, ["resume", "T-1"]);
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("left conflicts"), r.err);
  assert.ok(readFile(dir, "conflict.txt").includes("<<<<<<<"));
  const sha = pausedStash(dir);
  assert.equal(stateValue(dir, "T-1", "paused"), "true");
  assert.equal(stateValue(dir, "T-1", "paused_stash_applied"), sha);
  assert.deepEqual(stateTmp(dir), [], "a conflicted resume left its new state behind");

  // The conflicts are still there: nothing is written.
  const rev = await revisionOf(dir);
  const still = await json(dir, ["resume", "T-1"]);
  assert.equal(still.code, 1);
  assert.equal(still.errCode, "stash-conflict");
  assert.ok(still.errMessage?.includes("still have conflicts"), still.errMessage);
  assert.equal(stateValue(dir, "T-1", "paused"), "true");
  assert.equal(await revisionOf(dir), rev, "a refused resume moved the revision");

  writeFile(dir, "conflict.txt", "resolved\n");
  git(dir, "add", "conflict.txt");
  const done = await jigTask(dir, ["resume", "T-1"]);
  assert.equal(done.code, 0, done.err);
  assert.ok(done.out.includes("conflicts resolved"), done.out);
  assert.equal(readFile(dir, "conflict.txt"), "resolved\n", "the stash was applied a second time");
  const after = state(dir, "T-1");
  assert.ok(!after.includes("paused: true") && !after.includes("paused_stash_applied:"), after);
  assert.ok(git(dir, "stash", "list").includes("jig: T-1"));
});

test("a conflict resolved and committed ends the pause on a clean tree and says the stash was applied", async (t) => {
  const dir = await stashedConflict(t, "base-commit");
  assert.equal((await jigTask(dir, ["resume", "T-1"])).code, 1);
  writeFile(dir, "conflict.txt", "resolved\n");
  git(dir, "add", "conflict.txt");
  git(dir, "commit", "-q", "-m", "resolve conflict.txt");
  const sha = pausedStash(dir);
  const r = await json(dir, ["resume", "T-1"]);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.data.resume.stash, { sha, applied: true });
  assert.equal(git(dir, "status", "--porcelain"), "", "the stash was applied a second time");
  assert.ok(!state(dir, "T-1").includes("paused: true"));
});

test("an apply that stopped part way is recorded and not applied twice", async (t) => {
  const dir = project(t);
  await ok(dir, ["task", "new", "T-1"]);
  fs.appendFileSync(path.join(dir, "README.md"), "tracked change\n");
  writeFile(dir, "u.txt", "untracked\n");
  await ok(dir, ["task", "pause", "T-1", "--stash"]);
  writeFile(dir, "u.txt", "committed meanwhile\n");
  commitAll(dir, "add u.txt while paused");
  const sha = pausedStash(dir);
  const r = await jigTask(dir, ["resume", "T-1"]);
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("stopped part way"), r.err);
  assert.ok(!r.err.includes("applied nothing"), r.err);
  assert.equal(stateValue(dir, "T-1", "paused_stash_applied"), sha);

  const again = await jigTask(dir, ["resume", "T-1"]);
  assert.equal(again.code, 0, again.err);
  assert.equal(readFile(dir, "README.md").split("tracked change").length - 1, 1, "the stash was applied a second time");
  assert.ok(!state(dir, "T-1").includes("paused: true"));
});

test("a resume over unresolved conflicts of the checkout refuses and writes nothing", async (t) => {
  const dir = project(t);
  await ok(dir, ["task", "new", "T-1"]);
  writeFile(dir, "c.txt", "line one\n");
  commitAll(dir, "add c.txt");
  git(dir, "checkout", "-q", "-b", "side");
  writeFile(dir, "c.txt", "side\n");
  git(dir, "commit", "-q", "-am", "side");
  git(dir, "checkout", "-q", "main");
  writeFile(dir, "c.txt", "main\n");
  git(dir, "commit", "-q", "-am", "main");
  fs.appendFileSync(path.join(dir, "README.md"), "task change\n");
  await ok(dir, ["task", "pause", "T-1", "--stash"]);
  try {
    git(dir, "merge", "-q", "side");
  } catch {
    // the merge stops on the conflict, which is what the scenario needs
  }
  assert.notEqual(git(dir, "diff", "--name-only", "--diff-filter=U"), "", "no unmerged path to test against");
  const rev = await revisionOf(dir);
  const r = await json(dir, ["resume", "T-1"]);
  assert.equal(r.code, 1);
  assert.equal(r.errCode, "stash-conflict");
  assert.ok(r.errMessage?.includes("unresolved conflicts"), r.errMessage);
  assert.equal(stateValue(dir, "T-1", "paused_stash_applied"), undefined);
  assert.equal(await revisionOf(dir), rev, "a refused resume moved the revision");
});

// --- pause --json and --revision ---------------------------------------------------------------------------------------------

test("the actions table withholds request-pause from a task nobody started and offers the direct pause; the command still takes the request", async (t) => {
  const dir = project(t);
  await ok(dir, ["task", "new", "fresh"]);
  const row = async (id: string): Promise<Record<string, any>> =>
    (await listed(dir)).tasks.find((x) => x.id === "fresh")?.actions.find((a: Record<string, any>) => a.id === id);
  assert.deepEqual(await row("request-pause"), {
    id: "request-pause",
    command: "jig queue request task:fresh pause",
    offered: false,
    reason: "task fresh is not started: no stage will take a pause request; pause it directly: jig task pause fresh",
  });
  assert.deepEqual(await row("pause"), { id: "pause", command: "jig task pause fresh", offered: true, reason: null });
  // The table withholds, the command does not refuse.
  assert.equal((await jig(dir, ["queue", "request", "fresh", "pause"])).code, 0);
  await ok(dir, ["queue", "cancel", "fresh", "pause"]);
  await ok(dir, ["task", "start", "fresh"]);
  assert.deepEqual(await row("request-pause"), { id: "request-pause", command: "jig queue request task:fresh pause", offered: true, reason: null });
});

test("pause --json pauses a task nobody started and answers with it, as one write of two revisions", async (t) => {
  const dir = project(t);
  await ok(dir, ["task", "new", "fresh"]);
  const before = await revisionOf(dir);
  const r = await json(dir, ["pause", "fresh", "--reason", "lunch"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.data.task.id, "fresh");
  assert.equal(r.data.task.paused, true);
  assert.deepEqual(r.data.pause, { stash: null, request: null });
  assert.equal(stateValue(dir, "fresh", "paused"), "true");
  assert.equal(stateValue(dir, "fresh", "paused_reason"), "lunch");
  assert.equal((await revisionOf(dir)) - before, 2, "a pause raises the revision by the claim and the write");
  assert.deepEqual(stateTmp(dir, "fresh"), [], "a pause left its new state behind");
});

test("pause --json takes a pending request with it and says which; the revision rises by the request's cancel too", async (t) => {
  const dir = project(t);
  await ok(dir, ["task", "new", "fresh"]);
  await ok(dir, ["queue", "request", "fresh", "pause", "--reason", "standup"]);
  const at = (queueRows(dir).find((l) => l.startsWith("request\t")) as string).split("\t")[3] as string;
  const r = await json(dir, ["pause", "fresh"]);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.data.pause, { stash: null, request: { requested_at: at, reason: "standup" } });
  assert.equal(r.data.task.pause_request, null);
  assert.ok(!queueRows(dir).some((l) => l.startsWith("request")), queueRows(dir).join("\n"));

  const other = project(t);
  await ok(other, ["task", "new", "fresh"]);
  await ok(other, ["queue", "request", "fresh", "pause"]);
  const before = await revisionOf(other);
  assert.equal((await json(other, ["pause", "fresh"])).code, 0);
  assert.equal((await revisionOf(other)) - before, 4, "a pause that took a request out");
});

test("pause --revision: a stale one is refused as --json and as text and changes nothing; the current one lands", async (t) => {
  const dir = project(t);
  await ok(dir, ["task", "new", "fresh"]);
  const now = await revisionOf(dir);
  const old = now + 7;
  const stateBefore = state(dir, "fresh");
  const r = await json(dir, ["pause", "fresh", "--revision", String(old)]);
  assert.equal(r.code, 1);
  assert.equal(r.errCode, "stale-revision");
  assert.ok(r.errMessage?.includes(`the clone changed since revision ${old}`), r.errMessage);
  assert.equal(state(dir, "fresh"), stateBefore, "a refused pause changed the state");
  assert.equal(await revisionOf(dir), now, "a refused pause moved the revision");
  assert.deepEqual(stateTmp(dir, "fresh"), [], "a refused pause left its new state behind");
  const text = await jigTask(dir, ["pause", "fresh", "--revision", String(old)]);
  assert.equal(text.code, 1);
  assert.ok(text.err.includes(`the clone changed since revision ${old}`), text.err);

  const ok2 = await json(dir, ["pause", "fresh", "--revision", String(await revisionOf(dir))]);
  assert.equal(ok2.code, 0, ok2.err);
  assert.equal(stateValue(dir, "fresh", "paused"), "true");
});

test("pause --json refusals have codes: an unknown task, bad arguments, --if-requested, a paused task, a reason of two lines", async (t) => {
  const dir = project(t);
  await ok(dir, ["task", "new", "fresh"]);
  let r = await json(dir, ["pause", "NOPE"]);
  assert.equal(r.errCode, "not-found");
  assert.ok(r.errMessage?.includes("unknown task: NOPE"), r.errMessage);
  for (const [args, what] of [
    [["fresh", "--revision", "08"], "08"],
    [["fresh", "--revision"], "no value"],
    [["fresh", "--bogus"], "bogus"],
    [["fresh", "--if-requested", "--stage", "implement"], "if-requested"],
  ] as const) {
    r = await json(dir, ["pause", ...args]);
    assert.equal(r.errCode, "usage", `${what}: ${r.out}`);
  }
  r = await json(dir, ["pause", "fresh", "--reason", "one\ntwo"]);
  assert.equal(r.code, 1);
  assert.equal(r.errCode, "usage");
  assert.ok(r.errMessage?.includes("--reason must be a single line"), r.errMessage);
  assert.equal(stateValue(dir, "fresh", "paused"), undefined, "a refused pause marked the task paused");

  await ok(dir, ["task", "pause", "fresh"]);
  r = await json(dir, ["pause", "fresh"]);
  assert.equal(r.errCode, "already-paused");
  assert.ok(r.errMessage?.includes("already paused: fresh"), r.errMessage);
});

test("pause --json --stash names the stash; one for a task checked out elsewhere is refused and stashes nothing", async (t) => {
  const dir = project(t);
  await ok(dir, ["task", "new", "fresh"]);
  fs.appendFileSync(path.join(dir, "README.md"), "dirty change\n");
  const r = await json(dir, ["pause", "fresh", "--stash"]);
  assert.equal(r.code, 0, r.err);
  const sha = git(dir, "rev-parse", "stash@{0}").trim();
  assert.deepEqual(r.data.pause, { stash: sha, request: null });
  assert.equal(stateValue(dir, "fresh", "paused_stash"), sha);

  const nested = nestedProject(t);
  await ok(nested, ["task", "new", "T-1"]);
  await startFiled(nested, "T-1", []);
  fs.appendFileSync(path.join(nested, "README.md"), "unrelated\n");
  const w = await json(nested, ["pause", "T-1", "--stash"]);
  assert.equal(w.code, 1);
  assert.equal(w.errCode, "wrong-checkout");
  assert.equal(git(nested, "stash", "list"), "");
});

test("a stash that fails puts the pause request back and leaves the task unpaused and no new state behind", async (t) => {
  const dir = project(t);
  await ok(dir, ["task", "new", "fresh"]);
  await ok(dir, ["queue", "request", "fresh", "pause", "--reason", "need the laptop"]);
  fs.appendFileSync(path.join(dir, "README.md"), "dirty change\n");
  const failing = (inner: ExecFn): ExecFn => (cmd, args, opts) =>
    cmd === "git" && args.includes("stash") && args.includes("push")
      ? Promise.resolve({ code: 1, stdout: Buffer.from(""), stderr: Buffer.from("fatal: cannot stash\n") })
      : inner(cmd, args, opts);
  const r: Result = await jigTask(dir, ["pause", "fresh", "--stash"], { wrapExec: failing });
  assert.equal(r.code, 1, r.out + r.err);
  assert.ok(r.err.includes("git stash push failed"), r.err);
  assert.ok(r.err.includes("the pause request of fresh is back in the queue"), r.err);
  assert.equal((queueRows(dir).find((l) => l.startsWith("request\t")) as string).split("\t")[4], "need the laptop");
  assert.equal(stateValue(dir, "fresh", "paused"), undefined, "a failed stash left the task paused");
  assert.deepEqual(stateTmp(dir, "fresh"), [], "a failed pause left its new state behind");
});

test("a value typed with leading blanks is written without them, so what is read is what was written", async (t) => {
  for (const typed of ["  x", "\tx", " \t x"]) {
    const text = stateSet("status: active\ncreated_at: 2026-01-01\n", "paused_reason", typed, "2026-02-02");
    assert.match(text, /^paused_reason: x$/m);
    assert.equal(flatStateValue(text, "paused_reason"), "x");
  }
  assert.equal(flatStateValue(stateSet("a: b\n", "k", "  inner  keeps", "d"), "k"), "inner  keeps");
  const dir = project(t);
  await ok(dir, ["task", "new", "T-9"]);
  const r = await jigTask(dir, ["pause", "T-9", "--reason", "  x"]);
  assert.equal(r.code, 0, r.err);
  assert.match(state(dir, "T-9"), /^paused_reason: x$/m);
  assert.equal(stateValue(dir, "T-9", "paused_reason"), "x");
});
