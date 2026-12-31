// `jig housekeeping` filing the findings sweep (convention-test-layers, layer 2): the run that files one and what it leaves
// alone. What is taken, when and what the task says is on data in findings-sweep.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { housekeeping } from "../src/core/housekeeping/housekeeping.ts";
import { recordLines } from "../src/core/metrics/store.ts";
import { queueAdvice } from "../src/core/queue/next.ts";
import { commitAll, coreCtx, git, readFile, repoOnce, writeFile } from "./kit.ts";
import type { TestCtx } from "./kit.ts";
import { tmpDir } from "./helpers.ts";

const DAY = "2026-11-27";
const SWEEP = `findings-sweep-${DAY}`;
const TASKS = ".ai/workspace/tasks";
const SUMMARY = "Пробел в пути ломает разбор";

const project = repoOnce("hk-findings-sweep", (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  writeFile(dir, ".ai/config.yaml", "git.base_branch: main\nforge: none\nhousekeeping.fetch: false\n");
  writeFile(dir, ".gitignore", ".ai/workspace/\n.ai/runtime/\n");
  commitAll(dir, "config");
  return dir;
});

/** Ten deferred findings of a task closed and already purged, as the trash leaves them in the store. */
function seed(dir: string): void {
  const findings = Array.from({ length: 10 }, (_, i) => ({
    kind: "finding",
    fields: { task: "gone", finding: `F${i + 1}`, severity: "P2", status: "deferred", where: "src/a.ts:1", summary: SUMMARY, date: DAY },
  }));
  assert.equal(recordLines(coreCtx(dir), [{ kind: "task", fields: { task: "gone", status: "consolidated" } }, ...findings]), true);
}

async function run(dir: string, args: readonly string[] = []): Promise<{ code: number; out: string; err: string }> {
  let out = "";
  let err = "";
  const code = await housekeeping(coreCtx(dir), args, { out: (t) => (out += t), err: (t) => (err += t) });
  return { code, out, err };
}

const tasks = (dir: string): string[] => (fs.existsSync(path.join(dir, TASKS)) ? fs.readdirSync(path.join(dir, TASKS)).sort() : []);
const seeded = (t: TestCtx): string => {
  const dir = project(t);
  seed(dir);
  return dir;
};

test("the run files one sweep, out of the queue, and what queue next advises stays", async (t) => {
  const dir = seeded(t);
  writeFile(dir, `${TASKS}/waiting/state`, `task_id: waiting\nstatus: active\ncreated_at: ${DAY}\nupdated_at: ${DAY}\n`);
  writeFile(dir, `${TASKS}/waiting/task.md`, "# waiting\n\n## Goal\n\nSomething to do.\n");
  const advice = async (): Promise<unknown> => {
    const a = await queueAdvice(coreCtx(dir));
    return [a.advice.next, a.advice.reason];
  };
  const unqueued = await advice();
  // A task the queue holds without a priority.
  const queue = "# jig queue 1 — written by `jig queue` only; do not edit by hand\nitem\ttask:waiting\t-\t100\t-\n";
  writeFile(dir, ".ai/runtime/queue", queue);
  const queued = await advice();

  const r = await run(dir);
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(r.err, "");
  assert.ok(r.out.includes(`filed ${SWEEP} (10 of 10 deferred findings)\n`), r.out);
  assert.doesNotMatch(r.out, /task=/);
  assert.deepEqual(tasks(dir), [SWEEP, "waiting"]);
  const state = readFile(dir, `${TASKS}/${SWEEP}/state`);
  assert.match(state, /^status: active$/m);
  assert.doesNotMatch(state, /^class:/m);
  assert.ok(readFile(dir, `${TASKS}/${SWEEP}/task.md`).includes(`- gone F10 P2 src/a.ts:1 — ${SUMMARY}\n`));
  assert.equal(readFile(dir, ".ai/runtime/queue"), queue);
  assert.deepEqual(await advice(), queued);
  fs.rmSync(path.join(dir, ".ai/runtime/queue"));
  assert.deepEqual(await advice(), unqueued);
  // The sweep is live now.
  const again = await run(dir);
  assert.doesNotMatch(again.out, /filed findings-sweep/);
  assert.deepEqual(tasks(dir), [SWEEP, "waiting"]);
});

