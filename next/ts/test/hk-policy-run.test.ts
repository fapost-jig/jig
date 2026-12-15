// Moved from tests/housekeeping.t.sh (v0.51.2 and live), task bash-tests-to-ts-5, block HK1: what a run does with the task
// workspaces by the policy: the purge to the trash (and the refusal on a planted workspace link), the archive of an
// abandoned or stale task, the queue's prune, a dry run that changes nothing, the fetch that never waits for a prompt, the
// expiry of the trash and the idea drafts it never touches. `jig housekeeping` runs in-process on a project in a real git
// repository, the forge answered from a table.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { PINNED_DAY, noSymlinks, readOnlyDirs, exists } from "./fixture-helpers.ts";
import { daysAgo, fixtureTask, githubForge, hkMergeProject, hkPlainProject, housekeeping, outOf, runtimePath, stateOf, taskPath } from "./hk-policy-helpers.ts";
import { git, ok, writeFile } from "./task-helpers.ts";
import type { ExecFn } from "../src/core/exec.ts";
import { setConfig } from "./config-helpers.ts";

const read = (p: string): string => fs.readFileSync(p, "utf8");

// --- purge (ADR-0006) ----------------------------------------------------------------------------------------------

test("a consolidated, merged task is purged to the trash", async (t) => {
  const dir = hkMergeProject(t);
  fixtureTask(dir, "ff", "ff-merged", "consolidated");

  const r = await housekeeping(dir);
  const out = outOf(r);
  assert.equal(r.code, 0, out);
  assert.ok(!fs.existsSync(taskPath(dir, "ff", "state")));
  assert.ok(exists(dir, `.ai/runtime/trash/${PINNED_DAY}/ff/state`));
  assert.ok(out.includes(`removed (1): moved to .ai/runtime/trash/${PINNED_DAY}/, recoverable for 7 days`), out);
  assert.ok(out.includes("  ff"), out);
});

/** The project's workspace moved to `../outside` and a link left in its place: the shape a purge must refuse. */
function plantWorkspaceLink(dir: string): string {
  const outside = path.join(path.dirname(dir), "outside");
  fs.mkdirSync(outside);
  fs.cpSync(path.join(dir, ".ai", "workspace"), outside, { recursive: true });
  fs.rmSync(path.join(dir, ".ai", "workspace"), { recursive: true, force: true });
  fs.symlinkSync(outside, path.join(dir, ".ai", "workspace"), "dir");
  return outside;
}

test("a purge refuses a planted workspace link and leaves the outside where it is", noSymlinks, async (t) => {
  // A link at `.ai/workspace` leads the walk to a tasks directory outside the repository; moving a workspace out of it into
  // trash would take a file that is not this project's.
  const dir = hkMergeProject(t);
  fixtureTask(dir, "ff", "ff-merged", "consolidated");
  const outside = plantWorkspaceLink(dir);

  const r = await housekeeping(dir);
  assert.equal(r.code, 1, outOf(r));
  assert.ok(outOf(r).includes("which is no checkout of this repository"), outOf(r));
  assert.ok(fs.existsSync(path.join(outside, "tasks", "ff", "state")));
  assert.ok(!exists(dir, `.ai/runtime/trash/${PINNED_DAY}/ff/state`));
});

test("the refusal on a planted link retires no worktree", noSymlinks, async (t) => {
  // The refusal comes before anything is done because of what the planted link says: a task whose branch is merged has its
  // worktree retired as its workspace goes, and a refused run must not have removed it first.
  const dir = hkMergeProject(t);
  fixtureTask(dir, "ff", "ff-merged", "consolidated");
  const wt = path.join(path.dirname(dir), "ff-wt");
  git(dir, "worktree", "add", "-q", wt, "ff-merged");
  plantWorkspaceLink(dir);

  const r = await housekeeping(dir);
  assert.equal(r.code, 1, outOf(r));
  assert.ok(outOf(r).includes("which is no checkout of this repository"), outOf(r));
  assert.ok(fs.statSync(wt).isDirectory());
});

test("a purge keeps the workspace readable in the trash", async (t) => {
  // Recovery is a plain `mv` back, which only works if the contents survive.
  const dir = hkMergeProject(t);
  fixtureTask(dir, "ff", "ff-merged", "consolidated");
  writeFile(dir, ".ai/workspace/tasks/ff/design.md", "design notes\n");

  await housekeeping(dir);
  assert.ok(read(path.join(dir, ".ai", "runtime", "trash", PINNED_DAY, "ff", "design.md")).includes("design notes"));
});

