// `jig task promote` after a squash or a rebase merge (task staging-squash): `--all` leaves out a task by the
// forge's merged pull request, never by content, takes a task squash-landed on staging, and leaves an epic's tasks to the epic; and the
// auto-merge answer is read again where the forge is slow to show a push or a switch-on.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";
import type { GitHook } from "./task-promote-helpers.ts";
import { fix, Promo, stanzas, twoCommits, useTemplate } from "./task-promote-helpers.ts";

useTemplate({ before, after });

const PR5 = "https://github.com/example/example/pull/5";
const PR7 = "https://github.com/example/example/pull/7";
const MR99 = "https://gitlab.example/example/example/-/merge_requests/99";

const has = (text: string, part: string): void => assert.ok(text.includes(part), `expected "${part}" in:\n${text}`);
const lacks = (text: string, part: string): void => assert.ok(!text.includes(part), `did not expect "${part}" in:\n${text}`);

/** T-1 in the base, so that it is no task of the run. */
function mergeT1(p: Promo): void {
  p.git("checkout", "-q", "main");
  p.git("merge", "-q", "--no-ff", "-m", "Merge T-1", "task/T-1");
  p.git("push", "-q", "origin", "main");
}

const all = (p: Promo, ...more: string[]): ReturnType<Promo["run"]> => p.run("task", "promote", "--commit", p.rev("origin/staging"), "--all", ...more);

// --- --all after a squash or a rebase promotion --------------------------------------------------------------------------

for (const how of ["squash", "rebase"] as const) {
  const promoted = (p: Promo): void => {
    if (how === "squash") p.squash("task/T-2", "main", "T-2 (#5)");
    else {
      p.colleague("main", "main-moves.txt", "main moves on");
      p.rebase("task/T-2", "main");
    }
  };

  test(`all after a ${how} promotion has nothing to promote`, async (t) => {
    const p = Promo.copy(t);
    mergeT1(p);
    await twoCommits(p);
    p.land("T-2");
    promoted(p);
    const url = p.mergedPr("T-2");
    const r = await all(p);
    assert.equal(r.code, 0, r.all);
    has(r.all, `task promote: skipped T-2: ${url} brought it to main`);
    lacks(r.all, "promoting");
    assert.equal(p.calls().split("\n").filter((c) => c.includes("--state merged")).length, 1);
    has(r.all, "nothing to promote");
    assert.equal(p.stub.createArgv, undefined);
  });

  test(`all after a ${how} promotion takes a task main was merged into since`, async (t) => {
    const p = Promo.copy(t);
    mergeT1(p);
    await twoCommits(p);
    p.land("T-2");
    promoted(p);
    p.mergedPr("T-2");
    p.git("checkout", "-q", "task/T-2");
    p.git("merge", "-q", "--no-edit", "origin/main");
    p.git("push", "-q", "origin", "task/T-2");
    const r = await all(p);
    // A needless pull request, by the rule: the merged head does not have the merge, and what it holds is not guessed.
    has(r.all, "promoting T-2");
  });
}

test("all still takes a task landed twice when main has only its fix", async (t) => {
  const p = Promo.copy(t);
  mergeT1(p);
  await twoCommits(p);
  p.land("T-2");
  p.git("checkout", "-q", "task/T-2");
  p.commit("hot.txt", "hot fix", "Hot fix of T-2");
  const hot = p.rev("task/T-2");
  p.land("T-2");
  p.git("checkout", "-q", "main");
  p.git("cherry-pick", hot);
  p.git("push", "-q", "origin", "main");
  const r = await all(p);
  assert.equal(r.code, 0, r.all);
  has(r.all, "task promote: T-2: promoted");
});

test("all takes a task that was squash-landed on staging", async (t) => {
  const p = Promo.copy(t);
  mergeT1(p);
  await twoCommits(p);
  p.squash("task/T-2", "staging", "T-2 (#2)");
  const r = await all(p);
  assert.equal(r.code, 0, r.all);
  has(r.all, "task promote: promoting T-2");
  has(r.all, "task promote: 1 promoted, 0 refused, 0 need a person");
  assert.ok(p.created("task/T-2"), p.calls());
});

