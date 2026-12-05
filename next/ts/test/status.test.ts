// `jig status` and its page in-process (core/status). What it prints and draws is held to the bash recordings by
// tests/parity-status-ts.t.sh; these pin the parts a replay does not reach on its own: the escaping, the counts'
// revision rule, the refusals and the redraw's bookkeeping.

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
import { refuseUnported } from "../src/core/status/report.ts";
import { utcEpoch, whenLocal } from "../src/core/status/zone.ts";
import { autopilotFacts, autopilotNote } from "../src/core/status/world.ts";
import { hkFlaggedIds, hkLastRun, hkWorktree } from "../src/core/housekeeping/read.ts";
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

test("a world the port does not draw is refused by name", (t) => {
  const root = makeProject(tmpDir(t), "git.base_branch: main\ngit.flow: staging\n");
  assert.throws(() => refuseUnported(ctx(root)), /status: the staging flow is not ported to TypeScript yet/);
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
  assert.deepEqual(hkFlaggedIds(c, "needs-consolidation"), ["open", "Bad..id"]);
  assert.deepEqual(hkLastRun(c), { at: "2026-01-02T00:00:00Z", forge: "-" });
  assert.equal(hkWorktree(c, "wk"), "/no where/at all");
  assert.equal(hkWorktree(c, "w"), "");
  assert.deepEqual(hkFlaggedIds(c, "worktree-kept"), []);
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
