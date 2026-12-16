// An epic on the staging flow reaches the base branch through staging, with the one task that finishes it
// (adr-20261214-an-epic-reaches-the-base-branch-through-staging-as-one-finishing-task): from its tasks to the pull request
// into main, what CI tells apart without a workspace, and what is refused on the way.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";
import { gitFailsOn, Promo, useTemplate } from "./task-promote-helpers.ts";
import type { GitHook, Run } from "./task-promote-helpers.ts";
import { taskDir } from "./task-helpers.ts";

useTemplate({ before, after });

const has = (text: string, part: string): void => assert.ok(text.includes(part), `expected "${part}" in:\n${text}`);
const lacks = (text: string, part: string): void => assert.ok(!text.includes(part), `did not expect "${part}" in:\n${text}`);

const ROADMAP = "# Roadmap: x\n\nDestination: x works.\n\nEpic: epic/x\n\n## Phase 1 — all\n\n- [x] `T-2` — first\n- [x] `T-3` — second\n";
const SPEC = ".ai/specs/x";

/** A linked task of the spec, filed and not started. */
async function file(p: Promo, id: string): Promise<void> {
  await p.ok("task", "new", id);
  const md = path.join(taskDir(p.dir, id), "task.md");
  fs.writeFileSync(md, `# ${id}\n\nSpec: ${SPEC}/\n\n## Goal\n\nDo ${id}.\n`);
}

/** main has the spec, T-1 and nothing else of note; the epic is cut from it and pushed. */
function cutEpic(p: Promo): void {
  p.git("checkout", "-q", "main");
  p.git("merge", "-q", "--no-ff", "-m", "Merge T-1", "task/T-1");
  p.write(`${SPEC}/roadmap.md`, ROADMAP);
  p.write(`${SPEC}/spec.md`, "# x\n");
  p.git("add", SPEC);
  p.git("commit", "-q", "-m", "Declare the epic");
  p.git("push", "-q", "origin", "main", "main:refs/heads/epic/x");
  p.git("fetch", "-q", "origin");
}

/** A task cut from the epic, its work pushed; the checkout is on its branch. */
async function epicTask(p: Promo, id: string): Promise<void> {
  p.git("checkout", "-q", "main");
  await file(p, id);
  await p.ok("task", "start", id);
  await p.commitTask(id, `${id}.txt`, `work of ${id}`);
}

/** The branch of a task merged into its epic, gone here and on origin. */
function dropBranch(p: Promo, id: string): void {
  p.git("checkout", "-q", "main");
  p.git("branch", "-D", "-q", `task/${id}`);
  p.git("push", "-q", "origin", "--delete", `task/${id}`);
}

/** The epic with T-2 (a merge commit, its branch gone) and T-3 (a squash, its branch kept) in it. */
async function builtEpic(p: Promo): Promise<void> {
  cutEpic(p);
  await epicTask(p, "T-2");
  p.merge("epic/x", "task/T-2", "Merge T-2 into the epic");
  dropBranch(p, "T-2");
  await epicTask(p, "T-3");
  p.squash("task/T-3", "epic/x", "T-3 into the epic (#9)");
  p.git("fetch", "-q", "origin");
}

/** The finishing task FIN: started from the epic, the spec removed and committed, pushed. */
async function finishing(p: Promo): Promise<void> {
  p.git("checkout", "-q", "main");
  await file(p, "FIN");
  await p.ok("task", "start", "FIN", "--finish-epic");
  // The epic's items came by hand and a squash, so the review of the whole epic is the finishing task's: a class with one.
  await p.ok("task", "set", "FIN", "class", "T2");
  await p.ok("spec", "epic", "x", "--finish");
  p.git("add", "-A", SPEC);
  p.git("commit", "-q", "-m", "Finish epic x");
  await p.ok("task", "receipt", "FIN", "--stage", "review");
  p.git("push", "-q", "origin", "task/FIN");
}

