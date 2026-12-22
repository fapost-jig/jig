// `jig metrics [--task <id>] [--since <day>] [--json]` (cli/metrics.ts, core/metrics/report.ts): the whole shape of the answer for a
// live task with an autopilot run, a live task with nothing, and a closed task that only the journal remembers; the summaries,
// the filters, the refusals, and that reading writes only the store. The journal and the workspaces are written by hand, so every number
// of the expectation is one a person can check against them.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { fixedClock } from "../src/core/clock.ts";
import { isoWeek, summarise } from "../src/core/metrics/report.ts";
import { withStore } from "../src/core/metrics/store.ts";
import { tmpDir } from "./helpers.ts";
import { git, jig, ok, stateValue, started, taskDir, taskProject, writeFile } from "./task-helpers.ts";
import { iso } from "./metrics-helpers.ts";

const sonnet = (o: Record<string, number>): Record<string, unknown> => ({ model: "claude-sonnet-5-5", speed: "standard", messages: 1, input: 0, output: 0, cache_read: 0, cache_write_5m: 0, cache_write_1h: 0, ...o });
const haiku = (o: Record<string, number>): Record<string, unknown> => ({ model: "claude-haiku-4-5", speed: "standard", messages: 1, input: 0, output: 0, cache_read: 0, cache_write_5m: 0, cache_write_1h: 0, ...o });

const JOURNAL = ".ai/runtime/extract.jsonl";

const STAGE_IMPLEMENT = { v: 1, kind: "stage", at: iso(180), task: "T-1", stage: "implement", from: iso(60), to: iso(180), seconds: 120, tokens: [sonnet({ messages: 2, input: 1e6, output: 1e5, cache_read: 2e6, cache_write_5m: 4e5, cache_write_1h: 1e5 })], tokens_source: "claude-code: 2 transcripts" };
const STAGE_REVIEW = { v: 1, kind: "stage", at: iso(240), task: "T-1", stage: "review", from: iso(180), to: iso(240), seconds: 60, tokens: [haiku({ input: 1e6, output: 1e6 })], tokens_source: "claude-code: 1 transcript" };
const OLD_AUTOPILOT = { mode: "unattended", started: "2026-12-03T08:00:00Z", ended: "2026-12-03T08:16:40Z", end_reason: null, stops: [], repairs: 0, resumes: 0, decides: 0, approves: 0 };
const OLD_TASK = {
  v: 1, kind: "task", at: "2026-12-03T10:00:00Z", task: "old-1", class: "T1", depth: "full", route: ["analyze", "implement", "verify", "consolidate"], status: "consolidated", created: "2026-12-01",
  autopilot: OLD_AUTOPILOT, stages: [], seconds: { total: 1000, waiting_person: 250, waiting_ci: null, waiting_ci_source: "not recorded" }, review_rounds: 1,
  findings: { by_severity: { P0: 0, P1: 0, P2: 0, P3: 0 }, by_status: { open: 0, fixed: 0, closed: 0, dismissed: 0 } }, gate: null,
  change: { commits: 2, files: 3, added: 10, deleted: 4 }, pr_url: "https://example.test/pr/1", tokens: [sonnet({ messages: 3, input: 5e5, output: 1e5 })], missing: { gate: "not a T3 or T4 task with a design" },
};

/** T-1: started, T2, an autopilot run and a ledger written by hand; T-2: filed; old-1 and two stage lines in the extract journal. */
async function scene(t: TestContext): Promise<string> {
  const dir = taskProject(t);
  await started(dir, "T-1");
  await ok(dir, ["task", "set", "T-1", "class", "T2"]);
  await ok(dir, ["task", "new", "T-2"]);
  const tab = (...f: string[]): string => `${f.join("\t")}\n`;
  writeFile(
    dir,
    ".ai/workspace/tasks/T-1/autopilot",
    [
      tab(iso(0), "start", "attended"), tab(iso(60), "stage", "implement"), tab(iso(180), "stage", "review"), tab(iso(240), "stop", "need a person"),
      tab(iso(540), "answer", "go on"), tab(iso(600), "resume", "go on"), tab(iso(660), "stage", "review"), tab(iso(720), "end", "done"),
    ].join(""),
  );
  writeFile(
    dir,
    ".ai/workspace/tasks/T-1/findings",
    [tab("F1", "P1", "fixed", "src/a.ts:3", "one", "2026-11-27", ""), tab("F2", "P2", "open", "-", "two", "2026-11-27", ""), tab("F3", "P2", "dismissed", "x", "three", "2026-11-27", "why"), tab("F4", "P3", "closed", "x", "four", "2026-11-27", "")].join(""),
  );
  writeFile(dir, JOURNAL, [STAGE_IMPLEMENT, STAGE_REVIEW, OLD_TASK].map((l) => JSON.stringify(l)).join("\n") + "\n");
  return dir;
}

