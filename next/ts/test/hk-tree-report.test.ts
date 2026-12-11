// Moved from tests/housekeeping.t.sh (v0.51.2 and live), task bash-tests-to-ts-5, block HK3: the report a run prints, grouped by
// outcome (what needs a person first, then what happened, then what is kept) and kept apart from the log lines `jig status` and
// `jig measure` read, the run marker's forge field, and the cleanup of what `git worktree remove` leaves behind on Windows
// (`worktreeLeftover`, the port's twin of bash's `jig_worktree_leftover`). `jig housekeeping` runs in-process on a project in a
// real git repository, the forge answered from a table.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { noSymlinks, PINNED_DAY } from "./fixture-helpers.ts";
import { daysAgo, fixtureTask, githubForge, hkMergeProject, hkPlainProject, housekeeping, outOf, runtimePath, taskPath } from "./hk-policy-helpers.ts";
import { worktreeLeftover } from "../src/core/storage/pr.ts";
import { git, jig } from "./task-helpers.ts";
import { tmpDir } from "./helpers.ts";

const read = (p: string): string => fs.readFileSync(p, "utf8");

// --- the grouped report -------------------------------------------------------------------------------------------------

test("the report groups tasks by outcome, what needs a person first", async (t) => {
  const dir = hkMergeProject(t);
  fixtureTask(dir, "done-a", "ff-merged", "consolidated");
  fixtureTask(dir, "todo", "commit-merged", "active");
  fixtureTask(dir, "wip", "no-such-branch", "active");
  fixtureTask(dir, "trunk", "main", "consolidated");
  fixtureTask(dir, "gone", "gone-merged", "consolidated");
  fixtureTask(dir, "old", "no-such-branch", "abandoned", `updated_at:${daysAgo(3)}`);

  const r = await housekeeping(dir);
  const out = outOf(r);
  assert.equal(r.code, 3, out);
  assert.ok(out.includes("needs you (1):"), out);
  assert.ok(out.includes("  merged but not consolidated, run jig-consolidate: todo"), out);
  assert.ok(out.includes(`removed (1): moved to .ai/runtime/trash/${PINNED_DAY}/, recoverable for 7 days`), out);
  assert.ok(out.includes("in progress (1):"), out);
  assert.ok(out.includes("kept, cannot tell whether it landed (2):"), out);
  assert.ok(out.includes("  worked on main directly, which leaves no trace of landing: trunk"), out);
  assert.ok(out.includes("  its branch gone-merged no longer exists: gone"), out);
  assert.ok(out.includes("abandoned, waiting to go to the archive (1):"), out);
  assert.ok(out.includes("  goes to the archive in 12 days: old"), out);
  // The per-task decision lines are for --verbose only.
  assert.ok(!out.includes("status="), out);

  // What needs a person comes first, then what happened, then what is kept.
  const order = out
    .split("\n")
    .map((l) => /^(needs you|removed|in progress|kept, cannot tell|abandoned, waiting)/.exec(l)?.[1])
    .filter((x) => x !== undefined);
  assert.deepEqual(order, ["needs you", "removed", "in progress", "kept, cannot tell", "abandoned, waiting"]);
});

test("a task that was only filed is not called in progress", async (t) => {
  // `task new` records neither branch nor base commit: nobody works on it yet.
  const dir = hkPlainProject(t);
  fixtureTask(dir, "filed", "", "active");
  const state = taskPath(dir, "filed", "state");
  fs.writeFileSync(state, read(state).split("\n").filter((l) => !l.startsWith("branch:")).join("\n"));
  fixtureTask(dir, "wip", "no-such-branch", "active");

  const out = outOf(await housekeeping(dir));
  assert.ok(out.includes("filed, not started (1):"), out);
  assert.ok(out.includes("  filed"), out);
  assert.ok(out.includes("in progress (1):"), out);
  assert.ok(out.includes("  wip"), out);
  assert.ok(!out.includes("in progress (2):"), out);
});

test("tasks sharing a note are listed together on one line", async (t) => {
  const dir = hkPlainProject(t);
  for (const id of ["a", "b", "c"]) fixtureTask(dir, id, "main", "consolidated");

  const out = outOf(await housekeeping(dir));
  assert.ok(out.includes("kept, cannot tell whether it landed (3):"), out);
  assert.ok(out.includes("  worked on main directly, which leaves no trace of landing: a, b, c"), out);
});