test("all skips a task squash-landed on staging and fixed after the test", async (t) => {
  const p = Promo.copy(t);
  mergeT1(p);
  await twoCommits(p);
  p.squash("task/T-2", "staging", "T-2 (#2)");
  const tested = p.rev("origin/staging");
  fix(p);
  const r = await p.run("task", "promote", "--commit", tested, "--all");
  assert.equal(r.code, 0, r.all);
  has(r.all, `task promote: skipped T-2: it has commits the tested commit ${p.short(tested)} does not have; promote it after they are tested`);
  lacks(r.all, "promoting");
  assert.equal(p.stub.createArgv, undefined);
});

// --- what a merged pull request says, and does not ------------------------------------------------------------------------

/** T-2 landed on staging and promoted to main by a squash, its pull request merged. */
async function squashed(p: Promo): Promise<string> {
  mergeT1(p);
  await twoCommits(p);
  p.land("T-2");
  p.squash("task/T-2", "main", "T-2 (#5)");
  return p.mergedPr("T-2");
}

/** main brought up to origin's in this checkout. */
function pullMain(p: Promo): void {
  p.git("checkout", "-q", "main");
  p.git("merge", "-q", "--no-edit", "origin/main");
}

test("all takes a task with a tested commit made after its promotion merged", async (t) => {
  const p = Promo.copy(t);
  await squashed(p);
  fix(p);
  p.land("T-2");
  const r = await all(p);
  // Its own squash is in the way: a person merges main into the branch.
  has(r.all, "promoting T-2");
});

test("all takes a task whose later fix was squashed into staging", async (t) => {
  const p = Promo.copy(t);
  await squashed(p);
  p.squashPick([fix(p)], "staging", "Fix of T-2 (#8)");
  const r = await all(p);
  // Its own squash is in the way: a person merges main into the branch.
  has(r.all, "promoting T-2");
});

test("all takes what a task did resolving a conflict with main after its promotion", async (t) => {
  const p = Promo.copy(t);
  await squashed(p);
  p.colleague("main", "two.txt", "other");
  p.git("checkout", "-q", "task/T-2");
  p.gitTry(p.dir, "merge", "--no-edit", "origin/main");
  p.write("two.txt", "first and other\n");
  p.git("add", "two.txt");
  p.git("commit", "-q", "-m", "Merge main, resolved");
  p.land("T-2");
  const r = await all(p);
  has(r.all, "promoting T-2");
});

for (const how of ["a resolved conflict", "a file of its own"] as const) {
  test(`all takes a task whose merge of main brought ${how} and was squashed into staging`, async (t) => {
    const p = Promo.copy(t);
    await squashed(p);
    p.colleague("main", how === "a resolved conflict" ? "two.txt" : "api.txt", "other");
    p.git("checkout", "-q", "task/T-2");
    p.gitTry(p.dir, "merge", "--no-commit", "origin/main");
    if (how === "a resolved conflict") p.write("two.txt", "first and other\n");
    else p.write("adapter.txt", "fits the other\n");
    p.git("add", "-A", "two.txt", ...(how === "a resolved conflict" ? [] : ["adapter.txt"]));
    p.git("commit", "-q", "-m", "Merge main, with work");
    p.git("push", "-q", "origin", "task/T-2");
    const back = p.head();
    p.git("checkout", "-q", "-B", "staging", "origin/staging");
    p.gitTry(p.dir, "merge", "--squash", "task/T-2");
    p.git("checkout", "task/T-2", "--", ".");
    p.git("commit", "-q", "-m", "T-2 again (#9)");
    p.git("push", "-q", "origin", "staging");
    p.git("checkout", "-q", back);
    const r = await all(p);
    has(r.all, "promoting T-2");
    lacks(r.all, "skipped T-2");
  });
}

