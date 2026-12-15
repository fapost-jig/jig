// Moved from tests/housekeeping.t.sh (v0.51.2), task bash-tests-to-ts-5, block HK2: how a run reads a task's branch from git
// alone. The fork point (a branch that did nothing has landed nothing, ADR-0008), own work against a foreign fast-forward
// (ADR-0032, told by when each ref moved), a base that is not the project's default (ADR-0039), a phase's workspace that waits
// for its epic to reach main (ADR-0040), the wrong base seen by ancestry, and what the purge line records of the task.
// `jig housekeeping` runs in-process on a project in a real git repository; the clock the refs move by is hk-run-helpers.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { PINNED_DAY, exists } from "./fixture-helpers.ts";
import { fixtureTask, hkMergeProject, hkPlainProject, housekeeping, outOf, runtimePath, taskPath, githubRows } from "./hk-policy-helpers.ts";
import { Clock, commitFile } from "./hk-run-helpers.ts";
import { git, jig } from "./task-helpers.ts";

const read = (p: string): string => fs.readFileSync(p, "utf8");
const head = (dir: string): string => git(dir, "rev-parse", "HEAD").trim();

/** The reason a branch with only the base's commits is reported with. */
const NO_OWN = (base: string, id: string): string => `its branch has no commits of its own (only commits ${base} already had): ${id}`;

// --- the fork point (ADR-0008; a branch that did nothing has landed nothing) ---------------------------------------------

test("a branch with no commits since the fork is unknown", async (t) => {
  // THE regression this field exists for. A branch created and not committed to has a tip identical to the base's, so
  // `merge-base --is-ancestor` is trivially true and ancestry answers `merged`: a consolidated task would be purged while all
  // of its work sits uncommitted in the tree.
  const dir = hkPlainProject(t);
  const fork = head(dir);
  git(dir, "branch", "task/fresh");
  fixtureTask(dir, "fresh", "task/fresh", "consolidated", `base_commit:${fork}`);

  const out = outOf(await housekeeping(dir, ["--verbose"]));
  assert.ok(out.includes("fresh status=consolidated remote=unknown via=none action=preserve"), out);
  assert.ok(fs.existsSync(taskPath(dir, "fresh")));
});

test("a branch with landed commits is merged and purged", async (t) => {
  const dir = hkPlainProject(t);
  const c = new Clock();
  const fork = head(dir);
  c.tick();
  c.git(dir, "checkout", "-q", "-b", "task/landed");
  commitFile(c, dir, "work.txt", "work\n", "task work");
  c.git(dir, "checkout", "-q", "main");
  c.tick();
  c.git(dir, "merge", "-q", "--no-ff", "-m", "merge task/landed", "task/landed");
  fixtureTask(dir, "landed", "task/landed", "consolidated", `base_commit:${fork}`);

  const out = outOf(await housekeeping(dir, ["--verbose"]));
  assert.ok(out.includes("landed status=consolidated remote=merged via=ancestry action=purge"), out);
  assert.ok(exists(dir, `.ai/runtime/trash/${PINNED_DAY}/landed/state`));
});

test("a branch with commits that have not landed is preserved", async (t) => {
  const dir = hkPlainProject(t);
  const fork = head(dir);
  git(dir, "checkout", "-q", "-b", "task/open");
  fs.writeFileSync(path.join(dir, "work.txt"), "work\n");
  git(dir, "add", "work.txt");
  git(dir, "commit", "-q", "-m", "task work");
  git(dir, "checkout", "-q", "main");
  fixtureTask(dir, "op", "task/open", "consolidated", `base_commit:${fork}`);

  const out = outOf(await housekeeping(dir, ["--verbose"]));
  assert.ok(out.includes("op status=consolidated remote=unknown"), out);
  assert.ok(fs.existsSync(taskPath(dir, "op")));
});

test("a task without a fork point behaves as before", async (t) => {
  // Every workspace created before the field existed has no base_commit: absence is a valid state and changes no verdict.
  const dir = hkMergeProject(t);
  fixtureTask(dir, "ff", "ff-merged", "consolidated");

  const out = outOf(await housekeeping(dir, ["--verbose"]));
  assert.ok(out.includes("ff status=consolidated remote=merged via=ancestry action=purge"), out);
});

