// The route a task names (`jig task route`, `task artifacts`, `task autopilot start|report`) by its depth, and the stages it
// delegates: models by runtime, external executors, the executor choice of a task frozen when it starts.
// Moved from tests/task.t.sh (task bash-tests-to-ts-3). The behaviour rests on adr-20261002-route-depth-is-a-personal-choice,
// adr-20261005-jig-names-the-roles-not-the-models, adr-20261012-cross-runtime-stage-executors and
// adr-20261013-task-scoped-stage-executors.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { git, jig, jigTask, localConfig, ok, readFile, started, state, stateValue, taskProject, writeFile } from "./task-helpers.ts";
import { linkScene, nestedProject, startFiled } from "./task-worktree-helpers.ts";
import type { TestCtx } from "./task-helpers.ts";

const route = (dir: string, id: string): Promise<string> => ok(dir, ["task", "route", id]);
const local = (dir: string, ...pairs: string[]): Promise<string> => ok(dir, ["config", "set", ...pairs, "--local"]);

/** A project with the tasks filed (class T2 unless `id:class` says another). */
async function filed(t: TestCtx, ...tasks: string[]): Promise<string> {
  const dir = taskProject(t);
  for (const task of tasks) {
    const [id, cls] = task.split(":") as [string, string | undefined];
    await ok(dir, ["task", "new", id, "--class", cls ?? "T2"]);
  }
  return dir;
}

const lacks = (out: string, ...parts: string[]): void => {
  for (const p of parts) assert.ok(!out.includes(p), `${JSON.stringify(p)} is in:\n${out}`);
};
const has = (out: string, ...parts: string[]): void => {
  for (const p of parts) assert.ok(out.includes(p), `${JSON.stringify(p)} is not in:\n${out}`);
};

// --- route depth ---------------------------------------------------------------------------------------------------------

test("task new --lean records the depth, a task without it records none, and task set route_depth takes only full or lean", async (t) => {
  const dir = taskProject(t);
  const lean = await jigTask(dir, ["new", "T-1", "--class", "T2", "--lean"]);
  assert.equal(lean.code, 0, lean.err + lean.out);
  assert.equal(stateValue(dir, "T-1", "route_depth"), "lean");

  await ok(dir, ["task", "new", "T-2", "--class", "T2"]);
  assert.ok(!state(dir, "T-2").includes("route_depth"));

  const bad = await jigTask(dir, ["set", "T-2", "route_depth", "light"]);
  assert.equal(bad.code, 1);
  has(bad.err + bad.out, "task set: invalid route_depth: light (full, lean or hotfix)");
  assert.ok(!state(dir, "T-2").includes("route_depth"));
});

test("task route names the class route at the default depth, folds the plan of a lean T2, and keeps every stage of a lean T3 and T4", async (t) => {
  const dir = await filed(t, "T-1:T2", "T-3:T3", "T-4:T4");
  await ok(dir, ["task", "new", "T-5", "--class", "T2", "--lean"]);

  const full = await route(dir, "T-1");
  has(full, "class: T2", "depth: full (route.depth)", "route: analyze, plan, implement, review, verify, consolidate");
  has(full, "never trimmed: tests on changed files, CI before a merge, consolidation");
  lacks(full, "lean:");

  const lean = await route(dir, "T-5");
  has(lean, "depth: lean (task)", "route: analyze, implement, review, verify, consolidate");
  has(lean, "lean: the plan is part of the analysis; one review round", "a P2 is fixed in the same pass only when cheap, else deferred; a P3 is always deferred");

  // The floor: lean never removes the gate or the architecture review of T3, nor a stage of T4's route.
  await ok(dir, ["task", "set", "T-3", "route_depth", "lean"]);
  await ok(dir, ["task", "set", "T-4", "route_depth", "lean"]);
  const t3 = await route(dir, "T-3");
  has(t3, "route: discover, design, human gate, implement, architecture review, verify, consolidate");
  has(t3, "lean: the gate, the architecture review and verify are unchanged");
  has(await route(dir, "T-4"), "route: discover, specify, alternatives, design, human gate, implement, independent review, verify, consolidate");
});