test("promote still warns of a dependency with a fix its merged promotion did not have", async (t) => {
  const p = Promo.copy(t);
  await squashed(p);
  await p.task("T-3", "three.txt", "work of T-3");
  p.land("T-3");
  await p.ok("queue", "depend", "T-3", "--on", "T-2", "--reason", "needs two.txt");
  const warning = "warning: T-3 depends on T-2";
  const before = await p.run("task", "promote", "T-3");
  lacks(before.all, warning);
  fix(p);
  // The fix reaches staging in a squash that carries more: nothing recognises it.
  p.git("checkout", "-q", "-B", "staging", "origin/staging");
  p.git("checkout", "task/T-2", "--", "two.txt");
  p.write("more.txt", "more\n");
  p.git("add", "more.txt");
  p.git("commit", "-q", "-m", "T-2 fix and more (#9)");
  p.git("push", "-q", "origin", "staging");
  p.git("checkout", "-q", "task/T-3");
  const r = await p.run("task", "promote", "T-3");
  assert.equal(r.code, 0, r.all);
  has(r.all, warning);
});

test("promote warns of a dependency with a fix pushed from elsewhere and not fetched here", async (t) => {
  const p = Promo.copy(t);
  await squashed(p);
  await p.task("T-3", "three.txt", "work of T-3");
  p.land("T-3");
  await p.ok("queue", "depend", "T-3", "--on", "T-2", "--reason", "needs two.txt");
  const other = p.clone("other");
  const g = (...args: string[]): void => {
    const r = p.gitTry(other, "-c", "user.name=colleague", "-c", "user.email=colleague@test", ...args);
    assert.equal(r.code, 0, r.stderr);
  };
  g("checkout", "-q", "task/T-2");
  p.write("hot.txt", "hot\n", other);
  g("add", "hot.txt");
  g("commit", "-q", "-m", "Fix from elsewhere");
  g("push", "-q", "origin", "task/T-2");
  g("checkout", "-q", "staging");
  g("merge", "-q", "--no-ff", "-m", "Land the fix", "task/T-2");
  g("push", "-q", "origin", "staging");
  const r = await p.run("task", "promote", "T-3");
  assert.equal(r.code, 0, r.all);
  has(r.all, "warning: T-3 depends on T-2");
});

test("all takes a squash-landed task whose branch this clone never fetched", async (t) => {
  const p = Promo.copy(t);
  mergeT1(p);
  await twoCommits(p);
  p.squash("task/T-2", "staging", "T-2 (#2)");
  p.gitTry(p.root, "clone", "-q", "--no-local", "--single-branch", "--branch", "staging", p.origin, "narrow");
  const r = await p.runOnRunner(path.join(p.root, "narrow"), "task", "promote", "--commit", p.rev("origin/staging"), "--all");
  assert.equal(r.code, 0, r.all);
  has(r.all, "task promote: T-2: promoted");
});

test("all names a task whose branch could not be fetched", async (t) => {
  const p = Promo.copy(t);
  mergeT1(p);
  await twoCommits(p);
  p.squash("task/T-2", "staging", "T-2 (#2)");
  p.gitTry(p.root, "clone", "-q", "--no-local", "--single-branch", "--branch", "staging", p.origin, "narrow");
  const noTask: GitHook = (args) =>
    args.includes("fetch") && args.some((a) => a.includes("refs/heads/task/"))
      ? Promise.resolve({ code: 128, stdout: Buffer.alloc(0), stderr: Buffer.from("fatal: could not read from remote repository\n") })
      : undefined;
  const r = await p.runAt(path.join(p.root, "narrow"), { CI: "true" }, noTask, "task", "promote", "--commit", p.rev("origin/staging"), "--all");
  assert.equal(r.code, 0, r.all);
  has(r.all, "task promote: not judged, their branches could not be fetched: T-2 (fatal: could not read from remote repository)");
  lacks(r.all, "promoting T-2");
});

test("all takes a change made on, off and on again on one branch", async (t) => {
  const p = Promo.copy(t);
  mergeT1(p);
  p.colleague("main", "flag.txt", "off");
  p.merge("staging", "origin/main", "Merge main");
  pullMain(p);
  await p.task("T-2", "flag.txt", "on");
  p.land("T-2");
  p.squash("task/T-2", "main", "T-2 on (#5)");
  p.mergedPr("T-2");
  p.git("checkout", "-q", "task/T-2");
  p.commit("flag.txt", "off", "Off");
  p.land("T-2");
  p.squashPick([p.rev("task/T-2")], "main", "T-2 off (#6)");
  p.mergedPr("T-2");
  p.git("checkout", "-q", "task/T-2");
  p.commit("flag.txt", "on", "On again");
  p.land("T-2");
  const r = await all(p);
  assert.equal(r.code, 0, r.all);
  has(r.all, "task promote: T-2: promoted");
});

