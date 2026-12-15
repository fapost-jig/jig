// `jig status` and its page in-process (core/status). What it prints and draws was held to the bash recordings by the
// parity replay until it was retired; these pin the parts a replay did not reach on its own: the escaping, the counts'
// revision rule, the refusals, the staging drift's words and the redraw's bookkeeping.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fixedClock } from "../src/core/clock.ts";
import type { JigCtx } from "../src/core/context.ts";
import { exec } from "../src/core/exec.ts";
import { KEY_LISTS } from "../src/core/config/registry.ts";
import { revisionRead } from "../src/core/storage/revision.ts";
import { readCounts, saveCounts } from "../src/core/status/counts.ts";
import { pageDirty, pageEnd, pageFlushLater, pageTouchLater, statusPage } from "../src/core/status/status.ts";
import { h } from "../src/core/status/page.ts";
import { driftLines, staleAfter } from "../src/core/staging/drift.ts";
import { parkedWords } from "../src/core/status/staging.ts";
import { utcEpoch, whenLocal } from "../src/core/status/zone.ts";
import { autopilotFacts, autopilotNote } from "../src/core/status/world.ts";
import { flaggedIds, lastRun } from "../src/core/housekeeping/flagged.ts";
import { hkStale, shippingSince } from "../src/core/status/attention.ts";
import { makeProject, repoRoot, tmpDir } from "./helpers.ts";

function ctx(root: string, seconds = 1790000000): JigCtx {
  return { root, exec, clock: fixedClock(seconds), env: { HOME: root }, keys: KEY_LISTS, lib: path.join(repoRoot, "scripts", "lib") };
}

test("every value on the page is escaped for text and attributes", () => {
  assert.equal(h(`a&b<c>"d"'e'`), "a&amp;b&lt;c&gt;&quot;d&quot;&#39;e&#39;");
  assert.equal(h("plain"), "plain");
});

test("a time that is not UTC ISO is shown as it is", () => {
  assert.equal(whenLocal("yesterday"), "yesterday");
  assert.equal(utcEpoch("2026-01-02T03:04:05Z"), Date.UTC(2026, 0, 2, 3, 4, 5) / 1000);
  assert.equal(utcEpoch("2026-13-02T03:04:05Z"), undefined);
});

test("saved counts raise the revision when a count changes, never for the time alone", (t) => {
  const root = makeProject(tmpDir(t));
  const c = ctx(root);
  saveCounts(c, { proposals: 1, sources: 0, pending: undefined, at: "2026-01-01T00:00:00Z" });
  const first = revisionRead(root);
  assert.ok(first > 0);
  assert.equal(fs.readFileSync(path.join(root, ".ai", "runtime", "status-counts"), "utf8"), "at: 2026-01-01T00:00:00Z\nproposals: 1\nsources_changed: 0\npending: unknown\n");
  saveCounts(c, { proposals: 1, sources: 0, pending: undefined, at: "2026-01-02T00:00:00Z" });
  assert.equal(revisionRead(root), first);
  saveCounts(c, { proposals: 2, sources: 0, pending: undefined, at: "2026-01-02T00:00:00Z" });
  assert.equal(revisionRead(root), first + 1);
  assert.deepEqual(readCounts(c), { proposals: 2, sources: 0, pending: undefined, at: "2026-01-02T00:00:00Z" });
});

test("the staging drift report is worded line by line, in its order", () => {
  const lines = driftLines("qa", {
    invalid: "soon",
    unpromoted: [
      { id: "a", branch: "task/a", base: "main", days: 3, here: true },
      { id: "b", branch: "task/b", base: "main", days: 0, here: false },
    ],
    conflicting: [{ id: "a", branch: "task/a", base: "main", at: "2026-11-12T09:00:00Z", url: "https://x.test/pull/1" }],
    unowned: { count: 2, command: "jig staging ack", commits: [] },
  });
  assert.deepEqual(lines, [
    "staging: git.staging_stale_after: 'soon' is not a duration (e.g. 14d); tasks waiting on qa are not named",
    "staging: a has waited on qa 3 day(s) with no promotion (jig task promote a)",
    "staging: b has waited on qa 0 day(s) with no promotion (jig task promote b, from any checkout, or ask its owner)",
    "staging: the promotion of a conflicts with main as of 2026-11-12T09:00:00Z (run jig task promote a again)",
    "staging: 2 commit(s) of yours on qa that the base does not have and no live task branch holds (list them: jig staging ack --dry-run; mark them as known: jig staging ack)",
  ]);
  assert.equal(parkedWords({ reason: "review", hint: "landing", review: "approved", waiting: "-" }), "review, landing");
  assert.equal(parkedWords({ reason: "signal", hint: "-", review: "-", waiting: "-" }), "signal");
});

test("git.staging_stale_after is a duration of at most eight digits, a leading zero included", (t) => {
  for (const [value, ok] of [["14d", true], ["08d", true], ["30", true], ["2h", true], ["soon", false], ["d", false], ["123456789d", false]] as const) {
    const root = makeProject(tmpDir(t), `git.base_branch: main\ngit.staging_stale_after: ${value}\n`);
    assert.equal(staleAfter(ctx(root)), ok ? value : undefined, value);
  }
});

test("a redraw writes no page where none was asked for", async (t) => {
  const root = makeProject(tmpDir(t));
  assert.equal(await statusPage(ctx(root), "refresh", () => undefined), "");
  assert.equal(fs.existsSync(path.join(root, ".ai", "runtime", "status.html")), false);
});