test("task route follows the personal setting and the task overrides it; a project value does nothing and an invalid one reads as full", async (t) => {
  const dir = await filed(t, "T-1:T1");
  await local(dir, "route.depth", "lean");
  let out = await route(dir, "T-1");
  has(out, "depth: lean (route.depth)", "lean: the analysis is a few lines in task.md");
  await ok(dir, ["task", "set", "T-1", "route_depth", "full"]);
  out = await route(dir, "T-1");
  has(out, "depth: full (task)");
  lacks(out, "lean:");

  // The setting is one person's (local-only): the project's file is not read, a hand-written invalid local value reads as full.
  const other = await filed(t, "T-1:T2");
  writeFile(other, ".ai/config.yaml", `${readFile(other, ".ai/config.yaml")}route.depth: lean\n`);
  has(await route(other, "T-1"), "depth: full (route.depth)");
  writeFile(other, ".ai/config.local.yaml", "route.depth: light\n");
  has(await route(other, "T-1"), "depth: full (route.depth)", "route: analyze, plan, implement, review, verify, consolidate");
});

test("task route of an unclassified task has no route yet, and of an unknown task dies", async (t) => {
  const dir = taskProject(t);
  await ok(dir, ["task", "new", "T-1"]);
  has(await route(dir, "T-1"), "class: -", "route: none until the task is classified (jig task set T-1 class Tn)");
  const r = await jigTask(dir, ["route", "nope"]);
  assert.equal(r.code, 1);
  has(r.err + r.out, "task route: unknown task: nope");
});

// --- delegation ------------------------------------------------------------------------------------------------------------

test("task route names the delegated stage with the model as written, per runtime, and no review line for a class without review", async (t) => {
  const dir = await filed(t, "T-1:T1", "T-2:T2", "T-3:T3");
  const none = await route(dir, "T-2");
  lacks(none, "delegate:", "executor:");

  await local(dir, "claude.implement_model", "sonnet", "claude.review_model", "opus[1m]");
  const t2 = await route(dir, "T-2");
  has(t2, "delegate: implement -> sonnet (claude.implement_model)", "delegate: review -> opus[1m] (claude.review_model)");
  has(await route(dir, "T-3"), "delegate: review -> opus[1m] (claude.review_model)");
  // A route with no review stage gets no review line; the implement line stays.
  const t1 = await route(dir, "T-1");
  has(t1, "delegate: implement -> sonnet (claude.implement_model)");
  lacks(t1, "delegate: review");
  // A T2 hotfix has no review stage either.
  await ok(dir, ["task", "new", "T-4", "--class", "T2", "--hotfix"]);
  const hf = await route(dir, "T-4");
  has(hf, "delegate: implement -> sonnet (claude.implement_model)");
  lacks(hf, "delegate: review");

  // The runtimes' lines stay separate.
  await local(dir, "codex.implement_model", "gpt-6-luna", "codex.review_model", "gpt-6.1-sol");
  has(await route(dir, "T-2"), "delegate: review -> opus[1m] (claude.review_model)", "delegate: review -> gpt-6.1-sol (codex.review_model)", "delegate: implement -> gpt-6-luna (codex.implement_model)");
  const codex1 = await route(dir, "T-1");
  has(codex1, "delegate: implement -> gpt-6-luna (codex.implement_model)");
  lacks(codex1, "delegate: review");
});

test("a model or an executor in the project file delegates nothing: the setting is local-only", async (t) => {
  const dir = await filed(t, "T-2:T2");
  const cfg = readFile(dir, ".ai/config.yaml");
  writeFile(dir, ".ai/config.yaml", `${cfg}claude.review_model: opus\ncodex.review_model: gpt-6.1-sol\nexecutor.review_runtime: codex\n`);
  lacks(await route(dir, "T-2"), "delegate:", "executor:");
});