test("all takes a task and says so when the forge does not say what is merged", async (t) => {
  const p = Promo.copy(t);
  await squashed(p);
  p.stub.mergedFail = true;
  const r = await all(p);
  assert.equal(r.code, 0, r.all);
  has(r.all, "task promote: could not ask the forge which pull requests into main are merged (HTTP 502: Bad gateway); a task merged there by a squash or a rebase may be promoted again");
  assert.equal(r.all.split("could not ask the forge").length, 2, "one line");
  has(r.all, "task promote: T-2: promoted");
});

test("all takes a task and says so when the merged head is not here", async (t) => {
  const p = Promo.copy(t);
  await squashed(p);
  p.stub.merged = [];
  const url = p.mergedPr("T-2", "1".repeat(40));
  const r = await all(p);
  assert.equal(r.code, 0, r.all);
  has(r.all, `task promote: could not read ${"1".repeat(40)}, the head ${url} was merged at`);
  has(r.all, "task promote: T-2: promoted");
});

test("all takes a task when only a fork's branch of its name was merged", async (t) => {
  const p = Promo.copy(t);
  await squashed(p);
  p.stub.merged = p.stub.merged.map((m) => ({ ...m, fork: true }));
  const r = await all(p);
  assert.equal(r.code, 0, r.all);
  has(r.all, "task promote: T-2: promoted");
});

test("all takes a task whose branch name an earlier merged branch had", async (t) => {
  const p = Promo.copy(t);
  mergeT1(p);
  const earlier = p.rev("task/T-1");
  await twoCommits(p);
  p.land("T-2");
  p.mergedPr("T-2", earlier);
  const r = await all(p);
  assert.equal(r.code, 0, r.all);
  has(r.all, "task promote: T-2: promoted");
});

test("all asks for a branch by its name where the forge lists only the newest", async (t) => {
  const p = Promo.copy(t);
  const url = await squashed(p);
  p.stub.mergedPage = 200;
  const r = await all(p);
  assert.equal(r.code, 0, r.all);
  has(r.all, `task promote: skipped T-2: ${url} brought it to main`);
});

test("all names the branch the forge did not answer for, and judges the others", async (t) => {
  const p = Promo.copy(t);
  await squashed(p);
  p.stub.mergedPage = 200;
  p.stub.mergedOneFails = true;
  const r = await all(p);
  assert.equal(r.code, 0, r.all);
  has(r.all, "task promote: could not ask the forge whether a pull request from task/T-2 into main is merged (HTTP 502: Bad gateway); it, and any other branch not among the newest merged, may be promoted again");
  has(r.all, "task promote: T-2: promoted");
});

for (const fork of [false, true]) {
  test(`all on GitLab ${fork ? "takes a task when only a fork's branch" : "leaves out a task whose merge request"} was merged`, async (t) => {
    const p = Promo.copy(t);
    await squashed(p);
    p.gitlab();
    const url = "https://gitlab.example/example/example/-/merge_requests/12";
    p.stub.merged = p.stub.merged.map((m) => ({ ...m, url, fork }));
    const r = await all(p);
    assert.equal(r.code, 0, r.all);
    if (fork) has(r.all, "task promote: T-2: promoted");
    else has(r.all, `task promote: skipped T-2: ${url} brought it to main`);
  });
}

// --- --all and an epic's tasks -------------------------------------------------------------------------------------------

const BELONGS = "task promote: skipped T-2: it carries work of epic/x, which reaches main with that branch; name the task to promote it alone";