test("the redraws a command asked for are drawn when it ends, and only those", async (t) => {
  const root = makeProject(tmpDir(t));
  const page = path.join(root, ".ai", "runtime", "status.html");
  fs.mkdirSync(path.dirname(page), { recursive: true });
  fs.writeFileSync(page, "old");
  // Dirty, but nothing asked for a flush and the command did not fail: the page stays.
  pageDirty();
  await pageEnd(() => Promise.resolve(ctx(root)), false);
  assert.equal(fs.readFileSync(page, "utf8"), "old");
  // A flush asked for with nothing changed draws nothing either.
  pageFlushLater();
  let asked = false;
  await pageEnd(() => {
    asked = true;
    return Promise.resolve(ctx(root));
  }, false);
  assert.equal(asked, false);
  // A touch asked for draws (here a refusal of the uninstalled project leaves the page as it is, silently).
  pageTouchLater();
  await pageEnd(() => {
    asked = true;
    return Promise.resolve(ctx(root));
  }, false);
  assert.equal(asked, true);
});

test("a run's facts are its journal's last stage since a start or resume, and its last stop", (t) => {
  const root = makeProject(tmpDir(t));
  const dir = path.join(root, ".ai", "workspace", "tasks", "a");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "state"), "task_id: a\nstatus: active\nautopilot: stopped\nautopilot_repairs: 1\nautopilot_phase: s/2\n");
  fs.writeFileSync(
    path.join(dir, "autopilot"),
    "2026-01-01T00:00:00Z\tstart\t\n2026-01-01T00:01:00Z\tstage\timplement\n2026-01-01T00:02:00Z\tstop\twhich way?\n2026-01-01T00:03:00Z\tresume\tthis way\n2026-01-01T00:04:00Z\tstop",
  );
  assert.deepEqual(autopilotFacts(ctx(root), "a"), {
    state: "stopped",
    repairs: "1",
    stage: "-",
    stageAt: "-",
    stop: "-",
    stopAt: "2026-01-01T00:04:00Z",
    phase: "s/2",
    handover: "-",
    answered: "-",
  });
  assert.equal(autopilotNote(ctx(root), "a"), "autopilot=stopped");
  fs.writeFileSync(path.join(dir, "state"), "task_id: a\nstatus: active\n");
  assert.equal(autopilotFacts(ctx(root), "a"), undefined);
  assert.equal(autopilotNote(ctx(root), "a"), "");
});

test("a housekeeping flag stands until this disk disproves it, and a bad id keeps its card", (t) => {
  const root = makeProject(tmpDir(t));
  const write = (rel: string, text: string): void => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  };
  write(".ai/workspace/tasks/done/state", "task_id: done\nstatus: consolidated\n");
  write(".ai/workspace/tasks/open/state", "task_id: open\nstatus: ready\n");
  write(
    ".ai/runtime/housekeeping.log",
    [
      "--- run 2026-01-01T00:00:00Z forge=github",
      "2026-01-01T00:00:00Z task=gone flags=needs-consolidation",
      "--- run 2026-01-02T00:00:00Z",
      "2026-01-02T00:00:00Z task=done flags=needs-consolidation",
      "2026-01-02T00:00:00Z task=open flags=needs-consolidation",
      "2026-01-02T00:00:00Z task=Bad..id flags=needs-consolidation",
      "2026-01-02T00:00:00Z task=wk worktree=/no where/at all action=keep flags=worktree-kept",
      "",
    ].join("\n"),
  );
  const c = ctx(root);
  assert.deepEqual(flaggedIds(c, "needs-consolidation"), ["open", "Bad..id"]);
  assert.deepEqual(lastRun(c), { at: "2026-01-02T00:00:00Z", forge: "-" });
  assert.deepEqual(flaggedIds(c, "worktree-kept"), []);
});

test("pull request data is stale after the cadence, or when the forge failed", (t) => {
  const root = makeProject(tmpDir(t), "git.base_branch: main\nhousekeeping.cadence: 2d\n");
  const at = "2026-01-01T00:00:00Z";
  const e = utcEpoch(at) as number;
  assert.equal(hkStale(ctx(root, e + 2 * 86400), at, "github"), false);
  assert.equal(hkStale(ctx(root, e + 2 * 86400 + 1), at, "github"), true);
  assert.equal(hkStale(ctx(root, e), at, "failed"), true);
  assert.equal(hkStale(ctx(root, e), "not a time", "github"), true);
});

test("a ship waits for CI only while its process lives and its deadline has not passed", (t) => {
  const root = makeProject(tmpDir(t));
  const dir = path.join(root, ".ai", "runtime", "shipping");
  fs.mkdirSync(dir, { recursive: true });
  const now = Math.floor(Date.now() / 1000);
  fs.writeFileSync(path.join(dir, "t1"), `pid: ${process.pid}\nsince: 2026-01-01T00:00:00Z\ndeadline: ${now + 3600}\n`);
  assert.equal(shippingSince(ctx(root), "t1"), "2026-01-01T00:00:00Z");
  fs.writeFileSync(path.join(dir, "t1"), `pid: ${process.pid}\nsince: 2026-01-01T00:00:00Z\ndeadline: ${now - 10}\n`);
  assert.equal(shippingSince(ctx(root), "t1"), "");
  assert.equal(shippingSince(ctx(root), "none"), "");
});
