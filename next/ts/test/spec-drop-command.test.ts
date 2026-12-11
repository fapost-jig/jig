// `jig spec drop <task-id>` in its text form, as `jig task abandon` runs it: the roadmap item of an abandoned task is
// closed with why in its text, on `spec/<id>`, and refused where the edit would never ship
// (adr-20261029-an-abandoned-task-says-why-and-its-roadmap-item-follows). Moved from v0.51.2 tests/spec.t.sh (task
// bash-tests-to-ts-4). `jig task abandon` prints the nested drop's words on its stdout and, when the drop fails, on stderr.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { PINNED_DAY, both, commitAll, head } from "./fixture-helpers.ts";
import { dropProject, fileTask, spec, tracked } from "./spec-cmd-helpers.ts";
import { git, jigTask, localConfig, ok, readFile, state, writeFile } from "./task-helpers.ts";

const ROADMAP = ".ai/specs/alpha/roadmap.md";
const TAB = "\t";

/** `spec_drop_fixture` with the spec committed (the bash tests' `git add -A && git commit -qm spec`). */
async function committed(t: { after(fn: () => void): void }): Promise<string> {
  const dir = await dropProject(t);
  commitAll(dir, "spec");
  return dir;
}

const abandon = (dir: string, reason = "gone", ...more: string[]) => jigTask(dir, ["abandon", "T-1", "--reason", reason, ...more]);

describe("spec drop: the task and the roadmap it names", () => {
  test("a live task is refused and its item is left alone", async (t) => {
    const dir = await dropProject(t);
    const r = await spec(dir, ["drop", "T-1"]);
    assert.equal(r.code, 1);
    assert.ok(r.err.includes("spec drop: T-1 is active; abandon it first: jig task abandon T-1 --reason <text>"), r.err);
    assert.ok(readFile(dir, ROADMAP).includes("- [ ] `T-1`"), "a live task's item was changed");
  });

  test("the item closes after its last line with the reason, a wave naming it by title still does, and a second run finds it closed", async (t) => {
    const dir = await dropProject(t);
    const r = await abandon(dir, "lives in monitoring");
    assert.equal(r.code, 0, r.err);
    assert.ok(r.out.includes("spec drop: T-1 closed in .ai/specs/alpha/roadmap.md"), r.out);
    // The edit is jig's, so it is made on the spec's own branch, never on the default one; at agent.git none committing it
    // is the person's.
    assert.ok(r.out.includes("spec drop: switched to spec/alpha"), r.out);
    assert.ok(
      r.out.includes("spec drop: agent.git is none in this clone; commit .ai/specs/alpha/roadmap.md on spec/alpha and open its pull request yourself"),
      r.out,
    );
    const text = readFile(dir, ROADMAP);
    assert.ok(text.includes("\n- [x] `T-1` — Sentry reporting (after: `T-0`)\n"), text);
    assert.ok(text.includes(`\n  wired to the error handler — dropped (${PINNED_DAY}): lives in monitoring\n`), text);
    assert.ok(text.includes("\n- [ ] `T-2` — other thing\n"), text);

    const plan = await spec(dir, ["plan", "alpha", "--phase", "1", "--format", "tsv"]);
    assert.equal(plan.code, 0, plan.err);
    assert.ok(!plan.out.includes("problem"), plan.out);
    assert.ok(plan.out.includes(`item${TAB}1${TAB}T-1${TAB}abandoned${TAB}roadmap${TAB}`), plan.out);
    // A closed item counts as done: the why is in its text.
    const list = await spec(dir, ["list"]);
    assert.ok(list.out.includes("roadmap 1/2 done, 1 filed"), list.out);

    // Run again: nothing left to rewrite.
    const again = await spec(dir, ["drop", "T-1"]);
    assert.equal(again.code, 0, again.err);
    assert.ok(both(again).includes("spec drop: T-1 already closed in .ai/specs/alpha/roadmap.md"), both(again));
  });

  test("a spec with no roadmap yet is not an error, and spec remove --abandon-unstarted goes through", async (t) => {
    const dir = await dropProject(t);
    fs.rmSync(path.join(dir, ROADMAP));
    const r = await abandon(dir, "gone");
    assert.equal(r.code, 0, r.err);
    assert.ok(r.out.includes("spec drop: .ai/specs/alpha/ has no roadmap.md here; nothing to rewrite"), r.out);
    await fileTask(dir, "T-2", "Spec: .ai/specs/alpha/");
    const rm = await spec(dir, ["remove", "alpha", "--abandon-unstarted"]);
    assert.equal(rm.code, 0, rm.err);
    assert.ok(both(rm).includes("abandoned      T-2 (not started)"), both(rm));
    assert.ok(state(dir, "T-2").includes("abandoned_reason: spec alpha removed"));
  });

  test("an item naming no such task is not an error and the branch is not changed for nothing", async (t) => {
    const dir = await dropProject(t);
    writeFile(dir, ROADMAP, "- [ ] `T-2` — other thing\n");
    const r = await abandon(dir, "gone");
    assert.equal(r.code, 0, r.err);
    assert.ok(r.out.includes("spec drop: no item in .ai/specs/alpha/roadmap.md names T-1; nothing to rewrite"), r.out);
    assert.equal(head(dir), "main");
  });
});