test("task route names an external executor and its model by stage without changing the route", async (t) => {
  const dir = await filed(t, "T-1:T1", "T-2:T2");
  await local(
    dir,
    "executor.implement_runtime",
    "claude",
    "executor.review_runtime",
    "codex",
    "executor.implement_model",
    "sonnet",
    "executor.review_model",
    "gpt-6.1-sol",
  );
  const t2 = await route(dir, "T-2");
  has(
    t2,
    "executor: implement -> claude (executor.implement_runtime; local config)",
    "executor model: implement -> sonnet (executor.implement_model; local config)",
    "executor: review -> codex (executor.review_runtime; local config)",
    "executor model: review -> gpt-6.1-sol (executor.review_model; local config)",
    "route: analyze, plan, implement, review, verify, consolidate",
  );
  const t1 = await route(dir, "T-1");
  has(t1, "executor: implement -> claude (executor.implement_runtime; local config)");
  lacks(t1, "executor: review");
});

test("a task's executor choice is validated, `inherit` removes the override", async (t) => {
  const dir = await filed(t, "T-2:T2");
  const other = await jigTask(dir, ["set", "T-2", "executor_implement_runtime", "other"]);
  assert.equal(other.code, 1);
  has(other.err + other.out, "not a runtime: claude or codex");
  assert.equal((await jigTask(dir, ["set", "T-2", "executor_review_model", "bad#model"])).code, 1);

  await ok(dir, ["task", "set", "T-2", "executor_implement_runtime", "codex"]);
  has(await route(dir, "T-2"), "executor: implement -> codex (executor.implement_runtime; task)");
  await ok(dir, ["task", "set", "T-2", "executor_implement_runtime", "inherit"]);
  lacks(await route(dir, "T-2"), "executor: implement");
  assert.ok(!state(dir, "T-2").includes("executor_implement_runtime"));
});

test("executor choices are isolated by task and frozen at start, and a start freezes an unset executor against later local settings", linkScene, async (t) => {
  const dir = nestedProject(t);
  await ok(dir, ["task", "new", "T-a", "--class", "T2"]);
  await ok(dir, ["task", "new", "T-b", "--class", "T2"]);
  await local(dir, "executor.implement_runtime", "claude", "executor.review_runtime", "claude", "executor.review_model", "sonnet");
  await ok(dir, ["task", "set", "T-a", "executor_implement_runtime", "codex"]);
  await ok(dir, ["task", "set", "T-a", "executor_implement_model", "gpt-6.1-sol"]);
  await ok(dir, ["task", "set", "T-b", "executor_review_runtime", "codex"]);

  const a = await route(dir, "T-a");
  has(
    a,
    "executor: implement -> codex (executor.implement_runtime; task)",
    "executor model: implement -> gpt-6.1-sol (executor.implement_model; task)",
    "executor: review -> claude (executor.review_runtime; local config)",
  );
  const b = await route(dir, "T-b");
  has(
    b,
    "executor: implement -> claude (executor.implement_runtime; local config)",
    "executor: review -> codex (executor.review_runtime; task)",
    "executor model: review -> sonnet (executor.review_model; local config)",
  );

  await ok(dir, ["task", "start", "T-a"]);
  const { r, wt } = await startFiled(dir, "T-b");
  assert.equal(r.code, 0, r.err);
  await local(dir, "executor.implement_runtime", "codex", "executor.review_runtime", "codex", "executor.review_model", "opus");
  // T-b was frozen at its start: the settings written since do not reach it.
  const frozen = (await jig(wt, ["task", "route", "T-b"])).out;
  has(
    frozen,
    "executor: implement -> claude (executor.implement_runtime; local config)",
    "executor: review -> codex (executor.review_runtime; task)",
    "executor model: review -> sonnet (executor.review_model; local config)",
  );
  assert.equal(stateValue(dir, "T-b", "executor_implement_runtime_source"), "local config");

  const late = await jigTask(dir, ["set", "T-a", "executor_review_runtime", "codex"]);
  assert.equal(late.code, 1);
  has(late.err + late.out, "executor choice is fixed");
  has(await route(dir, "T-a"), "executor: review -> claude (executor.review_runtime; local config)");
  has(await route(dir, "T-b"), "executor: review -> codex (executor.review_runtime; task)");

  // An executor that was unset at the start stays unset when a setting is written later.
  const lone = taskProject(t);
  await started(lone, "T-2", "--class", "T2");
  localConfig(lone, "executor.implement_runtime: codex");
  lacks(await route(lone, "T-2"), "executor:");
  assert.equal(stateValue(lone, "T-2", "executor_implement_runtime_source"), "default");
});