/** FIN verified and consolidated, with a commit message: what is left is the ship. */
function readyToShip(p: Promo): void {
  p.rewriteState("FIN", (x) => `${x.replace(/^status: .*$/m, "status: ready").replace(/^knowledge_consolidated: .*$/m, "knowledge_consolidated: true").replace(/^route_evidence: .*\n/m, "")}`);
  p.write("msg.txt", "Finish epic x\n\nAll of it.\n");
  fs.appendFileSync(path.join(p.dir, ".git", "info", "exclude"), "msg.txt\n");
}

const landed = async (p: Promo): Promise<void> => {
  await builtEpic(p);
  await finishing(p);
  p.land("FIN");
};
const onCi = (p: Promo, ...argv: string[]): Promise<Run> => p.runOnRunner(p.clone(), "task", "promote", ...argv);
const all = (p: Promo): Promise<Run> => onCi(p, "--commit", p.rev("origin/staging"), "--all");

/** The branches a pull request was asked for, as `<base> <head>`. */
const opened = (p: Promo): string[] =>
  p.calls().split("\n").flatMap((c) => {
    const m = /^gh pr create --base (\S+) --head (\S+) /.exec(c);
    return m === null ? [] : [`${m[1]} ${m[2]}`];
  });

/** T-3's pull request into the epic, as the forge lists it for its branch. */
function forgeKnowsT3(p: Promo): void {
  const gh = p.stub.gh.bind(p.stub);
  p.stub.gh = (args) => {
    const line = args.join(" ");
    if (line.startsWith("pr list --head task/T-3 --state merged --json url,baseRefName")) return { code: 0, stdout: "epic/x\thttps://github.com/example/example/pull/9\t2026-12-01T00:00:00Z\n" };
    return gh(args);
  };
}

test("an epic goes from its tasks to main through staging alone", async (t) => {
  const p = Promo.copy(t);
  forgeKnowsT3(p);
  await builtEpic(p);

  // On the epic itself neither the finish nor the final pull request is offered.
  p.git("checkout", "-q", "-B", "epic/x", "origin/epic/x");
  const onEpic = await p.run("spec", "epic", "x", "--finish");
  assert.equal(onEpic.code, 1);
  has(onEpic.err, "on the staging flow epic/x reaches main through staging, as a task");
  assert.ok(fs.existsSync(path.join(p.dir, SPEC, "roadmap.md")), "the spec stays");

  p.git("checkout", "-q", "main");
  await file(p, "FIN");
  const started = await p.run("task", "start", "FIN", "--finish-epic");
  assert.equal(started.code, 0, started.all);
  has(started.err, "FIN finishes epic/x and goes into main through staging");
  assert.equal(p.rev("task/FIN"), p.rev("origin/epic/x"));
  assert.match(p.state("FIN"), /^base_branch: main$/m);
  assert.match(p.state("FIN"), /^finishes_epic: epic\/x$/m);

  // Its items did not all come by their route (T-3 was squashed): without a review in its route it cannot finish the epic.
  const unreviewed = await p.run("spec", "epic", "x", "--finish");
  assert.equal(unreviewed.code, 1, unreviewed.all);
  has(unreviewed.err, "Turning down human reviewers for each item does not turn down Jig's review");
  has(unreviewed.err, "jig task set FIN class T2");
  assert.ok(fs.existsSync(path.join(p.dir, SPEC, "roadmap.md")), "the spec stays");
  await p.ok("task", "set", "FIN", "class", "T2");

  // The spec is still there: it is a task of the epic so far.
  readyToShip(p);
  const early = await p.run("task", "ship", "FIN", "--message-file", "msg.txt");
  assert.equal(early.code, 1, early.all);
  has(early.err, "task/FIN carries work of epic/x and does not finish it");

  const fin = await p.run("spec", "epic", "x", "--finish");
  assert.equal(fin.code, 0, fin.all);
  has(fin.err, "jig task ship FIN --message-file <file>");
  await p.ok("task", "receipt", "FIN", "--stage", "review");
  has(await p.ok("spec", "done", "FIN"), "is removed here; nothing to check for FIN");
  const specShip = await p.run("spec", "ship", "x", "--message-file", "msg.txt");
  assert.equal(specShip.code, 1, specShip.all);
  has(specShip.err, "ship this branch with `jig task ship FIN --message-file <file>`");
  assert.deepEqual(opened(p), []);

  // Ship: into staging, the epic's merged task branches long gone.
  const ship = await p.run("task", "ship", "FIN", "--message-file", "msg.txt");
  assert.equal(ship.code, 0, ship.all);
  has(ship.out, "task ship: FIN finishes epic/x; it reaches main through staging, as one task");
  has(ship.out, "task(s) cut from epic/x are not in it: T-3");
  assert.deepEqual(opened(p), ["staging task/FIN"]);
  has(await p.ok("spec", "done", "FIN"), "is removed here; nothing to check for FIN");
  p.land("FIN");

  // CI, without a workspace: a task of the epic is refused by name and left out of --all; the finishing one is taken.
  const tested = p.rev("origin/staging");
  const runner = p.clone();
  const named = await p.runOnRunner(runner, "task", "promote", "--commit", tested, "T-3");
  assert.equal(named.code, 1, named.all);
  has(named.err, "T-3");
  assert.deepEqual(opened(p), ["staging task/FIN"]);
  const every = await p.runOnRunner(runner, "task", "promote", "--commit", tested, "--all");
  assert.equal(every.code, 0, every.all);
  has(every.out, "task promote: skipped T-3: ");
  has(every.out, "task promote: FIN: promoted");
  has(every.out, "1 promoted, 0 refused, 0 need a person");
  assert.deepEqual(opened(p), ["staging task/FIN", "main task/FIN"]);
});

