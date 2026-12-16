// What one task leaves behind: the line housekeeping writes when it moves a closed task's workspace to the trash (core/metrics/derive.ts,
// the hook in core/housekeeping), the trim of the journal by housekeeping.extract_ttl, and the cases in which a number is not known.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { readJournal } from "../src/core/metrics/journal.ts";
import { setConfig } from "./config-helpers.ts";
import { Clock, commitFile } from "./hk-run-helpers.ts";
import { fixtureTask, installed, PATH_NO_JIG } from "./status-head-helpers.ts";
import { git, jig, writeFile } from "./task-helpers.ts";
import { iso } from "./metrics-helpers.ts";

const tab = (...f: string[]): string => `${f.join("\t")}\n`;
const JOURNAL = ".ai/runtime/extract.jsonl";
const SONNET = { model: "claude-sonnet-5-5", speed: "standard", messages: 1, input: 1000, output: 100, cache_read: 0, cache_write_5m: 0, cache_write_1h: 0 };

/** A project whose consolidated T3 task `landed` is merged, so the next housekeeping run purges it; its workspace is rich. */
async function landed(t: TestContext): Promise<string> {
  const dir = await installed(t);
  setConfig(dir, "forge", "none");
  setConfig(dir, "housekeeping.fetch", "false");
  git(dir, "checkout", "-q", "-b", "ff-merged");
  commitFile(new Clock(), dir, "ff.txt", "ff\n", "ff work");
  git(dir, "checkout", "-q", "main");
  git(dir, "merge", "-q", "--ff-only", "ff-merged");
  fixtureTask(dir, "landed", "ff-merged", "consolidated", "class:T3", "knowledge_consolidated:true");
  const ws = ".ai/workspace/tasks/landed";
  writeFile(dir, `${ws}/design.md`, "# design\n\n## Gate questions\n\n### One?\n\nx\n\n### Two?\n\ny\n");
  writeFile(dir, `${ws}/autopilot`, [tab(iso(0), "start", "unattended"), tab(iso(100), "stage", "review"), tab(iso(160), "end", "")].join(""));
  writeFile(dir, `${ws}/findings`, [tab("F1", "P1", "fixed", "a.ts:1", "first", "2026-11-27", ""), tab("F2", "P3", "open", "-", "second", "2026-11-27", "")].join(""));
  writeFile(dir, JOURNAL, `${JSON.stringify({ v: 1, kind: "stage", at: iso(160), task: "landed", stage: "review", from: iso(100), to: iso(160), seconds: 60, tokens: [SONNET], tokens_source: "claude-code: 1 transcript" })}\n`);
  return dir;
}

test("housekeeping writes the task and its findings to the extract journal before the workspace goes to the trash", async (t) => {
  const dir = await landed(t);
  await jig(dir, ["housekeeping"], { env: { PATH: PATH_NO_JIG } });
  assert.ok(!fs.existsSync(path.join(dir, ".ai", "workspace", "tasks", "landed", "state")), "the workspace was moved");
  const lines = readJournal({ root: dir });
  const task = lines.find((l) => l.kind === "task");
  assert.deepEqual(
    { ...task, at: undefined },
    {
      v: 1, kind: "task", at: undefined, task: "landed", class: "T3", depth: "full",
      route: ["discover", "design", "human gate", "implement", "architecture review", "verify", "consolidate"], status: "consolidated", created: "2026-11-26",
      autopilot: { mode: "unattended", started: iso(0), ended: iso(160), end_reason: null, stops: [], repairs: 0, resumes: 0, decides: 0, approves: 0 },
      stages: [{ stage: "start", from: iso(0), to: iso(100), seconds: 100 }, { stage: "review", from: iso(100), to: iso(160), seconds: 60 }],
      seconds: { total: 160, waiting_person: 0, waiting_ci: null, waiting_ci_source: "not recorded" }, review_rounds: 1,
      findings: { by_severity: { P0: 0, P1: 1, P2: 0, P3: 1 }, by_status: { open: 1, fixed: 1, closed: 0, dismissed: 0 } },
      // A T3 design nobody approved yet waits at its gate; the two `###` questions are counted.
      gate: { state: "waiting", by: null, questions: 2 },
      // The fixture has no fork point, so there is no size to read, and the line says why.
      change: null, pr_url: null, tokens: [SONNET],
      missing: {
        "autopilot.end_reason": "the end of the run gave no reason",
        "gate.by": "nobody has decided at the gate",
        change: "the task has no branch and fork point",
        pr_url: "no pull request is recorded for the task",
      },
    },
  );
  assert.match(String(task?.["at"]), /^2026-11-27T14:03:00Z$/);
  const findings = lines.filter((l) => l.kind === "finding");
  assert.deepEqual(
    findings.map((l) => ({ ...l, at: undefined })),
    [
      { v: 1, kind: "finding", at: undefined, task: "landed", finding: "F1", severity: "P1", status: "fixed", where: "a.ts:1", summary: "first", date: "2026-11-27", reason: null, finder: null, finder_source: "not recorded" },
      { v: 1, kind: "finding", at: undefined, task: "landed", finding: "F2", severity: "P3", status: "open", where: null, summary: "second", date: "2026-11-27", reason: null, finder: null, finder_source: "not recorded" },
    ],
  );
  // The closed task is now read from its line: it is not live, and was closed the day the line was written.
  const out = JSON.parse((await jig(dir, ["metrics", "--json", "--task", "landed"], { env: { PATH: PATH_NO_JIG } })).out) as { data: { tasks: Array<Record<string, unknown>> } };
  assert.deepEqual([out.data.tasks[0]?.["live"], out.data.tasks[0]?.["closed"], out.data.tasks[0]?.["week"]], [false, "2026-11-27", "2026-W48"]);
});

