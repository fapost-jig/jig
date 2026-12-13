// The tree a review receipt pins (`reviewTrees` of core/task/receipt.ts): what `git add -A` would stage in a checkout, read
// through a throwaway index that starts from a copy of the checkout's own so that unchanged files are not read again. Its
// answer must be the old one, the id of `read-tree HEAD` + `add -A` over an empty index, in every state of the checkout
// where the two could part but those `seedIndex` names as accepted (an edit git's own stat data cannot show) and a conversion
// taken away after the checkout (its own test below): a receipt whose tree id is wrong is falsely current or falsely stale in every project.
// Each case builds the state, asks git the old way with plain commands, and compares both trees (the whole one and the one
// without the knowledge and the specs). The seeding is also seen at work: the stat data the copy keeps, and what it clears.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { systemClock } from "../src/core/clock.ts";
import type { JigCtx } from "../src/core/context.ts";
import type { ExecFn } from "../src/core/exec.ts";
import { exec as realExec } from "../src/core/exec.ts";
import { reviewTrees } from "../src/core/task/receipt.ts";
import { cleanEnv, proc, tmpDir } from "./helpers.ts";
import { git, gitEnv, jig, execWith, ok, writeFile } from "./task-helpers.ts";
import { reviewed } from "./task-receipt-helpers.ts";

type T = { after(fn: () => void): void };

/** What a test that needs a file mode or a link the platform cannot give skips with. */
const posixOnly = { skip: process.platform === "win32" ? "the permission bits the case sets do not exist on Windows" : false };

/** A long-gone second the fixture's files are dated to, so that no index entry is racily clean unless a case makes it so. */
const LONG_AGO = 1_600_000_000;

interface Scene {
  readonly dir: string;
  /** The directory the throwaway index goes in: it must be empty again after every call. */
  readonly tmp: string;
  readonly ctx: JigCtx;
}

function sceneCtx(dir: string, tmp: string, exec?: ExecFn): JigCtx {
  return { root: dir, exec: exec ?? execWith(dir, undefined), clock: systemClock({}), env: { HOME: dir, TMPDIR: tmp }, keys: { local: new Set(), localOnly: new Set() }, lib: undefined };
}

function dated(dir: string, rel: string, text: string, when = LONG_AGO): void {
  writeFile(dir, rel, text);
  fs.utimesSync(path.join(dir, rel), when, when);
}

/**
 * A committed project whose index is fresh: every file dated long ago, committed, and `git status` run, so that the index
 * holds the stat data of every file and none of its entries is racily clean. Not `commit`ted when `commit` is false.
 */
function scene(t: T, commit = true): Scene {
  const root = tmpDir(t);
  const dir = path.join(root, "repo");
  const tmp = path.join(root, "tmp");
  fs.mkdirSync(dir);
  fs.mkdirSync(tmp);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "core.autocrlf", "false");
  dated(dir, ".gitignore", "ignored.log\n");
  dated(dir, "a.txt", "alpha\n");
  dated(dir, "dir/b.txt", "bravo\n");
  dated(dir, "sp ace.txt", "space\n");
  dated(dir, "é ü.txt", "unicode\n");
  dated(dir, "crlf.txt", "one\r\ntwo\r\n");
  dated(dir, "gone.txt", "gone\n");
  dated(dir, ".ai/knowledge/note.md", "# note\n");
  dated(dir, ".ai/specs/s/spec.md", "# spec\n");
  if (commit) {
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "base");
    git(dir, "status", "--short");
  }
  return { dir, tmp, ctx: sceneCtx(dir, tmp) };
}

/** `git <args>` in `dir` that may fail: its result, not an exception. */
function tryGit(dir: string, ...args: string[]): { code: number; out: string } {
  const r = proc("git", args, { cwd: dir, env: cleanEnv(gitEnv(dir)) });
  return { code: r.code, out: r.stdout };
}