const stat = (n: number, mean: number, median: number, p90: number): Record<string, number | null> => ({ n, mean, median, p90 });
const none = { n: 0, mean: null, median: null, p90: null };
/** The four statistics of the external reviews of a group none of whose tasks had a reading. */
const NO_EXTERNAL = { external_reviews: none, external_review_rounds: none, external_review_comments: none, first_review_seconds: none };
const noShips = { count: 0, repeated: 0, by_cause: { ci: 0, conflict: 0, refused: 0, unknown: 0 }, items: [] };
const noCauses = { ci: 0, conflict: 0, refused: 0, unknown: 0 };
const NO_SHIP = "no jig task ship was recorded for the task";
const shipless = { after_pr_cost_usd: none, after_pr_share: null, ships_repeated: none, ships_by_cause: noCauses };
/** The five statistics of the CI and the merge time of a group none of whose tasks had a reading. */
const NO_CI = { ci_runs: none, ci_reruns: none, ci_run_seconds: none, ci_runner_wait_seconds: none, seconds_to_merge: none };
const NO_PR = "no pull request is recorded for the task";
const BEFORE_CI = "recorded before Jig read CI runs";

test("jig metrics --json: the whole answer for a live task with a run, a live task with nothing and a closed task", async (t) => {
  const dir = await scene(t);
  const created = stateValue(dir, "T-1", "created_at") as string;
  const week = isoWeek(created);
  const r = await jig(dir, ["metrics", "--json"]);
  assert.equal(r.code, 0, r.err);
  const envelope = JSON.parse(r.out) as { schema: number; revision: number; generated_at: string; data: unknown };
  assert.deepEqual([envelope.schema, typeof envelope.revision, envelope.generated_at], [1, "number", iso(180)]);
  const noFinder = { review: 0, verify: 0, ci: 0, "pull-request": 0, "after-merge": 0 };
  const zeros = { by_severity: { P0: 0, P1: 0, P2: 0, P3: 0 }, by_status: { open: 0, fixed: 0, closed: 0, dismissed: 0 }, by_finder: { ...noFinder, unknown: 0 }, items: [] };
  // The hand-written ledger has lines of seven fields: nobody is known to have found them, in no round.
  const old = { finder: null, round: null, missing: { finder: "recorded before Jig kept who found a finding", round: "recorded before Jig kept the review round" } };
  const t1Findings = {
    by_severity: { P0: 0, P1: 1, P2: 2, P3: 1 }, by_status: { open: 1, fixed: 1, closed: 1, dismissed: 1 }, by_finder: { ...noFinder, unknown: 4 },
    items: [
      { finding: "F1", severity: "P1", status: "fixed", ...old }, { finding: "F2", severity: "P2", status: "open", ...old },
      { finding: "F3", severity: "P2", status: "dismissed", ...old }, { finding: "F4", severity: "P3", status: "closed", ...old },
    ],
  };
  const t1Tokens = [haiku({ input: 1e6, output: 1e6 }), sonnet({ messages: 2, input: 1e6, output: 1e5, cache_read: 2e6, cache_write_5m: 4e5, cache_write_1h: 1e5 })];
  // Rows written before Jig kept the activity of a stretch have none of it.
  const noActivity = { source: null, session: null, subagents: null, tool_calls: null, tool_errors: null, agent_seconds: null, person_seconds: null, ci_seconds: null, split_source: null, effort: null, effort_source: null };
  const stagesOut = (l: typeof STAGE_IMPLEMENT): unknown => ({ stage: l.stage, from: l.from, to: l.to, seconds: l.seconds, tokens: l.tokens, tokens_source: l.tokens_source, ...noActivity });
  const expected = {
    journal: ".ai/runtime/jig.db",
    journal_version: 1,
    project_id: git(dir, "rev-list", "--max-parents=0", "HEAD").trim(),
    unplaced_lines: 0,
    prices_as_of: "2026-11-03",
    cost_basis: "anthropic-api-list-price",
    project: path.basename(dir),
    tasks: [
      {
        task: "T-1", live: true, class: "T2", depth: "full", route: ["analyze", "plan", "implement", "review", "verify", "consolidate"], status: "active", created, closed: null, week,
        autopilot: { mode: "attended", started: iso(0), ended: iso(720), end_reason: "done", stops: [{ at: iso(240), reason: "need a person" }], repairs: 0, resumes: 1, decides: 0, approves: 0, runner: null, pickups: 0 },
        stages_source: "autopilot journal",
        stages: [
          { stage: "start", from: iso(0), to: iso(60), seconds: 60 },
          { stage: "implement", from: iso(60), to: iso(180), seconds: 120 },
          { stage: "review", from: iso(180), to: iso(240), seconds: 60 },
          { stage: "review", from: iso(600), to: iso(660), seconds: 60 },
          { stage: "review", from: iso(660), to: iso(720), seconds: 60 },
        ],
        seconds: { total: 720, waiting_person: 300, waiting_ci: null, waiting_ci_source: "not recorded" },
        review_rounds: 2,
        external_review: null,
        ci: null,
        pull_request: null,
        findings: t1Findings,
        gate: null,
        change: { commits: 0, files: 0, added: 0, deleted: 0 },
        pr_url: null,
        tokens: t1Tokens,
        tokens_total: 5600000,
        context_start: null,
        stages_tokens: [stagesOut(STAGE_IMPLEMENT), stagesOut(STAGE_REVIEW)],
        sessions: null, subagents: null, tool_calls: null, refusals: {},
        cost_usd: 10.6,
        cost_note: null,
        ships: noShips,
        after_pr: null,
        missing: {
          after_pr: NO_SHIP, gate: "not a T3 or T4 task with a design", pr_url: NO_PR, external_review: NO_PR, ci: NO_PR, pull_request: NO_PR,
          "autopilot.runner": "the run's start named no runner (not a run of a set)", context_start: "no start stretch was captured",
          sessions: "not recorded", subagents: "not recorded", tool_calls: "not recorded",
        },
      },
      {
        task: "T-2", live: true, class: null, depth: "full", route: null, status: "active", created, closed: null, week,
        autopilot: null, stages_source: null, stages: [], seconds: { total: null, waiting_person: null, waiting_ci: null, waiting_ci_source: "no stage was captured" }, review_rounds: null, external_review: null, ci: null, pull_request: null,
        findings: zeros, gate: null, change: null, pr_url: null, tokens: null, tokens_total: null, context_start: null, stages_tokens: [], sessions: null, subagents: null, tool_calls: null, refusals: {}, cost_usd: null, cost_note: null, ships: noShips, after_pr: null,
        missing: {
          after_pr: NO_SHIP, stages_source: "the task has neither an autopilot run nor stage marks", sessions: "no stage was captured", subagents: "no stage was captured", tool_calls: "no stage was captured",
          class: "the task has no class", route: "the task has no class", autopilot: "the task has no autopilot run", "seconds.total": "the task has no autopilot run",
          "seconds.waiting_person": "the task has no autopilot run", review_rounds: "the task has no autopilot run", gate: "not a T3 or T4 task with a design",
          change: "the task has no branch and fork point", pr_url: NO_PR, external_review: NO_PR, ci: NO_PR, pull_request: NO_PR, tokens: "no stage was captured",
          context_start: "no start stretch was captured",
        },
      },
      {
        task: "old-1", live: false, class: "T1", depth: "full", route: ["analyze", "implement", "verify", "consolidate"], status: "consolidated", created: "2026-12-01", closed: "2026-12-03", week: "2026-W49",
        // A line written before runs recorded their runner is shown with none and no pickups, and says why.
        autopilot: { ...OLD_AUTOPILOT, runner: null, pickups: 0 }, stages_source: null, stages: [], seconds: { total: 1000, waiting_person: 250, waiting_ci: null, waiting_ci_source: "not recorded" }, review_rounds: 1,
        // A line written before Jig read external reviews has no such field: null, and it says why.
        external_review: null,
        // Nor had it read CI runs: and its waiting for CI stays as it was written.
        ci: null, pull_request: null,
        findings: zeros, gate: null, change: { commits: 2, files: 3, added: 10, deleted: 4 }, pr_url: "https://example.test/pr/1",
        tokens: [sonnet({ messages: 3, input: 5e5, output: 1e5 })], tokens_total: 600000, context_start: null, stages_tokens: [], sessions: null, subagents: null, tool_calls: null, refusals: {}, cost_usd: 2, cost_note: null, ships: noShips, after_pr: null,
        missing: {
          after_pr: NO_SHIP, gate: "not a T3 or T4 task with a design", "autopilot.runner": "the line was written before runs recorded their runner", context_start: "no start stretch was captured",
          stages_source: "the line was written before Jig kept where the stages came from", sessions: "no stage was captured", subagents: "no stage was captured", tool_calls: "no stage was captured",
          external_review: "recorded before Jig read external reviews", ci: BEFORE_CI, pull_request: BEFORE_CI,
        },
      },
    ],
    summary: {
      by_class: {
        T1: { tasks: 1, seconds: stat(1, 1000, 1000, 1000), tokens: stat(1, 600000, 600000, 600000), cost_usd: stat(1, 2, 2, 2), review_rounds: stat(1, 1, 1, 1), ...NO_EXTERNAL, ...shipless, ...NO_CI, waiting_share: 0.25 },
        T2: { tasks: 1, seconds: stat(1, 720, 720, 720), tokens: stat(1, 5600000, 5600000, 5600000), cost_usd: stat(1, 10.6, 10.6, 10.6), review_rounds: stat(1, 2, 2, 2), ...NO_EXTERNAL, ...shipless, ...NO_CI, waiting_share: 0.416667 },
        unclassified: { tasks: 1, seconds: none, tokens: none, cost_usd: none, review_rounds: none, ...NO_EXTERNAL, ...shipless, ...NO_CI, waiting_share: null },
      },
      by_week: {
        [week as string]: { tasks: 2, seconds: stat(1, 720, 720, 720), tokens: stat(1, 5600000, 5600000, 5600000), cost_usd: stat(1, 10.6, 10.6, 10.6), review_rounds: stat(1, 2, 2, 2), ...NO_EXTERNAL, ...NO_CI },
        "2026-W49": { tasks: 1, seconds: stat(1, 1000, 1000, 1000), tokens: stat(1, 600000, 600000, 600000), cost_usd: stat(1, 2, 2, 2), review_rounds: stat(1, 1, 1, 1), ...NO_EXTERNAL, ...NO_CI },
      },
      // Both tasks with a run named no runner: a run that is not one of a set. T-2 has no run and is in no group.
      by_runner: {
        none: { tasks: 2, seconds: stat(2, 860, 720, 1000), tokens: stat(2, 3100000, 600000, 5600000), cost_usd: stat(2, 6.3, 2, 10.6), review_rounds: stat(2, 1.5, 1, 2), ...NO_EXTERNAL, ...NO_CI, context_start: none, picked_up: 0, pickups: 0 },
      },
      by_model: {
        "claude-haiku-4-5": { tasks: 1, tokens: stat(1, 2e6, 2e6, 2e6), cost_usd: stat(1, 6, 6, 6) },
        // Two tasks used it: 3.6M and 0.6M tokens, $4.6 and $2.0; the median is the lower one, p90 the second of two.
        "claude-sonnet-5-5": { tasks: 2, tokens: stat(2, 2100000, 600000, 3600000), cost_usd: stat(2, 3.3, 2, 4.6) },
      },
      by_stage: {
        implement: { stages: 1, seconds: stat(1, 120, 120, 120), tokens: stat(1, 3600000, 3600000, 3600000), cost_usd: stat(1, 4.6, 4.6, 4.6), agent_seconds: none, person_seconds: none, ci_seconds: none },
        review: { stages: 1, seconds: stat(1, 60, 60, 60), tokens: stat(1, 2e6, 2e6, 2e6), cost_usd: stat(1, 6, 6, 6), agent_seconds: none, person_seconds: none, ci_seconds: none },
      },
    },
    // Nothing recorded the project's spend in this scene (spend is in test/metrics-spend.test.ts): every key is there, null.
    spend: {
      runtimes: ["claude-code"], source: (envelope.data as { spend: { source: string } }).spend.source, from: null, to: null, days: 0, captured_at: null, tokens: null, tokens_total: null, cost_usd: null, cost_note: null,
      tasks_cost_usd: null, stages_unknown: 0, unattributed_cost_usd: null, unattributed_share: null, by_model: {}, by_day: [],
      missing: { tokens: "no day was recorded: housekeeping records the project's spend once a day" },
    },
  };
  assert.deepEqual(envelope.data, expected);
});