test("all on a runner leaves a task an epic holds to the epic and takes another", async (t) => {
  const p = Promo.copy(t);
  await twoCommits(p);
  p.land("T-2");
  p.git("checkout", "-q", "-b", "epic/x", "main");
  p.git("merge", "-q", "--no-ff", "-m", "Merge T-2 into the epic", "task/T-2");
  p.git("push", "-q", "origin", "epic/x");
  const tested = p.rev("origin/staging");
  const r = await p.runOnRunner(p.clone(), "task", "promote", "--commit", tested, "--all");
  assert.equal(r.code, 0, r.all);
  has(r.all, BELONGS);
  has(r.all, "task promote: promoting T-1");
  lacks(r.all, "promoting T-2");
  has(r.all, "task promote: 1 promoted, 0 refused, 0 need a person");
  assert.ok(p.created("task/T-1") && !p.created("task/T-2"), p.calls());
});

test("all on a runner leaves a task squashed into an epic and onto staging to the epic", async (t) => {
  const p = Promo.copy(t);
  mergeT1(p);
  await twoCommits(p);
  p.squash("task/T-2", "staging", "T-2 (#2)");
  p.git("push", "-q", "origin", "main:refs/heads/epic/x");
  p.squash("task/T-2", "epic/x", "T-2 into the epic (#4)");
  const tested = p.rev("origin/staging");
  const r = await p.runOnRunner(p.clone(), "task", "promote", "--commit", tested, "--all");
  assert.equal(r.code, 0, r.all);
  has(r.all, BELONGS);
  lacks(r.all, "promoting");
  assert.equal(p.stub.createArgv, undefined);
});

test("all takes a task squashed into an epic that then resolved a conflict with main", async (t) => {
  const p = Promo.copy(t);
  mergeT1(p);
  await twoCommits(p);
  p.git("push", "-q", "origin", "main:refs/heads/epic/x");
  p.squash("task/T-2", "epic/x", "T-2 into the epic (#4)");
  p.colleague("main", "two.txt", "other");
  p.git("checkout", "-q", "task/T-2");
  p.gitTry(p.dir, "merge", "--no-edit", "origin/main");
  p.write("two.txt", "first and other\n");
  p.git("add", "two.txt");
  p.git("commit", "-q", "-m", "Merge main, resolved");
  p.land("T-2");
  const r = await all(p);
  assert.equal(r.code, 0, r.all);
  has(r.all, "task promote: T-2: promoted");
});

test("all leaves a task whose workspace records an epic as its base to the epic", async (t) => {
  const p = Promo.copy(t);
  await twoCommits(p);
  p.land("T-2");
  p.rewriteState("T-2", (x) => x.replace(/^base_branch: .*$/m, "base_branch: epic/x"));
  const r = await all(p);
  assert.equal(r.code, 0, r.all);
  has(r.all, "task promote: skipped T-2: it carries work of epic/x, which reaches main with that branch\n");
  has(r.all, "task promote: promoting T-1");
  lacks(r.all, "promoting T-2");
});

test("all takes a task whose same edit at a second place main does not have", async (t) => {
  const p = Promo.copy(t);
  mergeT1(p);
  p.colleague("main", "conf.txt", stanzas("5", "5"));
  p.merge("staging", "origin/main", "Merge main");
  p.git("checkout", "-q", "main");
  p.git("merge", "-q", "--no-edit", "origin/main");
  await p.task("T-2", "conf.txt", stanzas("30", "5"));
  p.land("T-2");
  p.squash("task/T-2", "main", "T-2 (#5)");
  p.mergedPr("T-2");
  p.commit("conf.txt", stanzas("30", "30"), "The second stanza too");
  p.land("T-2");
  const r = await all(p);
  assert.equal(r.code, 0, r.all);
  has(r.all, "task promote: T-2: promoted");
});

for (const how of ["undid", "kept"] as const) {
  test(`all judges a task by itself when a squash to main brought a branch that ${how} its work`, async (t) => {
    const p = Promo.copy(t);
    mergeT1(p);
    await p.task("T-3", "three.txt", "work of T-3");
    p.land("T-3");
    await p.task("T-2", "two.txt", "work of T-2");
    p.git("merge", "-q", "--no-ff", "-m", "Merge T-3", "task/T-3");
    if (how === "undid") {
      p.git("rm", "-q", "three.txt");
      p.git("commit", "-q", "-m", "Without T-3");
    }
    p.land("T-2");
    p.squash("task/T-2", "main", "T-2 (#5)");
    p.mergedPr("T-2");
    const r = await all(p);
    assert.equal(r.code, 0, r.all);
    // Its own pull request never merged: whether the other branch kept its work is not guessed.
    has(r.all, "task promote: T-3: promoted");
    lacks(r.all, "promoting T-2");
  });
}