// --- the wave of two executors -----------------------------------------------------------------------------------------------

const ROADMAP = [
  "# Two-task wave",
  "",
  "## Phase 1 — Two executors",
  "",
  "- [ ] `T-a` — Alpha — first task",
  "- [ ] `T-b` — Bravo — second task",
  "- [ ] `T-next` — Next — later task",
  "",
  "## Waves",
  "",
  "1. Alpha; Bravo",
  "2. Next",
  "",
].join("\n");

test("two tasks of a wave with their own executors keep their diffs and receipts separate after the first merges", linkScene, async (t) => {
  const dir = nestedProject(t);
  writeFile(dir, ".ai/specs/two/roadmap.md", ROADMAP);
  git(dir, "add", ".ai/specs/two/roadmap.md");
  git(dir, "commit", "-q", "-m", "file two-task wave");
  for (const id of ["T-a", "T-b", "T-next"]) await ok(dir, ["task", "new", id, "--class", "T2"]);
  for (const id of ["T-a", "T-b"]) writeFile(dir, `.ai/workspace/tasks/${id}/task.md`, `${readFile(dir, `.ai/workspace/tasks/${id}/task.md`)}Spec: .ai/specs/two/ — Phase 1\n`);
  await ok(dir, ["task", "set", "T-a", "executor_implement_runtime", "claude"]);
  await ok(dir, ["task", "set", "T-b", "executor_implement_runtime", "codex"]);
  const a = (await startFiled(dir, "T-a")).wt;
  const b = (await startFiled(dir, "T-b")).wt;
  has((await jig(a, ["task", "route", "T-a"])).out, "executor: implement -> claude (executor.implement_runtime; task)");
  has((await jig(b, ["task", "route", "T-b"])).out, "executor: implement -> codex (executor.implement_runtime; task)");

  writeFile(a, "alpha.txt", "owned by alpha\n");
  git(a, "add", "alpha.txt");
  git(a, "commit", "-q", "-m", "alpha");
  writeFile(b, "bravo.txt", "owned by bravo\n");
  git(b, "add", "bravo.txt");
  git(b, "commit", "-q", "-m", "bravo");
  assert.equal(git(a, "diff", "--name-only", "main...task/T-a").trim(), "alpha.txt");
  assert.equal(git(b, "diff", "--name-only", "main...task/T-b").trim(), "bravo.txt");

  await ok(dir, ["task", "receipt", "T-b", "--stage", "review"]);
  git(dir, "merge", "-q", "--no-ff", "--no-edit", "task/T-a");
  git(b, "merge", "-q", "--no-edit", "main");
  assert.equal(git(b, "diff", "--name-only", "main...task/T-b").trim(), "bravo.txt");
  const check = await jigTask(dir, ["receipt", "T-b", "--check"]);
  assert.equal(check.code, 0, check.err + check.out);
  assert.equal(check.out.split("\n")[0], "receipt: current");

  await ok(b, ["task", "autopilot", "T-b", "start", "--phase", "two/1"]);
  await ok(b, ["task", "autopilot", "T-b", "stop", "--reason", "selected executor unavailable"]);
  const plan = await jig(dir, ["spec", "plan", "two", "--phase", "1"]);
  assert.equal(plan.code, 0, plan.err + plan.out);
  has(plan.out, "wave 2 — waiting", "T-b");
  has(state(dir, "T-b"), "autopilot: stopped");
});