test("runner, pickups and the context at start reach every task, and by_runner groups the tasks that have a run: subagent, session, none, in that order", async (t) => {
  const dir = taskProject(t);
  const tab = (...f: string[]): string => `${f.join("\t")}\n`;
  const run = (...rest: string[]): string => [tab(iso(0), "start", "attended"), ...rest, tab(iso(600), "end", "done")].join("");
  const ids = ["A-none", "B-session", "C-subagent", "D-weird", "E-idle"];
  for (const id of ids) await ok(dir, ["task", "new", id]);
  writeFile(dir, ".ai/workspace/tasks/A-none/autopilot", run());
  writeFile(dir, ".ai/workspace/tasks/B-session/autopilot", run(tab(iso(0), "runner", "session"), tab(iso(300), "pickup", "ship was left"), tab(iso(400), "pickup", "the merge was left")));
  writeFile(dir, ".ai/workspace/tasks/C-subagent/autopilot", run(tab(iso(0), "runner", "subagent")));
  // A runner line that is neither word is no runner.
  writeFile(dir, ".ai/workspace/tasks/D-weird/autopilot", run(tab(iso(0), "runner", "sessions")));
  const stage = (task: string, extra: Record<string, unknown>): Record<string, unknown> => ({ v: 1, kind: "stage", at: iso(60), task, stage: "start", from: iso(0), to: iso(60), seconds: 60, tokens: null, tokens_source: "x", ...extra });
  writeFile(
    dir,
    JOURNAL,
    [
      stage("B-session", { context_start: 100000, context_start_source: "claude-code" }),
      stage("C-subagent", { context_start: 40000, context_start_source: "claude-code" }),
      stage("A-none", { context_start: null, context_start_source: "unavailable: no Claude Code session id" }),
    ]
      .map((l) => JSON.stringify(l))
      .join("\n") + "\n",
  );
  const r = await jig(dir, ["metrics", "--json"]);
  assert.equal(r.code, 0, r.err);
  const data = (JSON.parse(r.out) as { data: { tasks: Array<Record<string, unknown>>; summary: { by_runner: Record<string, Record<string, unknown>> } } }).data;
  const task = (id: string): Record<string, unknown> => data.tasks.find((x) => x["task"] === id) as Record<string, unknown>;
  const auto = (id: string): Record<string, unknown> => task(id)["autopilot"] as Record<string, unknown>;
  assert.deepEqual([auto("B-session")["runner"], auto("B-session")["pickups"]], ["session", 2]);
  assert.deepEqual([auto("C-subagent")["runner"], auto("C-subagent")["pickups"]], ["subagent", 0]);
  assert.deepEqual([auto("A-none")["runner"], auto("D-weird")["runner"]], [null, null]);
  assert.equal(task("E-idle")["autopilot"], null);
  assert.deepEqual([task("B-session")["context_start"], task("C-subagent")["context_start"], task("A-none")["context_start"]], [100000, 40000, null]);
  const missing = (id: string): Record<string, string> => task(id)["missing"] as Record<string, string>;
  assert.equal(missing("A-none")["context_start"], "unavailable: no Claude Code session id");
  assert.equal(missing("D-weird")["context_start"], "no start stretch was captured");
  assert.equal(missing("A-none")["autopilot.runner"], "the run's start named no runner (not a run of a set)");
  assert.ok(!("autopilot.runner" in missing("B-session")) && !("context_start" in missing("B-session")));
  // Declared order, whatever the order of the ids; the task with no run is in no group.
  const by = data.summary.by_runner;
  assert.deepEqual(Object.keys(by), ["subagent", "session", "none"]);
  assert.deepEqual([by["subagent"]?.["tasks"], by["session"]?.["tasks"], by["none"]?.["tasks"]], [1, 1, 2]);
  assert.deepEqual(by["session"], { ...(by["session"] as object), context_start: stat(1, 100000, 100000, 100000), picked_up: 1, pickups: 2 });
  assert.deepEqual([by["subagent"]?.["picked_up"], by["subagent"]?.["pickups"], by["none"]?.["picked_up"]], [0, 0, 0]);
  assert.deepEqual(by["none"]?.["context_start"], none);
  const text = (await jig(dir, ["metrics"])).out.split("\n");
  assert.ok(text.some((l) => l.startsWith("B-session  unclassified") && l.endsWith("runner session  picked up 2")), text.join("\n"));
  assert.ok(text.some((l) => l.startsWith("A-none  unclassified") && l.endsWith("runner -")), text.join("\n"));
  assert.ok(text.some((l) => l.startsWith("E-idle  unclassified") && !l.includes("runner")), text.join("\n"));
  const lines = text.filter((l) => l.startsWith("runner "));
  assert.deepEqual(
    lines.map((l) => l.split(":")[0]),
    ["runner subagent", "runner session", "runner none"],
  );
  assert.ok((lines[1] as string).endsWith("context at start 100k, picked up 1"), lines[1]);
});

