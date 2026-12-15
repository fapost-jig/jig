// Moved from tests/housekeeping.t.sh (v0.51.2 and live), task bash-tests-to-ts-5, block HK2: what a housekeeping run
// reports and logs: the exit code and the report, the arguments and the durations it refuses, the forge tier (the pull
// request first, ancestry after), the pull request that landed in the wrong base, the session hook that starts a run when it
// is due, a task on the trunk, and the report of one run rather than of the whole log. `jig housekeeping` runs in-process on
// a project in a real git repository, the forge answered from a table.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fixedClock } from "../src/core/clock.ts";
import type { ExecFn } from "../src/core/exec.ts";
import { sessionHook } from "../src/core/housekeeping/session-hook.ts";
import { PINNED_DAY, exists } from "./fixture-helpers.ts";
import { fixtureTask, githubForge, hkMergeProject, hkPlainProject, housekeeping, outOf, runtimePath, taskPath, githubRows } from "./hk-policy-helpers.ts";
import { PINNED_NOW, execWith, git, jig, ok, localConfig } from "./task-helpers.ts";
import { setConfig } from "./config-helpers.ts";

const read = (p: string): string => fs.readFileSync(p, "utf8");

// --- report, log, exit codes -------------------------------------------------------------------------------------------

test("a task merged but not consolidated makes the run exit 3 and name it", async (t) => {
  const dir = hkMergeProject(t);
  fixtureTask(dir, "ff", "ff-merged", "active");

  const r = await housekeeping(dir);
  const out = outOf(r);
  assert.equal(r.code, 3, out);
  assert.ok(out.includes("needs you (1):"), out);
  assert.ok(out.includes("  merged but not consolidated, run jig-consolidate: ff"), out);
  assert.ok(out.includes("action needed"), out);
});

test("a run with nothing for an agent exits 0", async (t) => {
  const dir = hkPlainProject(t);
  fixtureTask(dir, "quiet", "no-such-branch", "active");

  const r = await housekeeping(dir);
  assert.equal(r.code, 0, outOf(r));
});

test("the log records which tier decided, not just the verdict", async (t) => {
  // "Why was this deleted?" has to be answerable from the log months later.
  const dir = hkMergeProject(t);
  fixtureTask(dir, "ff", "ff-merged", "consolidated");

  await housekeeping(dir);
  const log = read(runtimePath(dir, "housekeeping.log"));
  assert.ok(log.includes("task=ff"), log);
  assert.ok(log.includes("via=ancestry"), log);
  assert.ok(log.includes("action=purge"), log);
});

test("a run stamps last-housekeeping, and the status page counts its age", async (t) => {
  const dir = hkPlainProject(t);
  await housekeeping(dir);
  assert.ok(fs.existsSync(runtimePath(dir, "last-housekeeping")));

  const r = await jig(dir, ["status"]);
  assert.ok(outOf(r).includes("housekeeping: 0 days ago"), outOf(r));
});

test("a project with no task workspaces says so and exits 0", async (t) => {
  const dir = hkPlainProject(t);
  fs.rmSync(path.join(dir, ".ai", "workspace", "tasks"), { recursive: true, force: true });

  const r = await housekeeping(dir);
  assert.equal(r.code, 0, outOf(r));
  assert.ok(outOf(r).includes("no task workspaces"), outOf(r));
});

test("an unknown argument is refused with the usage", async (t) => {
  const dir = hkPlainProject(t);
  const r = await housekeeping(dir, ["--wat"]);
  assert.equal(r.code, 1, outOf(r));
  assert.ok(outOf(r).includes("usage: jig housekeeping"), outOf(r));
});

test("an invalid trash ttl stops the run instead of becoming zero days", async (t) => {
  // A typo in config must stop the run, not become "0 days" and expire the entire trash directory.
  const dir = hkPlainProject(t);
  setConfig(dir, "housekeeping.trash_ttl", "7 days");

  const r = await housekeeping(dir);
  assert.equal(r.code, 1, outOf(r));
  assert.ok(outOf(r).includes("invalid duration"), outOf(r));
});

test("an invalid trash ttl in the local config stops the run the same way", async (t) => {
  // The local layer (ADR-0038) is validated exactly like the project one.
  const dir = hkPlainProject(t);
  localConfig(dir, "housekeeping.trash_ttl" + ": " + "7 days");

  const r = await housekeeping(dir);
  assert.equal(r.code, 1, outOf(r));
  assert.ok(outOf(r).includes("invalid duration"), outOf(r));
});

