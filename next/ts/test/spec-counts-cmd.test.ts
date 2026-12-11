// The counts of a roadmap by section (core/spec/roadmap.ts `phaseCounts`, `spec_phase_counts`), and what `jig spec
// list`, `jig spec plan` and `jig spec close` say of an item whose task is known to have merged: closed, seen merged by
// the newest housekeeping run, or purged as merged (core/spec/project.ts `mergedTaskWhy`, `spec_merged_task_ids`).
// Moved from v0.51.2 tests/spec.t.sh (the "spec_phase_counts / spec_phase_rows" and "done from task state" sections;
// task bash-tests-to-ts-4). The counts are asserted on their own, with no bash to compare with.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { phaseCounts } from "../src/core/spec/roadmap.ts";
import { both, noSymlinks } from "./fixture-helpers.ts";
import { fixtureTask, writeSpec } from "./spec-epic-helpers.ts";
import { git, jig, ok, taskProject, writeFile } from "./task-helpers.ts";
import type { TestCtx } from "./task-helpers.ts";

const TAB = "\t";
const bytes = (s: string): string => Buffer.from(s, "utf8").toString("latin1");
const text = (s: string): string => Buffer.from(s, "latin1").toString("utf8");

// A roadmap with a preamble item, a non-phase "## Waves" section (plus a numbered list, never counted) and two phases.
const MIXED = [
  "- [ ] `T-0` - preamble filed item",
  "- [ ] plain preamble item",
  "",
  "## Waves",
  "1. Wave one",
  "2. Wave two",
  "",
  "- [ ] `T-9` - waves section filed item",
  "- [x] waves done item",
  "",
  "## Phase 1 — Design",
  "- [x] `T-1` - phase1 done task",
  "- [ ] fog: uncertain direction",
  "",
  "## Phase 2 — Build",
  "- [ ] `T-2` - phase2 filed task",
  "- [x] plain phase2 done item",
  "",
].join("\n");

// The roadmap counted by section: a `## Phase <n> — <title>` heading opens a phase, listed even with no items; every
// other `##` section, and anything before the first heading, is counted under `-` and listed only when it has items.
function counts(roadmap: string): string[] {
  return phaseCounts(bytes(roadmap), new Set(), false).map((r) => {
    assert.equal(r.kind, "phase");
    return r.kind === "phase" ? text([r.phase, r.title, r.done, r.total, r.filed, r.fog].join(TAB)) : "";
  });
}

test("the counts of a roadmap are by section: the preamble, a non-phase section and each phase", () => {
  assert.deepEqual(counts(MIXED), [
    ["-", "-", 0, 2, 1, 0].join(TAB),
    ["-", "Waves", 1, 2, 1, 0].join(TAB),
    ["1", "Design", 1, 2, 0, 1].join(TAB),
    ["2", "Build", 1, 2, 1, 0].join(TAB),
  ]);
  // A phase with no items is listed; a section that is no phase and has none is not, nor is an empty preamble.
  assert.deepEqual(counts("## Phase 1 — Empty\n\n## Notes\n"), [["1", "Empty", 0, 0, 0, 0].join(TAB)]);
});

/** A project with the given specs written straight into it. */
function project(t: TestCtx, config?: string): string {
  return taskProject(t, config);
}

test("`spec list` sums every section of a roadmap that mixes phases and non-phase sections", async (t) => {
  const dir = project(t);
  writeSpec(dir, "mixed", MIXED, "# Mixed Sections\n\nBody text.\n");
  const r = await jig(dir, ["spec", "list"]);
  assert.equal(r.code, 0);
  // done=0+1+1+1=3, total=2+2+2+2=8, filed=1+1+0+1=3, fog=0+0+1+0=1.
  assert.equal(both(r).trimEnd(), "mixed   Mixed Sections   roadmap 3/8 done, 3 filed, fog 1");
});

// An unchecked item counts done once its task is known to have merged — closed, or seen merged by the newest
// housekeeping run — the rule `spec plan` reads, so a phase run's progress shows before the coordinator's checkmarks
// reach the epic's remote. Ids are compared as strings: `a.b` closed says nothing of `axb`.