test("a fork point that no longer exists is ignored", async (t) => {
  // A rewritten history can leave base_commit pointing at nothing; that falls back to the old check rather than abort.
  const dir = hkMergeProject(t);
  fixtureTask(dir, "ff", "ff-merged", "consolidated", "base_commit:0000000000000000000000000000000000000000");

  const r = await housekeeping(dir, ["--verbose"]);
  assert.equal(r.code, 0, outOf(r));
  assert.ok(outOf(r).includes("ff status=consolidated remote=merged"), outOf(r));
});

// --- own work vs. a foreign fast-forward (ADR-0032) -----------------------------------------------------------------------
// Git's refs alone cannot tell "merged by fast-forward" from "fast-forwarded onto a newer base with nothing of its own": in
// both, the tip is an ancestor of the base. Only reflog timing tells them apart.

test("a branch moved onto a newer base with no commits of its own is unknown, however it was moved", async (t) => {
  // A task branch fast-forwarded onto origin/main with no commits of its own read as `merged` and a `ready` task got
  // flagged needs-consolidation for work nobody did. Three ways a branch ends up carrying only the base's commits:
  // merge --ff-only, rebase, reset --hard.
  const dir = hkPlainProject(t);
  const c = new Clock();
  const fork = head(dir);
  c.tick();
  c.git(dir, "branch", "task/mff");
  c.git(dir, "branch", "task/mrb");
  c.git(dir, "branch", "task/mrs");
  c.tick();
  commitFile(c, dir, "main-work.txt", "main work\n", "main moves on");

  c.tick();
  c.git(dir, "checkout", "-q", "task/mff");
  c.git(dir, "merge", "-q", "--ff-only", "main");
  c.git(dir, "checkout", "-q", "main");

  c.tick();
  c.git(dir, "checkout", "-q", "task/mrb");
  c.git(dir, "rebase", "-q", "main");
  c.git(dir, "checkout", "-q", "main");

  c.tick();
  c.git(dir, "checkout", "-q", "task/mrs");
  c.git(dir, "reset", "-q", "--hard", "main");
  c.git(dir, "checkout", "-q", "main");

  for (const id of ["mff", "mrb", "mrs"]) fixtureTask(dir, id, `task/${id}`, "ready", `base_commit:${fork}`);

  const r = await housekeeping(dir, ["--verbose"]);
  const out = outOf(r);
  assert.equal(r.code, 0, out);
  assert.ok(out.includes("mff status=ready remote=unknown"), out);
  assert.ok(out.includes("mrb status=ready remote=unknown"), out);
  assert.ok(out.includes("mrs status=ready remote=unknown"), out);
  assert.ok(!out.includes("flags=needs-consolidation"), out);
});

test("a branch moved onto a newer base reports the reason", async (t) => {
  const dir = hkPlainProject(t);
  const c = new Clock();
  const fork = head(dir);
  c.tick();
  c.git(dir, "branch", "task/noown");
  c.tick();
  fs.writeFileSync(path.join(dir, "main-work.txt"), "main work\n");
  c.git(dir, "add", "main-work.txt");
  c.git(dir, "commit", "-q", "-m", "main moves on");
  c.tick();
  c.git(dir, "checkout", "-q", "task/noown");
  c.git(dir, "merge", "-q", "--ff-only", "main");
  c.git(dir, "checkout", "-q", "main");
  fixtureTask(dir, "noown", "task/noown", "consolidated", `base_commit:${fork}`);

  const out = outOf(await housekeeping(dir, ["--verbose"]));
  assert.ok(out.includes("noown status=consolidated remote=unknown"), out);
  assert.ok(out.includes(NO_OWN("main", "noown")), out);
});

test("an own commit then a fast-forward merge is merged", async (t) => {
  const dir = hkPlainProject(t);
  const c = new Clock();
  const fork = head(dir);
  c.tick();
  c.git(dir, "checkout", "-q", "-b", "task/ownff");
  commitFile(c, dir, "own.txt", "own\n", "own work");
  c.tick();
  c.git(dir, "checkout", "-q", "main");
  c.git(dir, "merge", "-q", "--ff-only", "task/ownff");
  fixtureTask(dir, "ownff", "task/ownff", "consolidated", `base_commit:${fork}`);

  const out = outOf(await housekeeping(dir, ["--verbose"]));
  assert.ok(out.includes("ownff status=consolidated remote=merged via=ancestry action=purge"), out);
});