test("a directory of the tasks directory that is not a task id is skipped", async (t) => {
  const dir = hkPlainProject(t);
  fs.mkdirSync(taskPath(dir, ".hidden"), { recursive: true });
  fs.writeFileSync(taskPath(dir, ".hidden", "state"), "status: consolidated\n");

  const r = await housekeeping(dir);
  assert.equal(r.code, 0, outOf(r));
  assert.ok(fs.statSync(taskPath(dir, ".hidden")).isDirectory());
});

// --- forge tier (alternatives.md C1) -----------------------------------------------------------------------------------

test("the forge's state wins over ancestry", async (t) => {
  const dir = hkMergeProject(t);
  // The branch is unmerged locally; the forge says it was merged.
  const { o } = githubForge(t, dir, ["still-open", "main", "MERGED"]);
  fixtureTask(dir, "op", "still-open", "consolidated");

  const out = outOf(await housekeeping(dir, ["--verbose"], o));
  assert.ok(out.includes("remote=merged via=forge"), out);
  assert.ok(exists(dir, `.ai/runtime/trash/${PINNED_DAY}/op/state`));
});

test("the forge reports a closed pull request, which ancestry cannot", async (t) => {
  const dir = hkMergeProject(t);
  const { o } = githubForge(t, dir, ["still-open", "main", "CLOSED"]);
  fixtureTask(dir, "op", "still-open", "active");

  const r = await housekeeping(dir, ["--verbose"], o);
  const out = outOf(r);
  assert.equal(r.code, 0, out);
  assert.ok(out.includes("remote=closed via=forge"), out);
  assert.ok(out.includes("flags=abandoned?"), out);
  assert.ok(fs.existsSync(taskPath(dir, "op")));
});

/** `ssh -G <host>` as the bash tests' stub answered it: the alias github-personal reaches github.com, any host itself. */
const sshAliases = (inner: ExecFn): ExecFn => (cmd, args, opts) => {
  if (cmd !== "ssh") return inner(cmd, args, opts);
  const host = args[1] ?? "";
  const stdout = host === "github-personal" ? "user git\nhostname github.com\nport 22\n" : `hostname ${host}\n`;
  return Promise.resolve({ code: 0, stdout: Buffer.from(stdout), stderr: Buffer.alloc(0) });
};

test("forge auto sees GitHub behind an ssh host alias", async (t) => {
  const dir = hkMergeProject(t);
  const { o } = githubRows(t, dir, [["still-open", "main", "MERGED"]], "git@github-personal:example/example.git");
  setConfig(dir, "forge", "auto");
  fixtureTask(dir, "op", "still-open", "consolidated");

  const out = outOf(await housekeeping(dir, ["--verbose"], { ...o, wrapExec: sshAliases }));
  assert.ok(out.includes("remote=merged via=forge"), out);
});

test("forge auto with an ssh alias of an unknown host stays none", async (t) => {
  const dir = hkMergeProject(t);
  const { o } = githubRows(t, dir, [["still-open", "main", "MERGED"]], "git@git.example.org:example/example.git");
  setConfig(dir, "forge", "auto");
  fixtureTask(dir, "op", "still-open", "consolidated");

  const out = outOf(await housekeeping(dir, ["--verbose"], { ...o, wrapExec: sshAliases }));
  assert.ok(!out.includes("via=forge"), out);
});

test("forge none skips the tier entirely", async (t) => {
  const dir = hkMergeProject(t);
  const { o } = githubForge(t, dir, ["still-open", "main", "MERGED"]);
  setConfig(dir, "forge", "none");
  fixtureTask(dir, "op", "still-open", "consolidated");

  const out = outOf(await housekeeping(dir, ["--verbose"], o));
  assert.ok(out.includes("via=none"), out);
  assert.ok(!out.includes("via=forge"), out);
  assert.ok(fs.existsSync(taskPath(dir, "op")));
});

test("a branch with no pull request falls through to ancestry", async (t) => {
  const dir = hkMergeProject(t);
  const { o } = githubForge(t, dir, ["some-other-branch", "main", "MERGED"]);
  fixtureTask(dir, "ff", "ff-merged", "consolidated");

  const out = outOf(await housekeeping(dir, ["--verbose"], o));
  assert.ok(out.includes("remote=merged via=ancestry"), out);
});

test("an invalid forge value stops the run", async (t) => {
  const dir = hkPlainProject(t);
  setConfig(dir, "forge", "bitbucket");

  const r = await housekeeping(dir);
  assert.equal(r.code, 1, outOf(r));
  assert.ok(outOf(r).includes("invalid forge"), outOf(r));
});

// --- forge wrong-base (ADR-0039) -----------------------------------------------------------------------------------------
// A pull request into a branch other than the task's own base is not the task's landing: a phase merged into `main` instead
// of its epic, or stacked on another phase's branch, must not read as done.

