// Moved from tests/housekeeping.t.sh (v0.51.2), task bash-tests-to-ts-5, block HK3: a task's worktree when its work is done
// (ADR-0029 as amended): removed by git without --force when the work is in main, kept with a reason when it holds anything git
// would delete without a word (uncommitted work, a repository whose commits are nowhere else, a workspace of its own, a lock),
// left in place when jig did not make it, and the log naming what a removal took. `jig housekeeping` runs in-process on a
// project in a real git repository whose tasks are started with `jig task start --worktree`; the clock the refs move by is
// hk-run-helpers.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { housekeeping, outOf, runtimePath, taskPath } from "./hk-policy-helpers.ts";
import { Clock } from "./hk-run-helpers.ts";
import { foreignWorktreeTask, hasBranch, hasObject, ignoring, nestedRepo, treeProject, worktreeTask } from "./hk-tree-helpers.ts";
import { git, jig, localConfig } from "./task-helpers.ts";
import { noSymlinks } from "./fixture-helpers.ts";

const read = (p: string): string => fs.readFileSync(p, "utf8");
const log = (dir: string): string => read(runtimePath(dir, "housekeeping.log"));
const at = (dir: string, rel: string): string => path.join(dir, rel);

test("a purged task's worktree is removed with its workspace and its merged branch", noSymlinks, async (t) => {
  const dir = treeProject(t);
  const c = new Clock();
  const wt = await worktreeTask(dir, c, "T-1");

  const r = await housekeeping(dir, ["--verbose"]);
  const out = outOf(r);
  assert.equal(r.code, 0, out);
  assert.ok(out.includes(`remove worktree ${wt}`), out);
  assert.ok(out.includes("T-1 status=consolidated remote=merged via=ancestry action=purge"), out);
  assert.ok(!fs.existsSync(wt));
  assert.ok(!fs.existsSync(taskPath(dir, "T-1")));
  assert.ok(log(dir).includes(`task=T-1 worktree=${wt} action=remove`), log(dir));
  // The branch leaves with the workspace and the worktree; its commits are on main
  // (adr-20261007-a-merged-branch-leaves-with-its-work).
  assert.ok(out.includes("housekeeping: deleted branch task/T-1"), out);
  assert.ok(!hasBranch(dir, "task/T-1"), "the task branch is still here");
  assert.ok(log(dir).includes("branch=task/T-1 where=local action=delete"), log(dir));
});

test("the branch of a purged task stays when git.delete_merged_branches is off", noSymlinks, async (t) => {
  const dir = treeProject(t);
  const c = new Clock();
  localConfig(dir, "git.delete_merged_branches" + ": " + "false");
  const wt = await worktreeTask(dir, c, "T-1");

  const r = await housekeeping(dir, ["--verbose"]);
  assert.equal(r.code, 0, outOf(r));
  assert.ok(!fs.existsSync(wt));
  assert.ok(!outOf(r).includes("deleted branch"), outOf(r));
  assert.ok(hasBranch(dir, "task/T-1"), "the task branch was deleted");
});

test("a worktree with uncommitted work is kept with its workspace, and the page and the report say so", noSymlinks, async (t) => {
  // Agents do not commit: uncommitted work in a task worktree is the normal state before review. git refuses to remove it, and
  // the workspace stays with it rather than leaving the worktree's link dangling.
  const dir = treeProject(t);
  const wt = await worktreeTask(dir, new Clock(), "T-1");
  fs.writeFileSync(at(wt, "draft.txt"), "not reviewed yet\n");

  const r = await housekeeping(dir, ["--verbose"]);
  const out = outOf(r);
  assert.equal(r.code, 0, out);
  assert.ok(out.includes(`worktree ${wt} kept (uncommitted-changes)`), out);
  assert.ok(out.includes("T-1 status=consolidated remote=merged via=ancestry action=preserve flags=worktree-kept"), out);
  assert.ok(fs.existsSync(at(wt, "draft.txt")));
  assert.ok(fs.existsSync(taskPath(dir, "T-1", "state")));

  assert.ok(outOf(await jig(dir, ["status"])).includes("worktrees kept: 1 task(s)"));

  const again = outOf(await housekeeping(dir));
  assert.ok(again.includes("needs you (1):"), again);
  assert.ok(again.includes(`  worktree kept, it has uncommitted changes (${wt}): T-1`), again);
});

// --- what git deletes without a word: a repository in an ignored path -------------------------------------------------------

