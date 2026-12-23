// `jig measure` (cli/measure.ts, core/measure): the report's sections, what it refuses, the knowledge numbers it reads off the
// knowledge reports, the process numbers it counts from the task workspaces and the purge lines of the housekeeping log, and the
// size of each class's change from the fork point to the tip. Every number is a pure function of the repository, so each is
// asserted exactly.
//
// Moved from tests/measure.t.sh (task bash-tests-to-ts-7). The project is the installed one of status-head-helpers.ts; a purge
// line is appended to the housekeeping log as housekeeping writes it, and one scenario lets `jig housekeeping` write it, so the
// two commands are proved against each other. Rests on adr-0027-metrics-are-derived-not-stored and the housekeeping log of
// adr-0006-two-stage-purge.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { floorDays } from "../src/core/measure/measure.ts";
import { setConfig } from "./config-helpers.ts";
import { plainRepo } from "./fixture-helpers.ts";
import { Clock, commitFile } from "./hk-run-helpers.ts";
import { fixtureTask, installed } from "./status-head-helpers.ts";
import { PATH_NO_JIG } from "./status-head-helpers.ts";
import { git, jig, ok, readFile, writeFile } from "./task-helpers.ts";
import type { Result } from "./task-helpers.ts";

const measure = (dir: string): Promise<Result> => jig(dir, ["measure"], { env: { PATH: PATH_NO_JIG } });

/** `jig measure` that must succeed: its report. */
async function report(dir: string): Promise<string> {
  const r = await measure(dir);
  assert.equal(r.code, 0, r.err + r.out);
  return r.out;
}

/** A purge line as housekeeping writes it, appended straight to the log. */
function purgeLine(dir: string, task: string, status: string, extra = ""): void {
  fs.mkdirSync(path.join(dir, ".ai", "runtime"), { recursive: true });
  fs.appendFileSync(
    path.join(dir, ".ai", "runtime", "housekeeping.log"),
    `2026-09-11T10:00:00Z task=${task} status=${status} remote=merged via=ancestry action=purge dest=.ai/runtime/trash/2026-09-11/${task}${extra === "" ? "" : ` ${extra}`}\n`,
  );
}

/** `git add <paths>; git commit`: only what the test wrote, since the installed project's own files are not committed. */
function commit(dir: string, message: string, ...files: string[]): void {
  git(dir, "add", ...files);
  git(dir, "commit", "-q", "-m", message);
}

const documents = (out: string): number => Number(/^knowledge: {2}([0-9]+) documents/m.exec(out)?.[1]);

// --- the shape and the refusals ------------------------------------------------------------------------------------

test("the report has its four sections and says what it cannot measure; an argument and an uninitialised project are refused", async (t) => {
  const dir = await installed(t);
  const out = await report(dir);
  for (const section of ["knowledge:", "process:", "change:", "blind spots:"]) assert.ok(out.includes(section), `${section} in ${out}`);
  // The blind spots are in the output, not in a document beside it: every number is a proxy.
  assert.ok(out.includes("blind spots: stage timing, sessions and token cost are in jig metrics, in Claude Code only (tokens also for autopilot runs in Codex, unpriced); outside an autopilot run, plan and design have no stage mark of their own and count in the stage before them"), out);

  const arg = await jig(dir, ["measure", "--everything"], { env: { PATH: PATH_NO_JIG } });
  assert.equal(arg.code, 1);
  assert.ok((arg.err + arg.out).includes("measure: unknown argument: --everything"), arg.err + arg.out);

  const bare = await measure(plainRepo(t));
  assert.equal(bare.code, 1);
  assert.ok((bare.err + bare.out).includes("project is not initialised"), bare.err + bare.out);
});

test("days are floored towards minus infinity, so a tip older than its own fork point is never 0d", () => {
  const expected: Array<[number, number]> = [[0, 0], [86399, 0], [86400, 1], [200000, 2], [-1, -1], [-86400, -1], [-86401, -2]];
  for (const [seconds, days] of expected) assert.equal(floorDays(seconds), days, String(seconds));
});

// --- knowledge -----------------------------------------------------------------------------------------------------

test("the knowledge numbers: documents counted, paths unreviewed, a changed source leaving the first five numbers alone, proposals awaiting decision", async (t) => {
  const dir = await installed(t);
  const before = documents(await report(dir));

  await ok(dir, ["knowledge", "new", "feature", "alpha"]);
  await ok(dir, ["knowledge", "new", "feature", "beta"]);
  const counted = await report(dir);
  assert.equal(documents(counted), before + 2);
  assert.ok(counted.includes("0 invalid,"), counted);

  await ok(dir, ["knowledge", "paths", "add", "feature-alpha", "README.md"]);
  assert.ok((await report(dir)).includes("1 with paths, 0 stale, 1 unreviewed"));

  // `knowledge stale` ends its summary with a sixth number, "N changed sources", which must not shift the five measure reads.
  writeFile(dir, "docs/x.md", "line one\n");
  commit(dir, "add docs/x.md", "docs/x.md");
  await ok(dir, ["knowledge", "new", "convention", "stub", "--source", "docs/x.md", "--proposed", "--domains", "a"]);
  await ok(dir, ["knowledge", "accept", "convention-stub"]);
  fs.appendFileSync(path.join(dir, "docs", "x.md"), "line two\n");
  const stale = await jig(dir, ["knowledge", "stale"]);
  assert.ok(stale.out.includes(", 1 changed sources"), stale.out);
  assert.ok((await report(dir)).includes("1 with paths, 0 stale, 1 unreviewed, 0 orphaned, 0 planned"));

  // A proposed document reaches no agent until a human accepts it, so the count is what makes it visible in a report.
  const beta = path.join(dir, ".ai", "knowledge", "features", "beta.md");
  fs.writeFileSync(beta, fs.readFileSync(beta, "utf8").replace(/^status: active/m, "status: proposed"));
  assert.ok((await report(dir)).includes("1 proposals awaiting decision"));
});