test("a pull request into the task's own non-default base decides as before", async (t) => {
  const dir = hkPlainProject(t);
  git(dir, "branch", "epic/x");
  git(dir, "branch", "op");
  const { o } = githubForge(t, dir, ["op", "epic/x", "MERGED"]);
  fixtureTask(dir, "op", "op", "consolidated", "base_branch:epic/x");

  const r = await housekeeping(dir, ["--verbose"], o);
  const out = outOf(r);
  assert.equal(r.code, 0, out);
  assert.ok(out.includes("remote=merged via=forge"), out);
  assert.ok(!out.includes("flags=wrong-base"), out);
  assert.ok(exists(dir, `.ai/runtime/trash/${PINNED_DAY}/op/state`));
});

test("a pull request merged into another base flags wrong-base and is not a landing", async (t) => {
  const dir = hkPlainProject(t);
  git(dir, "branch", "op");
  const { o } = githubForge(t, dir, ["op", "release", "MERGED"]);
  fixtureTask(dir, "op", "op", "consolidated");

  const r = await housekeeping(dir, ["--verbose"], o);
  const out = outOf(r);
  assert.equal(r.code, 3, out);
  assert.ok(out.includes("remote=unknown via=forge"), out);
  assert.ok(out.includes("flags=wrong-base"), out);
  assert.ok(out.includes("needs you (1):"), out);
  assert.ok(out.includes("  pull request merged into release, not main: op"), out);
  assert.ok(fs.existsSync(taskPath(dir, "op")));

  const s = outOf(await jig(dir, ["status"]));
  assert.ok(s.includes("wrong base: 1 task(s)"), s);
});

test("a stacked pull request into another task's branch flags wrong-base", async (t) => {
  // "Another base" need not be the project's default: a phase stacked on another task's branch is as much a wrong landing.
  const dir = hkPlainProject(t);
  git(dir, "branch", "op");
  const { o } = githubForge(t, dir, ["op", "task/phase1", "MERGED"]);
  fixtureTask(dir, "op", "op", "active");

  const r = await housekeeping(dir, ["--verbose"], o);
  const out = outOf(r);
  assert.equal(r.code, 3, out);
  assert.ok(out.includes("flags=wrong-base"), out);
  assert.ok(out.includes("  pull request merged into task/phase1, not main: op"), out);
});

test("a newer open pull request into the task's base beats an older one merged elsewhere", async (t) => {
  const dir = hkPlainProject(t);
  git(dir, "branch", "op");
  const { o } = githubRows(t, dir, [
    ["op", "release", "MERGED"],
    ["op", "main", "OPEN"],
  ]);
  fixtureTask(dir, "op", "op", "active");

  const r = await housekeeping(dir, ["--verbose"], o);
  const out = outOf(r);
  assert.equal(r.code, 0, out);
  assert.ok(out.includes("remote=open via=forge"), out);
  assert.ok(!out.includes("flags=wrong-base"), out);
});

// --- session hook (domains/housekeeping) --------------------------------------------------------------------------------
// The hook's own run is core/housekeeping/session-hook.ts; the script that starts it is held by tests/session-hooks-ts.t.sh.

const HOOK_KEYS = { local: new Set(["housekeeping.cadence", "checkout.busy_ttl"]), localOnly: new Set<string>() };

/** The session start's run in the project, as the launcher starts it: detached from the session, here awaited. */
function hookRun(dir: string): Promise<void> {
  return sessionHook({ root: dir, exec: execWith(dir, undefined), clock: fixedClock(Number(PINNED_NOW)), env: { HOME: dir, JIG_NOW: PINNED_NOW } }, HOOK_KEYS, undefined);
}

test("the session hook runs housekeeping when it is due and not again inside the cadence", async (t) => {
  const dir = hkPlainProject(t);
  assert.ok(!fs.existsSync(runtimePath(dir, "last-housekeeping")));

  await hookRun(dir);
  assert.ok(fs.existsSync(runtimePath(dir, "last-housekeeping")), "the hook did not run housekeeping");
  const log = read(runtimePath(dir, "housekeeping.log"));
  assert.equal(log.split("\n").filter((l) => l.startsWith("--- run ")).length, 1, log);

  // Inside the cadence it is a noop.
  await hookRun(dir);
  assert.equal(read(runtimePath(dir, "housekeeping.log")), log, "the hook ran housekeeping again inside the cadence");
});