test("a trash collision does not destroy the earlier entry", async (t) => {
  const dir = hkMergeProject(t);
  writeFile(dir, `.ai/runtime/trash/${PINNED_DAY}/ff/marker`, "first\n");
  fixtureTask(dir, "ff", "ff-merged", "consolidated");

  await housekeeping(dir);
  assert.ok(read(path.join(dir, ".ai", "runtime", "trash", PINNED_DAY, "ff", "marker")).includes("first"));
  assert.ok(exists(dir, `.ai/runtime/trash/${PINNED_DAY}/ff-2/state`));
});

test("a task whose remote is unknown is never purged", async (t) => {
  const dir = hkPlainProject(t);
  for (const st of ["active", "ready", "consolidated"]) fixtureTask(dir, `u-${st}`, "no-such-branch", st);

  const out = outOf(await housekeeping(dir));
  for (const st of ["active", "ready", "consolidated"]) assert.ok(fs.existsSync(taskPath(dir, `u-${st}`)), st);
  assert.ok(!out.includes("removed ("), out);
});

// --- archive -------------------------------------------------------------------------------------------------------

test("a run archives an abandoned task past the ttl only", async (t) => {
  const dir = hkPlainProject(t);
  fixtureTask(dir, "old-one", "no-such-branch", "abandoned", `updated_at:${daysAgo(30)}`);
  fixtureTask(dir, "young-one", "no-such-branch", "abandoned", `updated_at:${daysAgo(3)}`);

  const r = await housekeeping(dir, ["--verbose"]);
  const out = outOf(r);
  assert.equal(r.code, 0, out);
  // Archived in place: the workspace stays, nothing goes to the trash.
  const old = stateOf(dir, "old-one");
  assert.ok(old.includes("status: archived\n"), old);
  assert.ok(old.includes("archived_reason: abandoned\n"), old);
  assert.ok(old.includes("archived_from: abandoned\n"), old);
  assert.ok(stateOf(dir, "young-one").includes("status: abandoned\n"));
  assert.ok(!exists(dir, `.ai/runtime/trash/${PINNED_DAY}`));
  assert.ok(out.includes("action=archive reason=abandoned"), out);
  assert.ok(out.includes("archived (1):"), out);
  assert.ok(out.includes("jig task list --status archived"), out);
  assert.ok(out.includes("jig task unarchive <id>"), out);
  assert.ok(read(runtimePath(dir, "housekeeping.log")).includes("task=old-one status=abandoned remote=unknown via=none action=archive reason=abandoned"));
});

test("a run archives a stale active task", async (t) => {
  const dir = hkPlainProject(t);
  fixtureTask(dir, "old-one", "no-such-branch", "active", `updated_at:${daysAgo(90)}`);
  fixtureTask(dir, "young-one", "no-such-branch", "active", `updated_at:${daysAgo(3)}`);

  const r = await housekeeping(dir, ["--verbose"]);
  const out = outOf(r);
  assert.equal(r.code, 0, out);
  const old = stateOf(dir, "old-one");
  assert.ok(old.includes("status: archived\n"), old);
  assert.ok(old.includes("archived_reason: stale\n"), old);
  assert.ok(old.includes("archived_from: active\n"), old);
  assert.ok(stateOf(dir, "young-one").includes("status: active\n"));
  assert.ok(out.includes("action=archive reason=stale"), out);
  assert.ok(!out.includes("STALE_CANDIDATE"), out);
});

test("a stale task with a worktree is flagged, not archived", async (t) => {
  const dir = hkPlainProject(t);
  git(dir, "branch", "wt-br");
  const wt = path.join(path.dirname(dir), "wt-stale");
  git(dir, "worktree", "add", "-q", wt, "wt-br");
  // Work of its own, so the branch does not read as merged into main.
  fs.writeFileSync(path.join(wt, "work.txt"), "work\n");
  git(wt, "add", "work.txt");
  git(wt, "commit", "-q", "-m", "work");
  fixtureTask(dir, "wt", "wt-br", "active", `updated_at:${daysAgo(90)}`);

  const out = outOf(await housekeeping(dir, ["--verbose"]));
  assert.ok(stateOf(dir, "wt").includes("status: active\n"));
  assert.ok(out.includes("flags=STALE_CANDIDATE"), out);
  assert.ok(!out.includes("action=archive"), out);
  assert.ok(fs.statSync(wt).isDirectory());
});

