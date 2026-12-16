// What `jig status`, `jig status --json` and `jig task list --json` ask git when several tasks live in worktrees of one clone
// (task status-git-speed): the same read is not asked twice in one run (the run's memory of git's answers, core/exec.ts
// runExec; the throwaway index of reviewTrees does not make it forget), the per-task work runs side by side (more than one
// git process in flight) and still prints the tasks in order with each one's own uncommitted count, whichever finishes
// first, the same bytes as when every call runs alone, and no throwaway index is left in the temp directory, also when a
// task's git call fails. The staging flow's walk runs once per `status --json`, and each of its callers gets a copy of its own.

import assert from "node:assert/strict";
import fs from "node:fs";
import nodeOs from "node:os";
import { test } from "node:test";
import { exec as realExec, gitRead, runExec } from "../src/core/exec.ts";
import { stagingWalk } from "../src/core/staging/parked.ts";
import { jigCtx } from "./config-helpers.ts";
import type { ExecFn, ExecOpts, ExecResult } from "../src/core/exec.ts";
import { commitAll } from "./fixture-helpers.ts";
import { installed, reportLines, status } from "./status-head-helpers.ts";
import { stagingRepo } from "./status-flow-helpers.ts";
import { git as gitIn, jig, jigTask, ok, writeFile } from "./task-helpers.ts";
import type { JigOpts, TestCtx } from "./task-helpers.ts";
import { tmpDir } from "./helpers.ts";

interface Call {
  readonly args: readonly string[];
  readonly cwd: string | undefined;
  readonly env: string;
  /** What the call was given on stdin, as text; "" for none. */
  readonly input: string;
}

const RECEIPT = "stage: review\ndiff: x\ncontext: -\ndesign: -\nfindings: -\n";

/** Three tasks started in worktrees of one clone, each with a receipt, with 2, 0 and 1 uncommitted files. */
async function threeTasks(t: TestCtx): Promise<{ dir: string; wts: string[] }> {
  const dir = await installed(t);
  commitAll(dir, "jig init snapshot");
  const wts: string[] = [];
  for (const [i, id] of ["T-1", "T-2", "T-3"].entries()) {
    await ok(dir, ["task", "new", id]);
    const started = await jigTask(dir, ["start", id, "--worktree"]);
    assert.equal(started.code, 0, started.err);
    const wt = started.out.split("\n").filter((l) => l !== "")[0] as string;
    wts.push(wt);
    writeFile(dir, `.ai/workspace/tasks/${id}/receipt`, RECEIPT);
    for (let n = 0; n < [2, 0, 1][i]!; n++) writeFile(wt, `f${n}.txt`, `${n}\n`);
  }
  return { dir, wts };
}

interface Seen {
  readonly calls: Call[];
  peak: number;
}

/** A wrapper that records every git call the base gets, how many were in flight at once, and holds back chosen calls. */
function watch(seen: Seen, hold: (args: readonly string[]) => number = () => 0, answer?: (args: readonly string[]) => ExecResult | undefined): (inner: ExecFn) => ExecFn {
  return (inner) => {
    let flying = 0;
    return async (cmd, args, opts?: ExecOpts) => {
      if (cmd !== "git") return inner(cmd, args, opts);
      seen.calls.push({ args, cwd: opts?.cwd, env: JSON.stringify(Object.entries(opts?.env ?? {}).map(([k, v]) => [k, v ?? null])), input: String(opts?.input ?? "") });
      flying++;
      seen.peak = Math.max(seen.peak, flying);
      try {
        const ms = hold(args);
        if (ms > 0) await new Promise((resolve) => setTimeout(resolve, ms));
        return answer?.(args) ?? (await inner(cmd, args, opts));
      } finally {
        flying--;
      }
    };
  };
}

/** A wrapper under which no two calls are in the base at once. */
function alone(): (inner: ExecFn) => ExecFn {
  return (inner) => {
    let tail: Promise<unknown> = Promise.resolve();
    return (cmd, args, opts) => {
      const mine = tail.then(() => inner(cmd, args, opts));
      tail = mine.catch(() => undefined);
      return mine;
    };
  };
}

const dirOf = (args: readonly string[]): string => args[args.indexOf("-C") + 1] ?? "";

test("tasks are listed in order with their own uncommitted counts whichever finishes first, and no read is asked twice", async (t) => {
  const { dir, wts } = await threeTasks(t);
  const seen: Seen = { calls: [], peak: 0 };
  const slowFirst = (args: readonly string[]): number => (dirOf(args) === wts[0] ? 80 : dirOf(args) === wts[1] ? 40 : 0);
  const r = await status(dir, [], { wrapExec: watch(seen, slowFirst) });
  assert.equal(r.code, 0, r.err);
  const lines = reportLines(r.out).filter((l) => l.startsWith("task "));
  assert.deepEqual(lines.map((l) => l.split(" ")[1]), ["T-1", "T-2", "T-3"]);
  assert.match(lines[0] as string, /uncommitted=2/);
  assert.match(lines[1] as string, /uncommitted=0/);
  assert.match(lines[2] as string, /uncommitted=1/);
  assert.ok(seen.calls.some((c) => c.args.includes("write-tree")), "the fixture makes status work out each task's tree");
  const asked = new Map<string, number>();
  for (const c of seen.calls) {
    if (!gitRead(c.args)) continue;
    const key = JSON.stringify([c.args, c.cwd, c.env]);
    asked.set(key, (asked.get(key) ?? 0) + 1);
  }
  const twice = [...asked].filter(([, n]) => n > 1).map(([k]) => k);
  assert.deepEqual(twice, [], "a read asked twice with the same arguments, directory and environment");
  assert.equal(seen.calls.filter((c) => c.args.includes("worktree") && c.args.includes("list")).length, 1);
  if (nodeOs.availableParallelism() > 1) assert.ok(seen.peak > 1, `most git processes at once: ${seen.peak}`);
});

