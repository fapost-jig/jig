// The project's whole spend by UTC day (core/metrics/spend.ts, report.ts; convention-test-layers, layer 2): which of Claude
// Code's project folders are this project's (by exact name only), what one capture records, that a final day is never rewritten
// or shrunk, what `jig metrics` makes of the recorded days and of the tasks' stages, and that housekeeping records them. The
// transcripts are synthetic, in a throwaway configuration directory outside the project; no test reads a real one.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fixedClock } from "../src/core/clock.ts";
import { housekeeping } from "../src/core/housekeeping/housekeeping.ts";
import { metricsData, metricsText, toJson } from "../src/core/metrics/report.ts";
import { captureSpend, folderName, spendData } from "../src/core/metrics/spend.ts";
import { readEvents, recordLines } from "../src/core/metrics/store.ts";
import { tmpDir } from "./helpers.ts";
import { commitAll, coreCtx, git, repoOnce, writeFile } from "./kit.ts";
import type { CoreCtx, TestCtx } from "./kit.ts";

const epoch = (iso: string): number => Date.parse(iso) / 1000;
const D1 = "2026-11-26";
const D2 = "2026-11-27";

const project = repoOnce("metrics-spend", (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  writeFile(dir, ".ai/config.yaml", "git.base_branch: main\nforge: none\nhousekeeping.fetch: false\n");
  writeFile(dir, ".gitignore", ".ai/workspace/\n.ai/runtime/\n.ai/config.local.yaml\n");
  commitAll(dir, "config");
  return dir;
});

/** A context of one run at the time `now`. */
function ctxOf(dir: string, now: string, env: Record<string, string> = {}): CoreCtx {
  return { ...coreCtx(dir, { env }), clock: fixedClock(epoch(now)) };
}