test("a person promotes the finishing task from the checkout", async (t) => {
  const p = Promo.copy(t);
  await landed(p);
  const r = await p.run("task", "promote", "FIN");
  assert.equal(r.code, 0, r.all);
  assert.deepEqual(opened(p), ["main task/FIN"]);
  lacks(r.all, "warning");
});

test("a fix made in the finishing task after the test is tested before it is promoted", async (t) => {
  const p = Promo.copy(t);
  await landed(p);
  p.commit("T-2.txt", "fixed", "Fix what the test found");
  p.git("push", "-q", "origin", "task/FIN");
  const before = await p.run("task", "promote", "FIN");
  assert.equal(before.code, 1, before.all);
  has(before.err, "Fix what the test found");
  p.land("FIN");
  const r = await p.run("task", "promote", "FIN");
  assert.equal(r.code, 0, r.all);
});

test("a fix merged into the epic after the test keeps the finishing task back", async (t) => {
  const p = Promo.copy(t);
  await landed(p);
  p.colleague("epic/x", "late.txt", "late fix");
  const r = await p.run("task", "promote", "FIN");
  assert.equal(r.code, 1, r.all);
  has(r.err, "task/FIN finishes epic/x, which has commits it does not have. Merge origin/epic/x into it");
  const every = await all(p);
  assert.equal(every.code, 0, every.all);
  has(every.out, "skipped FIN: task/FIN finishes epic/x, which has commits it does not have");
  p.git("merge", "-q", "--no-edit", "origin/epic/x");
  p.land("FIN");
  const again = await p.run("task", "promote", "FIN");
  assert.equal(again.code, 0, again.all);
});

for (const where of ["the epic", "a task of the epic", "the finishing branch"] as const) {
  test(`staging merged into ${where} is refused at ship and at promote`, async (t) => {
    const p = Promo.copy(t);
    cutEpic(p);
    p.colleague("staging", "untested.txt", "another's work");
    await epicTask(p, "T-2");
    if (where === "a task of the epic") p.git("merge", "-q", "--no-edit", "origin/staging");
    p.git("push", "-q", "origin", "task/T-2");
    p.merge("epic/x", "task/T-2", "Merge T-2 into the epic");
    if (where === "the epic") p.merge("epic/x", "origin/staging", "Merge staging");
    dropBranch(p, "T-2");
    await finishing(p);
    if (where === "the finishing branch") p.git("merge", "-q", "--no-edit", "origin/staging");
    p.git("push", "-q", "origin", "task/FIN");
    readyToShip(p);
    // What merged staging in changed the diff the review read: it is read again.
    await p.ok("task", "receipt", "FIN", "--stage", "review");
    const ship = await p.run("task", "ship", "FIN", "--message-file", "msg.txt");
    assert.equal(ship.code, 1, ship.all);
    has(ship.err, "through a merge of staging into the branch");
    p.land("FIN");
    const r = await onCi(p, "FIN");
    assert.equal(r.code, 1, r.all);
    has(r.err, "a merge of staging");
    assert.deepEqual(opened(p), []);
  });
}