test("a worktree sharing a package by link is removed and the owner's package keeps its work", noSymlinks, async (t) => {
  // A commit and an uncommitted file made in a package that `worktree.share` shares (adr-20261002-a-worktree-shares-a-directory-by-mirroring-it): the
  // package in the worktree is a link to the owner's, so the commit and the uncommitted file are the owner's. Nothing in the
  // worktree holds work that is nowhere else (the walk does not follow links), so the worktree goes, and the removal takes the
  // links and not what they point at.
  const dir = treeProject(t, "worktree.share: [packages]\n");
  const c = new Clock();
  ignoring(c, dir, "packages/");
  nestedRepo(at(dir, "packages/sso"));
  const wt = await worktreeTask(dir, c, "T-1");
  assert.ok(fs.lstatSync(at(wt, "packages/sso")).isSymbolicLink(), "the package was not shared into the worktree");
  fs.writeFileSync(at(wt, "packages/sso/fix.txt"), "fix\n");
  git(at(wt, "packages/sso"), "add", "fix.txt");
  git(at(wt, "packages/sso"), "commit", "-q", "-m", "fix made through the worktree");
  const sha = git(at(wt, "packages/sso"), "rev-parse", "HEAD").trim();
  fs.writeFileSync(at(wt, "packages/sso/draft.txt"), "draft\n");

  const r = await housekeeping(dir, ["--verbose"]);
  const out = outOf(r);
  assert.equal(r.code, 0, out);
  assert.ok(out.includes(`remove worktree ${wt}`), out);
  assert.ok(!fs.existsSync(wt));
  assert.ok(hasObject(at(dir, "packages/sso"), sha), "the commit made in the shared package went with the worktree");
  assert.ok(fs.existsSync(at(dir, "packages/sso/draft.txt")));
  assert.ok(fs.existsSync(at(dir, "packages/sso/notes.txt")));
});

test("a worktree whose ignored repository has an unborn head is kept", noSymlinks, async (t) => {
  // "Has a commit" is not "HEAD resolves". After `git checkout --orphan` a repository's commits are still on another branch while
  // HEAD is unborn, and a check that asks about HEAD reads that as an empty repository and deletes the only copy of the work.
  const dir = treeProject(t);
  const c = new Clock();
  ignoring(c, dir, "local/");
  const wt = await worktreeTask(dir, c, "T-1");
  const nb = at(wt, "local/notebook");
  nestedRepo(nb);
  git(nb, "checkout", "-q", "--orphan", "fresh");
  git(nb, "rm", "-q", "--cached", "notes.txt");
  fs.rmSync(at(nb, "notes.txt"));
  assert.throws(() => git(nb, "rev-parse", "--verify", "--quiet", "HEAD"), "HEAD still resolves; the measured layout is not the one under test");
  assert.equal(git(nb, "status", "--porcelain"), "", "the nested repository is dirty");

  const r = await housekeeping(dir, ["--verbose"]);
  const out = outOf(r);
  assert.equal(r.code, 0, out);
  assert.ok(out.includes(`worktree ${wt} kept (nested-repository)`), out);
  assert.ok(fs.existsSync(taskPath(dir, "T-1", "state")));
});

test("a worktree whose ignored path has a space in its name is kept and the path is named whole", noSymlinks, async (t) => {
  // git quotes a path with a space in it unless asked with `-z`: getting either half wrong loses the path, and with it the
  // repository inside it.
  const dir = treeProject(t);
  const c = new Clock();
  ignoring(c, dir, "with space/");
  const wt = await worktreeTask(dir, c, "T-1");
  nestedRepo(at(wt, "with space/notebook"));

  const r = await housekeeping(dir, ["--verbose"]);
  const out = outOf(r);
  assert.equal(r.code, 0, out);
  assert.ok(out.includes(`worktree ${wt} kept (nested-repository)`), out);
  assert.ok(out.includes(`${wt}/with space/notebook`), out);
  assert.ok(fs.existsSync(at(wt, "with space/notebook/notes.txt")));
});

test("a worktree whose ignored repository is pushed is removed", noSymlinks, async (t) => {
  // A dependency cloned into an ignored folder is not work that exists nowhere else. Keeping a worktree for one would stop the
  // cleanup cleaning at all, since that is what an installed tree looks like.
  const dir = treeProject(t);
  const c = new Clock();
  ignoring(c, dir, "local/");
  const wt = await worktreeTask(dir, c, "T-1");
  fs.mkdirSync(at(wt, "local"), { recursive: true });
  git(dir, "clone", "-q", dir, at(wt, "local/dep"));

  const r = await housekeeping(dir, ["--verbose"]);
  const out = outOf(r);
  assert.equal(r.code, 0, out);
  assert.ok(out.includes(`remove worktree ${wt}`), out);
  assert.ok(!fs.existsSync(wt));
  assert.ok(!fs.existsSync(taskPath(dir, "T-1")));
});