test("reading writes only the store: the journal, the workspaces and the revision stay as they were", async (t) => {
  const dir = await scene(t);
  const snapshot = (): string => [JOURNAL, ".ai/workspace/tasks/T-1/state", ".ai/workspace/tasks/T-1/autopilot"].map((f) => fs.readFileSync(path.join(dir, f), "utf8")).join("\u0000");
  const before = snapshot();
  const first = JSON.parse((await jig(dir, ["metrics", "--json"])).out) as { revision: number };
  await jig(dir, ["metrics"]);
  const second = JSON.parse((await jig(dir, ["metrics", "--json"])).out) as { revision: number };
  assert.equal(second.revision, first.revision);
  assert.equal(snapshot(), before);
  assert.equal(fs.existsSync(path.join(taskDir(dir, "T-1"), "transcripts")), false);
});

test("--task names one task, live or closed; --since keeps the tasks created, or closed, from that day on", async (t) => {
  const dir = await scene(t);
  const data = async (...args: string[]): Promise<{ tasks: Array<{ task: string }>; summary: { by_class: Record<string, unknown> } }> => (JSON.parse((await jig(dir, ["metrics", "--json", ...args])).out) as { data: never }).data;
  assert.deepEqual((await data("--task", "old-1")).tasks.map((x) => x.task), ["old-1"]);
  assert.deepEqual((await data("--task", "T-1")).tasks.map((x) => x.task), ["T-1"]);
  assert.deepEqual((await data("--since", "2026-12-01")).tasks.map((x) => x.task), ["old-1"]);
  assert.deepEqual(Object.keys((await data("--since", "2026-12-01")).summary.by_class), ["T1"]);
  assert.deepEqual((await data("--since", "2026-01-01")).tasks.map((x) => x.task), ["T-1", "T-2", "old-1"]);
});