test("a task cut from the epic that staging got on its own is not promoted alone", async (t) => {
  const p = Promo.copy(t);
  await builtEpic(p);
  // As a pipeline that lands every task branch would: cut from the epic's latest commit, so it has all of the epic.
  await epicTask(p, "T-4");
  p.land("T-4");
  const named = await onCi(p, "T-4");
  assert.equal(named.code, 1, named.all);
  has(named.err, "task/T-4 carries work of epic/x and does not finish it");
  const every = await p.runOnRunner(path.join(p.root, "runner"), "task", "promote", "--commit", p.rev("origin/staging"), "--all");
  assert.equal(every.code, 0, every.all);
  has(every.out, "skipped T-4: it carries work of epic/x, which reaches main with that branch\n");
  assert.deepEqual(opened(p), []);
});

/** T-5, an ordinary task on staging, merged into the epic because the epic needs it. */
async function dependency(p: Promo): Promise<void> {
  await builtEpic(p);
  await p.task("T-5", "five.txt", "work of T-5");
  p.land("T-5");
  p.merge("epic/x", "task/T-5", "Merge T-5 into the epic");
}

test("a task merged into the epic as a dependency is still promoted by its name on CI", async (t) => {
  const p = Promo.copy(t);
  await dependency(p);
  const r = await onCi(p, "T-5");
  assert.equal(r.code, 0, r.all);
  assert.deepEqual(opened(p), ["main task/T-5"]);
});

test("a task is not promoted on CI when the forge cannot say whether an open epic has it", async (t) => {
  const p = Promo.copy(t);
  await dependency(p);
  p.stub.mergedFail = true;
  const r = await onCi(p, "T-5");
  assert.equal(r.code, 1, r.all);
  has(r.err, "the forge could not say whether task/T-5 belongs to it");
  assert.deepEqual(opened(p), []);
  // Its own checkout records its base, and asks nobody.
  const here = await p.run("task", "promote", "T-5");
  assert.equal(here.code, 0, here.all);
});

test("a promotion that cannot fetch the epics is refused", async (t) => {
  const p = Promo.copy(t);
  await landed(p);
  const hook: GitHook = (args, opts, real) => (args.some((a) => a.includes("epic/*")) ? gitFailsOn("fetch")(args, opts, real) : undefined);
  const r = await p.runHooked(hook, "task", "promote", "FIN");
  assert.equal(r.code, 1, r.all);
  has(r.err, "could not fetch the epic branches from origin, so whether FIN belongs to one cannot be told");
  assert.deepEqual(opened(p), []);
});

test("a release epic is promoted with a warning when its notes do not describe all of main", async (t) => {
  const p = Promo.copy(t);
  await builtEpic(p);
  await finishing(p);
  p.commit("VERSION", "1.1.0", `Raise the version\n\nRelease-Notes-Through: ${p.rev("origin/main")}`);
  p.land("FIN");
  const clean = await p.run("task", "promote", "FIN");
  assert.equal(clean.code, 0, clean.all);
  lacks(clean.out, "the release notes do not describe");
  p.colleague("main", "other.txt", "another promotion");
  const r = await p.run("task", "promote", "FIN");
  assert.equal(r.code, 0, r.all);
  has(r.out, "warning: the release notes do not describe all of main: 1 commit(s) reached the base after");
  has(p.stub.createBody ?? "", "The release notes do not describe all of main");
});

test("start --finish-epic says what it needs", async (t) => {
  const p = Promo.copy(t);
  cutEpic(p);
  await p.ok("task", "new", "FIN");
  const noSpec = await p.run("task", "start", "FIN", "--finish-epic");
  assert.equal(noSpec.code, 1);
  has(noSpec.err, "--finish-epic needs the spec whose epic FIN finishes");
  p.cfgSet("git.flow", "direct");
  p.commitAll("The direct flow");
  fs.writeFileSync(path.join(taskDir(p.dir, "FIN"), "task.md"), `# FIN\n\nSpec: ${SPEC}/\n\n## Goal\n\nFinish.\n`);
  // On the direct flow the task holds the review of the whole epic, and `jig spec ship` ships the epic from its branch.
  const direct = await p.run("task", "start", "FIN", "--finish-epic");
  assert.equal(direct.code, 0, direct.all);
  has(direct.err, "jig spec ship x");
  assert.match(p.state("FIN"), /^finishes_epic: epic\/x$/m);
});