/** An assistant line at a timestamp; the usage is what the price of the model is worked out from. */
function msg(id: string, ts: string, o: { input?: number; output?: number; model?: string } = {}): string {
  const usage = { input_tokens: o.input ?? 0, output_tokens: o.output ?? 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
  return JSON.stringify({ type: "assistant", timestamp: ts, message: { id, model: o.model ?? "claude-sonnet-5-5", role: "assistant", content: [], usage } });
}

/** A transcript in the project folder `folder` of the configuration directory. */
function transcript(config: string, folder: string, rel: string, lines: readonly string[]): string {
  const file = path.join(config, "projects", folder, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${lines.join("\n")}\n`);
  return file;
}

/** A second worktree of the project, on a branch of its own, gone with the test along with the task worktree directories. */
function extraWorktree(t: TestCtx, dir: string): string {
  const extra = `${dir}.wt-extra`;
  git(dir, "worktree", "add", "-q", "-b", "extra", extra);
  t.after(() => {
    for (const d of [extra, `${dir}.worktrees`, `${extra}.worktrees`]) fs.rmSync(d, { recursive: true, force: true });
  });
  return extra;
}

/** A live task's workspace, as filing it leaves it. */
function addTask(dir: string, id: string): void {
  writeFile(dir, `.ai/workspace/tasks/${id}/state`, `task_id: ${id}\nstatus: active\ncreated_at: ${D2}\nupdated_at: ${D2}\n`);
  writeFile(dir, `.ai/workspace/tasks/${id}/task.md`, `# ${id}\n`);
}

const days = (ctx: CoreCtx): Array<Record<string, unknown>> => readEvents(ctx, "spend_day").map((e) => e.data);
const totalOf = (rows: unknown): number => (rows as Array<{ input: number; output: number }>).reduce((n, r) => n + r.input + r.output, 0);

interface Scene {
  readonly dir: string;
  readonly config: string;
  readonly main: string;
  readonly s0: string;
  readonly s1: string;
}

/**
 * A project with a live task T-live whose worktree is gone, a task T-store that only the store remembers, and a second worktree;
 * transcripts in the folders of all of them and in two folders that merely look like the project's.
 */
function scene(t: TestCtx): Scene {
  const dir = project(t);
  const config = tmpDir(t);
  addTask(dir, "T-live");
  const wtRoot = `${dir}.worktrees`;
  const extra = extraWorktree(t, dir);
  const main = folderName(dir);
  // The two stage rows and the closed task of T-store, and a stage of T-live across midnight; money in the report test.
  const sonnet = (o: Record<string, number>): Record<string, unknown> => ({ model: "claude-sonnet-5-5", speed: "standard", messages: 1, input: 0, output: 0, cache_read: 0, cache_write_5m: 0, cache_write_1h: 0, ...o });
  const stage = (task: string, name: string, from: string, to: string, tokens: unknown): { kind: string; fields: Record<string, unknown> } => ({
    kind: "stage",
    fields: { task, stage: name, from, to, seconds: 3600, tokens, tokens_source: tokens === null ? "unavailable: test" : "claude-code: 1 transcript" },
  });
  assert.equal(
    recordLines(ctxOf(dir, "2026-11-27T14:00:00Z"), [
      stage("T-live", "implement", "2026-11-26T23:30:00Z", "2026-11-27T00:30:00Z", [sonnet({ input: 1e6 })]),
      // A stage run partly in Codex: its Codex row is in no recorded day (only Claude Code's spend is read), so the tasks' share
      // leaves it out instead of losing its cost to an unpriced model.
      stage("T-store", "verify", "2026-11-27T10:00:00Z", "2026-11-27T11:00:00Z", [sonnet({ output: 5e5 }), { ...sonnet({ input: 1e6 }), model: "gpt-5-codex", runtime: "codex", effort: "high" }]),
      stage("T-store", "review", "2026-11-27T12:00:00Z", "2026-11-27T13:00:00Z", null),
      stage("T-old", "implement", "2026-11-20T09:00:00Z", "2026-11-20T10:00:00Z", [sonnet({ input: 1e6 })]),
      { kind: "task", fields: { task: "T-store", at: "2026-11-27T13:30:00Z", class: "T1", status: "consolidated" } },
      { kind: "task", fields: { task: "T-old", at: "2026-11-20T10:30:00Z", class: "T1", status: "consolidated" } },
    ]),
    true,
  );
  // The main thread: the day before, the first line of the day (00:00:00 is the new day), and one in the day.
  const s0 = transcript(config, main, "s0.jsonl", [msg("m1", "2026-11-26T23:59:00Z", { input: 1e6 })]);
  const s1 = transcript(config, main, "s1.jsonl", [msg("m2", "2026-11-27T00:00:00Z", { input: 2e6 }), msg("m3", "2026-11-27T10:00:00Z", { output: 1e5 })]);
  // A resumed session copies the messages of the first, with the same ids.
  transcript(config, main, "s1b.jsonl", [msg("m1", "2026-11-26T23:59:00Z", { input: 1e6 }), msg("m2", "2026-11-27T00:00:00Z", { input: 2e6 }), msg("m5", "2026-11-27T12:00:00Z", { input: 1e6 })]);
  transcript(config, main, "s1/subagents/agent-a.jsonl", [msg("m6", "2026-11-27T12:30:00Z", { input: 1e6 })]);
  transcript(config, folderName(path.join(wtRoot, "T-live")), "s2.jsonl", [msg("m4", "2026-11-27T11:00:00Z", { input: 5e5 })]);
  transcript(config, folderName(path.join(wtRoot, "T-store")), "s4.jsonl", [msg("m11", "2026-11-27T11:30:00Z", { input: 5e5 })]);
  transcript(config, folderName(extra), "s3.jsonl", [msg("m8", "2026-11-27T09:00:00Z", { input: 1e6 })]);
  // Folders that only look like this project's.
  transcript(config, `${main}2`, "s9.jsonl", [msg("m9", "2026-11-27T09:00:00Z", { input: 1e9 })]);
  transcript(config, folderName(path.join(wtRoot, "unknown")), "s10.jsonl", [msg("m10", "2026-11-27T09:00:00Z", { input: 1e9 })]);
  return { dir, config, main, s0, s1 };
}

const env = (s: Scene): Record<string, string> => ({ CLAUDE_CONFIG_DIR: s.config });

const round6 = (n: number): number => Math.round(n * 1e6) / 1e6;

/** What `jig metrics` prints. */
const textOf = async (dir: string): Promise<string> => metricsText(await metricsData(coreCtx(dir), {}));

test("the project's folders are told by exact name: the checkout, its worktrees, a removed task's worktree; not a folder that looks alike", async (t) => {
  const s = scene(t);
  const ctx = ctxOf(s.dir, "2026-11-27T14:00:00Z", env(s));
  await captureSpend(ctx);
  const rows = days(ctx);
  assert.deepEqual(rows.map((r) => r["day"]), [D1, D2]);
  // m1 + m2 + m3 + m4 + m5 + m6 + m8 + m11; the resumed session's copies of m1 and m2 count once, the two foreign folders not at all.
  assert.equal(totalOf(rows[0]?.["tokens"]), 1e6);
  assert.equal(totalOf(rows[1]?.["tokens"]), 6.1e6);
  const day2 = (rows[1]?.["tokens"] as Array<Record<string, unknown>>)[0] as Record<string, unknown>;
  assert.deepEqual([day2["model"], day2["speed"], day2["messages"]], ["claude-sonnet-5-5", "standard", 7]);
  // The files that gave a day its messages: the resumed session's copies of m1 and m2 gave none, its m5 is one of day two's.
  assert.deepEqual(rows.map((r) => r["files"]), [1, 6]);
  // The row is timed by its day, so the store trims it with the stage rows of that day; the time of the capture is in its data.
  assert.deepEqual(readEvents(ctx, "spend_day").map((e) => e.at), [`${D1}T00:00:00Z`, `${D2}T00:00:00Z`]);
  assert.deepEqual(
    rows.map((r) => [r["runtime"], r["captured_at"]]),
    [["claude-code", "2026-11-27T14:00:00Z"], ["claude-code", "2026-11-27T14:00:00Z"]],
  );
});

test("the first capture marks its earliest day partial; a day is final an hour after it ends", async (t) => {
  const s = scene(t);
  const ctx = ctxOf(s.dir, "2026-11-27T14:00:00Z", env(s));
  await captureSpend(ctx);
  const rows = days(ctx);
  assert.deepEqual(rows.map((r) => [r["day"], r["final"], r["partial"]]), [[D1, true, true], [D2, false, false]]);
  // The day just ended is not final within the hour after its end.
  const early = ctxOf(s.dir, "2026-11-27T00:30:00Z", env(s));
  fs.rmSync(path.join(early.root, ".ai", "runtime", "jig.db"));
  await captureSpend(early);
  assert.deepEqual(days(early).map((r) => [r["day"], r["final"]]), [[D1, false], [D2, false]]);
});

test("a second capture does not rewrite a final day or let it shrink, and recomputes a day still open", async (t) => {
  const s = scene(t);
  await captureSpend(ctxOf(s.dir, "2026-11-27T14:00:00Z", env(s)));
  // The transcript of the final day is deleted (Claude Code does that), and a line is appended to the open one.
  fs.rmSync(s.s0);
  fs.appendFileSync(s.s1, `${msg("m7", "2026-11-27T13:00:00Z", { input: 1e6 })}\n`);
  const later = ctxOf(s.dir, "2026-11-27T20:00:00Z", env(s));
  await captureSpend(later);
  let rows = days(later);
  assert.equal(totalOf(rows[0]?.["tokens"]), 1e6);
  assert.equal(rows[0]?.["captured_at"], "2026-11-27T14:00:00Z");
  assert.equal(rows[0]?.["partial"], true);
  assert.equal(totalOf(rows[1]?.["tokens"]), 7.1e6);
  assert.equal(rows[1]?.["captured_at"], "2026-11-27T20:00:00Z");
  // The open day's transcripts go too: the day does not shrink, and it is final once its hour after the end has passed.
  for (const f of fs.readdirSync(path.join(s.config, "projects"))) {
    for (const g of fs.readdirSync(path.join(s.config, "projects", f))) fs.rmSync(path.join(s.config, "projects", f, g), { recursive: true });
  }
  const next = ctxOf(s.dir, "2026-11-28T02:00:00Z", env(s));
  await captureSpend(next);
  rows = days(next);
  assert.equal(totalOf(rows[1]?.["tokens"]), 7.1e6);
  assert.deepEqual([rows[1]?.["final"], rows[1]?.["captured_at"]], [true, "2026-11-28T02:00:00Z"]);
  // Everything is final: a later capture reads from the day after the last and rewrites nothing.
  await captureSpend(ctxOf(s.dir, "2026-11-29T09:00:00Z", env(s)));
  assert.deepEqual(days(next), rows);
});

test("a day's tokens are bucketed by the UTC day of the line, whatever the machine's zone", async (t) => {
  const dir = project(t);
  const config = tmpDir(t);
  transcript(config, folderName(dir), "a.jsonl", [
    msg("a1", "2026-11-26T23:59:59Z", { input: 1 }),
    msg("a2", "2026-11-27T00:00:00Z", { input: 10 }),
    msg("a3", "2026-11-27T01:30:00+02:00", { input: 100 }),
  ]);
  const ctx = ctxOf(dir, "2026-11-28T12:00:00Z", { CLAUDE_CONFIG_DIR: config });
  await captureSpend(ctx);
  assert.deepEqual(days(ctx).map((r) => [r["day"], totalOf(r["tokens"])]), [[D1, 101], [D2, 10]]);
});

test("a capture that cannot read, or meets garbage, throws nothing and records what it can", async (t) => {
  const dir = project(t);
  // No configuration directory at all, and none named: nothing to read, nothing written.
  const bare = ctxOf(dir, "2026-11-27T14:00:00Z", { HOME: "" });
  await captureSpend(bare);
  assert.deepEqual(days(bare), []);
  const config = tmpDir(t);
  transcript(config, folderName(dir), "a.jsonl", ['{"usage": not json', msg("a1", "2026-11-27T09:00:00Z", { input: 7 }), '{"type":"assistant","usage":1}']);
  const ctx = ctxOf(dir, "2026-11-27T14:00:00Z", { CLAUDE_CONFIG_DIR: config });
  const said: string[] = [];
  await captureSpend(ctx, (x) => said.push(x));
  assert.deepEqual(days(ctx).map((r) => totalOf(r["tokens"])), [7]);
  // A configuration directory with no `projects` in it.
  fs.rmSync(path.join(config, "projects"), { recursive: true });
  await captureSpend(ctx);
  assert.equal(days(ctx).length, 1);
});

test("a task started from inside a worktree is found in that worktree's own worktree directory; an id that is no id names nothing", async (t) => {
  const dir = project(t);
  const config = tmpDir(t);
  const extra = extraWorktree(t, dir);
  addTask(dir, "T-live");
  const ctx = ctxOf(dir, "2026-11-27T14:00:00Z", { CLAUDE_CONFIG_DIR: config });
  assert.equal(recordLines(ctx, [{ kind: "stage", fields: { task: "..", stage: "implement", from: "2026-11-27T09:00:00Z", to: "2026-11-27T10:00:00Z", seconds: 1, tokens: null, tokens_source: "unavailable: test" } }]), true);
  transcript(config, folderName(path.join(`${extra}.worktrees`, "T-live")), "a.jsonl", [msg("n1", "2026-11-27T09:00:00Z", { input: 3 })]);
  // `..` under the worktree directory is the directory above it: the folder of that must not be read.
  transcript(config, folderName(path.dirname(`${dir}.worktrees`)), "b.jsonl", [msg("n2", "2026-11-27T09:00:00Z", { input: 1e9 })]);
  await captureSpend(ctx);
  assert.deepEqual(days(ctx).map((r) => totalOf(r["tokens"])), [3]);
});

test("the report: totals, by model, by day, the tasks' share by the day a stage ended, and what no task carries", async (t) => {
  const s = scene(t);
  const ctx = ctxOf(s.dir, "2026-11-27T14:00:00Z", env(s));
  await captureSpend(ctx);
  const spend = spendData(ctx) as Record<string, unknown>;
  const by = spend["by_day"] as Array<Record<string, unknown>>;
  assert.deepEqual([spend["runtimes"], spend["from"], spend["to"], spend["days"], spend["captured_at"]], [["claude-code"], D1, D2, 2, "2026-11-27T14:00:00Z"]);
  assert.equal(typeof spend["source"], "string");
  assert.equal(spend["tokens_total"], 7.1e6);
  assert.equal(spend["cost_usd"], 15);
  assert.deepEqual(spend["models"], { "claude-sonnet-5-5": { tokens_total: 7.1e6, cost_usd: 15 } });
  // The stage of T-live over midnight goes whole to the day it ended in (day two), the T-old stage is of no recorded day, and a
  // stage with no tokens is counted, not guessed.
  assert.equal(spend["tasks_cost_usd"], 7);
  assert.equal(spend["stages_unknown"], 1);
  assert.equal(spend["unattributed_cost_usd"], 8);
  assert.equal(spend["unattributed_share"], round6(8 / 15));
  assert.deepEqual(spend["missing"], {});
  assert.deepEqual(
    by.map((d) => [d["day"], d["tokens_total"], d["cost_usd"], d["tasks_closed"], d["tasks_cost_usd"], d["stages_unknown"], d["unattributed_cost_usd"], d["unattributed_share"], d["final"], d["partial"]]),
    [
      [D1, 1e6, 2, [], 0, 0, 2, 1, true, true],
      [D2, 6.1e6, 13, ["T-store"], 7, 1, 6, round6(6 / 13), false, false],
    ],
  );
  assert.deepEqual(by[1]?.["models"], { "claude-sonnet-5-5": { tokens_total: 6.1e6, cost_usd: 13 } });
  const total = spend["tokens"] as Array<Record<string, number>>;
  assert.deepEqual([total.length, total[0]?.["messages"], total[0]?.["input"], total[0]?.["output"]], [1, 8, 7e6, 1e5]);
  // `since` leaves the days from it on, and their share of the tasks.
  const since = spendData(ctx, D2) as Record<string, unknown>;
  assert.deepEqual([since["from"], since["days"], since["cost_usd"], since["tasks_cost_usd"], since["unattributed_cost_usd"]], [D2, 1, 13, 7, 6]);
});

test("a model with no price gives no cost, with the reason, and no share outside tasks", async (t) => {
  const dir = project(t);
  const config = tmpDir(t);
  transcript(config, folderName(dir), "a.jsonl", [msg("a1", "2026-11-27T09:00:00Z", { input: 1000, model: "claude-mystery-9" })]);
  const ctx = ctxOf(dir, "2026-11-27T14:00:00Z", { CLAUDE_CONFIG_DIR: config });
  await captureSpend(ctx);
  const spend = spendData(ctx) as Record<string, unknown>;
  assert.equal(spend["tokens_total"], 1000);
  assert.equal(spend["cost_usd"], null);
  assert.match((spend["missing"] as Record<string, string>)["cost_usd"] ?? "", /unknown model claude-mystery-9/);
  assert.deepEqual([spend["unattributed_cost_usd"], spend["unattributed_share"]], [null, null]);
  assert.equal(((spend["by_day"] as Array<Record<string, unknown>>)[0] as Record<string, unknown>)["cost_usd"], null);
});

test("nothing recorded: every key is there, null, with the reason", async (t) => {
  const dir = project(t);
  const spend = spendData(ctxOf(dir, "2026-11-27T14:00:00Z")) as Record<string, unknown>;
  assert.deepEqual([spend["from"], spend["to"], spend["days"], spend["captured_at"], spend["tokens"], spend["tokens_total"], spend["cost_usd"], spend["unattributed_share"], spend["by_day"]], [null, null, 0, null, null, null, null, null, []]);
  assert.match((spend["missing"] as Record<string, string>)["tokens"] ?? "", /no day was recorded/);
});

test("why nothing is recorded is kept and shown, and cleared by the next capture that reads", async (t) => {
  const dir = project(t);
  const config = tmpDir(t);
  // Claude Code has folders, none of them this project's (the layout of its names may have changed).
  transcript(config, "-somewhere-else", "a.jsonl", [msg("r1", "2026-11-27T09:00:00Z", { input: 4 })]);
  const ctx = ctxOf(dir, "2026-11-27T14:00:00Z", { CLAUDE_CONFIG_DIR: config });
  await captureSpend(ctx);
  assert.deepEqual(days(ctx), []);
  let spend = spendData(ctx) as { missing: Record<string, string> };
  assert.match(spend.missing["tokens"] ?? "", /^no day was recorded: no transcript folder of this project under /);
  assert.match(await textOf(dir), /^spend: not recorded yet: no transcript folder of this project under /m);
  transcript(config, folderName(dir), "a.jsonl", [msg("r2", "2026-11-27T09:00:00Z", { input: 5 })]);
  await captureSpend(ctx);
  spend = spendData(ctx) as { missing: Record<string, string> };
  assert.equal(spend.missing["capture"], undefined);
  assert.equal(spend.missing["tokens"], undefined);
  // Later the folder is gone again: the days stay, and the report says the last capture read nothing.
  fs.rmSync(path.join(config, "projects", folderName(dir)), { recursive: true });
  await captureSpend(ctxOf(dir, "2026-11-27T15:00:00Z", { CLAUDE_CONFIG_DIR: config }));
  spend = spendData(ctx) as { missing: Record<string, string> };
  assert.match(spend.missing["capture"] ?? "", /^claude-code: no transcript folder of this project/);
  assert.equal(days(ctx).length, 1);
  assert.match(await textOf(dir), /^spend: the last capture read nothing: claude-code: no transcript folder of this project/m);
});

test("housekeeping records the spend; a dry run does not", async (t) => {
  const dir = project(t);
  const config = tmpDir(t);
  transcript(config, folderName(dir), "a.jsonl", [msg("a1", "2026-11-27T09:00:00Z", { input: 5 })]);
  const run = async (args: readonly string[]): Promise<{ code: number; said: string }> => {
    let said = "";
    const write = (s: string): void => void (said += s);
    const code = await housekeeping(coreCtx(dir, { env: { CLAUDE_CONFIG_DIR: config } }), args, { out: write, err: write });
    return { code, said };
  };
  const ctx = ctxOf(dir, "2026-11-27T14:00:00Z");
  await run(["--dry-run"]);
  assert.deepEqual(days(ctx), []);
  const r = await run([]);
  assert.equal(r.code, 0, r.said);
  assert.deepEqual(days(ctx).map((d) => [d["day"], totalOf(d["tokens"])]), [[D2, 5]]);
});

test("the report is made of the store alone: the spend of `--json` and a line for it in the text; no transcript is opened", async (t) => {
  const s = scene(t);
  await captureSpend(ctxOf(s.dir, "2026-11-27T14:00:00Z", env(s)));
  // The transcripts are gone with the configuration directory: the report is made of the store alone.
  fs.rmSync(s.config, { recursive: true });
  const data = await metricsData(coreCtx(s.dir, { env: env(s) }), {});
  const spend = (JSON.parse(toJson(data)) as { spend: Record<string, unknown> }).spend;
  assert.deepEqual([spend["days"], spend["cost_usd"], spend["unattributed_cost_usd"]], [2, 15, 8]);
  assert.match(metricsText(data), /^spend: \$15\.00 over 2 day\(s\) 2026-11-26\.\.2026-11-27, tasks \$7\.00, outside tasks \$8\.00 \(53%\)$/m);
  assert.match(await textOf(project(t)), /^spend: not recorded yet/m);
});