test("a stale task with an open pull request is flagged, not archived", async (t) => {
  const dir = hkPlainProject(t);
  const { o } = githubForge(t, dir, ["op", "main", "OPEN"]);
  git(dir, "branch", "op");
  fixtureTask(dir, "op", "op", "active", `updated_at:${daysAgo(90)}`);

  const out = outOf(await housekeeping(dir, ["--verbose"], o));
  assert.ok(stateOf(dir, "op").includes("status: active\n"));
  assert.ok(out.includes("remote=open via=forge"), out);
  assert.ok(out.includes("flags=STALE_CANDIDATE"), out);
  assert.ok(!out.includes("action=archive"), out);
});

test("an archived task is kept and never flagged stale", async (t) => {
  const dir = hkPlainProject(t);
  fixtureTask(dir, "shelved", "no-such-branch", "abandoned", `updated_at:${daysAgo(90)}`);
  await housekeeping(dir);
  assert.ok(stateOf(dir, "shelved").includes("status: archived\n"));
  const before = stateOf(dir, "shelved");

  const r = await housekeeping(dir, ["--verbose"]);
  const out = outOf(r);
  assert.equal(r.code, 0, out);
  assert.equal(stateOf(dir, "shelved"), before);
  assert.ok(out.includes("shelved status=archived"), out);
  assert.ok(!out.includes("STALE_CANDIDATE"), out);
  assert.ok(!out.includes("action=archive"), out);
  assert.ok(out.includes("already in the archive (1):"), out);
});

test("an archived task whose work merged is flagged for consolidation", async (t) => {
  const dir = hkMergeProject(t);
  fixtureTask(dir, "landed", "commit-merged", "archived", "archived_from:active", "archived_reason:stale");

  const r = await housekeeping(dir, ["--verbose"]);
  const out = outOf(r);
  assert.equal(r.code, 3, out);
  assert.ok(out.includes("landed status=archived remote=merged"), out);
  assert.ok(out.includes("flags=needs-consolidation"), out);
  assert.ok(stateOf(dir, "landed").includes("status: archived\n"));
  // The close starts at unarchive, so the report says so.
  assert.ok(out.includes("merged after it was archived, run jig task unarchive landed, then jig-consolidate"), out);
  assert.ok(!out.includes("merged but not consolidated"), out);
});

test("an archived abandoned task whose work merged is not flagged", async (t) => {
  // Abandoned for a successor, and its own branch merged anyway: the abandon answered the question.
  const dir = hkMergeProject(t);
  fixtureTask(dir, "landed", "commit-merged", "archived", "archived_from:abandoned", "archived_reason:abandoned");

  const r = await housekeeping(dir, ["--verbose"]);
  const out = outOf(r);
  assert.equal(r.code, 0, out);
  assert.ok(out.includes("landed status=archived remote=merged"), out);
  assert.ok(!out.includes("needs-consolidation"), out);
  assert.ok(!out.includes("merged after it was archived"), out);
  assert.ok(stateOf(dir, "landed").includes("status: archived\n"));
});

test("a run keeps a task it cannot archive and goes on to the rest", readOnlyDirs, async (t) => {
  const dir = hkPlainProject(t);
  fixtureTask(dir, "good-one", "no-such-branch", "active", `updated_at:${daysAgo(90)}`);
  fixtureTask(dir, "bad-one", "no-such-branch", "active", `updated_at:${daysAgo(90)}`);
  // A workspace nobody can write into: the state rewrite fails, and that must be one task's refusal, not the run's.
  fs.chmodSync(taskPath(dir, "bad-one"), 0o555);
  let r;
  try {
    r = await housekeeping(dir, ["--verbose"]);
  } finally {
    fs.chmodSync(taskPath(dir, "bad-one"), 0o755);
  }
  const out = outOf(r);
  assert.equal(r.code, 3, out);
  assert.ok(out.includes("housekeeping: bad-one was not archived: "), out);
  assert.ok(out.includes("action needed: a task could not be archived"), out);
  assert.ok(stateOf(dir, "bad-one").includes("status: active\n"));
  const good = stateOf(dir, "good-one");
  assert.ok(good.includes("status: archived\n"), good);
  assert.ok(good.includes("archived_reason: stale\n"), good);
  const log = read(runtimePath(dir, "housekeeping.log"));
  assert.ok(log.includes("task=bad-one status=active remote=unknown via=none action=preserve"), log);
  assert.ok(log.includes("task=good-one status=active remote=unknown via=none action=archive reason=stale"), log);
});