test("an ordinary task that merged a task of the epic does not take part of the epic along", async (t) => {
  const p = Promo.copy(t);
  cutEpic(p);
  p.colleague("epic/x", "e1.txt", "the epic's own");
  await epicTask(p, "T-2");
  p.colleague("epic/x", "e2.txt", "the epic moves on");
  await p.task("T-6", "six.txt", "work of T-6");
  p.git("merge", "-q", "--no-ff", "-m", "Merge T-2", "task/T-2");
  p.land("T-6");
  const r = await p.run("task", "promote", "T-6");
  assert.equal(r.code, 1, r.all);
  has(r.err, "task/T-6 carries work of epic/x and does not finish it");
  const every = await all(p);
  has(every.out, "skipped T-6: it carries work of epic/x");
  assert.deepEqual(opened(p), []);
});

test("an epic that a squash brought to main holds nobody back", async (t) => {
  const p = Promo.copy(t);
  await landed(p);
  p.squash("task/FIN", "main", "Epic x (#20)");
  await p.task("T-5", "five.txt", "work of T-5");
  p.land("T-5");
  p.stub.mergedFail = true;
  const r = await onCi(p, "T-5");
  assert.equal(r.code, 0, r.all);
  // Merged into the epic too late for its finishing task: its name is the way to main.
  p.merge("epic/x", "task/T-5", "Merge T-5 too late");
  const late = await p.runOnRunner(path.join(p.root, "runner"), "task", "promote", "T-5");
  assert.equal(late.code, 0, late.all);
});

test("a task filed here and started elsewhere is asked of the forge, as on CI", async (t) => {
  const p = Promo.copy(t);
  forgeKnowsT3(p);
  cutEpic(p);
  await epicTask(p, "T-3");
  p.squash("task/T-3", "epic/x", "T-3 into the epic (#9)");
  p.land("T-3");
  p.rewriteState("T-3", (x) => x.replace(/^(branch|base_commit|base_branch): .*\n/gm, ""));
  const r = await p.run("task", "promote", "T-3");
  assert.equal(r.code, 1, r.all);
  has(r.err, "task/T-3 is a task of epic/x: its pull request goes there");
  assert.deepEqual(opened(p), []);
});

for (const key of ["git.flow", "git.staging_branch"] as const) {
  test(`an epic that changes ${key} does not go to main past staging`, async (t) => {
    const p = Promo.copy(t);
    cutEpic(p);
    await epicTask(p, "T-2");
    p.cfgSet(key, key === "git.flow" ? "direct" : "qa");
    p.commitAll("Change the flow");
    p.merge("epic/x", "task/T-2", "Merge T-2 into the epic");
    p.write("msg.txt", "Finish\n");
    if (key === "git.flow") {
      p.git("checkout", "-q", "-B", "epic/x", "origin/epic/x");
      const r = await p.run("spec", "epic", "x", "--finish");
      assert.equal(r.code, 1, r.all);
      has(r.err, "epic/x has git.flow: direct, and main has staging. Change the git flow in a task of its own");
      p.git("rm", "-rq", SPEC);
      const ship = await p.run("spec", "ship", "x", "--message-file", "msg.txt");
      assert.equal(ship.code, 1, ship.all);
      has(ship.err, "epic/x has git.flow: direct, and main has staging");
    } else {
      await finishing(p);
      readyToShip(p);
      await p.ok("task", "receipt", "FIN", "--stage", "review");
      const ship = await p.run("task", "ship", "FIN", "--message-file", "msg.txt");
      assert.equal(ship.code, 1, ship.all);
      has(ship.err, "FIN carries epic/x and changes the git flow, which would take the epic past staging");
    }
    assert.deepEqual(opened(p), []);
  });
}