// --- the depth in the run and in the artifacts -----------------------------------------------------------------------------------

test("task autopilot start and report name the depth of a lean task", async (t) => {
  const dir = taskProject(t);
  await started(dir, "T-1", "--class", "T2", "--lean");
  const start = await jigTask(dir, ["autopilot", "T-1", "start"]);
  assert.equal(start.code, 0, start.err + start.out);
  has(start.out, "depth: lean (task)");
  await ok(dir, ["task", "autopilot", "T-1", "end"]);
  const report = await jigTask(dir, ["autopilot", "T-1", "report"]);
  assert.equal(report.code, 0, report.err + report.out);
  has(report.out, "depth: lean (task)", "autopilot: done, repairs: 0/2");
});

test("task artifacts follows the depth: a lean T2 has no plan stage and its implement stage reads the analysis, a full T2 keeps the plan", async (t) => {
  const dir = taskProject(t);
  await ok(dir, ["task", "new", "T-1", "--class", "T2", "--lean"]);
  await ok(dir, ["task", "new", "T-2", "--class", "T2"]);

  let out = await ok(dir, ["task", "artifacts", "T-1"]);
  has(out, "task: T-1; class: T2; depth: lean", "implement: needs-input; inputs: task discovery");
  lacks(out, "plan: ");
  writeFile(dir, ".ai/workspace/tasks/T-1/discovery.md", "analysis\n");
  out = await ok(dir, ["task", "artifacts", "T-1"]);
  has(out, "implement: inputs-available; inputs: task discovery");

  has(await ok(dir, ["task", "artifacts", "T-2"]), "task: T-2; class: T2; depth: full", "plan: needs-input; inputs: task discovery");
});

test("task route on a hotfix T2 drops the plan and the review and adds the bug's test to the floor; route.depth cannot be hotfix", async (t) => {
  const dir = taskProject(t);
  await ok(dir, ["task", "new", "T-1", "--class", "T2", "--hotfix"]);
  const out = await route(dir, "T-1");
  has(
    out,
    "depth: hotfix (task)",
    "route: analyze, implement, verify, consolidate\n",
    "hotfix: no plan and no review; the bug's test is named in a \"What can break\" table and need not be seen red, only passing under jig verify --files; CI before a merge is never skipped; autopilot starts no other task while it is live\n",
    "never trimmed: tests on changed files, CI before a merge, consolidation, the bug's test\n",
  );
  lacks(out, "lean:");
  await ok(dir, ["task", "new", "T-0", "--class", "T0", "--hotfix"]);
  has(await route(dir, "T-0"), "route: implement, verify, consolidate\n");
  await ok(dir, ["task", "new", "T-2", "--class", "T2"]);
  lacks(await route(dir, "T-2"), "hotfix:", "the bug's test");

  // The personal setting is full or lean: hotfix there is invalid and reads as full.
  const bad = await jig(dir, ["config", "set", "route.depth", "hotfix", "--local"]);
  assert.notEqual(bad.code, 0, bad.out);
  writeFile(dir, ".ai/config.local.yaml", "route.depth: hotfix\n");
  has(await route(dir, "T-2"), "depth: full (route.depth)", "route: analyze, plan, implement, review, verify, consolidate");
});