// What another task's branch took back is not in main with its squash, wherever in the file it stood.
const TEN = "1 2 3 4 5 6 7 8 9 10".split(" ");
const UNDONE: readonly { what: string; text: readonly string[]; exec: boolean }[] = [
  { what: "an edited line", text: TEN.map((l) => (l === "5" ? "five" : l)), exec: false },
  { what: "the last lines removed", text: TEN.slice(0, 8), exec: false },
  { what: "the first lines removed", text: TEN.slice(2), exec: false },
  { what: "the executable bit", text: TEN.map((l) => (l === "5" ? "five" : l)), exec: true },
];
for (const { what, text, exec } of UNDONE) {
  test(`all takes a task when the squashed branch of another took back ${what}`, async (t) => {
    const p = Promo.copy(t);
    mergeT1(p);
    p.colleague("main", "f.txt", TEN.join("\n"));
    p.merge("staging", "origin/main", "Merge main");
    p.git("checkout", "-q", "main");
    p.git("merge", "-q", "--no-edit", "origin/main");
    const mode = (on: boolean, message: string): void => {
      fs.chmodSync(path.join(p.dir, "f.txt"), on ? 0o755 : 0o644);
      p.git("update-index", on ? "--chmod=+x" : "--chmod=-x", "f.txt");
      p.git("commit", "-q", "-m", message);
    };
    await p.task("T-3", "f.txt", text.join("\n"));
    if (exec) mode(true, "Make it a program");
    p.land("T-3");
    await p.task("T-2", "two.txt", "work of T-2");
    p.git("merge", "-q", "--no-ff", "-m", "Merge T-3", "task/T-3");
    if (exec) mode(false, "No program");
    else p.commit("f.txt", TEN.join("\n"), "Take T-3's change back");
    p.land("T-2");
    p.squash("task/T-2", "main", "T-2 (#5)");
    p.mergedPr("T-2");
    const r = await all(p);
    has(r.all, "promoting T-3");
    lacks(r.all, "promoting T-2");
  });
}

test("all takes a task with one change equal to an epic's", async (t) => {
  const p = Promo.copy(t);
  mergeT1(p);
  p.git("push", "-q", "origin", "main:refs/heads/epic/x");
  await p.task("T-2", "VERSION", "1.0.1");
  p.commit("two.txt", "real work", "Second of T-2");
  p.land("T-2");
  p.colleague("epic/x", "VERSION", "1.0.1");
  const r = await all(p);
  assert.equal(r.code, 0, r.all);
  has(r.all, "task promote: T-2: promoted");
});

test("all takes a task squashed into staging when main has only the fix landed after", async (t) => {
  const p = Promo.copy(t);
  mergeT1(p);
  await twoCommits(p);
  p.squash("task/T-2", "staging", "T-2 (#2)");
  p.git("checkout", "-q", "task/T-2");
  p.commit("hot.txt", "hot fix", "Hot fix of T-2");
  const hot = p.rev("task/T-2");
  p.land("T-2");
  p.git("checkout", "-q", "main");
  p.git("cherry-pick", hot);
  p.git("push", "-q", "origin", "main");
  const r = await all(p);
  assert.equal(r.code, 0, r.all);
  has(r.all, "task promote: T-2: promoted");
});

test("all takes a change made again after its revert in main, whatever older tasks are open", async (t) => {
  const p = Promo.copy(t);
  p.colleague("main", "flag.txt", "off");
  p.colleague("main", "flag.txt", "on", "On");
  p.colleague("main", "flag.txt", "off", "Revert on");
  p.merge("staging", "origin/main", "Merge main");
  p.git("checkout", "-q", "main");
  p.git("merge", "-q", "--no-edit", "origin/main");
  await p.task("T-9", "flag.txt", "on");
  p.land("T-9");
  const r = await all(p);
  assert.equal(r.code, 0, r.all);
  has(r.all, "task promote: T-9: promoted");
});