test("a long group wraps and no report line is wider than 88 characters", async (t) => {
  const dir = hkPlainProject(t);
  const ids = Array.from({ length: 12 }, (_, i) => `a-task-in-progress-${String(i + 1).padStart(2, "0")}`);
  for (const id of ids) fixtureTask(dir, id, "no-such-branch", "active");

  const out = outOf(await housekeeping(dir));
  assert.ok(out.includes("in progress (12):"), out);
  for (const id of ids) assert.ok(out.includes(id), `${id} is missing from: ${out}`);
  const longest = Math.max(...out.split("\n").map((l) => l.length));
  assert.ok(longest <= 88, `a report line is ${longest} characters wide`);
});

test("the report says why a branch cannot tell whether it landed", async (t) => {
  const dir = hkPlainProject(t);
  const fork = git(dir, "rev-parse", "HEAD").trim();
  git(dir, "branch", "task/fresh");
  git(dir, "checkout", "-q", "-b", "task/open");
  fs.writeFileSync(path.join(dir, "work.txt"), "work\n");
  git(dir, "add", "work.txt");
  git(dir, "commit", "-q", "-m", "task work");
  git(dir, "checkout", "-q", "main");
  fixtureTask(dir, "fresh", "task/fresh", "consolidated", `base_commit:${fork}`);
  fixtureTask(dir, "op", "task/open", "consolidated", `base_commit:${fork}`);
  fixtureTask(dir, "never", "", "consolidated", `base_commit:${fork}`);

  const out = outOf(await housekeeping(dir));
  assert.ok(out.includes("  its branch has no commits since the task started: fresh"), out);
  assert.ok(out.includes("  no sign that its branch landed on main: op"), out);
  assert.ok(out.includes("  never started, so there is no branch to check: never"), out);
});

test("the report cannot be mistaken for log lines", async (t) => {
  // The session hook and the scheduler templates append stdout to the log that `jig status` and `jig measure` read by `task=`
  // fields and `--- run` markers.
  const dir = hkMergeProject(t);
  fixtureTask(dir, "ff", "ff-merged", "consolidated");
  fixtureTask(dir, "todo", "commit-merged", "active");

  const out = outOf(await housekeeping(dir, ["--verbose"]));
  assert.ok(!out.includes("task="), out);
  assert.ok(!out.split("\n").some((l) => l.startsWith("--- run ")), "the report prints a line the log reader takes for a run marker");
});

test("a report appended to the log changes no count the log's readers make", async (t) => {
  // Run the way the session hook runs it: the report goes into the same log as the audit lines. It purges one task and flags one;
  // each must be counted exactly once by the readers of the log.
  const dir = hkMergeProject(t);
  fixtureTask(dir, "ff", "ff-merged", "consolidated");
  fixtureTask(dir, "todo", "commit-merged", "active");

  const r = await housekeeping(dir, ["--verbose"]);
  const logFile = runtimePath(dir, "housekeeping.log");
  fs.appendFileSync(logFile, outOf(r));
  assert.ok(read(logFile).includes("ff status=consolidated remote=merged via=ancestry action=purge"), read(logFile));
  assert.ok(outOf(await jig(dir, ["status"])).includes("needs consolidation: 1 task(s)"));
  // Counted once: the report line in the log carries no `task=` field.
  assert.ok(outOf(await jig(dir, ["measure"])).includes("2 tasks (1 live, 1 recorded at purge)"));
});

// --- the run marker's forge field (schemas: --- run <UTC> forge=<...>) --------------------------------------------------------
// github|gitlab|none|failed: the status page shows `remote=open` only as fresh as this.

test("the run marker's forge field is none without a forge", async (t) => {
  const dir = hkPlainProject(t);
  await housekeeping(dir);
  const log = read(runtimePath(dir, "housekeeping.log"));
  assert.ok(log.includes("--- run "), log);
  assert.ok(log.includes("forge=none"), log);
});

test("the run marker's forge field is failed when the forge does not answer", async (t) => {
  // `gh auth status` succeeds but `gh pr list` fails: the run's forge token is `failed`.
  const dir = hkPlainProject(t);
  const { o } = githubForge(t, dir, "failing");

  await housekeeping(dir, [], o);
  assert.ok(read(runtimePath(dir, "housekeeping.log")).includes("forge=failed"));
});

// --- worktreeLeftover (the Windows leftover cleanup; bash: jig_worktree_leftover) -------------------------------------------------
// On Windows, `git worktree remove` (no --force) has been seen to exit 0 and leave the worktree directory behind, junction included
// (measured on windows-latest, 2026-09-14). The retirement calls this function only after git reported success and the path still
// exists. It must remove nothing but links and the now-empty directories, and never touch what a link points at: what the junction
// borrows lives outside the worktree, and is the one thing here it would be catastrophic to delete (RULES.md). git is not exercised:
// macOS and Linux git removes the directory outright, so these call the function on a hand-built leftover.

