// Moved from tests/housekeeping.t.sh (v0.51.2 and live), task bash-tests-to-ts-5, block HK4: what a housekeeping run says of the staging
// flow: each task's staging state is derived every run and goes into the log and the report, never into the task's state (ADR-0005); a
// task waiting on staging is kept and named stale, never archived; the drift report follows the run's own; a pull request into the
// staging branch is the flow's own step, not wrong-base, and what CI landed on staging is read from git. The project is the staging
// project of park-helpers.ts (the bash tests' `fixture_staging_repo`), its forge a table.

import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { fixtureTask, daysAgo, ghStub } from "./hk-policy-helpers.ts";
import { logText } from "./hk-branch-helpers.ts";
import { Park } from "./park-helpers.ts";
import { jig } from "./task-helpers.ts";
import type { JigOpts, Result, TestCtx } from "./task-helpers.ts";

/** `hk_staging_setup`: the staging project with no forge and no fetch, its five tasks active as `fixture_task` made them. */
function stagingProject(t: TestCtx): Park {
  const p = new Park(t);
  p.appendConfig("housekeeping.fetch: false");
  for (const id of ["on", "behind", "promoted", "never", "fresh"]) p.rewriteState(id, (s) => s.replace(/^status: ready$/m, "status: active"));
  return p;
}

const out = (r: Result): string => r.out + r.err;

/** `jig <args>` in the staging project with the forge of the test instead of the project's own. */
const withForge = (p: Park, o: JigOpts, ...args: string[]): Promise<Result> => jig(p.dir, args, { forge: p.forge, ...o, env: { ...p.env, ...o.env } });

test("a run reports each task's staging state, in the log and the report, never in the task's state", async (t) => {
  const p = stagingProject(t);
  const r = await p.jig("housekeeping", "--verbose");
  const o = out(r);
  assert.ok(o.includes("on status=active remote=unknown via=none action=preserve staging=on"), o);
  assert.ok(o.includes("behind status=active remote=unknown via=none action=preserve staging=behind"), o);
  assert.ok(o.includes("never status=active remote=unknown via=none action=preserve\n"), o);
  assert.ok(o.includes("  behind staging: behind"), o);
  assert.ok(o.includes("  on staging: on, promoted"), o);
  assert.ok(logText(p.dir).includes("task=promoted status=active remote=unknown via=none action=preserve staging=on"), logText(p.dir));
  assert.ok(!p.state("on").includes("staging"), p.state("on"));
  // Off the staging flow the run says what it always said.
  p.cfg("git.flow", "direct");
  const direct = await p.jig("housekeeping", "--verbose");
  assert.ok(!out(direct).includes("staging"), out(direct));
});

test("a task waiting on staging is kept and named stale, not archived like one nobody touches", async (t) => {
  // adr-20261112-a-task-waiting-at-staging-is-parked-and-resuming-it-is-its-status
  const p = stagingProject(t);
  const old = daysAgo(90);
  fixtureTask(p.dir, "on", "task/on", "active", `updated_at:${old}`);
  fixtureTask(p.dir, "never", "task/never", "active", `updated_at:${old}`);

  const r = await p.jig("housekeeping", "--verbose");
  assert.ok(out(r).includes("on status=active remote=unknown via=none action=preserve flags=STALE_CANDIDATE staging=on"), out(r));
  assert.ok(out(r).includes("never status=active remote=unknown via=none action=archive reason=stale"), out(r));
  assert.ok(p.state("on").includes("status: active"), p.state("on"));
});