// --- process -------------------------------------------------------------------------------------------------------

test("a project with no task workspace and no purge record says so, whatever else the housekeeping log holds", async (t) => {
  const dir = await installed(t);
  const none = await report(dir);
  assert.ok(none.includes("process:    no task workspaces and no purge records"), none);
  assert.ok(!none.includes("class: T0"), none);

  fs.mkdirSync(path.join(dir, ".ai", "runtime"), { recursive: true });
  fs.appendFileSync(path.join(dir, ".ai", "runtime", "housekeeping.log"), "--- run 2026-09-11T10:00:00Z\n");
  fs.appendFileSync(path.join(dir, ".ai", "runtime", "housekeeping.log"), "2026-09-11T10:00:00Z task=kept status=active remote=unknown via=none action=preserve\n");
  assert.ok((await report(dir)).includes("process:    no task workspaces and no purge records"));
});

test("classes and outcomes are counted, an archived task is its own outcome and a task without a class is unclassified, never T0", async (t) => {
  const dir = await installed(t);
  fixtureTask(dir, "one", "main", "active", "class:T1");
  fixtureTask(dir, "two", "main", "consolidated", "class:T3");
  fixtureTask(dir, "three", "main", "consolidated", "class:T3");
  fixtureTask(dir, "four", "main", "archived", "class:T1");
  fixtureTask(dir, "five", "main", "active");

  const out = await report(dir);
  assert.ok(out.includes("process:    5 tasks (5 live, 0 recorded at purge)"), out);
  assert.ok(out.includes("class: T0 0, T1 2, T2 0, T3 2, T4 0, unclassified 1"), out);
  assert.ok(out.includes("outcome: consolidated 2, abandoned 0, archived 1, active 2, ready 0, other 0"), out);
});

test("a purged task is read from the housekeeping log, a purge line without a class is unclassified, and a live workspace beats a record of its id", async (t) => {
  const dir = await installed(t);
  purgeLine(dir, "gone", "consolidated", "class=T2 created=2026-09-01 consolidated=true");
  const one = await report(dir);
  assert.ok(one.includes("process:    1 tasks (0 live, 1 recorded at purge)"), one);
  assert.ok(one.includes("class: T0 0, T1 0, T2 1, T3 0, T4 0, unclassified 0"), one);
  assert.ok(one.includes("outcome: consolidated 1,"), one);

  // Lines written before the class was recorded carry none: a missing field is an unknown, never a T0.
  purgeLine(dir, "old", "consolidated");
  assert.ok((await report(dir)).includes("class: T0 0, T1 0, T2 1, T3 0, T4 0, unclassified 1"));

  // A task id can be reused after its workspace was erased: the workspace is the newer fact, and the task is not counted twice.
  fixtureTask(dir, "reused", "main", "active", "class:T3");
  purgeLine(dir, "reused", "consolidated", "class=T2 created=2026-09-01 consolidated=true");
  const three = await report(dir);
  assert.ok(three.includes("process:    3 tasks (1 live, 2 recorded at purge)"), three);
  assert.ok(three.includes("class: T0 0, T1 0, T2 1, T3 1, T4 0, unclassified 1"), three);
});

// --- change --------------------------------------------------------------------------------------------------------

/** A branch of `name` off `base` with one commit of the files `files` (name to content). */
function branchWith(dir: string, name: string, base: string, files: Record<string, string>): void {
  git(dir, "checkout", "-q", "-b", name, base);
  for (const [file, text] of Object.entries(files)) writeFile(dir, file, text);
  commit(dir, `${name} work`, ...Object.keys(files));
}

test("a task is not sized without a fork point or when its branch is gone, and is named as unmeasurable rather than dropped", async (t) => {
  const dir = await installed(t);
  const base = git(dir, "rev-parse", "HEAD").trim();
  fixtureTask(dir, "nofork", "main", "active", "class:T2");
  fixtureTask(dir, "deleted", "task/deleted", "consolidated", "class:T2", `base_commit:${base}`);
  const out = await report(dir);
  assert.ok(out.includes("change:     measurable for 0 of 2 tasks (needs base_commit and a live branch)"), out);
  assert.ok(!out.includes("task(s), median"), out);
});