/** A spec with one item of every kind the rule tells apart, and the task state behind them. */
function mergedProject(t: TestCtx): string {
  const dir = project(t);
  writeSpec(
    dir,
    "merged",
    [
      "## Phase 1 — One",
      "",
      "- [x] `t-1` — checked",
      "- [ ] `t-2` — closed, unchecked",
      "- [ ] `t-3` — merged by housekeeping, unchecked",
      "- [ ] `t-4` — filed, still active",
      "- [ ] `axb` — filed, a dotted id closed elsewhere",
      "",
    ].join("\n"),
    "# Merged\n",
  );
  fixtureTask(dir, "t-2", "task/t-2", "consolidated");
  fixtureTask(dir, "t-4", "task/t-4", "active");
  fixtureTask(dir, "a.b", "task/a.b", "consolidated");
  writeFile(
    dir,
    ".ai/runtime/housekeeping.log",
    "--- run 2026-09-21T10:00:00Z forge=none\n2026-09-21T10:00:01Z task=t-3 status=ready remote=merged via=ancestry action=preserve\n",
  );
  return dir;
}

const MERGED_LINE = "merged   Merged   roadmap 3/5 done, 2 filed, fog 0, 2 merged but unchecked";

test("an item counts done when its task is closed or the newest housekeeping run saw it merged, as text and as json", async (t) => {
  const dir = mergedProject(t);
  const list = await jig(dir, ["spec", "list"]);
  assert.equal(list.code, 0);
  assert.equal(both(list).trimEnd(), MERGED_LINE);

  const json = await jig(dir, ["spec", "list", "--json"]);
  assert.equal(json.code, 0, json.err);
  assert.ok(json.out.includes('"progress":{"done":3,"total":5,"filed":2,"fog":0}'));
  assert.ok(json.out.includes('"text":"`t-1` — checked","checked":true,"done":true,"task":"t-1","fog":false}'));
  assert.ok(json.out.includes('"text":"`t-2` — closed, unchecked","checked":false,"done":true,"task":"t-2","fog":false}'));
  assert.ok(json.out.includes('"text":"`t-3` — merged by housekeeping, unchecked","checked":false,"done":true,"task":"t-3","fog":false}'));
  assert.ok(json.out.includes('"text":"`t-4` — filed, still active","checked":false,"done":false,"task":"t-4","fog":false}'));
  assert.ok(json.out.includes('"text":"`axb` — filed, a dotted id closed elsewhere","checked":false,"done":false,"task":"axb","fog":false}'));

  // The lifecycle still reads the checkboxes: a spec whose last items merged but are unchecked is not complete, and
  // closing it still names them as leftovers.
  const close = await jig(dir, ["spec", "close", "merged"]);
  assert.ok(both(close).includes("t-2"));
  assert.ok(fs.statSync(path.join(dir, ".ai/specs/merged")).isDirectory());
});

// In a `--worktree` checkout the tasks directory is a link to the owner's: the closed tasks behind it count all the
// same, for the counts and for `spec plan`.
test("closed tasks count through a linked workspace, for `spec list` and `spec plan`", noSymlinks, async (t) => {
  const dir = mergedProject(t);
  const owner = `${dir}.owner-tasks`;
  t.after(() => fs.rmSync(owner, { recursive: true, force: true }));
  fs.renameSync(path.join(dir, ".ai/workspace/tasks"), owner);
  fs.symlinkSync(owner, path.join(dir, ".ai/workspace/tasks"), "dir");
  const list = await jig(dir, ["spec", "list"]);
  assert.equal(list.code, 0);
  assert.equal(both(list).trimEnd(), MERGED_LINE);
  fs.appendFileSync(path.join(dir, ".ai/specs/merged/roadmap.md"), "\n## Waves\n\n1. `t-2`\n");
  const plan = await jig(dir, ["spec", "plan", "merged", "--phase", "1", "--format", "tsv"]);
  assert.equal(plan.code, 0, plan.err);
  assert.ok(both(plan).includes(["item", "1", "t-2", "consolidated", "closed", ""].join(TAB)));
});

// housekeeping purges a merged task's workspace at once, so a later run no longer lists it: the purge line, kept for the
// whole history of the log, is what still says it merged — unless a workspace of that name exists again (a reused id).
function purgedProject(t: TestCtx): string {
  const dir = project(t);
  writeSpec(
    dir,
    "purged",
    "## Phase 1 — One\n\n- [ ] `t-1` — purged after its merge\n- [ ] `t-2` — purged unmerged\n- [ ] `t-3` — merged, id reused by a live task\n",
    "# Purged\n",
  );
  fixtureTask(dir, "t-3", "task/t-3", "active");
  writeFile(
    dir,
    ".ai/runtime/housekeeping.log",
    [
      "--- run 2026-11-18T14:00:00Z forge=github",
      "2026-11-18T14:40:30Z task=t-1 status=consolidated remote=merged via=forge action=purge dest=x class=T3 created=2026-11-17 consolidated=true",
      "2026-11-18T14:40:31Z task=t-2 status=active remote=open via=forge action=purge dest=x class=T3 created=2026-11-17 consolidated=false",
      "2026-11-18T14:40:32Z task=t-3 status=consolidated remote=merged via=forge action=purge dest=x class=T3 created=2026-11-17 consolidated=true",
      "--- run 2026-11-19T09:00:00Z forge=github",
      "",
    ].join("\n"),
  );
  return dir;
}