test("status, status --json and task list --json print the same bytes whether the calls run side by side or one at a time", async (t) => {
  const { dir } = await threeTasks(t);
  const runs: Array<[string, (o: JigOpts) => Promise<{ code: number; out: string; err: string }>]> = [
    ["status", (o) => status(dir, [], o)],
    ["status --json", (o) => status(dir, ["--json"], o)],
    ["task list --json", (o) => jig(dir, ["task", "list", "--json"], o)],
  ];
  for (const [name, go] of runs) {
    const side = await go({});
    const one = await go({ wrapExec: alone() });
    assert.equal(side.code, 0, `${name}: ${side.err}`);
    assert.equal(one.out, side.out, name);
    assert.equal(one.err, side.err, name);
  }
});

test("no throwaway index is left in the temp directory, and a task whose tree git cannot write does not stop the others", async (t) => {
  const { dir, wts } = await threeTasks(t);
  const tmp = tmpDir(t);
  const fail = (args: readonly string[]): ExecResult | undefined =>
    args.includes("write-tree") && dirOf(args) === wts[1] ? { code: 1, stdout: Buffer.alloc(0), stderr: Buffer.from("no") } : undefined;
  for (const argv of [[], ["--json"]]) {
    const seen: Seen = { calls: [], peak: 0 };
    const r = await status(dir, argv, { env: { TMPDIR: tmp }, wrapExec: watch(seen, (a) => (dirOf(a) === wts[0] ? 60 : 0), fail) });
    assert.equal(r.code, 0, r.err);
    if (argv.length === 0) assert.deepEqual(reportLines(r.out).filter((l) => l.startsWith("task ")).map((l) => l.split(" ")[1]), ["T-1", "T-2", "T-3"]);
    assert.ok(seen.calls.some((c) => c.args.includes("write-tree") && dirOf(c.args) === wts[1]), "the failing call was made");
  }
  const list = await jig(dir, ["task", "list", "--json"], { env: { TMPDIR: tmp } });
  assert.equal(list.code, 0, list.err);
  assert.deepEqual(fs.readdirSync(tmp).filter((n) => n.startsWith("jig-task-review-tree")), []);
});

test("three tasks at once use three different throwaway indexes", async (t) => {
  const { dir } = await threeTasks(t);
  const seen: Seen = { calls: [], peak: 0 };
  const r = await status(dir, [], { wrapExec: watch(seen) });
  assert.equal(r.code, 0, r.err);
  const indexes = new Set(seen.calls.map((c) => c.env).filter((e) => e.includes("GIT_INDEX_FILE") && !e.includes('"GIT_INDEX_FILE",null')));
  assert.ok(indexes.size >= 3, `distinct GIT_INDEX_FILE values: ${indexes.size}`);
});

test("on the staging flow `status --json` walks staging once: no commit listing or diff of commits is asked twice", async (t) => {
  const dir = await stagingRepo(t);
  const seen: Seen = { calls: [], peak: 0 };
  const r = await status(dir, ["--json"], { wrapExec: watch(seen) });
  assert.equal(r.code, 0, r.err);
  const asked = new Map<string, number>();
  for (const c of seen.calls) {
    // The walk's own calls: the commits past a base with their times, and the changes of commits read on stdin.
    if (!c.args.includes("--timestamp") && !c.args.includes("diff-tree")) continue;
    const key = JSON.stringify([c.args, c.cwd, c.env, c.input]);
    asked.set(key, (asked.get(key) ?? 0) + 1);
  }
  assert.ok([...asked.keys()].some((k) => k.includes("--timestamp")), "the fixture walks staging");
  assert.ok([...asked.keys()].some((k) => k.includes("--stdin")), "the walk reads the changes of commits");
  assert.deepEqual([...asked].filter(([, n]) => n > 1).map(([k]) => k), []);
});

test("each caller of the staging walk gets a copy of its own: what one changes, the next does not see", async (t) => {
  const dir = await stagingRepo(t);
  let diffs = 0;
  const base: ExecFn = (cmd, args, opts) => {
    if (args.includes("diff-tree")) diffs++;
    return realExec(cmd, args, opts);
  };
  const ctx = { ...jigCtx(dir), exec: runExec(base) };
  const stip = gitIn(dir, "rev-parse", "refs/remotes/origin/staging").trim();
  const rows = ["on", "behind", "promoted", "never"].map((id) => ({ id, branch: `task/${id}`, base: "main" }));
  const first = await stagingWalk(ctx, stip, rows);
  assert.ok(first.states.size > 0, "the fixture has tasks on staging");
  const want = [...first.states];
  const asked = diffs;
  assert.ok(asked > 0, "the walk reads the changes of commits");
  first.states.clear();
  first.held.add("spoiled");
  const second = await stagingWalk(ctx, stip, rows.map((r) => ({ ...r, tip: "" })));
  assert.equal(diffs, asked, "the second walk is the first one's answer");
  assert.deepEqual([...second.states], want);
  assert.ok(!second.held.has("spoiled"));
});