// --- the queue (adr-20261107-a-finished-task-leaves-the-queue) -----------------------------------------------------

test("a run takes finished tasks out of the queue", async (t) => {
  // One gone by hand, one closed, one abandoned before this version took entries out (the start-of-run prune), one the run
  // itself archives as stale (the archive's own prune); the live one stays.
  const dir = hkPlainProject(t);
  fixtureTask(dir, "live", "no-such-branch", "active");
  fixtureTask(dir, "closed", "no-such-branch", "consolidated");
  fixtureTask(dir, "vanished", "no-such-branch", "active");
  fixtureTask(dir, "old-one", "no-such-branch", "abandoned", `updated_at:${daysAgo(30)}`);
  fixtureTask(dir, "idle", "no-such-branch", "active", `updated_at:${daysAgo(90)}`);
  for (const id of ["live", "closed", "vanished", "idle"]) await ok(dir, ["queue", "set", id, "--priority", "2"]);
  // Queueing touched nothing in the state, so idle is still stale.
  assert.ok(stateOf(dir, "idle").includes(`updated_at: ${daysAgo(90)}\n`));
  await ok(dir, ["queue", "depend", "live", "--on", "closed", "--reason", "needs closed"]);
  // Queued while abandoned by hand, before this version took entries out.
  await ok(dir, ["queue", "set", "old-one", "--priority", "3"]);
  fs.rmSync(taskPath(dir, "vanished"), { recursive: true });

  const r = await housekeeping(dir);
  const out = outOf(r);
  assert.equal(r.code, 0, out);
  assert.ok(out.includes("queue: task:closed removed (consolidated)"), out);
  assert.ok(out.includes("queue: task:vanished removed (gone)"), out);
  assert.ok(out.includes("queue: task:old-one removed (abandoned)"), out);
  assert.ok(out.includes("queue: task:live no longer waits for task:closed (finished)"), out);
  assert.ok(stateOf(dir, "idle").includes("status: archived\n"));
  const queue = read(runtimePath(dir, "queue")).split("\n");
  assert.deepEqual(queue.filter((l) => l.startsWith("item")), ["item\ttask:live\t-\t100\t2"]);
  assert.deepEqual(queue.filter((l) => l.startsWith("dep")), []);
});

test("the queue prune reads the last run's merges in a dry run and a real one alike", async (t) => {
  // A wait on a merged task is met in both.
  const dir = hkPlainProject(t);
  fixtureTask(dir, "w", "no-such-branch", "active");
  fixtureTask(dir, "landed", "no-such-branch", "ready");
  await ok(dir, ["queue", "depend", "w", "--on", "landed", "--reason", "needs landed"]);
  writeFile(
    dir,
    ".ai/runtime/housekeeping.log",
    "--- run 2026-10-21T10:00:00Z forge=none\n2026-10-21T10:00:01Z task=landed status=ready remote=merged via=forge action=preserve\n",
  );
  const dry = outOf(await housekeeping(dir, ["--dry-run"]));
  assert.ok(dry.includes("queue: task:w would no longer wait for task:landed (finished)"), dry);
  const real = outOf(await housekeeping(dir));
  assert.ok(real.includes("queue: task:w no longer waits for task:landed (finished)"), real);
  assert.deepEqual(read(runtimePath(dir, "queue")).split("\n").filter((l) => l.startsWith("dep")), []);
});

test("a dry run leaves the queue alone", async (t) => {
  const dir = hkPlainProject(t);
  fixtureTask(dir, "closed", "no-such-branch", "consolidated");
  await ok(dir, ["queue", "set", "closed", "--priority", "2"]);
  const before = read(runtimePath(dir, "queue"));

  const r = await housekeeping(dir, ["--dry-run"]);
  assert.equal(r.code, 0, outOf(r));
  assert.ok(outOf(r).includes("queue: would remove task:closed (consolidated)"), outOf(r));
  assert.equal(read(runtimePath(dir, "queue")), before);
});