test("an own commit squash merged, with a fork point, is merged", async (t) => {
  // The squash shape (design.md section 2, step 2) with base_commit recorded: the fork-point gate must not get in the way of
  // a squash merge it can vouch for.
  const dir = hkPlainProject(t);
  const c = new Clock();
  const fork = head(dir);
  c.tick();
  c.git(dir, "checkout", "-q", "-b", "task/ownsq");
  commitFile(c, dir, "own.txt", "own\n", "own work");
  c.tick();
  c.git(dir, "checkout", "-q", "main");
  c.git(dir, "merge", "--squash", "task/ownsq");
  c.tick();
  c.git(dir, "commit", "-q", "-m", "squashed task/ownsq");
  fixtureTask(dir, "ownsq", "task/ownsq", "consolidated", `base_commit:${fork}`);

  const out = outOf(await housekeeping(dir, ["--verbose"]));
  assert.ok(out.includes("ownsq status=consolidated remote=merged via=ancestry action=purge"), out);
});

test("an own commit cherry-picked onto main is merged", async (t) => {
  // The rebase-merge shape (design.md section 2, step 3): every commit lands individually, the branch itself untouched.
  const dir = hkPlainProject(t);
  const c = new Clock();
  const fork = head(dir);
  c.tick();
  c.git(dir, "checkout", "-q", "-b", "task/owncp");
  commitFile(c, dir, "own.txt", "own\n", "own work");
  c.tick();
  c.git(dir, "checkout", "-q", "main");
  c.git(dir, "cherry-pick", "task/owncp");
  fixtureTask(dir, "owncp", "task/owncp", "consolidated", `base_commit:${fork}`);

  const out = outOf(await housekeeping(dir, ["--verbose"]));
  assert.ok(out.includes("owncp status=consolidated remote=merged via=ancestry action=purge"), out);
});

test("own work after an earlier fast-forward is still seen", async (t) => {
  // The branch first carries only the base's commits (alone `unknown`), then gets a commit of its own before merging. The
  // earlier fast-forward must not hide the later own work.
  const dir = hkPlainProject(t);
  const c = new Clock();
  const fork = head(dir);
  c.tick();
  c.git(dir, "branch", "task/ffthenown");
  c.tick();
  fs.writeFileSync(path.join(dir, "main-work.txt"), "main work\n");
  c.git(dir, "add", "main-work.txt");
  c.git(dir, "commit", "-q", "-m", "main moves on");
  c.tick();
  c.git(dir, "checkout", "-q", "task/ffthenown");
  c.git(dir, "merge", "-q", "--ff-only", "main");
  c.tick();
  commitFile(c, dir, "own.txt", "own\n", "own work after the fast-forward");
  c.tick();
  c.git(dir, "checkout", "-q", "main");
  c.git(dir, "merge", "-q", "--no-ff", "-m", "merge task/ffthenown", "task/ffthenown");
  fixtureTask(dir, "ffthenown", "task/ffthenown", "consolidated", `base_commit:${fork}`);

  const out = outOf(await housekeeping(dir, ["--verbose"]));
  assert.ok(out.includes("ffthenown status=consolidated remote=merged via=ancestry action=purge"), out);
});

test("a discarded own commit is unknown", async (t) => {
  // A commit made on the branch and then reset away landed nothing: it is not an ancestor of the tip any more.
  const dir = hkPlainProject(t);
  const c = new Clock();
  const fork = head(dir);
  c.tick();
  c.git(dir, "checkout", "-q", "-b", "task/discarded");
  commitFile(c, dir, "own.txt", "own\n", "own work to be discarded");
  c.tick();
  c.git(dir, "checkout", "-q", "main");
  fs.writeFileSync(path.join(dir, "main-work.txt"), "main work\n");
  c.git(dir, "add", "main-work.txt");
  c.tick();
  c.git(dir, "commit", "-q", "-m", "main moves on");
  c.tick();
  c.git(dir, "checkout", "-q", "task/discarded");
  c.git(dir, "reset", "-q", "--hard", "main");
  c.git(dir, "checkout", "-q", "main");
  fixtureTask(dir, "discarded", "task/discarded", "consolidated", `base_commit:${fork}`);

  const out = outOf(await housekeeping(dir, ["--verbose"]));
  assert.ok(out.includes("discarded status=consolidated remote=unknown"), out);
  assert.ok(out.includes(NO_OWN("main", "discarded")), out);
});