/** The old way, with plain git: `read-tree HEAD` (when there is a HEAD), `add -A`, `write-tree`; then without the knowledge and the specs. */
function oldTrees(s: Scene, dir = s.dir): { own: string; full: string } {
  const oracle = path.join(path.dirname(s.tmp), "oracle");
  fs.mkdirSync(oracle, { recursive: true });
  const index = path.join(oracle, "index");
  fs.rmSync(index, { force: true });
  const run = (...args: string[]): string => {
    const r = proc("git", args, { cwd: dir, env: cleanEnv({ ...gitEnv(dir), GIT_INDEX_FILE: index }) });
    assert.equal(r.code, 0, `git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  };
  if (tryGit(dir, "rev-parse", "--verify", "--quiet", "HEAD").code === 0) run("read-tree", "HEAD");
  run("add", "-A");
  const full = run("write-tree");
  run("rm", "-r", "-q", "--cached", "--ignore-unmatch", "--", ".ai/knowledge", ".ai/specs");
  return { own: run("write-tree"), full };
}

/** Where the checkout's own index is (a worktree has one of its own). */
function indexPath(dir: string): string {
  return path.resolve(dir, tryGit(dir, "rev-parse", "--git-path", "index").out.trim());
}

/**
 * `reviewTrees` answers what the old way answers, leaves the checkout's index byte for byte as it was, and leaves no
 * temporary file behind. Returns the trees.
 */
async function same(s: Scene, dir = s.dir): Promise<{ own: string; full: string }> {
  const index = indexPath(dir);
  const before = fs.existsSync(index) ? fs.readFileSync(index) : undefined;
  const got = await reviewTrees(sceneCtx(dir, s.tmp), dir);
  const want = oldTrees(s, dir);
  assert.deepEqual(got, want);
  const after = fs.existsSync(index) ? fs.readFileSync(index) : undefined;
  assert.deepEqual(after, before, "the checkout's own index is untouched");
  assert.deepEqual(fs.readdirSync(s.tmp), [], "no throwaway index is left behind");
  return want;
}

/** The trees differ from the checkout's HEAD: the state the case made is seen. */
function assertSeen(s: Scene, trees: { own: string; full: string }): void {
  const head = git(s.dir, "rev-parse", "HEAD^{tree}").trim();
  assert.notEqual(trees.full, head);
}

test("a clean checkout, and one with an edit, a new file and a deleted one", async (t) => {
  const s = scene(t);
  const clean = await same(s);
  assert.equal(clean.full, git(s.dir, "rev-parse", "HEAD^{tree}").trim());
  dated(s.dir, "a.txt", "alpha, edited\n", Math.floor(Date.now() / 1000));
  writeFile(s.dir, "new.txt", "new\n");
  fs.rmSync(path.join(s.dir, "gone.txt"));
  assertSeen(s, await same(s));
});

test("an edit of the same length, in the second the entry and the index were written, is seen", async (t) => {
  const s = scene(t);
  const file = path.join(s.dir, "a.txt");
  const index = indexPath(s.dir);
  const sec = Math.floor(Date.now() / 1000) - 3600;
  // The state of a file written just before the index was: its recorded mtime is the index's own mtime. The edit follows in
  // the second the entry was recorded and puts the mtime back, so that only the size and the stat data are left to say it
  // is the old file: git must read the file because the entry is not older than the index, and it knows that only from
  // the mtime of the index it reads, which a copy must not make look newer than the original's.
  for (let attempt = 0; attempt < 5; attempt++) {
    fs.writeFileSync(file, "alpha\n");
    fs.utimesSync(file, sec, sec);
    git(s.dir, "update-index", "--refresh");
    fs.writeFileSync(file, "ALPHA\n");
    fs.utimesSync(file, sec, sec);
    fs.utimesSync(index, sec, sec);
    const recorded = /ctime: (\d+):/.exec(git(s.dir, "ls-files", "--debug", "a.txt"))?.[1];
    if (recorded === String(Math.floor(fs.statSync(file).ctimeMs / 1000))) break;
  }
  assertSeen(s, await same(s));
});

test("what is staged differs from the disk, and what is staged and undone on the disk", async (t) => {
  const s = scene(t);
  writeFile(s.dir, "a.txt", "staged\n");
  git(s.dir, "add", "a.txt");
  writeFile(s.dir, "a.txt", "on disk\n");
  writeFile(s.dir, "dir/b.txt", "bravo, staged\n");
  git(s.dir, "add", "dir/b.txt");
  writeFile(s.dir, "dir/b.txt", "bravo\n");
  assertSeen(s, await same(s));
});

test("a file taken out of the index and ignored, and an ignored file added by force", async (t) => {
  const s = scene(t);
  git(s.dir, "rm", "-q", "--cached", "a.txt");
  fs.appendFileSync(path.join(s.dir, ".gitignore"), "a.txt\n");
  writeFile(s.dir, "ignored.log", "log\n");
  git(s.dir, "add", "-f", "ignored.log");
  await same(s);
});

test("an intent-to-add entry, and a staged change of mode with core.fileMode off", posixOnly, async (t) => {
  const s = scene(t);
  writeFile(s.dir, "new.txt", "new\n");
  git(s.dir, "add", "-N", "new.txt");
  git(s.dir, "config", "core.fileMode", "false");
  git(s.dir, "update-index", "--chmod=+x", "a.txt");
  await same(s);
});

test("a merge in progress, with unmerged entries in the index", async (t) => {
  const s = scene(t);
  git(s.dir, "checkout", "-q", "-b", "other");
  writeFile(s.dir, "a.txt", "from other\n");
  git(s.dir, "commit", "-q", "-am", "other");
  git(s.dir, "checkout", "-q", "main");
  writeFile(s.dir, "a.txt", "from main\n");
  git(s.dir, "commit", "-q", "-am", "main");
  assert.notEqual(tryGit(s.dir, "merge", "other").code, 0);
  assert.match(git(s.dir, "ls-files", "-u"), /a\.txt/);
  await same(s);
});

test("a lock on the index, a missing index and a broken one", async (t) => {
  const s = scene(t);
  writeFile(s.dir, "a.txt", "edited\n");
  const index = indexPath(s.dir);
  fs.writeFileSync(`${index}.lock`, "");
  assertSeen(s, await same(s));
  fs.rmSync(`${index}.lock`);
  const real = fs.readFileSync(index);
  fs.rmSync(index);
  await same(s);
  fs.writeFileSync(index, "not an index at all");
  await same(s);
  fs.writeFileSync(index, real);
});

test("a task's worktree is read through its own index", async (t) => {
  const s = scene(t);
  const wt = path.join(path.dirname(s.dir), "wt");
  git(s.dir, "worktree", "add", "-q", "-b", "task/x", wt);
  assert.notEqual(indexPath(wt), indexPath(s.dir));
  git(wt, "status", "--short");
  dated(wt, "a.txt", "worktree edit\n", Math.floor(Date.now() / 1000));
  writeFile(wt, "only-here.txt", "x\n");
  assertSeen(s, await same(s, wt));
  // The checkout it was cut from is not the worktree's change.
  await same(s);
});

test("a repository with no commit", async (t) => {
  const s = scene(t, false);
  await same(s);
  git(s.dir, "add", "a.txt", "dir/b.txt");
  writeFile(s.dir, "a.txt", "edited after staging\n");
  await same(s);
});

test("a file marked assume-unchanged or skip-worktree, then edited, is read from the disk", async (t) => {
  for (const flag of ["--assume-unchanged", "--skip-worktree"]) {
    const s = scene(t);
    git(s.dir, "update-index", flag, "a.txt");
    dated(s.dir, "a.txt", "edited behind the flag\n", Math.floor(Date.now() / 1000));
    assertSeen(s, await same(s));
  }
});

test("a person's configuration that makes git trust less of the stat data hides no edit", async (t) => {
  // `core.ignoreStat` marks what git itself updates as never to be looked at again.
  const ignore = scene(t);
  git(ignore.dir, "config", "core.ignoreStat", "true");
  dated(ignore.dir, "a.txt", "committed behind ignoreStat\n");
  git(ignore.dir, "add", "a.txt");
  git(ignore.dir, "commit", "-q", "-m", "ignoreStat");
  dated(ignore.dir, "a.txt", "edited behind ignoreStat\n", Math.floor(Date.now() / 1000));
  assertSeen(ignore, await same(ignore));
  // Without the ctime, an edit of the same length with the mtime put back looks like no edit.
  if (process.platform === "win32") return; // the ctime there is the creation time: git cannot see such an edit at all
  const ctime = scene(t);
  git(ctime.dir, "config", "core.trustctime", "false");
  git(ctime.dir, "config", "core.checkStat", "minimal");
  const recorded = Math.floor(fs.statSync(path.join(ctime.dir, "a.txt")).ctimeMs / 1000);
  while (Math.floor(Date.now() / 1000) <= recorded + 1) await new Promise((r) => setTimeout(r, 100));
  dated(ctime.dir, "a.txt", "ALPHA\n");
  assert.equal(git(ctime.dir, "status", "--porcelain"), "", "git itself, so configured, sees no edit");
  assertSeen(ctime, await same(ctime));
});

test("a sparse checkout, one of its files edited and one outside it gone", async (t) => {
  const s = scene(t);
  git(s.dir, "sparse-checkout", "set", "--no-cone", "/dir/", "/a.txt");
  assert.equal(fs.existsSync(path.join(s.dir, "sp ace.txt")), false);
  dated(s.dir, "dir/b.txt", "sparse edit\n", Math.floor(Date.now() / 1000));
  assertSeen(s, await same(s));
});

test("a split index", async (t) => {
  const s = scene(t);
  git(s.dir, "update-index", "--split-index");
  dated(s.dir, "a.txt", "edited in the split\n", Math.floor(Date.now() / 1000));
  git(s.dir, "add", "dir/b.txt");
  writeFile(s.dir, "dir/b.txt", "bravo, again\n");
  assertSeen(s, await same(s));
});

test("a person who splits the index finds no shared index of the throwaway one in the repository", async (t) => {
  const s = scene(t);
  git(s.dir, "config", "core.splitIndex", "true");
  // The checkout's own index is not split yet: git splits an index when it next writes it, which must not be ours.
  writeFile(s.dir, "new.txt", "new\n");
  const shared = (): string[] => fs.readdirSync(path.join(s.dir, ".git")).filter((f) => f.startsWith("sharedindex."));
  const before = shared();
  assert.notEqual(await reviewTrees(s.ctx, s.dir), undefined);
  assert.deepEqual(shared(), before);
  git(s.dir, "add", "new.txt");
  assert.notDeepEqual(shared(), before, "git itself splits the index it writes");
  await same(s);
});

test("names that are not ASCII, with spaces, and a repository inside the checkout", async (t) => {
  const s = scene(t);
  dated(s.dir, "é ü.txt", "unicode, edited\n", Math.floor(Date.now() / 1000));
  dated(s.dir, "sp ace.txt", "space, edited\n", Math.floor(Date.now() / 1000));
  writeFile(s.dir, "ünï/ñew file.txt", "new\n");
  fs.mkdirSync(path.join(s.dir, "inner"));
  git(path.join(s.dir, "inner"), "init", "-q", "-b", "main");
  git(path.join(s.dir, "inner"), "commit", "-q", "--allow-empty", "-m", "inner");
  assertSeen(s, await same(s));
});

test("a submodule moved to another commit, with submodule.recurse on", async (t) => {
  const s = scene(t);
  const sub = path.join(path.dirname(s.dir), "sub");
  fs.mkdirSync(sub);
  git(sub, "init", "-q", "-b", "main");
  git(sub, "commit", "-q", "--allow-empty", "-m", "one");
  git(s.dir, "-c", "protocol.file.allow=always", "submodule", "--quiet", "add", sub, "mod");
  git(s.dir, "commit", "-q", "-m", "a submodule");
  git(s.dir, "config", "submodule.recurse", "true");
  await same(s);
  const inside = path.join(s.dir, "mod");
  writeFile(inside, "work.txt", "in progress\n");
  git(inside, "commit", "-q", "--allow-empty", "-m", "two");
  const moved = git(inside, "rev-parse", "HEAD");
  assertSeen(s, await same(s));
  // Reading HEAD into the throwaway index moves nothing in the submodule.
  assert.equal(git(inside, "rev-parse", "HEAD"), moved);
  assert.equal(fs.readFileSync(path.join(inside, "work.txt"), "utf8"), "in progress\n");
});

test("the knowledge and the specs are in the whole tree and out of the other one", async (t) => {
  const s = scene(t);
  dated(s.dir, ".ai/knowledge/note.md", "# note, edited\n", Math.floor(Date.now() / 1000));
  writeFile(s.dir, ".ai/specs/s/more.md", "more\n");
  const trees = await same(s);
  assert.notEqual(trees.own, trees.full);
});

test("an attribute that converts a file on add makes the file be read, whatever the index says of it", async (t) => {
  // HEAD holds `crlf.txt` with CRLF in it; `* text` makes `git add` store it with LF, the old way saw that, so must this.
  const text = scene(t);
  writeFile(text.dir, ".gitattributes", "* text\n");
  const converted = await same(text);
  assert.notEqual(converted.full, git(text.dir, "rev-parse", "HEAD^{tree}").trim());
  // `eol` with no `text` of its own is a conversion as well.
  const eol = scene(t);
  writeFile(eol.dir, ".gitattributes", "*.txt eol=lf\n");
  assert.notEqual((await same(eol)).full, git(eol.dir, "rev-parse", "HEAD^{tree}").trim());
  // A clean filter set up after the files were committed.
  const filter = scene(t);
  git(filter.dir, "config", "filter.up.clean", "tr a-z A-Z");
  writeFile(filter.dir, ".gitattributes", "*.txt filter=up\n");
  assert.notEqual((await same(filter)).full, git(filter.dir, "rev-parse", "HEAD^{tree}").trim());
});

test("`text=auto` leaves a file that holds CRLF in HEAD as it is", async (t) => {
  const s = scene(t);
  writeFile(s.dir, ".gitattributes", "* text=auto\n");
  const trees = await same(s);
  // Only the new attributes file differs from HEAD.
  assert.deepEqual(
    git(s.dir, "diff-tree", "-r", "--name-only", git(s.dir, "rev-parse", "HEAD^{tree}").trim(), trees.full).trim().split("\n"),
    [".gitattributes"],
  );
});

test("a conversion taken away after the checkout is not counted against the file it did not touch", async (t) => {
  // Committed as LF under `text eol=crlf`, so that the disk holds CRLF; then the attribute is taken out of the attributes file while the file stays.
  const s = scene(t, false);
  writeFile(s.dir, ".gitattributes", "*.txt text eol=crlf\n");
  dated(s.dir, "a.txt", "alpha\r\nbeta\r\n");
  git(s.dir, "add", ".gitattributes", "a.txt");
  git(s.dir, "commit", "-q", "-m", "converted");
  assert.equal(git(s.dir, "show", "HEAD:a.txt"), "alpha\nbeta\n");
  git(s.dir, "status", "--short");
  writeFile(s.dir, ".gitattributes", "# no conversion any more\n");
  const got = await reviewTrees(s.ctx, s.dir);
  // What `git status` and the next commit say: only the attributes file changed. The old way saw a.txt changed as well.
  const copy = path.join(path.dirname(s.tmp), "status-index");
  fs.copyFileSync(indexPath(s.dir), copy);
  const env = cleanEnv({ ...gitEnv(s.dir), GIT_INDEX_FILE: copy });
  assert.equal(proc("git", ["add", "-A"], { cwd: s.dir, env }).code, 0);
  const expected = proc("git", ["write-tree"], { cwd: s.dir, env }).stdout.trim();
  assert.equal(got?.full, expected);
  assert.notEqual(got?.full, oldTrees(s).full, "the old way read the file as changed");
  assert.equal(git(s.dir, "show", `${expected}:a.txt`), "alpha\nbeta\n");
});

/** The stat data (`ctime` seconds) of the entries of the index a call to `git add` finds, by path. */
function statOf(dir: string, env: Readonly<Record<string, string | undefined>>): Map<string, string> {
  const r = proc("git", ["-c", "core.quotePath=false", "ls-files", "--debug"], { cwd: dir, env: cleanEnv({ ...gitEnv(dir), GIT_INDEX_FILE: env["GIT_INDEX_FILE"] ?? "" }) });
  const stat = new Map<string, string>();
  let name = "";
  for (const line of r.stdout.split("\n")) {
    if (!line.startsWith(" ")) name = line;
    else if (line.includes("ctime:")) stat.set(name, line.trim());
  }
  return stat;
}

test("the files that did not change reach `git add` with their stat data, the flagged and converted ones without", async (t) => {
  const s = scene(t);
  git(s.dir, "update-index", "--assume-unchanged", "a.txt");
  git(s.dir, "update-index", "--skip-worktree", "gone.txt");
  git(s.dir, "config", "filter.up.clean", "tr a-z A-Z");
  writeFile(s.dir, ".gitattributes", "dir/*.txt filter=up\n");
  dated(s.dir, "sp ace.txt", "edited\n", Math.floor(Date.now() / 1000));
  let seen: Map<string, string> | undefined;
  const wrapped: ExecFn = (cmd, args, opts) => {
    if (cmd === "git" && args.includes("add") && args.includes("-A")) seen = statOf(s.dir, opts?.env ?? {});
    return realExec(cmd, args, { ...opts, env: { ...gitEnv(s.dir), ...(opts?.env ?? {}) } });
  };
  const got = await reviewTrees(sceneCtx(s.dir, s.tmp, wrapped), s.dir);
  assert.deepEqual(got, oldTrees(s));
  assert.ok(seen !== undefined);
  const zero = (name: string): boolean => /ctime: 0:0/.test(seen?.get(name) ?? "");
  for (const kept of ["é ü.txt", "crlf.txt", ".gitignore"]) assert.equal(zero(kept), false, `${kept} keeps its stat data`);
  // `sp ace.txt` was edited, so its entry stays as the copy had it: its stat no longer fits the file, and git reads it.
  for (const cleared of ["a.txt", "gone.txt", "dir/b.txt"]) assert.equal(zero(cleared), true, `${cleared} starts without stat data`);
});

test("a receipt check reads the working tree once, however many parts of the receipt it checks", async (t) => {
  const dir = await reviewed(t);
  let adds = 0;
  const count = {
    wrapExec: (inner: ExecFn): ExecFn => (cmd, args, opts) => {
      if (cmd === "git" && args.includes("add") && args.includes("-A")) adds++;
      return inner(cmd, args, opts);
    },
  };
  assert.match(await ok(dir, ["task", "receipt", "T-1", "--check"], count), /receipt: current/);
  assert.equal(adds, 1);
  adds = 0;
  writeFile(dir, "work.txt", "two\n");
  const r = await jig(dir, ["task", "receipt", "T-1", "--since-review"], count);
  assert.equal(r.code, 0, r.err);
  assert.equal(adds, 1);
  adds = 0;
  await ok(dir, ["task", "receipt", "T-1", "--stage", "review"], count);
  assert.equal(adds, 1);
});