test("a dry housekeeping run writes nothing, and the run's own trim keeps the fresh lines and drops the old ones", async (t) => {
  const dir = await landed(t);
  const journal = path.join(dir, JOURNAL);
  const old = `${JSON.stringify({ v: 1, kind: "stage", at: "2026-01-01T00:00:00Z", task: "ancient", stage: "x", from: "a", to: "b", seconds: 1, tokens: null, tokens_source: "n" })}\n`;
  fs.appendFileSync(journal, old);
  const before = fs.readFileSync(journal, "utf8");
  await jig(dir, ["housekeeping", "--dry-run"], { env: { PATH: PATH_NO_JIG } });
  assert.equal(fs.readFileSync(journal, "utf8"), before, "a dry run does not trim and does not record");
  // Pinned now is 2026-11-27: the line of 2026-01-01 is 330 days old, and the default keeps 180.
  await jig(dir, ["housekeeping"], { env: { PATH: PATH_NO_JIG } });
  const tasks = readJournal({ root: dir }).map((l) => l["task"]);
  assert.ok(!tasks.includes("ancient"), "the old line is gone");
  assert.ok(tasks.includes("landed"));
});

test("housekeeping.extract_ttl is the age a line is kept for", async (t) => {
  const dir = await landed(t);
  setConfig(dir, "housekeeping.extract_ttl", "400d");
  fs.appendFileSync(path.join(dir, JOURNAL), `${JSON.stringify({ v: 1, kind: "stage", at: "2026-01-01T00:00:00Z", task: "ancient", stage: "x", from: "a", to: "b", seconds: 1, tokens: null, tokens_source: "n" })}\n`);
  await jig(dir, ["housekeeping"], { env: { PATH: PATH_NO_JIG } });
  assert.ok(readJournal({ root: dir }).some((l) => l["task"] === "ancient"));
});

test("a live task whose run has not ended has no total, and one whose branch is gone takes its size from what the end of the run kept", async (t) => {
  const dir = await landed(t);
  const ws = ".ai/workspace/tasks/landed";
  writeFile(dir, `${ws}/autopilot`, [tab(iso(0), "start", "attended"), tab(iso(100), "stage", "verify")].join(""));
  const get = async (): Promise<Record<string, unknown>> =>
    ((JSON.parse((await jig(dir, ["metrics", "--json", "--task", "landed"], { env: { PATH: PATH_NO_JIG } })).out) as { data: { tasks: Array<Record<string, unknown>> } }).data.tasks[0]) as Record<string, unknown>;
  const open = await get();
  assert.deepEqual(open["seconds"], { total: null, waiting_person: 0, waiting_ci: null, waiting_ci_source: "not recorded" });
  assert.equal((open["missing"] as Record<string, string>)["seconds.total"], "the run has not ended");
  assert.equal(open["review_rounds"], 0);

  // With a fork point recorded and the branch deleted, the size is gone with it.
  const base = git(dir, "rev-parse", "main~1").trim();
  fs.appendFileSync(path.join(dir, ws, "state"), `base_commit: ${base}\n`);
  assert.deepEqual((await get())["change"], { commits: 1, files: 1, added: 1, deleted: 0 });
  git(dir, "branch", "-q", "-D", "ff-merged");
  const gone = await get();
  assert.equal(gone["change"], null);
  assert.equal((gone["missing"] as Record<string, string>)["change"], "the branch is gone and no change size was kept at the end of the run");
  writeFile(dir, `${ws}/change`, "3 4 50 6\n");
  assert.deepEqual((await get())["change"], { commits: 3, files: 4, added: 50, deleted: 6 });
});