// --- dry run -------------------------------------------------------------------------------------------------------

test("a dry run archives nothing", async (t) => {
  const dir = hkPlainProject(t);
  fixtureTask(dir, "old-one", "no-such-branch", "abandoned", `updated_at:${daysAgo(30)}`);
  fixtureTask(dir, "stale-one", "no-such-branch", "active", `updated_at:${daysAgo(90)}`);

  const r = await housekeeping(dir, ["--dry-run", "--verbose"]);
  const out = outOf(r);
  assert.equal(r.code, 0, out);
  assert.ok(out.includes("old-one status=abandoned remote=unknown via=none action=would-archive reason=abandoned"), out);
  assert.ok(out.includes("stale-one status=active remote=unknown via=none action=would-archive reason=stale"), out);
  assert.ok(stateOf(dir, "old-one").includes("status: abandoned\n"));
  assert.ok(stateOf(dir, "stale-one").includes("status: active\n"));
  assert.ok(!fs.existsSync(runtimePath(dir, "housekeeping.log")));
});

test("a dry run changes nothing", async (t) => {
  const dir = hkMergeProject(t);
  fixtureTask(dir, "ff", "ff-merged", "consolidated");

  const r = await housekeeping(dir, ["--dry-run"]);
  const out = outOf(r);
  assert.equal(r.code, 0, out);
  assert.ok(out.includes("would remove (1): would move to .ai/runtime/trash/"), out);
  assert.ok(out.includes("dry run: nothing was changed"), out);
  assert.ok(fs.existsSync(taskPath(dir, "ff")));
  assert.ok(!fs.existsSync(runtimePath(dir, "last-housekeeping")));
  assert.ok(!fs.existsSync(runtimePath(dir, "housekeeping.log")));
});

test("a dry run does not fetch, and a real run does", async (t) => {
  // The dry run at the start of every session must never reach the network. An origin that cannot be fetched makes an
  // attempt visible as `stale-remote`.
  const dir = hkMergeProject(t);
  setConfig(dir, "housekeeping.fetch", "true");
  git(dir, "remote", "add", "origin", path.join(dir, "no-such-remote"));

  const dry = await housekeeping(dir, ["--dry-run"]);
  assert.equal(dry.code, 0, outOf(dry));
  assert.ok(!outOf(dry).includes("stale-remote"), outOf(dry));

  // Control: the same setup without --dry-run does attempt the fetch.
  const real = await housekeeping(dir);
  assert.ok(outOf(real).includes("stale-remote"), outOf(real));
});

test("a fetch never waits for a prompt", async (t) => {
  // GIT_TERMINAL_PROMPT=0 makes git's credential helper fail instead of reading a terminal, and GIT_SSH_COMMAND with
  // BatchMode=yes does the same for an ssh remote. Asserted on the git invocation itself: a local bare origin never prompts
  // either way.
  const dir = hkPlainProject(t);
  setConfig(dir, "housekeeping.fetch", "true");
  git(dir, "clone", "-q", "--bare", ".", "origin.git");
  git(dir, "remote", "add", "origin", path.join(dir, "origin.git"));
  const fetches: Array<Record<string, string | undefined>> = [];
  const wrapExec = (inner: ExecFn): ExecFn => (cmd, args, opts) => {
    if (cmd === "git" && args.includes("fetch") && args.includes("--quiet") && args.includes("--no-prune") && args.includes("origin")) {
      fetches.push({ ...(opts?.env ?? {}) });
    }
    return inner(cmd, args, opts);
  };

  const r = await housekeeping(dir, [], { wrapExec });
  assert.equal(r.code, 0, outOf(r));
  assert.ok(fetches.length > 0, "no git fetch --quiet --no-prune origin call was made");
  const env = fetches[0] as Record<string, string | undefined>;
  assert.equal(env["GIT_TERMINAL_PROMPT"], "0", "housekeeping's fetch must set GIT_TERMINAL_PROMPT=0");
  assert.ok((env["GIT_SSH_COMMAND"] ?? "") !== "", "GIT_SSH_COMMAND must be set");
  assert.ok((env["GIT_SSH_COMMAND"] ?? "").includes("BatchMode=yes"), `GIT_SSH_COMMAND must carry -o BatchMode=yes: ${env["GIT_SSH_COMMAND"]}`);
});