test("a dry run only says what it would file, and a linked worktree files nothing", async (t) => {
  const dir = seeded(t);
  const dry = await run(dir, ["--dry-run"]);
  assert.equal(dry.code, 0, dry.out + dry.err);
  assert.ok(dry.out.includes(`would file ${SWEEP} (10 of 10 deferred findings)\n`), dry.out);
  assert.deepEqual(tasks(dir), []);
  const wt = path.join(tmpDir(t), "wt");
  git(dir, "worktree", "add", "-q", "-b", "other", wt, "main");
  const linked = await run(wt);
  assert.doesNotMatch(linked.out, /file[d]? findings-sweep/);
  assert.deepEqual([...tasks(wt), ...tasks(dir)], []);
});

test("a taken id files nothing and changes no exit status; a failure to file is a warning", async (t) => {
  // A sweep closed today and still in the workspace holds nothing back but its id.
  const here = seeded(t);
  writeFile(here, `${TASKS}/${SWEEP}/state`, `task_id: ${SWEEP}\nbranch: task/elsewhere\nstatus: consolidated\nknowledge_consolidated: true\ncreated_at: ${DAY}\nupdated_at: ${DAY}\n`);
  writeFile(here, `${TASKS}/${SWEEP}/task.md`, "# closed\n\nSweep: deferred findings\n");
  const a = await run(here);
  assert.equal(a.err, "");
  assert.doesNotMatch(a.out, /filed findings-sweep/);
  assert.equal(readFile(here, `${TASKS}/${SWEEP}/task.md`), "# closed\n\nSweep: deferred findings\n");

  // Closed and purged today: only the store knows the id.
  const purged = seeded(t);
  recordLines(coreCtx(purged), [{ kind: "task", fields: { task: SWEEP, status: "consolidated" } }]);
  const b = await run(purged);
  assert.equal(b.code, 0, b.out + b.err);
  assert.equal(b.err, "");
  assert.deepEqual(tasks(purged), []);

  // Something in the way of the workspace that is no taken id.
  const broken = seeded(t);
  writeFile(broken, ".ai/workspace", "not a directory\n");
  const c = await run(broken);
  assert.equal(c.code, 0, c.out + c.err);
  assert.match(c.err, /jig: warning: housekeeping: no findings sweep was filed: /);
});

test("the findings of a task this very run purges are counted", async (t) => {
  const dir = project(t);
  git(dir, "checkout", "-q", "-b", "task/landed");
  writeFile(dir, "w.txt", "w\n");
  commitAll(dir, "work");
  git(dir, "checkout", "-q", "main");
  git(dir, "merge", "-q", "--ff-only", "task/landed");
  writeFile(dir, `${TASKS}/landed/state`, `task_id: landed\nbranch: task/landed\nclass: T2\nstatus: consolidated\nknowledge_consolidated: true\ncreated_at: ${DAY}\nupdated_at: ${DAY}\n`);
  writeFile(dir, `${TASKS}/landed/findings`, Array.from({ length: 10 }, (_, i) => `F${i + 1}\tP3\tdeferred\t-\ts\t${DAY}\t\t\t\n`).join(""));
  const r = await run(dir);
  assert.equal(r.code, 0, r.out + r.err);
  assert.ok(r.out.includes(`filed ${SWEEP} (10 of 10 deferred findings)\n`), r.out);
  assert.deepEqual(tasks(dir), [SWEEP]);
  assert.ok(readFile(dir, `${TASKS}/${SWEEP}/task.md`).includes("- landed F10 P3 - — s\n"));
});
