// `jig upgrade --branches` and the list of branches `jig upgrade` names (core/install/upgrade-branches.ts,
// adr-20261209-upgrade-branches-merges-the-base-into-open-branches): temporary repositories, the real git. A project is
// faked with the files Jig needs to take a repository for its own (`.ai/config.yaml`, a manifest whose header carries
// the version) and task state files; the base then moves to a newer Jig and the branches stay where they were.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { run } from "../src/cli/run.ts";
import { cleanEnv, packageRoot, proc, repoRoot, tmpDir } from "./helpers.ts";
import { bundledCheckout } from "./status-head-helpers.ts";

interface Result {
  code: number;
  out: string;
  err: string;
}

async function jig(cwd: string, args: readonly string[]): Promise<Result> {
  let out = "";
  let err = "";
  const code = await run({
    argv: args,
    env: { ...cleanEnv({ HOME: cwd }), JIG_NOW: "1764633600", PWD: cwd },
    cwd,
    entryDir: path.join(packageRoot, "src", "cli"),
    io: { out: (t) => (out += t), err: (t) => (err += t) },
  });
  return { code, out, err };
}

function git(dir: string, args: readonly string[]): string {
  const r = proc("git", args, { cwd: dir, env: cleanEnv({ HOME: dir }) });
  assert.equal(r.code, 0, `git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.replace(/\n+$/, "");
}

function write(dir: string, rel: string, body: string): void {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), body);
}

function manifest(version: string): string {
  return `# jig manifest.\njig.version: ${version}\njig.source: .\njig.mode: copy\n---\n`;
}

interface Fixture {
  readonly dir: string;
  readonly wt: string;
}

/**
 * A project on Jig 0.51.2 with a file both sides will touch. `level` is agent.git in the clone's local config; worktrees
 * of tasks go under `<dir>.wt`.
 */
function project(t: { after(fn: () => void): void }, level = "commit"): Fixture {
  const dir = tmpDir(t);
  const wt = `${dir}.wt`;
  t.after(() => fs.rmSync(wt, { recursive: true, force: true }));
  git(dir, ["init", "-q", "-b", "main", "."]);
  git(dir, ["config", "user.name", "jig-tests"]);
  git(dir, ["config", "user.email", "tests@jig.invalid"]);
  git(dir, ["config", "commit.gpgsign", "false"]);
  write(dir, ".gitignore", ".ai/runtime/\n.ai/workspace/\n.ai/config.local.yaml\n");
  write(dir, ".ai/config.yaml", "git.base_branch: main\n");
  write(dir, ".ai/config.local.yaml", `agent.git: ${level}\ngit.worktree_root: ${wt}\n`);
  write(dir, ".ai/manifest", manifest("0.51.2"));
  write(dir, "shared.txt", "one\n");
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "jig 0.51.2"]);
  return { dir, wt };
}

/** An open task whose branch is cut from `from` now. */
function task(f: Fixture, id: string, opts: { base?: string; from?: string } = {}): string {
  const branch = `task/${id}`;
  git(f.dir, ["branch", branch, opts.from ?? "main"]);
  write(f.dir, `.ai/workspace/tasks/${id}/state`, `task_id: ${id}\nstatus: active\nbranch: ${branch}\nbase_branch: ${opts.base ?? "main"}\n`);
  return branch;
}

/** A worktree for the task's branch, where Jig puts them. */
function worktree(f: Fixture, id: string): string {
  const p = path.join(f.wt, id);
  git(f.dir, ["worktree", "add", "-q", p, `task/${id}`]);
  // Physical, in the port's own form (forward slashes on Windows too), as `--json` reports it.
  return fs.realpathSync.native(p).replaceAll("\\", "/");
}

/** The base moves to Jig 1.0.0 (a commit on main), optionally changing shared.txt too. */
function bump(f: Fixture, shared?: string): void {
  write(f.dir, ".ai/manifest", manifest("1.0.0"));
  if (shared !== undefined) write(f.dir, "shared.txt", shared);
  git(f.dir, ["add", "-A"]);
  git(f.dir, ["commit", "-q", "-m", "jig 1.0.0"]);
}