/** A bare origin beside the project (not inside it) with `main` pushed. */
function withOrigin(dir: string, c: Clock): void {
  const bare = path.join(path.dirname(dir), "origin.git");
  git(dir, "init", "-q", "--bare", bare);
  git(dir, "remote", "add", "origin", bare);
  c.tick();
  c.git(dir, "push", "-q", "origin", "main");
}

test("a remote-tracking ref reads merged from origin once the local branch is gone", async (t) => {
  const dir = hkPlainProject(t);
  const c = new Clock();
  withOrigin(dir, c);
  const fork = head(dir);
  c.tick();
  c.git(dir, "checkout", "-q", "-b", "task/remote");
  commitFile(c, dir, "own.txt", "own\n", "own work");
  c.tick();
  c.git(dir, "push", "-q", "origin", "task/remote");
  c.tick();
  c.git(dir, "checkout", "-q", "main");
  c.git(dir, "merge", "-q", "--no-ff", "-m", "merge task/remote", "task/remote");
  c.tick();
  c.git(dir, "push", "-q", "origin", "main");
  c.git(dir, "branch", "-q", "-D", "task/remote");
  fixtureTask(dir, "remote", "task/remote", "consolidated", `base_commit:${fork}`);

  const out = outOf(await housekeeping(dir, ["--verbose"]));
  assert.ok(out.includes("remote status=consolidated remote=merged via=ancestry action=purge"), out);
});

test("a remote-tracking ref fast-forwarded onto main with no own commits is unknown", async (t) => {
  // The mirror of the case above: nothing of its own, read from origin/<branch> once the local branch is gone.
  const dir = hkPlainProject(t);
  const c = new Clock();
  withOrigin(dir, c);
  const fork = head(dir);
  c.tick();
  c.git(dir, "branch", "task/remoteff");
  c.tick();
  fs.writeFileSync(path.join(dir, "main-work.txt"), "main work\n");
  c.git(dir, "add", "main-work.txt");
  c.git(dir, "commit", "-q", "-m", "main moves on");
  c.tick();
  c.git(dir, "push", "-q", "origin", "main");
  c.tick();
  c.git(dir, "checkout", "-q", "task/remoteff");
  c.git(dir, "merge", "-q", "--ff-only", "main");
  c.tick();
  c.git(dir, "push", "-q", "origin", "task/remoteff");
  c.git(dir, "checkout", "-q", "main");
  c.git(dir, "branch", "-q", "-D", "task/remoteff");
  fixtureTask(dir, "remoteff", "task/remoteff", "consolidated", `base_commit:${fork}`);

  const out = outOf(await housekeeping(dir, ["--verbose"]));
  assert.ok(out.includes("remoteff status=consolidated remote=unknown"), out);
});

test("a branch with no reflog stays unknown and says why", async (t) => {
  // core.logAllRefUpdates is turned off before the branch exists, so its ref never gets a reflog: its own commits cannot be
  // told from the base's.
  const dir = hkPlainProject(t);
  const c = new Clock();
  git(dir, "config", "core.logAllRefUpdates", "false");
  const fork = head(dir);
  const reflog = path.join(dir, ".git", "logs", "refs", "heads", "task", "noreflog");
  c.tick();
  c.git(dir, "checkout", "-q", "-b", "task/noreflog");
  fs.rmSync(reflog, { force: true });
  commitFile(c, dir, "own.txt", "own\n", "own work");
  fs.rmSync(reflog, { force: true });
  c.tick();
  c.git(dir, "checkout", "-q", "main");
  c.git(dir, "merge", "-q", "--no-ff", "-m", "merge task/noreflog", "task/noreflog");
  fixtureTask(dir, "noreflog", "task/noreflog", "consolidated", `base_commit:${fork}`);

  const out = outOf(await housekeeping(dir, ["--verbose"]));
  assert.ok(out.includes("noreflog status=consolidated remote=unknown"), out);
  assert.ok(out.includes("no reflog for its branch, so its own commits cannot be told from main's: noreflog"), out);
});

// --- tasks cut from a base other than the project's default (ADR-0039) ----------------------------------------------------

/** `task/b` cut from `epic/x`, one commit of its own, merged into `epic/x` (and `main` left checked out); the epic's fork. */
function phaseMergedIntoEpic(dir: string, c: Clock): string {
  git(dir, "branch", "epic/x");
  const forkEpic = git(dir, "rev-parse", "epic/x").trim();
  c.tick();
  c.git(dir, "checkout", "-q", "-b", "task/b", "epic/x");
  commitFile(c, dir, "b.txt", "b\n", "task b work");
  c.tick();
  c.git(dir, "checkout", "-q", "epic/x");
  c.git(dir, "merge", "-q", "--no-ff", "-m", "merge task/b into epic/x", "task/b");
  return forkEpic;
}