describe("spec drop: where the edit may be made", () => {
  test("an abandon in a phase run's task branch leaves the item to the coordinator, which holds the wave and the close until it drops it", async (t) => {
    const dir = await committed(t);
    await ok(dir, ["task", "start", "T-1"]);
    await ok(dir, ["task", "autopilot", "T-1", "start", "--phase", "alpha/1"]);
    const r = await abandon(dir, "moved", "--moved-to", "../mon#T-9");
    assert.equal(r.code, 0, r.err);
    assert.ok(r.out.includes("the coordinator rewrites its roadmap item after the merge, in the epic checkout: jig spec drop T-1"), r.out);
    assert.ok(readFile(dir, ROADMAP).includes("- [ ] `T-1`"), "the roadmap was changed in a phase run's task branch");
    assert.equal((await spec(dir, ["drop", "T-1"])).code, 3);

    // Until the item is closed it is not done: an abandoned task never counts as merged.
    const plan = await spec(dir, ["plan", "alpha", "--phase", "1", "--format", "tsv"]);
    assert.ok(plan.out.includes(`item${TAB}1${TAB}T-1${TAB}abandoned${TAB}no${TAB}`), plan.out);
    assert.ok(plan.out.includes(`${TAB}abandoned${TAB}Sentry reporting`), plan.out);
    const close = await spec(dir, ["close", "alpha"]);
    assert.equal(close.code, 1);
    assert.ok(both(close).includes("item: `T-1` — Sentry reporting"), both(close));

    // The coordinator, in its own checkout, closes it.
    git(dir, "checkout", "-q", "main");
    const drop = await spec(dir, ["drop", "T-1"]);
    assert.equal(drop.code, 0, drop.err);
    assert.ok(readFile(dir, ROADMAP).includes(`wired to the error handler — moved to ../mon#T-9 (${PINNED_DAY}): moved\n`), readFile(dir, ROADMAP));
  });

  test("on the task's own branch the edit would never reach the base, so the item waits for a checkout of the base", async (t) => {
    const dir = await committed(t);
    await ok(dir, ["task", "start", "T-1"]);
    const r = await abandon(dir);
    assert.equal(r.code, 0, r.err);
    assert.ok(
      r.out.includes("spec drop: T-1 is checked out here on its own branch, which never ships; run jig spec drop T-1 in a checkout of main"),
      r.out,
    );
    assert.ok(readFile(dir, ROADMAP).includes("- [ ] `T-1`"), "the roadmap was changed on the task's own branch");
    git(dir, "checkout", "-q", "main");
    const drop = await spec(dir, ["drop", "T-1"]);
    assert.equal(drop.code, 0, drop.err);
    assert.ok(drop.out.includes("spec drop: T-1 closed in .ai/specs/alpha/roadmap.md"), drop.out);
  });

  test("off the task's base and its spec branch the item waits for a checkout of one of them", async (t) => {
    const dir = await committed(t);
    git(dir, "checkout", "-q", "-b", "elsewhere");
    const r = await abandon(dir);
    assert.equal(r.code, 0, r.err);
    assert.ok(
      r.out.includes("spec drop: T-1 lands on main through spec/alpha, and neither is checked out here; run jig spec drop T-1 on main or on spec/alpha"),
      r.out,
    );
    assert.ok(readFile(dir, ROADMAP).includes("- [ ] `T-1`"), "the roadmap was changed off the task's base");
    assert.equal(head(dir), "elsewhere");
  });

  test("on an epic it names the commit to make there", async (t) => {
    const dir = await dropProject(t);
    writeFile(dir, ROADMAP, `Destination: done.\n\nEpic: epic/alpha\n\n${readFile(dir, ROADMAP)}`);
    commitAll(dir, "spec");
    git(dir, "checkout", "-q", "-b", "epic/alpha");
    const r = await abandon(dir);
    assert.equal(r.code, 0, r.err);
    assert.ok(r.out.includes("spec drop: commit .ai/specs/alpha/roadmap.md on epic/alpha now, as the checkmarks of a phase run are"), r.out);
    assert.equal(head(dir), "epic/alpha");
  });

  test("a project on one branch records the base as the task's branch, which is not its own: the drop goes ahead", async (t) => {
    const dir = await dropProject(t);
    const config = fs.readFileSync(path.join(dir, ".ai/config.yaml"), "utf8");
    fs.writeFileSync(path.join(dir, ".ai/config.yaml"), `${config.replace(/^git\.branch_per_task:.*\n/m, "")}git.branch_per_task: false\n`);
    commitAll(dir, "spec");
    await ok(dir, ["task", "start", "T-1"]);
    assert.ok(state(dir, "T-1").includes("branch: main"));
    const r = await abandon(dir);
    assert.equal(r.code, 0, r.err);
    assert.ok(!r.out.includes("on its own branch"), r.out);
    assert.ok(r.out.includes("spec drop: switched to spec/alpha"), r.out);
    assert.ok(readFile(dir, ROADMAP).includes("- [x] `T-1`"), "T-1's item was not closed");
  });

  test("a dirty tree on the default branch is refused and nothing moves", async (t) => {
    const dir = await committed(t);
    fs.appendFileSync(path.join(dir, ".ai/specs/alpha/spec.md"), "more\n");
    const r = await abandon(dir);
    assert.equal(r.code, 1);
    assert.ok(both(r).includes("spec drop: uncommitted changes in the working tree"), both(r));
    assert.ok(both(r).includes("task abandon: T-1 is abandoned, but its roadmap item was not rewritten"), both(r));
    assert.equal(head(dir), "main");
    assert.ok(readFile(dir, ROADMAP).includes("- [ ] `T-1`"), "the roadmap was changed on a dirty default branch");
  });
});