// --- auto-merge right after the push ------------------------------------------------------------------------------------

/** A promotion that pushes a merge of main onto the open pull request's branch, auto-merge already on. */
function pushingOnOpen(p: Promo): void {
  p.auto("merge");
  p.stub.openMain = `${PR5}\n`;
  p.stub.pr = "OPEN false on";
  p.colleague("main", "main-moves.txt", "main moves on");
  p.git("checkout", "-q", "task/T-1");
  p.git("merge", "-q", "--no-edit", "origin/main");
  p.stub.staleHead = p.rev("origin/task/T-1");
}

test("promote reads the pull request again when the forge still shows the head from before the push", async (t) => {
  const p = Promo.copy(t);
  pushingOnOpen(p);
  p.stub.staleReads = 1;
  const r = await p.run("task", "promote", "T-1");
  assert.equal(r.code, 0, r.all);
  has(r.all, `auto-merge on ${PR5} (already on)`);
  lacks(r.all, "switched off");
  assert.deepEqual(p.stub.mergeLog, []);
});

test("promote reads the merge request again when GitLab still shows the head from before the push", async (t) => {
  const p = Promo.copy(t);
  p.gitlab();
  pushingOnOpen(p);
  p.stub.glabList = `[{"web_url":"${MR99}","title":"T"}]`;
  p.stub.glabMr = '{"iid":99,"state":"opened","draft":false,"merge_when_pipeline_succeeds":true}';
  p.stub.staleReads = 1;
  const r = await p.run("task", "promote", "T-1");
  assert.equal(r.code, 0, r.all);
  has(r.all, `auto-merge on ${MR99} (already on)`);
  lacks(r.all, "switched off");
});

test("promote switches auto-merge off when the old head outlasts every read", async (t) => {
  const p = Promo.copy(t);
  pushingOnOpen(p);
  p.stub.staleReads = 99;
  const r = await p.run("task", "promote", "T-1");
  assert.equal(r.code, 0, r.all);
  has(r.all, `auto-merge not switched on: the pull request is at ${p.stub.staleHead}`);
  assert.deepEqual(p.stub.mergeLog, [`${PR5} --disable-auto`]);
});

test("promote still switches auto-merge off at another head the forge keeps showing", async (t) => {
  const p = Promo.copy(t);
  pushingOnOpen(p);
  p.stub.prBranch = "staging";
  const r = await p.run("task", "promote", "T-1");
  assert.equal(r.code, 0, r.all);
  has(r.all, `auto-merge switched off on ${PR5}: the pull request is at ${p.rev("origin/staging")}`);
  assert.deepEqual(p.stub.mergeLog, [`${PR5} --disable-auto`]);
});

test("promote reads again when the forge confirms auto-merge late", async (t) => {
  const p = Promo.copy(t);
  p.auto("merge");
  p.stub.lateConfirm = 1;
  const r = await p.run("task", "promote", "T-1");
  assert.equal(r.code, 0, r.all);
  has(r.all, `auto-merge on ${PR7}: it merges with a merge commit once main's required checks pass`);
  lacks(r.all, "not switched on");
});

test("promote reads again when GitLab confirms auto-merge late", async (t) => {
  const p = Promo.copy(t);
  p.gitlab();
  p.auto("merge");
  p.stub.lateConfirm = 1;
  const r = await p.run("task", "promote", "T-1");
  assert.equal(r.code, 0, r.all);
  has(r.all, `auto-merge on ${MR99}`);
  lacks(r.all, "not switched on");
});

test("promote says the forge did not confirm auto-merge once the reads are used up", async (t) => {
  const p = Promo.copy(t);
  p.auto("merge");
  p.stub.lateConfirm = 99;
  const r = await p.run("task", "promote", "T-1");
  assert.equal(r.code, 0, r.all);
  has(r.all, "auto-merge not switched on: the forge did not confirm it; the merge is the person's");
});