test("two task bases in one run are both merged by ancestry, each against its own", async (t) => {
  // Task a lands on the project's default base; task b lands on its own epic base. Neither is main for the other.
  const dir = hkPlainProject(t);
  const c = new Clock();
  const forkMain = head(dir);
  c.tick();
  c.git(dir, "branch", "epic/x");
  const forkEpic = git(dir, "rev-parse", "epic/x").trim();
  c.tick();
  c.git(dir, "checkout", "-q", "-b", "task/a");
  commitFile(c, dir, "a.txt", "a\n", "task a work");
  c.tick();
  c.git(dir, "checkout", "-q", "main");
  c.git(dir, "merge", "-q", "--no-ff", "-m", "merge task/a", "task/a");

  c.tick();
  c.git(dir, "checkout", "-q", "-b", "task/b", "epic/x");
  commitFile(c, dir, "b.txt", "b\n", "task b work");
  c.tick();
  c.git(dir, "checkout", "-q", "epic/x");
  c.git(dir, "merge", "-q", "--no-ff", "-m", "merge task/b into epic/x", "task/b");
  c.git(dir, "checkout", "-q", "main");

  fixtureTask(dir, "a", "task/a", "consolidated", `base_commit:${forkMain}`);
  fixtureTask(dir, "b", "task/b", "consolidated", "base_branch:epic/x", `base_commit:${forkEpic}`);

  // a lands on main and is purged as before; b lands on epic/x, which has not itself reached main, so it is judged merged
  // against its own base but kept rather than purged (ADR-0040: a phase's workspace survives until its epic does).
  const r = await housekeeping(dir, ["--verbose"]);
  const out = outOf(r);
  assert.equal(r.code, 0, out);
  assert.ok(out.includes("a status=consolidated remote=merged via=ancestry action=purge"), out);
  assert.ok(out.includes("b status=consolidated remote=merged via=ancestry action=preserve flags=base-unreleased"), out);
  assert.ok(exists(dir, `.ai/runtime/trash/${PINNED_DAY}/a/state`));
  assert.ok(fs.existsSync(taskPath(dir, "b")));
});

// --- released: a phase's workspace waits for its epic to reach main (ADR-0040) ---------------------------------------------

test("a phase merged into its epic only waits for the epic to reach main", async (t) => {
  const dir = hkPlainProject(t);
  const c = new Clock();
  const forkEpic = phaseMergedIntoEpic(dir, c);
  c.git(dir, "checkout", "-q", "main");
  fixtureTask(dir, "b", "task/b", "consolidated", "base_branch:epic/x", `base_commit:${forkEpic}`);

  const r = await housekeeping(dir);
  const out = outOf(r);
  assert.equal(r.code, 0, out);
  assert.ok(out.includes("waiting for merge (1): consolidated, pull request still open"), out);
  assert.ok(out.includes("waiting for epic/x to reach main: b"), out);
  assert.ok(fs.existsSync(taskPath(dir, "b")));
});

test("a phase merged into its epic is purged once the epic reaches main by ancestry", async (t) => {
  const dir = hkPlainProject(t);
  const c = new Clock();
  const forkEpic = phaseMergedIntoEpic(dir, c);
  c.tick();
  c.git(dir, "checkout", "-q", "main");
  c.git(dir, "merge", "-q", "--no-ff", "-m", "merge epic/x into main", "epic/x");
  fixtureTask(dir, "b", "task/b", "consolidated", "base_branch:epic/x", `base_commit:${forkEpic}`);

  const r = await housekeeping(dir, ["--verbose"]);
  const out = outOf(r);
  assert.equal(r.code, 0, out);
  assert.ok(out.includes("b status=consolidated remote=merged via=ancestry action=purge"), out);
  assert.ok(exists(dir, `.ai/runtime/trash/${PINNED_DAY}/b/state`));
});