describe("spec drop: the spec's own branch", () => {
  test("on the default branch the edit is committed on spec/<id> and main stays clean, so the next task starts", async (t) => {
    const dir = await committed(t);
    localConfig(dir, "agent.git: commit");
    const r = await abandon(dir, "lives in monitoring");
    assert.equal(r.code, 0, r.err);
    assert.ok(r.out.includes("spec drop: switched to spec/alpha"), r.out);
    assert.ok(r.out.includes("spec drop: T-1 closed in .ai/specs/alpha/roadmap.md"), r.out);
    assert.ok(r.out.includes("on spec/alpha; land it with jig spec ship alpha --message-file <file>"), r.out);
    assert.equal(head(dir), "spec/alpha");
    assert.equal(tracked(dir), "");
    assert.ok(git(dir, "show", `main:${ROADMAP}`).includes("- [ ] `T-1`"), "the default branch's roadmap was changed");
    assert.ok(git(dir, "show", `HEAD:${ROADMAP}`).includes("- [x] `T-1`"), "the edit was not committed on spec/alpha");
    assert.equal(git(dir, "log", "-1", "--format=%s").trim(), "Close T-1 in the roadmap of alpha");
    assert.equal(git(dir, "diff", "--name-only", "main", "HEAD").trim().split("\n").length, 1);

    // The next task is not refused by what the abandon left behind.
    await ok(dir, ["task", "new", "T-3"]);
    const start = await jigTask(dir, ["start", "T-3"]);
    assert.equal(start.code, 0, start.err);
    assert.ok(both(start).includes("task/T-3"), both(start));
  });

  test("on spec/<id> the drop is accepted and made in place", async (t) => {
    const dir = await committed(t);
    git(dir, "checkout", "-q", "-b", "spec/alpha");
    localConfig(dir, "agent.git: commit");
    assert.equal((await spec(dir, ["drop", "T-1"])).code, 1);
    const r = await abandon(dir);
    assert.equal(r.code, 0, r.err);
    assert.ok(!r.out.includes("switched to"), r.out);
    assert.ok(r.out.includes("spec drop: T-1 closed in .ai/specs/alpha/roadmap.md"), r.out);
    assert.ok(r.out.includes("on spec/alpha; land it with jig spec ship alpha --message-file <file>"), r.out);
    assert.equal(head(dir), "spec/alpha");
    assert.equal(tracked(dir), "");
  });

  test("a spec/<id> left by an earlier session is reused, and edits it already holds are not committed by jig", async (t) => {
    const dir = await committed(t);
    git(dir, "checkout", "-q", "-b", "spec/alpha");
    fs.appendFileSync(path.join(dir, ROADMAP), "- [ ] `T-4` — more\n");
    git(dir, "commit", "-qam", "more");
    git(dir, "checkout", "-q", "main");
    localConfig(dir, "agent.git: commit");
    const r = await abandon(dir);
    assert.equal(r.code, 0, r.err);
    assert.ok(r.out.includes("spec drop: switched to spec/alpha"), r.out);
    assert.equal(git(dir, "log", "-1", "--format=%s").trim(), "Close T-1 in the roadmap of alpha");
    assert.ok(readFile(dir, ROADMAP).includes("- [ ] `T-4`"), "the existing spec/alpha was not reused");

    await fileTask(dir, "T-5", "Spec: .ai/specs/alpha/ — Phase 1");
    fs.appendFileSync(path.join(dir, ROADMAP), "- [ ] `T-5` — five\n");
    const five = await jigTask(dir, ["abandon", "T-5", "--reason", "gone too"]);
    assert.equal(five.code, 0, five.err);
    assert.ok(
      five.out.includes(
        "spec drop: .ai/specs/alpha/roadmap.md holds changes not committed on spec/alpha yet; land them together with jig spec ship alpha --message-file <file>",
      ),
      five.out,
    );
    assert.equal(git(dir, "log", "-1", "--format=%s").trim(), "Close T-1 in the roadmap of alpha");
    assert.ok(readFile(dir, ROADMAP).includes("- [x] `T-5`"), "T-5's item was not closed");
  });

  test("a spec branch that is all in main already is moved there first, and the item closes", async (t) => {
    const dir = await dropProject(t);
    writeFile(dir, ROADMAP, "- [ ] `T-2` — other thing\n");
    commitAll(dir, "spec");
    git(dir, "branch", "spec/alpha");
    fs.appendFileSync(path.join(dir, ROADMAP), "- [ ] `T-1` — Sentry reporting\n");
    git(dir, "commit", "-qam", "file T-1");
    const r = await abandon(dir);
    assert.equal(r.code, 0, r.err);
    assert.ok(r.out.includes("spec drop: spec/alpha is all in main already; moved it there"), r.out);
    assert.ok(r.out.includes("spec drop: switched to spec/alpha"), r.out);
    assert.equal(head(dir), "spec/alpha");
    assert.ok(readFile(dir, ROADMAP).includes("- [x] `T-1`"), "T-1's item was not closed");
  });

  /** spec/alpha with work of its own and cut before main filed T-1. */
  async function stale(t: { after(fn: () => void): void }): Promise<string> {
    const dir = await dropProject(t);
    writeFile(dir, ROADMAP, "- [ ] `T-2` — other thing\n");
    commitAll(dir, "spec");
    git(dir, "switch", "--quiet", "-c", "spec/alpha");
    fs.appendFileSync(path.join(dir, ".ai/specs/alpha/spec.md"), "own\n");
    git(dir, "commit", "-qam", "own work");
    git(dir, "switch", "--quiet", "main");
    fs.appendFileSync(path.join(dir, ROADMAP), "- [ ] `T-1` — Sentry reporting\n");
    git(dir, "commit", "-qam", "file T-1");
    return dir;
  }

  test("a stale spec branch with work of its own closes nothing where jig may not take main in: it switches back and says what to merge", async (t) => {
    const dir = await stale(t);
    const r = await abandon(dir);
    assert.equal(r.code, 0, r.err);
    assert.ok(r.out.includes("spec drop: main changed .ai/specs/alpha/ after spec/alpha was cut"), r.out);
    assert.ok(
      r.out.includes("spec drop: spec/alpha does not name T-1, main does; switched back to main. Merge main into spec/alpha, then run jig spec drop T-1 again"),
      r.out,
    );
    assert.equal(head(dir), "main");
    assert.equal(tracked(dir), "");
  });

  test("the same branch where jig may commit: main is taken in and the item closes", async (t) => {
    const dir = await stale(t);
    localConfig(dir, "agent.git: commit");
    const r = await abandon(dir);
    assert.equal(r.code, 0, r.err);
    assert.ok(r.out.includes("spec drop: took main into spec/alpha"), r.out);
    assert.equal(head(dir), "spec/alpha");
    assert.equal(git(dir, "log", "-1", "--format=%s").trim(), "Close T-1 in the roadmap of alpha");
    assert.equal(git(dir, "log", "-1", "--skip=1", "--format=%s").trim(), "Take main into spec/alpha");
    assert.ok(readFile(dir, ROADMAP).includes("- [x] `T-1`"), "T-1's item was not closed");
  });
});

describe("spec remove --abandon-unstarted", () => {
  test("it abandons without rewriting a roadmap or switching a branch under the spec it takes away", async (t) => {
    const dir = await committed(t);
    localConfig(dir, "agent.git: commit");
    const r = await spec(dir, ["remove", "alpha", "--abandon-unstarted"]);
    assert.equal(r.code, 0, r.err);
    assert.ok(both(r).includes("abandoned      T-1 (not started)"), both(r));
    assert.equal(head(dir), "main");
    assert.ok(!fs.existsSync(path.join(dir, ".ai/specs/alpha")), "the spec was not moved");
    assert.equal(git(dir, "branch", "--list", "spec/*").trim(), "");
  });
});