test("a dry run does not expire the trash", async (t) => {
  const dir = hkPlainProject(t);
  const old = daysAgo(30);
  writeFile(dir, `.ai/runtime/trash/${old}/gone/marker`, "x\n");

  const r = await housekeeping(dir, ["--dry-run"]);
  assert.ok(outOf(r).includes(`would-delete trash/${old}`), outOf(r));
  assert.ok(exists(dir, `.ai/runtime/trash/${old}/gone/marker`));
});

// --- trash expiry (phase two of ADR-0006) --------------------------------------------------------------------------

test("the trash expires past its ttl only", async (t) => {
  const dir = hkPlainProject(t);
  const old = daysAgo(30);
  const young = daysAgo(2);
  fs.mkdirSync(path.join(dir, ".ai", "runtime", "trash", old, "a"), { recursive: true });
  fs.mkdirSync(path.join(dir, ".ai", "runtime", "trash", young, "b"), { recursive: true });

  const r = await housekeeping(dir);
  assert.equal(r.code, 0, outOf(r));
  assert.ok(!exists(dir, `.ai/runtime/trash/${old}/a`));
  assert.ok(exists(dir, `.ai/runtime/trash/${young}/b`));
  assert.ok(outOf(r).includes(`delete trash/${old}`), outOf(r));
});

test("the age of a trash entry comes from its directory name", async (t) => {
  // A freshly-moved directory has today's mtime, so an mtime-based expiry would keep an entry alive forever. The date in
  // the path is the clock.
  const dir = hkPlainProject(t);
  const old = daysAgo(30);
  const entry = path.join(dir, ".ai", "runtime", "trash", old);
  fs.mkdirSync(path.join(entry, "a"), { recursive: true });
  const now = new Date();
  fs.utimesSync(entry, now, now);
  fs.utimesSync(path.join(entry, "a"), now, now);

  await housekeeping(dir);
  assert.ok(!exists(dir, `.ai/runtime/trash/${old}/a`));
});

test("a run ignores directories in the trash that are not dates", async (t) => {
  const dir = hkPlainProject(t);
  fs.mkdirSync(path.join(dir, ".ai", "runtime", "trash", "not-a-date", "x"), { recursive: true });

  const r = await housekeeping(dir);
  assert.equal(r.code, 0, outOf(r));
  assert.ok(exists(dir, ".ai/runtime/trash/not-a-date/x"));
});

// --- idea drafts are never housekeeping's --------------------------------------------------------------------------

test("a run never touches an idea draft however old", async (t) => {
  // A draft leaves only by `spec ship` or on the person's word. The run below purges a task's workspace, so it is one that
  // does move things, and the draft beside it, a year old and named as that task is, stays where it is.
  const dir = hkMergeProject(t);
  fixtureTask(dir, "ff", "ff-merged", "consolidated");
  writeFile(dir, ".ai/workspace/ideas/ff/draft.md", "a conversation\n");
  writeFile(dir, ".ai/workspace/ideas/idea-old/draft.md", "an older conversation\n");
  const old = new Date(Date.now() - 400 * 86400 * 1000);
  for (const p of [
    ".ai/workspace/ideas/ff/draft.md",
    ".ai/workspace/ideas/idea-old/draft.md",
    ".ai/workspace/ideas/ff",
    ".ai/workspace/ideas/idea-old",
    ".ai/workspace/ideas",
  ]) {
    fs.utimesSync(path.join(dir, p), old, old);
  }

  const r = await housekeeping(dir);
  const out = outOf(r);
  assert.equal(r.code, 0, out);
  assert.ok(!fs.existsSync(taskPath(dir, "ff", "state")), "the run purged the task, so it does move things");
  assert.equal(read(path.join(dir, ".ai", "workspace", "ideas", "ff", "draft.md")), "a conversation\n");
  assert.equal(read(path.join(dir, ".ai", "workspace", "ideas", "idea-old", "draft.md")), "an older conversation\n");
  assert.ok(!out.includes("idea-old"), out);
  assert.ok(!exists(dir, `.ai/runtime/trash/${PINNED_DAY}/idea-old`));
  assert.ok(!exists(dir, `.ai/runtime/trash/${PINNED_DAY}/idea-ff`));
});