test("a merged pull request of the epic into main purges its phase", async (t) => {
  const dir = hkPlainProject(t);
  const c = new Clock();
  const forkEpic = phaseMergedIntoEpic(dir, c);
  c.git(dir, "checkout", "-q", "main");
  // Only the epic's own pull request into main is in the forge listing; the task's branch has none of its own, so it reads
  // as merged by ancestry into the epic, and released comes from the epic's forge pull request.
  const { o } = githubRows(t, dir, [["epic/x", "main", "MERGED"]]);
  fixtureTask(dir, "b", "task/b", "consolidated", "base_branch:epic/x", `base_commit:${forkEpic}`);

  const r = await housekeeping(dir, ["--verbose"], o);
  const out = outOf(r);
  assert.equal(r.code, 0, out);
  assert.ok(out.includes("b status=consolidated remote=merged via=ancestry action=purge"), out);
  assert.ok(exists(dir, `.ai/runtime/trash/${PINNED_DAY}/b/state`));
});

test("a forge configured without the epic's pull request and no ancestry keeps the phase", async (t) => {
  const dir = hkPlainProject(t);
  const c = new Clock();
  const forkEpic = phaseMergedIntoEpic(dir, c);
  c.git(dir, "checkout", "-q", "main");
  // A forge is configured, but neither the epic's pull request nor its ancestry into main answers "released": kept, not guessed.
  const { o } = githubRows(t, dir, [["unrelated", "main", "MERGED"]]);
  fixtureTask(dir, "b", "task/b", "consolidated", "base_branch:epic/x", `base_commit:${forkEpic}`);

  const r = await housekeeping(dir, ["--verbose"], o);
  const out = outOf(r);
  assert.equal(r.code, 0, out);
  assert.ok(out.includes("b status=consolidated remote=merged via=ancestry action=preserve flags=base-unreleased"), out);
  assert.ok(fs.existsSync(taskPath(dir, "b")));
});

test("a branch equal to its own non-default base is unknown", async (t) => {
  // The tautology the task-on-the-base-branch test guards against for main, for a task whose base is an epic.
  const dir = hkPlainProject(t);
  const fork = head(dir);
  git(dir, "branch", "epic/x");
  fixtureTask(dir, "onepic", "epic/x", "consolidated", "base_branch:epic/x", `base_commit:${fork}`);

  const r = await housekeeping(dir, ["--verbose"]);
  const out = outOf(r);
  assert.equal(r.code, 0, out);
  assert.ok(out.includes("onepic status=consolidated remote=unknown via=none action=preserve"), out);
  assert.ok(!out.includes("flags=wrong-base"), out);
  assert.ok(fs.existsSync(taskPath(dir, "onepic")));
});

test("the own-work reflog is the task's base's, not main's", async (t) => {
  // ADR-0032's own-work guard per base: a branch fast-forwarded onto its epic with no commits of its own must stay unknown,
  // though main's reflog (the only one the single-base code read) knows nothing of the epic's commits.
  const dir = hkPlainProject(t);
  const c = new Clock();
  const fork = head(dir);
  c.tick();
  c.git(dir, "branch", "epic/x");
  c.tick();
  c.git(dir, "checkout", "-q", "-b", "task/ff", "epic/x");
  c.tick();
  c.git(dir, "checkout", "-q", "epic/x");
  fs.writeFileSync(path.join(dir, "epic-work.txt"), "epic work\n");
  c.git(dir, "add", "epic-work.txt");
  c.tick();
  c.git(dir, "commit", "-q", "-m", "epic moves on");
  c.tick();
  c.git(dir, "checkout", "-q", "task/ff");
  c.git(dir, "merge", "-q", "--ff-only", "epic/x");
  c.git(dir, "checkout", "-q", "main");
  fixtureTask(dir, "ff", "task/ff", "ready", "base_branch:epic/x", `base_commit:${fork}`);

  const r = await housekeeping(dir, ["--verbose"]);
  const out = outOf(r);
  assert.equal(r.code, 0, out);
  assert.ok(out.includes("ff status=ready remote=unknown"), out);
  assert.ok(!out.includes("flags=needs-consolidation"), out);
});