interface Data {
  mode: string;
  dry_run: boolean;
  to: string | null;
  outcome: string;
  branches: Array<{ branch: string; base: string; from: string; to: string; worktree: string | null; action: string; commit: string | null; code: string | null; reason: string | null }>;
}

async function branches(f: Fixture, ...extra: string[]): Promise<{ r: Result; data: Data }> {
  const r = await jig(f.dir, ["upgrade", "--branches", "--json", ...extra]);
  assert.equal(r.code, 0, r.err);
  return { r, data: (JSON.parse(r.out) as { data: Data }).data };
}

function manifestAt(dir: string, ref: string): string {
  return git(dir, ["show", `${ref}:.ai/manifest`]);
}

test("a branch checked out in a task worktree gets the base merged there, as one commit, and nothing is pushed", async (t) => {
  const f = project(t);
  task(f, "foo");
  const wt = worktree(f, "foo");
  bump(f);
  const before = git(f.dir, ["rev-parse", "task/foo"]);
  const { r, data } = await branches(f);
  assert.equal(data.mode, "branches");
  assert.equal(data.outcome, "merged");
  assert.equal(data.to, "1.0.0");
  const [e] = data.branches;
  assert.equal(e?.action, "merged");
  assert.equal(e?.worktree, wt);
  assert.equal(e?.from, "0.51.2");
  assert.equal(e?.to, "1.0.0");
  assert.equal(e?.commit, git(f.dir, ["rev-parse", "task/foo"]));
  assert.match(r.err, new RegExp(`^merged main into task/foo \\([0-9a-f]{7}\\) in ${wt.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "m"));
  assert.match(r.err, /^jig upgrade --branches: 1 merged, 0 skipped; nothing was pushed$/m);
  assert.match(manifestAt(f.dir, "task/foo"), /jig\.version: 1\.0\.0/);
  // A fast-forward is allowed (the branch had no commits of its own); the branch moved to the base's commit.
  assert.notEqual(git(f.dir, ["rev-parse", "task/foo"]), before);
  assert.equal(git(wt, ["status", "--porcelain", "--untracked-files=no"]), "");
});

test("a branch with commits of its own gets a merge commit; the message names the versions", async (t) => {
  const f = project(t);
  task(f, "foo");
  const wt = worktree(f, "foo");
  write(wt, "own.txt", "mine\n");
  git(wt, ["add", "own.txt"]);
  git(wt, ["commit", "-q", "-m", "own"]);
  bump(f);
  const { data } = await branches(f);
  assert.equal(data.branches[0]?.action, "merged");
  assert.equal(git(f.dir, ["rev-list", "--parents", "-n", "1", "task/foo"]).split(" ").length, 3);
  assert.equal(git(f.dir, ["log", "-1", "--format=%s", "task/foo"]), "Merge main into task/foo: Jig 0.51.2 -> 1.0.0");
});

test("a branch checked out nowhere is merged in Jig's tree; the tree and the lock are gone after, so a second run works", async (t) => {
  const f = project(t);
  task(f, "a");
  task(f, "b");
  git(f.dir, ["checkout", "-q", "task/b"]);
  write(f.dir, "b.txt", "b\n");
  git(f.dir, ["add", "b.txt"]);
  git(f.dir, ["commit", "-q", "-m", "b"]);
  git(f.dir, ["checkout", "-q", "main"]);
  bump(f);
  const { data } = await branches(f);
  assert.deepEqual(
    data.branches.map((b) => [b.branch, b.action, b.worktree]),
    [
      ["task/a", "merged", null],
      ["task/b", "merged", null],
    ],
  );
  const common = path.resolve(f.dir, git(f.dir, ["rev-parse", "--git-common-dir"]));
  assert.equal(fs.existsSync(path.join(common, "jig", "tree")), false);
  assert.equal(git(f.dir, ["worktree", "list", "--porcelain"]).includes("jig/tree"), false);
  assert.equal(git(f.dir, ["rev-parse", "--abbrev-ref", "HEAD"]), "main");
  const again = await branches(f);
  assert.equal(again.data.outcome, "nothing-to-do");
  assert.match(again.r.err, /every open branch carries Jig 1\.0\.0; nothing to do/);
});

test("an uncommitted change in the worktree skips the branch as dirty, and it is left as it was", async (t) => {
  const f = project(t);
  task(f, "foo");
  const wt = worktree(f, "foo");
  write(wt, "shared.txt", "edited\n");
  bump(f);
  const before = git(f.dir, ["rev-parse", "task/foo"]);
  const { r, data } = await branches(f);
  assert.equal(data.outcome, "skipped");
  assert.equal(data.branches[0]?.code, "dirty");
  assert.match(r.err, /^skipped task\/foo \(dirty\): .*commit them, then run again$/m);
  assert.equal(git(f.dir, ["rev-parse", "task/foo"]), before);
  assert.equal(fs.readFileSync(path.join(wt, "shared.txt"), "utf8"), "edited\n");
});

test("a conflict skips the branch before anything is written, and names the files", async (t) => {
  const f = project(t);
  task(f, "foo");
  const wt = worktree(f, "foo");
  write(wt, "shared.txt", "mine\n");
  git(wt, ["commit", "-q", "-am", "mine"]);
  bump(f, "theirs\n");
  const before = git(f.dir, ["rev-parse", "task/foo"]);
  const { r, data } = await branches(f);
  assert.equal(data.branches[0]?.code, "conflict");
  assert.match(data.branches[0]?.reason ?? "", /shared\.txt/);
  assert.match(r.err, /skipped task\/foo \(conflict\)/);
  assert.equal(git(f.dir, ["rev-parse", "task/foo"]), before);
  assert.equal(fs.existsSync(path.join(wt, ".git")), true);
  assert.equal(git(wt, ["status", "--porcelain", "--untracked-files=no"]), "");
});

test("work going on in the worktree (a live record) skips the branch as busy; a finished one does not", async (t) => {
  const f = project(t);
  task(f, "foo");
  task(f, "bar");
  const wt = worktree(f, "foo");
  const done = worktree(f, "bar");
  write(wt, ".ai/runtime/working/some-task", "command: task start x\n");
  write(done, ".ai/runtime/working/other", "command: task start x\nended: 2026-12-01T00:00:00Z\n");
  bump(f);
  const { data } = await branches(f);
  assert.deepEqual(
    data.branches.map((b) => [b.branch, b.action, b.code]),
    [
      ["task/bar", "merged", null],
      ["task/foo", "skipped", "busy"],
    ],
  );
});

test("a branch checked out in a checkout that is not a task worktree is skipped, with its path", async (t) => {
  const f = project(t);
  task(f, "foo");
  const elsewhere = `${f.dir}.elsewhere`;
  t.after(() => fs.rmSync(elsewhere, { recursive: true, force: true }));
  git(f.dir, ["worktree", "add", "-q", elsewhere, "task/foo"]);
  bump(f);
  const { data } = await branches(f);
  const e = data.branches[0];
  assert.equal(e?.code, "checked-out-elsewhere");
  assert.ok((e?.reason ?? "").includes(fs.realpathSync.native(elsewhere).replaceAll("\\", "/")), e?.reason ?? "");
});

test("a task cut from an epic that has not taken the upgrade is skipped as base-behind", async (t) => {
  const f = project(t);
  git(f.dir, ["branch", "epic/x", "main"]);
  task(f, "foo", { base: "epic/x", from: "epic/x" });
  bump(f);
  const { r, data } = await branches(f);
  assert.equal(data.branches[0]?.code, "base-behind");
  assert.equal(data.branches[0]?.base, "epic/x");
  assert.match(r.err, /bring the upgrade into epic\/x first/);
});

test("a branch behind origin is skipped, and nothing reaches origin", async (t) => {
  const f = project(t);
  task(f, "late");
  task(f, "fine");
  const wtFine = worktree(f, "fine");
  const origin = `${f.dir}.origin.git`;
  const other = `${f.dir}.other`;
  t.after(() => {
    fs.rmSync(origin, { recursive: true, force: true });
    fs.rmSync(other, { recursive: true, force: true });
  });
  git(f.dir, ["init", "-q", "--bare", origin]);
  git(f.dir, ["remote", "add", "origin", origin]);
  git(f.dir, ["push", "-q", "origin", "main", "task/late", "task/fine"]);
  bump(f);
  git(f.dir, ["push", "-q", "origin", "main"]);
  git(f.dir, ["clone", "-q", origin, other]);
  git(other, ["config", "user.name", "x"]);
  git(other, ["config", "user.email", "x@x.invalid"]);
  git(other, ["checkout", "-q", "task/late"]);
  write(other, "theirs.txt", "t\n");
  git(other, ["add", "theirs.txt"]);
  git(other, ["commit", "-q", "-m", "theirs"]);
  git(other, ["push", "-q", "origin", "task/late"]);
  git(f.dir, ["fetch", "-q", "origin"]);
  const remoteBefore = git(origin, ["for-each-ref"]);
  const trackingBefore = git(f.dir, ["for-each-ref", "refs/remotes"]);
  const { data } = await branches(f);
  assert.deepEqual(
    data.branches.map((b) => [b.branch, b.action, b.code]),
    [
      ["task/fine", "merged", null],
      ["task/late", "skipped", "behind-origin"],
    ],
  );
  assert.equal(data.branches[0]?.worktree, wtFine);
  assert.equal(git(origin, ["for-each-ref"]), remoteBefore);
  assert.equal(git(f.dir, ["for-each-ref", "refs/remotes"]), trackingBefore);
});

test("an operation in progress in the worktree skips the branch", async (t) => {
  const f = project(t);
  task(f, "foo");
  const wt = worktree(f, "foo");
  const mergeHead = git(wt, ["rev-parse", "--git-path", "MERGE_HEAD"]);
  fs.writeFileSync(path.resolve(wt, mergeHead), `${git(wt, ["rev-parse", "HEAD"])}\n`);
  bump(f);
  const { data } = await branches(f);
  assert.equal(data.branches[0]?.code, "in-progress");
  assert.match(data.branches[0]?.reason ?? "", /MERGE_HEAD/);
});

test("--dry-run says what would be merged and changes no ref and no tree", async (t) => {
  const f = project(t);
  task(f, "a");
  task(f, "foo");
  worktree(f, "foo");
  bump(f);
  const refs = git(f.dir, ["for-each-ref"]);
  const { r, data } = await branches(f, "--dry-run");
  assert.equal(data.dry_run, true);
  assert.equal(data.outcome, "planned");
  assert.deepEqual(
    data.branches.map((b) => [b.branch, b.action, b.commit]),
    [
      ["task/a", "would-merge", null],
      ["task/foo", "would-merge", null],
    ],
  );
  assert.match(r.err, /^would merge main into task\/a$/m);
  assert.match(r.err, /2 would be merged, 0 skipped; nothing was changed$/m);
  assert.equal(git(f.dir, ["for-each-ref"]), refs);
  const common = path.resolve(f.dir, git(f.dir, ["rev-parse", "--git-common-dir"]));
  assert.equal(fs.existsSync(path.join(common, "jig", "tree")), false);
});

test("at agent.git none a person must say --by human; with it the merge is made", async (t) => {
  const f = project(t, "none");
  task(f, "foo");
  bump(f);
  const refused = await jig(f.dir, ["upgrade", "--branches", "--json"]);
  assert.equal(refused.code, 1);
  assert.equal((JSON.parse(refused.out) as { error: { code: string } }).error.code, "git-level");
  assert.match(refused.err, /agent\.git is none in this clone.*--by human.*Nothing was changed/s);
  assert.match(manifestAt(f.dir, "task/foo"), /jig\.version: 0\.51\.2/);
  const dry = await jig(f.dir, ["upgrade", "--branches", "--dry-run"]);
  assert.equal(dry.code, 0, dry.err);
  const ok = await branches(f, "--by", "human");
  assert.equal(ok.data.branches[0]?.action, "merged");
  assert.match(manifestAt(f.dir, "task/foo"), /jig\.version: 1\.0\.0/);
});

test("--branches takes only --dry-run, --quiet, --json and --by human", async (t) => {
  const f = project(t);
  for (const extra of [["--from", repoRoot], ["--unreleased"], ["--by", "agent"], ["--by"], ["--land"]]) {
    const r = await jig(f.dir, ["upgrade", "--branches", ...extra]);
    assert.equal(r.code, 1, extra.join(" "));
    assert.match(r.err, /upgrade: --branches (takes only|cannot be combined)/);
  }
  const quiet = await jig(f.dir, ["upgrade", "--branches", "--quiet"]);
  assert.equal(quiet.code, 0, quiet.err);
  assert.equal(quiet.out, "");
});

test("jig upgrade names the branches left on an older Jig, and --json ends with them", async (t) => {
  const dir = tmpDir(t);
  git(dir, ["init", "-q", "-b", "main", "."]);
  git(dir, ["config", "user.name", "jig-tests"]);
  git(dir, ["config", "user.email", "tests@jig.invalid"]);
  git(dir, ["commit", "-q", "--allow-empty", "-m", "init"]);
  const init = await jig(dir, ["init", "--from", bundledCheckout(), "--unreleased", "--adapters", "claude"]);
  assert.equal(init.code, 0, init.err);
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "jig"]);
  // A branch cut now, then put back on an older Jig.
  git(dir, ["checkout", "-q", "-b", "task/old"]);
  const m = fs.readFileSync(path.join(dir, ".ai/manifest"), "utf8").replace(/^jig\.version: .*$/m, "jig.version: 0.1.0");
  fs.writeFileSync(path.join(dir, ".ai/manifest"), m);
  git(dir, ["commit", "-q", "-am", "old jig"]);
  git(dir, ["checkout", "-q", "main"]);
  write(dir, ".ai/workspace/tasks/old/state", "task_id: old\nstatus: active\nbranch: task/old\nbase_branch: main\n");
  const r = await jig(dir, ["upgrade", "--dry-run", "--unreleased", "--from", bundledCheckout()]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^branches on an older Jig than [^\n]+: 1$/m);
  assert.match(r.out, /^ {2}task\/old 0\.1\.0$/m);
  assert.match(r.out, /^next: `jig upgrade --branches` merges main into each of them \(one commit each, nothing pushed\)$/m);
  const j = await jig(dir, ["upgrade", "--dry-run", "--unreleased", "--from", bundledCheckout(), "--json"]);
  assert.equal(j.code, 0, j.err);
  const data = (JSON.parse(j.out) as { data: Record<string, unknown> }).data;
  const keys = Object.keys(data);
  assert.equal(keys[keys.length - 1], "branches");
  assert.deepEqual(data["branches"], [{ branch: "task/old", base: "main", version: "0.1.0", worktree: null, conflicts: [] }]);
});

test("a write holding the clone's lock skips only the branch that needs Jig's tree; the others are merged and reported", async (t) => {
  const f = project(t);
  task(f, "a");
  task(f, "b");
  const wt = worktree(f, "b");
  bump(f);
  // A live holder of the clone's write lock: another process (this test's parent), fresh.
  write(f.dir, ".ai/runtime/writes/lock/busy/run", `checkout: ${f.dir}\npid: ${process.ppid}\nttl: 900\n`);
  const { data } = await branches(f);
  assert.deepEqual(
    data.branches.map((b) => [b.branch, b.action, b.code]),
    [
      ["task/a", "skipped", "write-busy"],
      ["task/b", "merged", null],
    ],
  );
  assert.equal(manifestAt(wt, "HEAD").includes("jig.version: 1.0.0"), true);
  assert.equal(manifestAt(f.dir, "task/a").includes("jig.version: 0.51.2"), true);
});

test("the command's own record in the worktree it runs in is not work going on there, whatever order its words were typed in", async (t) => {
  const f = project(t);
  task(f, "foo");
  const wt = worktree(f, "foo");
  bump(f);
  write(wt, ".ai/runtime/working/upgrade", "command: upgrade --json --by human --branches\n");
  const { data } = await branches(f);
  assert.deepEqual(
    data.branches.map((b) => [b.branch, b.action]),
    [["task/foo", "merged"]],
  );
});

test("run from inside a task worktree, a relative worktree root still names the other task worktrees as Jig's", async (t) => {
  const f = project(t);
  // A relative root, as `git.worktree_root` usually is: read against the main checkout.
  write(f.dir, ".ai/config.local.yaml", `agent.git: commit\ngit.worktree_root: ../${path.basename(f.wt)}\n`);
  task(f, "foo");
  task(f, "bar");
  const foo = worktree(f, "foo");
  const bar = worktree(f, "bar");
  // What `jig task start --worktree` gives a worktree: the team's config, the clone's workspace through a link.
  write(foo, ".ai/config.yaml", "git.base_branch: main\n");
  fs.copyFileSync(path.join(f.dir, ".ai", "config.local.yaml"), path.join(foo, ".ai", "config.local.yaml"));
  fs.symlinkSync(path.join(f.dir, ".ai", "workspace"), path.join(foo, ".ai", "workspace"));
  bump(f);
  const r = await jig(foo, ["upgrade", "--branches", "--json"]);
  assert.equal(r.code, 0, r.err);
  const data = (JSON.parse(r.out) as { data: Data }).data;
  assert.deepEqual(
    data.branches.map((b) => [b.branch, b.action, b.worktree]),
    [
      ["task/bar", "merged", bar],
      ["task/foo", "merged", foo],
    ],
  );
});

test("a refused merge whose abort fails too is named as left half-done, never as undone", async (t) => {
  const f = project(t);
  task(f, "foo");
  const wt = worktree(f, "foo");
  write(wt, "own.txt", "own\n");
  git(wt, ["add", "own.txt"]);
  git(wt, ["commit", "-q", "-m", "own"]);
  bump(f);
  // A pre-merge-commit hook that refuses, and leaves the index locked so that `git merge --abort` cannot run either.
  const hooks = path.join(f.dir, "hooks");
  write(hooks, "pre-merge-commit", '#!/bin/sh\ntouch "$(git rev-parse --git-dir)/index.lock"\nexit 1\n');
  fs.chmodSync(path.join(hooks, "pre-merge-commit"), 0o755);
  git(f.dir, ["config", "core.hooksPath", hooks]);
  const { data } = await branches(f);
  const e = data.branches[0];
  assert.equal(e?.code, "merge-left", JSON.stringify(e));
  assert.match(e?.reason ?? "", /left in the middle of a merge/);
  assert.equal(fs.existsSync(git(wt, ["rev-parse", "--path-format=absolute", "--git-path", "MERGE_HEAD"])), true);
});

test("the same refusal in Jig's own tree reads merge-refused: the tree goes, and the branch is as it was", async (t) => {
  const f = project(t);
  task(f, "foo");
  git(f.dir, ["checkout", "-q", "task/foo"]);
  write(f.dir, "own.txt", "own\n");
  git(f.dir, ["add", "own.txt"]);
  git(f.dir, ["commit", "-q", "-m", "own"]);
  git(f.dir, ["checkout", "-q", "main"]);
  const before = git(f.dir, ["rev-parse", "task/foo"]);
  bump(f);
  const hooks = path.join(f.dir, "hooks");
  write(hooks, "pre-merge-commit", '#!/bin/sh\ntouch "$(git rev-parse --git-dir)/index.lock"\nexit 1\n');
  fs.chmodSync(path.join(hooks, "pre-merge-commit"), 0o755);
  git(f.dir, ["config", "core.hooksPath", hooks]);
  const { data } = await branches(f);
  const e = data.branches[0];
  assert.equal(e?.code, "merge-refused", JSON.stringify(e));
  assert.match(e?.reason ?? "", /Jig's tree it ran in was removed, and the branch is as it was/);
  assert.equal(git(f.dir, ["rev-parse", "task/foo"]), before);
  const common = path.resolve(f.dir, git(f.dir, ["rev-parse", "--git-common-dir"]));
  assert.equal(fs.existsSync(path.join(common, "jig", "tree")), false);
});