test("a worktree whose ignored repository is pinned to a tag is removed", noSymlinks, async (t) => {
  // A dependency cloned with --single-branch --branch <tag> has no remote-tracking ref at all, only refs/tags/<tag>, so "not on any
  // remote" is true of its only commit and the pin read as unpushed work (measured, git 2.48.1).
  const dir = treeProject(t);
  const c = new Clock();
  ignoring(c, dir, "local/");
  git(dir, "tag", "-a", "v1.0", "-m", "v1.0");
  const wt = await worktreeTask(dir, c, "T-1");
  fs.mkdirSync(at(wt, "local"), { recursive: true });
  git(dir, "clone", "-q", "--single-branch", "--branch", "v1.0", dir, at(wt, "local/dep"));
  assert.ok(!git(at(wt, "local/dep"), "show-ref").includes("refs/remotes/"), "the pinned clone has a remote-tracking ref");

  const r = await housekeeping(dir, ["--verbose"]);
  assert.equal(r.code, 0, outOf(r));
  assert.ok(outOf(r).includes(`remove worktree ${wt}`), outOf(r));
  assert.ok(!fs.existsSync(wt));
});

test("the log names the ignored files a removed worktree took", noSymlinks, async (t) => {
  // Nothing can tell a .env from a built folder, so the cleanup does not keep the worktree for one. What it can do is stop being
  // silent about it: the log names what went.
  const dir = treeProject(t);
  const c = new Clock();
  ignoring(c, dir, "local/");
  const wt = await worktreeTask(dir, c, "T-1");
  fs.mkdirSync(at(wt, "local"), { recursive: true });
  fs.writeFileSync(at(wt, "local/.env"), "TOKEN=secret\n");

  const r = await housekeeping(dir);
  assert.equal(r.code, 0, outOf(r));
  assert.ok(!fs.existsSync(wt));
  // Jig's own ignored paths are left out: the borrowed workspace is a link and the runtime directory is derived.
  assert.ok(log(dir).includes("action=remove ignored=local/"), log(dir));
});

test("ignored directories are asked about whatever status.showUntrackedFiles the user's git has", noSymlinks, async (t) => {
  // `status.showUntrackedFiles=all` is a person's own taste, and it turns git's answer about ignored paths from one line per
  // directory into one line per file (43 621 lines for a worktree with vendor/ and node_modules/, measured 2026-10-16). The
  // question must not depend on how the person likes their `git status`.
  const dir = treeProject(t);
  const c = new Clock();
  git(dir, "config", "status.showUntrackedFiles", "all");
  ignoring(c, dir, "local/");
  const wt = await worktreeTask(dir, c, "T-1");
  fs.mkdirSync(at(wt, "local/a"), { recursive: true });
  fs.mkdirSync(at(wt, "local/b"), { recursive: true });
  fs.writeFileSync(at(wt, "local/a/one"), "x\n");
  fs.writeFileSync(at(wt, "local/b/two"), "x\n");

  const r = await housekeeping(dir);
  assert.equal(r.code, 0, outOf(r));
  assert.ok(!fs.existsSync(wt));
  assert.ok(log(dir).split("\n").some((l) => l.endsWith(" ignored=local/")), `the removal did not name local/ as one directory: ${log(dir)}`);
});

test("a nested repository is found whatever status.showUntrackedFiles the user's git has", noSymlinks, async (t) => {
  // The opposite taste was worse than slow: with `status.showUntrackedFiles=no` git leaves the ignored paths out of
  // `status --ignored` altogether, the walk had nothing to walk, and a worktree holding the only copy of a repository's commits
  // was removed with it.
  const dir = treeProject(t);
  const c = new Clock();
  git(dir, "config", "status.showUntrackedFiles", "no");
  ignoring(c, dir, "vendor/");
  const wt = await worktreeTask(dir, c, "T-1");
  nestedRepo(at(wt, "vendor/dep"));

  const r = await housekeeping(dir, ["--verbose"]);
  assert.equal(r.code, 0, outOf(r));
  assert.ok(outOf(r).includes(`worktree ${wt} kept (nested-repository)`), outOf(r));
  assert.ok(fs.existsSync(at(wt, "vendor/dep/notes.txt")));
});