test("a branch merged by ancestry into the default base instead of its own flags wrong-base", async (t) => {
  const dir = hkPlainProject(t);
  const c = new Clock();
  const fork = head(dir);
  c.tick();
  c.git(dir, "branch", "epic/x");
  c.tick();
  c.git(dir, "checkout", "-q", "-b", "task/wb", "epic/x");
  commitFile(c, dir, "own.txt", "own\n", "own work");
  c.tick();
  c.git(dir, "checkout", "-q", "main");
  c.git(dir, "merge", "-q", "--no-ff", "-m", "merge task/wb into main", "task/wb");
  fixtureTask(dir, "wb", "task/wb", "consolidated", "base_branch:epic/x", `base_commit:${fork}`);

  const r = await housekeeping(dir, ["--verbose"]);
  const out = outOf(r);
  assert.equal(r.code, 3, out);
  assert.ok(out.includes("remote=unknown via=ancestry"), out);
  assert.ok(out.includes("flags=wrong-base"), out);
  assert.ok(out.includes("  its branch is merged into main, not epic/x: wb"), out);
  assert.ok(fs.existsSync(taskPath(dir, "wb")));

  const s = outOf(await jig(dir, ["status"]));
  assert.ok(s.includes("wrong base: 1 task(s)"), s);
});

test("no wrong-base is flagged when the task's own base is gone", async (t) => {
  // Asked only while the task's own base still resolves: with it gone, "not on the base" is only "the base is not here".
  const dir = hkPlainProject(t);
  const c = new Clock();
  const fork = head(dir);
  c.tick();
  c.git(dir, "checkout", "-q", "-b", "task/gone");
  commitFile(c, dir, "own.txt", "own\n", "own work");
  c.tick();
  c.git(dir, "checkout", "-q", "main");
  c.git(dir, "merge", "-q", "--no-ff", "-m", "merge task/gone into main", "task/gone");
  fixtureTask(dir, "gone", "task/gone", "consolidated", "base_branch:epic/nonexistent", `base_commit:${fork}`);

  const r = await housekeeping(dir, ["--verbose"]);
  const out = outOf(r);
  assert.equal(r.code, 0, out);
  assert.ok(out.includes("remote=unknown via=none"), out);
  assert.ok(!out.includes("flags=wrong-base"), out);
});

test("a task without a base_branch field never flags wrong-base", async (t) => {
  // Every workspace from before the field carries no base_branch line: the task's base is the configured one.
  const dir = hkMergeProject(t);
  fixtureTask(dir, "ff", "ff-merged", "consolidated");

  const r = await housekeeping(dir, ["--verbose"]);
  const out = outOf(r);
  assert.equal(r.code, 0, out);
  assert.ok(out.includes("ff status=consolidated remote=merged via=ancestry action=purge"), out);
  assert.ok(!out.includes("flags=wrong-base"), out);
});

// --- what a purged task leaves behind -------------------------------------------------------------------------------------
// The purge is the last moment a task's own attributes exist anywhere: the workspace is about to move to the trash and be
// erased (ADR-0006). Recording them on the line that removes it is what lets `jig measure` count a task nobody can open.

test("the purge line records the task's facts", async (t) => {
  const dir = hkMergeProject(t);
  fixtureTask(dir, "ff", "ff-merged", "consolidated", "class:T2", "knowledge_consolidated:true");

  await housekeeping(dir);
  const log = read(runtimePath(dir, "housekeeping.log"));
  for (const f of ["task=ff", "class=T2", "consolidated=true", "created="]) assert.ok(log.includes(f), `${f} in ${log}`);
});

test("the purge line omits a fact the state does not carry", async (t) => {
  // An absent value is left out rather than defaulted, so a reader can tell "no class" from "this line predates the field".
  const dir = hkMergeProject(t);
  fixtureTask(dir, "ff", "ff-merged", "consolidated");

  await housekeeping(dir);
  const log = read(runtimePath(dir, "housekeeping.log"));
  assert.ok(log.includes("action=purge"), log);
  assert.ok(!log.includes("class="), log);
});

test("a preserve line carries no facts", async (t) => {
  // Only the purge line needs them: a preserved task is re-reported on every run.
  const dir = hkPlainProject(t);
  fixtureTask(dir, "live", "no-such-branch", "active", "class:T3");

  await housekeeping(dir);
  const log = read(runtimePath(dir, "housekeeping.log"));
  assert.ok(log.includes("action=preserve"), log);
  assert.ok(!log.includes("class=T3"), log);
});

test("the facts are logged, not printed", async (t) => {
  // stdout is for a human reading one run; the facts are for a reader counting tasks months later.
  const dir = hkMergeProject(t);
  fixtureTask(dir, "ff", "ff-merged", "consolidated", "class:T2");

  const out = outOf(await housekeeping(dir, ["--verbose"]));
  assert.ok(out.includes("action=purge"), out);
  assert.ok(!out.includes("class=T2"), out);
});