test("a hotfix stops at T2: set route_depth hotfix on a T3 and a class T3 on a hotfix task are refused, a hand-edited T3 reads as full", async (t) => {
  const dir = taskProject(t);
  await ok(dir, ["task", "new", "T-3", "--class", "T3"]);
  let r = await jigTask(dir, ["set", "T-3", "route_depth", "hotfix"]);
  assert.equal(r.code, 1);
  has(r.err, "the hotfix route stops at T2");
  assert.ok(!state(dir, "T-3").includes("route_depth"));

  await ok(dir, ["task", "new", "T-1", "--class", "T2", "--hotfix"]);
  r = await jigTask(dir, ["set", "T-1", "class", "T3"]);
  assert.equal(r.code, 1);
  has(r.err, "task set: T-1 runs the hotfix route, which stops at T2: end it first (jig task set T-1 route_depth full), then raise the class");
  assert.equal(stateValue(dir, "T-1", "class"), "T2");
  await ok(dir, ["task", "set", "T-1", "class", "T1", "--reason", "narrower"]);
  await ok(dir, ["task", "set", "T-1", "route_depth", "full"]);
  await ok(dir, ["task", "set", "T-1", "class", "T3"]);

  // A task that has started is never switched to a hotfix: that would shed its review with nobody deciding it at filing.
  await started(dir, "T-4", "--class", "T2");
  r = await jigTask(dir, ["set", "T-4", "route_depth", "hotfix"]);
  assert.equal(r.code, 1);
  has(r.err, "task set: T-4 has started: a hotfix is filed as one (jig task new <id> --hotfix), never switched to midway");
  assert.ok(!state(dir, "T-4").includes("route_depth"));

  writeFile(dir, ".ai/workspace/tasks/T-3/state", `${state(dir, "T-3")}route_depth: hotfix\n`);
  has(await route(dir, "T-3"), "depth: full (task)", "route: discover, design, human gate");
});

test("task artifacts and the autopilot report follow a hotfix: no plan or review stage, and a Hotfix route block", async (t) => {
  const dir = taskProject(t);
  await started(dir, "T-1", "--class", "T2", "--hotfix");
  const out = await ok(dir, ["task", "artifacts", "T-1"]);
  has(out, "task: T-1; class: T2; depth: hotfix", "implement: inputs-available; inputs: task");
  lacks(out, "plan: ", "review: ");
  const start = await jigTask(dir, ["autopilot", "T-1", "start"]);
  has(start.out, "depth: hotfix (task)");
  writeFile(dir, "test/bug.test.txt", "bug\n");
  writeFile(dir, ".ai/workspace/tasks/T-1/task.md", "# T-1\n\n## What can break\n\n| What can break | Test that shows it |\n|---|---|\n| the bug | `test/bug.test.txt` |\n");
  await ok(dir, ["task", "autopilot", "T-1", "end"]);
  const report = await jigTask(dir, ["autopilot", "T-1", "report"]);
  has(
    report.out,
    "\nHotfix route:\n- T2 on the hotfix route: no plan, no review, no red first; CI is the full proof\n- bug test: test/bug.test.txt (in the change, never seen passing)\n",
  );
  fs.rmSync(path.join(dir, "test/bug.test.txt"));
  has((await jigTask(dir, ["autopilot", "T-1", "report"])).out, "- bug test: none named\n");
});

test("task autopilot start warns, never refuses, when a hotfix meets other runs", async (t) => {
  const dir = taskProject(t);
  const plant = (id: string, extra: string): void =>
    writeFile(dir, `.ai/workspace/tasks/${id}/state`, `${state(dir, id)}branch: task/${id}\n${extra}`);
  await ok(dir, ["task", "new", "T-1", "--class", "T2"]);
  plant("T-1", "autopilot: on\n");
  await ok(dir, ["task", "new", "T-2", "--class", "T2", "--hotfix"]);
  const hf = await jigTask(dir, ["autopilot", "T-2", "start"]);
  assert.equal(hf.code, 0, hf.err);
  has(hf.err, "hotfix: T-2 runs alone; runs in flight finish: T-1\n");
  plant("T-2", "");
  await ok(dir, ["task", "new", "T-3", "--class", "T1"]);
  const other = await jigTask(dir, ["autopilot", "T-3", "start"]);
  assert.equal(other.code, 0, other.err);
  has(other.err, "hotfix: T-2 is live and runs alone: start no other task before its knowledge decision\n");
  lacks(hf.out + other.out, "hotfix:");
});