test("a task is sized from its fork point: commits, files, lines and days to the tip", async (t) => {
  const dir = await installed(t);
  const base = git(dir, "rev-parse", "HEAD").trim();
  branchWith(dir, "task/sized", base, { "sized.txt": "a\nb\nc\n" });
  fixtureTask(dir, "sized", "task/sized", "active", "class:T2", `base_commit:${base}`);
  const out = await report(dir);
  assert.ok(out.includes("change:     measurable for 1 of 1 tasks"), out);
  assert.ok(out.includes("T2: 1 task(s), median 1 commits, 1 files, 3 lines, 0d fork to tip"), out);
});

test("the median of several tasks is the lower one", async (t) => {
  const dir = await installed(t);
  const base = git(dir, "rev-parse", "HEAD").trim();
  for (const n of [1, 2, 3]) {
    branchWith(dir, `task/m${n}`, base, { [`m${n}.txt`]: "x\n" });
    if (n > 1) {
      fs.appendFileSync(path.join(dir, `m${n}.txt`), "y\n");
      commit(dir, `m${n} second`, `m${n}.txt`);
    }
    fixtureTask(dir, `m${n}`, `task/m${n}`, "consolidated", "class:T3", `base_commit:${base}`);
  }
  const out = await report(dir);
  assert.ok(out.includes("change:     measurable for 3 of 3 tasks"), out);
  assert.ok(out.includes("T3: 3 task(s), median 2 commits,"), out);
});

test("a rename is two files and all their lines whatever diff.renames says, so every machine reports the same size", async (t) => {
  const dir = await installed(t);
  writeFile(dir, "moved.txt", "a\nb\nc\n");
  commit(dir, "file to move", "moved.txt");
  const base = git(dir, "rev-parse", "HEAD").trim();

  git(dir, "config", "diff.renames", "true");
  git(dir, "checkout", "-q", "-b", "task/renamer");
  git(dir, "mv", "moved.txt", "elsewhere.txt");
  git(dir, "commit", "-q", "-m", "move it");
  fixtureTask(dir, "renamer", "task/renamer", "active", "class:T2", `base_commit:${base}`);
  const out = await report(dir);
  assert.ok(out.includes("T2: 1 task(s), median 1 commits, 2 files, 6 lines,"), out);
});

// --- the seam between measure and housekeeping ---------------------------------------------------------------------

test("a task housekeeping kept as wrong-base is still counted live, and one it purged is counted from what it wrote", async (t) => {
  const dir = await installed(t);
  setConfig(dir, "forge", "none");
  setConfig(dir, "housekeeping.fetch", "false");

  // A task whose branch was merged into main instead of its own base: housekeeping keeps the workspace and logs the flag.
  // Reflog-timestamped: the own-work check tells a branch's own commit from the base's by when each ref moved.
  const c = new Clock();
  const fork = git(dir, "rev-parse", "HEAD").trim();
  c.tick();
  c.git(dir, "branch", "epic/x");
  c.tick();
  c.git(dir, "checkout", "-q", "-b", "task/wb", "epic/x");
  commitFile(c, dir, "own.txt", "own\n", "own work");
  c.tick();
  c.git(dir, "checkout", "-q", "main");
  c.git(dir, "merge", "-q", "--no-ff", "-m", "merge task/wb into main", "task/wb");
  fixtureTask(dir, "wb", "task/wb", "active", "class:T2", "base_branch:epic/x", `base_commit:${fork}`);
  c.git(dir, "checkout", "-q", "task/wb");

  await jig(dir, ["housekeeping"], { env: { PATH: PATH_NO_JIG } });
  assert.ok(readFile(dir, ".ai/runtime/housekeeping.log").includes("flags=wrong-base"));
  assert.ok(fs.existsSync(path.join(dir, ".ai", "workspace", "tasks", "wb")));
  const kept = await report(dir);
  assert.ok(kept.includes("process:    1 tasks (1 live, 0 recorded at purge)"), kept);
  assert.ok(kept.includes("class: T0 0, T1 0, T2 1, T3 0, T4 0, unclassified 0"), kept);
});

test("a task housekeeping actually purged is counted from the purge line it left", async (t) => {
  const dir = await installed(t);
  setConfig(dir, "forge", "none");
  setConfig(dir, "housekeeping.fetch", "false");
  git(dir, "checkout", "-q", "-b", "ff-merged");
  commitFile(new Clock(), dir, "ff.txt", "ff\n", "ff work");
  git(dir, "checkout", "-q", "main");
  git(dir, "merge", "-q", "--ff-only", "ff-merged");
  fixtureTask(dir, "landed", "ff-merged", "consolidated", "class:T4", "knowledge_consolidated:true");

  await jig(dir, ["housekeeping"], { env: { PATH: PATH_NO_JIG } });
  assert.ok(!fs.existsSync(path.join(dir, ".ai", "workspace", "tasks", "landed", "state")));
  const out = await report(dir);
  assert.ok(out.includes("process:    1 tasks (0 live, 1 recorded at purge)"), out);
  assert.ok(out.includes("class: T0 0, T1 0, T2 0, T3 0, T4 1, unclassified 0"), out);
});