test("an item counts done when its task was purged as merged, unless the id is in use again", async (t) => {
  const dir = purgedProject(t);
  const json = await jig(dir, ["spec", "list", "--json"]);
  assert.equal(json.code, 0, json.err);
  assert.ok(json.out.includes('"text":"`t-1` — purged after its merge","checked":false,"done":true,"task":"t-1"'));
  assert.ok(json.out.includes('"text":"`t-2` — purged unmerged","checked":false,"done":false,"task":"t-2"'));
  assert.ok(json.out.includes('"text":"`t-3` — merged, id reused by a live task","checked":false,"done":false,"task":"t-3"'));
  const list = await jig(dir, ["spec", "list"]);
  assert.equal(list.code, 0);
  assert.equal(both(list).trimEnd(), "purged   Purged   roadmap 1/3 done, 2 filed, fog 0, 1 merged but unchecked");

  // `spec plan` labels the purged task by where the answer came from.
  fs.appendFileSync(path.join(dir, ".ai/specs/purged/roadmap.md"), "\n## Waves\n\n1. `t-1`\n");
  const plan = await jig(dir, ["spec", "plan", "purged", "--phase", "1", "--format", "tsv"]);
  assert.equal(plan.code, 0, plan.err);
  assert.ok(both(plan).includes(["item", "1", "t-1", ""].join(TAB)));
  assert.ok(both(plan).includes(`${TAB}housekeeping${TAB}`));
});

// A task worktree links only the tasks directory and has no housekeeping log of its own: the purge lines are read from
// the main checkout's.
test("the purge lines are read from the main checkout's log in a worktree", async (t) => {
  const dir = purgedProject(t);
  git(dir, "add", "-A", ".ai/specs");
  git(dir, "commit", "-q", "-m", "spec");
  const wt = `${dir}.wt`;
  t.after(() => fs.rmSync(wt, { recursive: true, force: true }));
  git(dir, "worktree", "add", "-q", wt, "-b", "wt");
  const r = await jig(wt, ["spec", "list"]);
  assert.equal(r.code, 0, both(r));
  // t-3's live workspace is the main checkout's alone here, so its old purge counts too.
  assert.ok(both(r).includes("roadmap 2/3 done, 1 filed, fog 0, 2 merged but unchecked"));
});

test("the text of `spec list` has no merged note when nothing merged is unchecked", async (t) => {
  const dir = project(t);
  writeSpec(dir, "calm", "- [x] `t-1` — done\n- [ ] `t-2` — open\n", "# Calm\n");
  const r = await jig(dir, ["spec", "list"]);
  assert.equal(both(r).trimEnd(), "calm   Calm   roadmap 1/2 done, 1 filed, fog 0");
});

// Housekeeping must not purge a never-started closed task while its roadmap item is unchecked: `spec plan` reads the
// closed state as merged.
test("`spec plan` still reads a closed never-started task as merged after housekeeping ran", async (t) => {
  const dir = project(t, "git.base_branch: main\nforge: none\nhousekeeping.fetch: false\n");
  writeSpec(dir, "s", "## Phase 1 — First\n\n- [ ] `T-a` — Alpha — goal\n\n## Waves\n\n1. Alpha\n", "# s\n");
  await ok(dir, ["task", "new", "T-a"]);
  await ok(dir, ["task", "set", "T-a", "class", "T0"]);
  await ok(dir, ["task", "set", "T-a", "status", "ready"]);
  await ok(dir, ["task", "set", "T-a", "knowledge_consolidated", "true"]);
  await ok(dir, ["task", "set", "T-a", "status", "consolidated"]);

  const hk = await jig(dir, ["housekeeping"]);
  assert.equal(hk.code, 0, both(hk));
  assert.ok(fs.statSync(path.join(dir, ".ai/workspace/tasks/T-a")).isDirectory());
  const plan = await jig(dir, ["spec", "plan", "s", "--phase", "1", "--format", "tsv"]);
  assert.equal(plan.code, 0, both(plan));
  assert.ok(both(plan).includes(["item", "1", "T-a", "consolidated", "closed", "false", "-", "done", "Alpha"].join(TAB)));
});