test("a run prints the staging drift report after its own, as status words it, and none on the direct flow", async (t) => {
  // A task waiting on staging past git.staging_stale_after, work on staging no live task branch holds, and a promotion the forge cache
  // calls conflicting.
  const p = stagingProject(t);
  p.appendConfig("git.staging_stale_after: 0d");
  p.git("checkout", "-q", "-B", "staging", "origin/staging");
  fs.writeFileSync(p.file("direct.txt"), "direct\n");
  p.git("add", "direct.txt");
  p.git("commit", "-q", "-m", "straight onto staging");
  p.git("push", "-q", "origin", "staging");
  p.git("checkout", "-q", "main");
  p.git("branch", "-D", "-q", "staging");
  p.git("fetch", "-q", "origin");
  p.appendState("promoted", "promote_url: https://example.test/pull/7\n");
  p.writeCache("task/promoted\tmain\topen\t-\t2026-11-12T09:00:00Z\t-\thttps://example.test/pull/7\tconflicting\n");

  // The days a task has waited run from the commit that put it on staging, made just now: the run is on the real clock, not the pinned one.
  const real = { env: { JIG_NOW: String(Math.floor(Date.now() / 1000)) } };
  const r = await withForge(p, real, "housekeeping");
  const o = out(r);
  assert.ok(o.includes("staging: on has waited on staging 0 day(s) with no promotion (jig task promote on)"), o);
  assert.ok(o.includes("staging: behind has waited on staging 0 day(s) with no promotion (jig task promote behind)"), o);
  assert.ok(!o.includes("staging: promoted has waited"), o);
  assert.ok(o.includes("staging: 1 commit(s) of yours on staging that the base does not have and no live task branch holds"), o);
  assert.ok(o.includes("staging: the promotion of promoted conflicts with main as of 2026-11-12T09:00:00Z (run jig task promote promoted again)"), o);
  p.cfg("git.flow", "direct");
  const direct = await withForge(p, real, "housekeeping");
  assert.ok(!out(direct).includes("staging:"), out(direct));
});

test("a pull request merged into staging is not wrong-base, and on the direct flow it is", async (t) => {
  // A pull request merged into the staging branch is the flow's own step, not work landed outside the task's base (ADR-0039 before the
  // staging flow).
  const p = stagingProject(t);
  p.cfg("forge", "github");
  const { o } = ghStub(t, ["task/on\tstaging\tMERGED"]);

  const a = await withForge(p, o, "housekeeping", "--verbose");
  assert.equal(a.code, 0, out(a));
  assert.ok(out(a).includes("on status=active remote=unknown via=none action=preserve staging=on"), out(a));
  assert.ok(!out(a).includes("wrong-base"), out(a));
  const s = await withForge(p, o, "status");
  assert.ok(!out(s).includes("wrong base"), out(s));
  // On the direct flow the same pull request is still work in the wrong place.
  p.cfg("git.flow", "direct");
  const d = await withForge(p, o, "housekeeping", "--verbose");
  assert.ok(out(d).includes("on status=active remote=unknown via=forge action=preserve flags=wrong-base"), out(d));
});

test("a run reads what CI landed on staging from git, keeps the task from the stale archive and flags nothing", async (t) => {
  // With `git.staging_land: external` CI merges a task into the staging branch and the forge knows no pull request of it.
  const p = stagingProject(t);
  p.appendConfig("git.staging_land: external");
  p.cfg("forge", "github");
  const { o } = ghStub(t, []);
  p.ciLands("never");
  fixtureTask(p.dir, "never", "task/never", "active", `updated_at:${daysAgo(90)}`);

  const r = await withForge(p, o, "housekeeping", "--verbose");
  assert.ok(out(r).includes("never status=active remote=unknown via=none action=preserve flags=STALE_CANDIDATE staging=on"), out(r));
  assert.ok(!out(r).includes("wrong-base"), out(r));
  assert.ok(!out(r).includes("action=archive"), out(r));
  assert.ok(p.state("never").includes("status: active"), p.state("never"));
});

test("a closed pull request into staging is not abandoned work when git shows it on staging", async (t) => {
  // A landing pushed directly, its pull request closed by hand: no `abandoned?` and no advice to abandon the task.
  const p = stagingProject(t);
  p.cfg("forge", "github");
  const { o } = ghStub(t, ["task/on\tstaging\tCLOSED"]);

  const r = await withForge(p, o, "housekeeping", "--verbose");
  assert.equal(r.code, 0, out(r));
  assert.ok(out(r).includes("on status=active remote=closed via=forge action=preserve staging=on"), out(r));
  assert.ok(!out(r).includes("abandoned?"), out(r));
  assert.ok(!out(r).includes("jig task abandon"), out(r));
});

test("an open pull request into staging keeps an old task from the stale archive", async (t) => {
  // The pull request a staging `task ship` leaves is into the staging branch: while it is open the task is kept as one with an open pull
  // request into its base is.
  const p = stagingProject(t);
  p.cfg("forge", "github");
  fixtureTask(p.dir, "never", "task/never", "active", `updated_at:${daysAgo(90)}`);
  const { o } = ghStub(t, ["task/never\tstaging\tOPEN"]);

  const r = await withForge(p, o, "housekeeping", "--verbose");
  assert.ok(out(r).includes("never status=active remote=open via=forge action=preserve"), out(r));
  assert.ok(!out(r).includes("action=archive"), out(r));
  assert.ok(p.state("never").includes("status: active"), p.state("never"));
});