test("the session hook reads the cadence from the local config over the project's", async (t) => {
  // The project cadence (0d) would make the hook run again at once; a local override of 30d must make it a noop.
  const dir = hkPlainProject(t);
  setConfig(dir, "housekeeping.cadence", "0d");
  await hookRun(dir);
  const log = read(runtimePath(dir, "housekeeping.log"));
  await hookRun(dir);
  assert.notEqual(read(runtimePath(dir, "housekeeping.log")), log, "a 0d cadence must run the hook again");

  const again = read(runtimePath(dir, "housekeeping.log"));
  localConfig(dir, "housekeeping.cadence" + ": " + "30d");
  await hookRun(dir);
  assert.equal(read(runtimePath(dir, "housekeeping.log")), again, "the hook ignored the local cadence override");
});

test("the session hook reads a multi-day cadence and stays silent on its idle path", async (t) => {
  const dir = hkPlainProject(t);
  setConfig(dir, "housekeeping.cadence", "7d");
  await hookRun(dir);
  const stamp = runtimePath(dir, "last-housekeeping");
  const threeDays = new Date(Date.now() - 3 * 86400 * 1000);
  fs.utimesSync(stamp, threeDays, threeDays);
  const log = read(runtimePath(dir, "housekeeping.log"));

  await hookRun(dir);
  assert.equal(read(runtimePath(dir, "housekeeping.log")), log, "the hook ran housekeeping again inside a 7d cadence");
});

// --- trunk-based work has no local evidence of landing -----------------------------------------------------------------

test("a task on the base branch is unknown, not merged", async (t) => {
  // `merge-base --is-ancestor main main` is trivially true, so an ancestry check on a task whose branch IS the base branch
  // would call every such task merged and make every consolidated workspace a purge candidate on the first run.
  const dir = hkPlainProject(t);
  fixtureTask(dir, "trunk", "main", "consolidated");

  const out = outOf(await housekeeping(dir, ["--verbose"]));
  assert.ok(out.includes("trunk status=consolidated remote=unknown via=none action=preserve"), out);
  assert.ok(fs.existsSync(taskPath(dir, "trunk")));
});

test("an active task on the trunk is not flagged for consolidation", async (t) => {
  // The same bug from the other side: `active` + `merged` flags needs-consolidation and exits 3; for every in-progress task
  // of the default workflow that would make exit 3 meaningless.
  const dir = hkPlainProject(t);
  fixtureTask(dir, "t1", "main", "active");
  fixtureTask(dir, "t2", "main", "ready");

  const r = await housekeeping(dir);
  assert.equal(r.code, 0, outOf(r));
  assert.ok(!outOf(r).includes("needs you"), outOf(r));
});

test("the base branch of the config is honoured", async (t) => {
  const dir = hkPlainProject(t);
  setConfig(dir, "git.base_branch", "trunk");
  // The task sits on `main`, which is no longer the base branch, so ancestry is a real question again.
  fixtureTask(dir, "t", "main", "consolidated");

  const r = await housekeeping(dir, ["--dry-run", "--verbose"]);
  assert.equal(r.code, 0, outOf(r));
  assert.ok(outOf(r).includes("t status=consolidated"), outOf(r));
});

// --- the report reflects one run, not the whole log ---------------------------------------------------------------------

test("the status page counts a task flagged across several runs once", async (t) => {
  const dir = hkMergeProject(t);
  fixtureTask(dir, "ff", "ff-merged", "active");

  for (let i = 0; i < 3; i++) await housekeeping(dir);

  const s = outOf(await jig(dir, ["status"]));
  assert.ok(s.includes("needs consolidation: 1 task(s)"), s);
});

test("the status page forgets a flag once the task is consolidated", async (t) => {
  const dir = hkMergeProject(t);
  fixtureTask(dir, "ff", "ff-merged", "active");

  await housekeeping(dir);
  assert.ok(outOf(await jig(dir, ["status"])).includes("needs consolidation: 1 task(s)"));

  // Consolidate it: the next run purges it, and the stale flag of the previous run must not keep being reported.
  await ok(dir, ["task", "set", "ff", "class", "T0"]);
  await ok(dir, ["task", "set", "ff", "status", "ready"]);
  await ok(dir, ["task", "set", "ff", "knowledge_consolidated", "true"]);
  await ok(dir, ["task", "set", "ff", "status", "consolidated"]);
  await housekeeping(dir);
  assert.ok(!outOf(await jig(dir, ["status"])).includes("needs consolidation"));
});

test("the log marks each run", async (t) => {
  const dir = hkPlainProject(t);
  await housekeeping(dir);
  await housekeeping(dir);
  const runs = read(runtimePath(dir, "housekeeping.log")).split("\n").filter((l) => l.startsWith("--- run "));
  assert.equal(runs.length, 2);
});

test("a dry run writes no run marker", async (t) => {
  const dir = hkPlainProject(t);
  await housekeeping(dir, ["--dry-run"]);
  assert.ok(!fs.existsSync(runtimePath(dir, "housekeeping.log")));
});