/** `hk_leftover_owner`: a workspace a leftover's junction borrows from: a state file, a doc with real content, and a nested file. */
function leftoverOwner(dir: string): void {
  fs.mkdirSync(path.join(dir, "nested"), { recursive: true });
  fs.writeFileSync(path.join(dir, "state"), "task_id: T-1\nstatus: active\n");
  fs.writeFileSync(path.join(dir, "design.md"), "# Design\n\nSome real content, byte for byte.\n");
  fs.writeFileSync(path.join(dir, "nested", "note.txt"), "nested file content\n");
}

/** `hk_leftover_assert_owner_intact`: the owner's files and their content are exactly what `leftoverOwner` wrote, nothing added or missing. */
function assertOwnerIntact(dir: string): void {
  assert.deepEqual(fs.readdirSync(dir).sort(), ["design.md", "nested", "state"]);
  assert.equal(read(path.join(dir, "state")), "task_id: T-1\nstatus: active\n");
  assert.equal(read(path.join(dir, "design.md")), "# Design\n\nSome real content, byte for byte.\n");
  assert.equal(read(path.join(dir, "nested", "note.txt")), "nested file content\n");
}

test("a leftover of links and empty directories is removed whole and the owner's content is untouched", noSymlinks, (t) => {
  const root = tmpDir(t);
  const owner = path.join(root, "owner");
  leftoverOwner(owner);
  const wt = path.join(root, "wt");
  fs.mkdirSync(path.join(wt, ".ai", "workspace", "tasks"), { recursive: true });
  fs.symlinkSync(owner, path.join(wt, ".ai", "workspace", "tasks", "T-1"), "junction");
  // Extra empty directories a leftover can carry alongside the junction.
  fs.mkdirSync(path.join(wt, ".ai", "runtime", "empty-a", "empty-b"), { recursive: true });
  fs.mkdirSync(path.join(wt, "empty-top"));

  assert.equal(worktreeLeftover(wt), true);
  assert.ok(!fs.existsSync(wt));
  assertOwnerIntact(owner);
});

test("a leftover that still holds a file is kept, its links gone and the owner's content untouched", noSymlinks, (t) => {
  const root = tmpDir(t);
  const owner = path.join(root, "owner");
  leftoverOwner(owner);
  const wt = path.join(root, "wt");
  fs.mkdirSync(path.join(wt, ".ai", "workspace", "tasks"), { recursive: true });
  fs.symlinkSync(owner, path.join(wt, ".ai", "workspace", "tasks", "T-1"), "junction");
  fs.writeFileSync(path.join(wt, "notes.txt"), "meeting notes\n");

  assert.equal(worktreeLeftover(wt), false, "expected a failure: a regular file remained");
  assert.ok(fs.statSync(wt).isDirectory());
  assert.ok(fs.existsSync(path.join(wt, "notes.txt")));
  assert.ok(!fs.existsSync(path.join(wt, ".ai", "workspace", "tasks", "T-1")));
  assertOwnerIntact(owner);
});

test("a leftover's link is removed without descending into the directory it points at", noSymlinks, (t) => {
  // The walk does not follow links: a link inside the leftover that points at a directory which itself holds a link and a file
  // must leave that directory exactly as it is; only the link at the top is ever seen.
  const root = tmpDir(t);
  const target = path.join(root, "target");
  fs.mkdirSync(target);
  fs.writeFileSync(path.join(target, "data.txt"), "target data\n");
  fs.symlinkSync("/nonexistent-leftover-probe", path.join(target, "inner-link"), "junction");
  const wt = path.join(root, "wt");
  fs.mkdirSync(path.join(wt, ".ai", "workspace", "tasks"), { recursive: true });
  fs.symlinkSync(target, path.join(wt, ".ai", "workspace", "tasks", "T-1"), "junction");

  assert.equal(worktreeLeftover(wt), true);
  assert.ok(!fs.existsSync(wt));
  assert.equal(read(path.join(target, "data.txt")), "target data\n");
  assert.ok(fs.lstatSync(path.join(target, "inner-link")).isSymbolicLink(), "a link inside the linked-to directory must survive untouched");
});

test("a leftover under a path with spaces is removed and the owner's content is untouched", noSymlinks, (t) => {
  const root = tmpDir(t);
  const owner = path.join(root, "owner with spaces");
  leftoverOwner(owner);
  const wt = path.join(root, "wt with spaces");
  fs.mkdirSync(path.join(wt, ".ai", "workspace", "tasks"), { recursive: true });
  fs.symlinkSync(owner, path.join(wt, ".ai", "workspace", "tasks", "T-1"), "junction");

  assert.equal(worktreeLeftover(wt), true);
  assert.ok(!fs.existsSync(wt));
  assertOwnerIntact(owner);
});