test("a task that is nowhere is not-found; a bad day, a missing value and a stranger are usage; none of them writes", async (t) => {
  const dir = await scene(t);
  const code = async (...args: string[]): Promise<[number, string, string]> => {
    const r = await jig(dir, ["metrics", "--json", ...args]);
    return [r.code, (JSON.parse(r.out) as { error: { code: string } }).error.code, r.err];
  };
  assert.deepEqual((await code("--task", "nope")).slice(0, 2), [1, "not-found"]);
  assert.deepEqual((await code("--since", "2026-13-40")).slice(0, 2), [1, "usage"]);
  assert.deepEqual((await code("--since", "yesterday")).slice(0, 2), [1, "usage"]);
  assert.deepEqual((await code("--task")).slice(0, 2), [1, "usage"]);
  assert.deepEqual((await code("--everything")).slice(0, 2), [1, "usage"]);
  const plain = await jig(dir, ["metrics", "--task", "nope"]);
  assert.equal(plain.code, 1);
  assert.ok(plain.err.includes("metrics: unknown task: nope"), plain.err);
});

test("the text report: a line a task with its time, tokens and price, and the medians of each class", async (t) => {
  const dir = await scene(t);
  const r = await jig(dir, ["metrics"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(
    r.out,
    [
      "metrics: 3 task(s), cost at Anthropic API list prices of 2026-11-03 (an estimate; a subscription is not billed per token)",
      "T-1  T2  time 12m  waiting 5m  tokens 5.6M  $10.60  review rounds 2  external reviews -  ci -  findings P0-P2 3  runner -",
      "T-2  unclassified  time -  waiting -  tokens -  $-  review rounds -  external reviews -  ci -  findings P0-P2 0",
      "old-1 (closed)  T1  time 17m  waiting 4m  tokens 600k  $2.00  review rounds 1  external reviews -  ci -  findings P0-P2 0  runner -",
      "T1: 1 task(s), median time 17m, tokens 600k, $2.00, waiting share 25%, after PR share -, external review rounds -",
      "T2: 1 task(s), median time 12m, tokens 5.6M, $10.60, waiting share 42%, after PR share -, external review rounds -",
      "unclassified: 1 task(s), median time -, tokens -, $-, waiting share -, after PR share -, external review rounds -",
      "runner none: 2 task(s), median time 12m, tokens 600k, context at start -, picked up 0",
      "spend: not recorded yet (housekeeping records it once a day)",
      "",
    ].join("\n"),
  );
});

test("the reviews the forge holds reach the task, the summaries of its group and the text; a task without a reading is in no statistic", async (t) => {
  const dir = await scene(t);
  const review = { forge: "github", reviews: 3, by_kind: { human: 2, bot: 1 }, reviewers: [], comments: 5, changes_requested: 1, approvals: 1, rounds: 2, first_review_seconds: 600 };
  // A closed line with a reading, and one whose reading was null: neither is the old-1 of a line written before the field.
  const line = (task: string, external_review: unknown): string => JSON.stringify({ ...OLD_TASK, task, external_review, missing: { external_review: "the forge did not answer: HTTP 502" } });
  fs.appendFileSync(path.join(dir, JOURNAL), `${line("new-1", review)}\n${line("new-2", null)}\n`);
  const data = (JSON.parse((await jig(dir, ["metrics", "--json"])).out) as { data: { tasks: Array<Record<string, unknown>>; summary: { by_class: Record<string, Record<string, unknown>>; by_week: Record<string, Record<string, unknown>> } } }).data;
  const task = (id: string): Record<string, unknown> => data.tasks.find((x) => x["task"] === id) as Record<string, unknown>;
  assert.deepEqual(task("new-1")["external_review"], review);
  assert.equal((task("new-1")["missing"] as Record<string, string>)["external_review"], "the forge did not answer: HTTP 502", "what the line said is kept");
  assert.equal(task("new-2")["external_review"], null);
  const t1 = data.summary.by_class["T1"] as Record<string, unknown>;
  assert.equal(t1["tasks"], 3);
  assert.deepEqual([t1["external_reviews"], t1["external_review_rounds"], t1["external_review_comments"], t1["first_review_seconds"]], [stat(1, 3, 3, 3), stat(1, 2, 2, 2), stat(1, 5, 5, 5), stat(1, 600, 600, 600)]);
  assert.deepEqual((data.summary.by_week["2026-W49"] as Record<string, unknown>)["external_review_rounds"], stat(1, 2, 2, 2));
  const text = (await jig(dir, ["metrics"])).out.split("\n");
  assert.ok(text.some((l) => l.startsWith("new-1 (closed)  T1") && l.includes("  review rounds 1  external reviews 3 (2 rounds)  ci -  findings")), text.join("\n"));
  assert.ok(text.some((l) => l.startsWith("new-2 (closed)  T1") && l.includes("  external reviews -  ")), text.join("\n"));
  assert.ok(text.some((l) => l.startsWith("T1: 3 task(s)") && l.endsWith("external review rounds 2")), text.join("\n"));
});

test("the CI and the pull request a line holds reach the task, its waiting for CI is not overwritten, and the summaries and the text count them", async (t) => {
  const dir = await scene(t);
  const ci = { forge: "github", runs: 3, reruns: 1, red_runs: 1, red_jobs: 2, red_job_names: [{ name: "tests", failures: 2 }], run_seconds: 1800, runner_wait_seconds: 240, wall_seconds: 2100 };
  const pr = { forge: "github", opened: "2026-12-03T09:00:00Z", merged: "2026-12-03T09:30:00Z", seconds_to_open: 3600, seconds_to_merge: 5400 };
  const line = (task: string, extra: Record<string, unknown>): string => JSON.stringify({ ...OLD_TASK, task, ...extra });
  const seconds = { total: 1000, waiting_person: 250, waiting_ci: 600, waiting_ci_source: "claude-code transcripts" };
  fs.appendFileSync(path.join(dir, JOURNAL), `${line("ci-1", { ci, pull_request: pr, seconds, missing: {} })}\n${line("ci-2", { ci: null, pull_request: null, missing: { ci: "the forge did not answer: HTTP 502", pull_request: "the forge did not answer: HTTP 502" } })}\n`);
  const data = (JSON.parse((await jig(dir, ["metrics", "--json"])).out) as { data: { tasks: Array<Record<string, unknown>>; summary: { by_class: Record<string, Record<string, unknown>> } } }).data;
  const task = (id: string): Record<string, unknown> => data.tasks.find((x) => x["task"] === id) as Record<string, unknown>;
  assert.deepEqual(task("ci-1")["ci"], ci);
  assert.deepEqual(task("ci-1")["pull_request"], pr);
  assert.deepEqual(task("ci-1")["seconds"], seconds, "the stored waiting for CI and its source come through");
  assert.deepEqual(task("ci-1")["missing"], {
    "autopilot.runner": "the line was written before runs recorded their runner",
    context_start: "no start stretch was captured",
    external_review: "recorded before Jig read external reviews",
    stages_source: "the line was written before Jig kept where the stages came from",
    sessions: "no stage was captured",
    subagents: "no stage was captured",
    tool_calls: "no stage was captured",
    after_pr: "no jig task ship was recorded for the task",
  });
  assert.equal(task("ci-2")["ci"], null);
  assert.equal((task("ci-2")["missing"] as Record<string, string>)["ci"], "the forge did not answer: HTTP 502", "a line that has the field keeps the reason it gave");
  assert.deepEqual((task("ci-2")["seconds"] as Record<string, unknown>)["waiting_ci_source"], "not recorded");
  const t1 = data.summary.by_class["T1"] as Record<string, unknown>;
  assert.deepEqual([t1["ci_runs"], t1["ci_reruns"], t1["ci_run_seconds"], t1["ci_runner_wait_seconds"], t1["seconds_to_merge"]], [stat(1, 3, 3, 3), stat(1, 1, 1, 1), stat(1, 1800, 1800, 1800), stat(1, 240, 240, 240), stat(1, 5400, 5400, 5400)]);
  const text = (await jig(dir, ["metrics"])).out.split("\n");
  assert.ok(text.some((l) => l.startsWith("ci-1 (closed)  T1") && l.includes("  ci 3 runs, 1 reruns, 1 red  findings")), text.join("\n"));
  assert.ok(text.some((l) => l.startsWith("ci-2 (closed)  T1") && l.includes("  ci -  findings")), text.join("\n"));
});

test("an empty clone answers with no tasks and empty summaries; outside Jig it is the usual refusal", async (t) => {
  const dir = taskProject(t);
  const r = await jig(dir, ["metrics", "--json"]);
  const data = (JSON.parse(r.out) as { data: { tasks: unknown[]; summary: unknown } }).data;
  assert.deepEqual([data.tasks, data.summary], [[], { by_class: {}, by_week: {}, by_runner: {}, by_model: {}, by_stage: {} }]);
  const bare = await jig(tmpDir(t), ["metrics", "--json"]);
  assert.equal(bare.code, 1);
  assert.equal((JSON.parse(bare.out) as { error: { code: string } }).error.code, "not-a-repository");
});

test("summaries: n, mean, the lower median and the nearest-rank p90 over the values that are there", () => {
  assert.deepEqual(summarise([]), none);
  assert.deepEqual(summarise([5]), stat(1, 5, 5, 5));
  assert.deepEqual(summarise([4, 1, 3, 2]), stat(4, 2.5, 2, 4));
  const ten = [1, 2, 3, 4, 5, 6, 7, 8, 9, 100];
  assert.deepEqual(summarise(ten), stat(10, 14.5, 5, 9));
  assert.equal(isoWeek("2026-12-31"), "2026-W53");
  assert.equal(isoWeek("2027-01-01"), "2026-W53");
  assert.equal(isoWeek("2026-11-27"), "2026-W48");
  assert.equal(isoWeek(null), null);
});

test("a journal line that cannot be placed is counted and said; a store of a newer schema is refused, not guessed at", async (t) => {
  const dir = await scene(t);
  fs.appendFileSync(path.join(dir, JOURNAL), 'not json\n{"v":2,"kind":"task","at":"2026-12-03T10:00:00Z","task":"future"}\n');
  const data = (JSON.parse((await jig(dir, ["metrics", "--json"])).out) as { data: { unplaced_lines: number; tasks: Array<{ task: string }> } }).data;
  assert.equal(data.unplaced_lines, 2);
  assert.deepEqual(data.tasks.map((x) => x.task), ["T-1", "T-2", "old-1"]);
  assert.match((await jig(dir, ["metrics"])).out, /\n2 line\(s\) of \.ai\/runtime\/extract\.jsonl could not be placed in \.ai\/runtime\/jig\.db; they are kept as events of kind unplaced\n$/);
  // A newer Jig migrated the store: this one reads none of it.
  withStore({ root: dir, clock: fixedClock(0) }, (db) => db.exec("PRAGMA user_version = 2"));
  const r = await jig(dir, ["metrics", "--json"]);
  assert.equal(r.code, 1);
  const error = (JSON.parse(r.out) as { error: { code: string; message: string } }).error;
  assert.equal(error.code, "failed");
  assert.match(error.message, /\.ai\/runtime\/jig\.db has schema 2; this Jig reads up to 1: update Jig/);
});

/** The scene, and what the clone's journal holds of T-1's ships: CI red the first time, merged the second; and the review stretch split at the first. */
async function shipped(t: TestContext): Promise<string> {
  const dir = await scene(t);
  const ship = (n: number, from: number, at: number, o: Record<string, unknown>): Record<string, unknown> => ({ v: 1, kind: "ship", at: iso(at), task: "T-1", n, from: iso(from), level: "merge", draft: false, pr_url: null, head: null, code: null, cause: null, cause_code: null, ...o });
  const lines = [
    ship(1, 200, 210, { outcome: "not-merged", code: "ci-red" }),
    ship(2, 300, 310, { outcome: "merged", cause: "ci", cause_code: "ci-red" }),
    // The same window again, later: the capture now says how much of it was after the pull request.
    { ...STAGE_REVIEW, at: iso(250), tokens_after_pr: [haiku({ input: 5e5, output: 5e5 })], tokens_after_pr_source: "claude-code: 1 transcript", after_pr_from: iso(200) },
  ];
  fs.appendFileSync(path.join(dir, JOURNAL), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  return dir;
}

test("jig metrics --json: a task with ships shows them and the cost after the pull request; one without says why it has none; by_class sums them", async (t) => {
  const dir = await shipped(t);
  const r = await jig(dir, ["metrics", "--json"]);
  assert.equal(r.code, 0, r.err);
  const data = (JSON.parse(r.out) as { data: { tasks: Array<Record<string, any>>; summary: { by_class: Record<string, Record<string, unknown>> } } }).data;
  const t1 = data.tasks.find((x) => x["task"] === "T-1") as Record<string, any>;
  assert.equal(t1["ships"].count, 2);
  assert.equal(t1["ships"].repeated, 1);
  assert.deepEqual(t1["ships"].by_cause, { ci: 1, conflict: 0, refused: 0, unknown: 0 });
  assert.deepEqual(
    t1["ships"].items.map((i: Record<string, unknown>) => [i["n"], i["from"], i["at"], i["outcome"], i["code"], i["cause"], i["cause_code"]]),
    [[1, iso(200), iso(210), "not-merged", "ci-red", null, null], [2, iso(300), iso(310), "merged", null, "ci", "ci-red"]],
  );
  assert.deepEqual(t1["after_pr"], {
    from: iso(200), merged: iso(310), seconds_before: 200, seconds: 110, tokens: [haiku({ input: 5e5, output: 5e5 })], tokens_total: 1e6, cost_usd: 3, cost_before_usd: 7.6, cost_share: 0.283019,
  });
  assert.equal(t1["missing"]["after_pr"], undefined);
  // The ship's keys come right after the cost note.
  const keys = Object.keys(t1);
  assert.deepEqual(keys.slice(keys.indexOf("cost_note"), keys.indexOf("cost_note") + 4), ["cost_note", "ships", "after_pr", "missing"]);

  const t2 = data.tasks.find((x) => x["task"] === "T-2") as Record<string, any>;
  assert.deepEqual(t2["ships"], { count: 0, repeated: 0, by_cause: { ci: 0, conflict: 0, refused: 0, unknown: 0 }, items: [] });
  assert.equal(t2["after_pr"], null);
  assert.equal(t2["missing"]["after_pr"], "no jig task ship was recorded for the task");

  const none = { n: 0, mean: null, median: null, p90: null };
  assert.deepEqual(data.summary.by_class["T2"]?.["after_pr_cost_usd"], stat(1, 3, 3, 3));
  assert.equal(data.summary.by_class["T2"]?.["after_pr_share"], 0.283019);
  assert.deepEqual(data.summary.by_class["T2"]?.["ships_repeated"], stat(1, 1, 1, 1));
  assert.deepEqual(data.summary.by_class["T2"]?.["ships_by_cause"], { ci: 1, conflict: 0, refused: 0, unknown: 0 });
  assert.deepEqual(data.summary.by_class["T1"]?.["after_pr_cost_usd"], none);
  assert.equal(data.summary.by_class["T1"]?.["after_pr_share"], null);
  assert.deepEqual(data.summary.by_class["T1"]?.["ships_repeated"], none);
  assert.deepEqual(data.summary.by_class["T1"]?.["ships_by_cause"], { ci: 0, conflict: 0, refused: 0, unknown: 0 });
});

test("the text report names the cost after the pull request and the repeated ships on a task, and its share on a class", async (t) => {
  const dir = await shipped(t);
  const r = await jig(dir, ["metrics"]);
  assert.equal(r.code, 0, r.err);
  const lines = r.out.split("\n");
  assert.ok((lines.find((l) => l.startsWith("T-1  ")) ?? "").includes("$10.60  after PR $3.00 (28%)  reships 1  review rounds 2"), r.out);
  assert.ok(!(lines.find((l) => l.startsWith("T-2  ")) ?? "").includes("after PR"), r.out);
  assert.ok(!(lines.find((l) => l.startsWith("T-2  ")) ?? "").includes("reships"), r.out);
  assert.ok(lines.includes("T2: 1 task(s), median time 12m, tokens 5.6M, $10.60, waiting share 42%, after PR share 28%, external review rounds -"), r.out);
  assert.ok(lines.includes("T1: 1 task(s), median time 17m, tokens 600k, $2.00, waiting share 25%, after PR share -, external review rounds -"), r.out);
});