test("a worktree with hundreds of ignored files is removed and the ignored files are named by their pattern", noSymlinks, async (t) => {
  // Files ignored one by one inside a tracked directory are listed one by one whatever the untracked mode (*.pyc next to the
  // sources). The bash walk kept a process substitution open per path and ran a machine out of file descriptors on bash 3.2; the
  // port reads them in one pass, and the run must still finish with the worktree gone and the log naming a bounded summary.
  const dir = treeProject(t);
  const c = new Clock();
  ignoring(c, dir, "*.cache");
  const wt = await worktreeTask(dir, c, "T-1");
  for (let i = 0; i < 300; i++) fs.writeFileSync(at(wt, `f${i}.cache`), "");

  const r = await housekeeping(dir);
  assert.equal(r.code, 0, outOf(r));
  assert.ok(!outOf(r).includes("Too many open files"), outOf(r));
  assert.ok(!fs.existsSync(wt));
  const line = log(dir).split("\n").find((l) => l.includes(`worktree=${wt} action=remove`)) ?? "";
  assert.ok(line.includes("ignored=") && line.includes("-more"), line);
});

// --- a worktree of its own with a workspace in it, a foreign worktree, a lock -----------------------------------------------

test("a clean foreign worktree is left in place and the workspace is purged", noSymlinks, async (t) => {
  // A worktree somebody made by hand, or a runtime made for its session, is never touched. Clean and unlocked, it no longer holds
  // the workspace back: otherwise the task sits under "needs you" on every run until a person removes a tree jig does not own
  // (ADR-0029 as amended).
  const dir = treeProject(t);
  const wt = await foreignWorktreeTask(dir, new Clock(), "T-1");

  const r = await housekeeping(dir, ["--verbose"]);
  const out = outOf(r);
  assert.equal(r.code, 0, out);
  assert.ok(out.includes(`worktree ${wt} left in place (outside-worktree-root)`), out);
  assert.ok(out.includes("T-1 status=consolidated remote=merged via=ancestry action=purge"), out);
  assert.ok(fs.existsSync(at(path.dirname(dir), "manual/T-1.txt")));
  assert.ok(!fs.existsSync(taskPath(dir, "T-1")));
  assert.ok(log(dir).includes(`task=T-1 worktree=${wt} action=leave reason=outside-worktree-root`), log(dir));

  assert.ok(!outOf(await housekeeping(dir)).includes("needs you"));
});

test("a dry run removes no worktree and says what it would", noSymlinks, async (t) => {
  const dir = treeProject(t);
  const wt = await worktreeTask(dir, new Clock(), "T-1");

  const verbose = await housekeeping(dir, ["--dry-run", "--verbose"]);
  assert.ok(outOf(verbose).includes(`would-remove worktree ${wt}`), outOf(verbose));

  const plain = await housekeeping(dir, ["--dry-run"]);
  assert.ok(outOf(plain).includes("  worktree would be removed: T-1"), outOf(plain));
  assert.ok(fs.existsSync(at(wt, "T-1.txt")));
  assert.ok(fs.existsSync(taskPath(dir, "T-1", "state")));
});

test("a locked worktree of jig's own is kept, in a dry run too, and the log says why", noSymlinks, async (t) => {
  // git would refuse a locked worktree anyway; asking first names the reason (in a phase run most likely a live agent) and keeps a
  // dry run honest.
  const dir = treeProject(t);
  const wt = await worktreeTask(dir, new Clock(), "T-1");
  git(dir, "worktree", "lock", wt);

  const dry = outOf(await housekeeping(dir, ["--dry-run", "--verbose"]));
  assert.ok(dry.includes(`worktree ${wt} kept (locked)`), dry);
  assert.ok(!dry.includes("would-remove worktree"), dry);

  const real = outOf(await housekeeping(dir, ["--verbose"]));
  assert.ok(real.includes(`worktree ${wt} kept (locked)`), real);
  assert.ok(real.includes("T-1 status=consolidated remote=merged via=ancestry action=preserve flags=worktree-kept"), real);
  assert.ok(fs.existsSync(at(wt, "T-1.txt")));
  assert.ok(fs.existsSync(taskPath(dir, "T-1", "state")));
  assert.ok(log(dir).includes(`task=T-1 worktree=${wt} action=keep reason=locked`), log(dir));
});

test("housekeeping run inside a worktree leaves the borrowed workspace alone", noSymlinks, async (t) => {
  // The worktree's link is not a workspace it owns. Housekeeping there must neither purge through it nor move the link: the owner
  // decides.
  const dir = treeProject(t);
  const wt = await worktreeTask(dir, new Clock(), "T-1");

  const r = await jig(wt, ["housekeeping"]);
  assert.equal(r.code, 0, outOf(r));
  // Nothing found, and for a reason that is written down rather than lucky: the walk does not descend a link named as its start.
  assert.ok(outOf(r).includes("no task workspaces"), outOf(r));
  assert.ok(fs.lstatSync(at(wt, ".ai/workspace/tasks")).isSymbolicLink(), "the link was moved");
  assert.ok(fs.existsSync(taskPath(dir, "T-1", "state")));
});
