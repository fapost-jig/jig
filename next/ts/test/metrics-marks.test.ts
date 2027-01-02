// The stage marks of a task with no autopilot run (task metrics-attended-stages; convention-test-layers, layer 2): the resolve of a
// stage (core/context/resolve.ts) marks it in the workspace file `stages`, each mark closes the stretch before it as a `stage` row of
// the metrics store, a ship that commits ends the last one (core/metrics/marks.ts; the ship's own call is ship-metrics-commit*.test.ts);
// what the transcripts say of a stretch (session, subagents, tool calls, the split of its time, effort); the refusals of
// `jig task <verb>` counted by code (core/task/stuck.ts; the command line's call is scenario/task.test.ts); and what `jig metrics --json`
// derives from all that. The transcripts are synthetic.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fixedClock } from "../src/core/clock.ts";
import { resolveContext } from "../src/core/context/resolve.ts";
import { resolveSelectors } from "../src/core/context/selectors.ts";
import { markEnd } from "../src/core/metrics/marks.ts";
import { metricsData, toJson } from "../src/core/metrics/report.ts";
import { readEvents } from "../src/core/metrics/store.ts";
import { GLOBAL_DOCS } from "../src/core/storage/knowledge.ts";
import { taskAutopilot } from "../src/core/task/autopilot.ts";
import { taskFinding } from "../src/core/task/ledger.ts";
import { recordRefusal } from "../src/core/task/stuck.ts";
import { tmpDir } from "./helpers.ts";
import { commitAll, coreCtx, git, repoOnce, writeFile } from "./kit.ts";
import type { CoreCtx, TestCtx } from "./kit.ts";
import { assistant, configDir, iso, prompt, storeLines, T0, toolCall, toolResult, toolUse, touch, writeMain, writeSub } from "./metrics-helpers.ts";
import type { JournalLine } from "../src/core/metrics/store.ts";

const tab = (...f: string[]): string => `${f.join("\t")}\n`;
const WS = (id: string): string => `.ai/workspace/tasks/${id}`;
const marksFile = (dir: string, id = "T-1"): string => path.join(dir, WS(id), "stages");
const marksText = (dir: string, id = "T-1"): string | undefined => (fs.existsSync(marksFile(dir, id)) ? fs.readFileSync(marksFile(dir, id), "utf8") : undefined);
const stageRows = (dir: string): JournalLine[] => storeLines(dir).filter((l) => l.kind === "stage");
const SPLIT = /idle before a person's prompt/;
const EFFORT_SOURCE = "CLAUDE_EFFORT of the session that closed the stage; a subagent's effort is not known";
const NO_EFFORT = "unavailable: the runtime named no effort (CLAUDE_EFFORT is unset)";

/** A task's workspace with a state, as a task filed and started leaves it. */
function addTask(dir: string, id: string, extra = ""): void {
  writeFile(dir, `${WS(id)}/state`, `task_id: ${id}\nclass: T1\nstatus: in-progress\nbranch: main\ncreated_at: 2026-11-27\nupdated_at: 2026-11-27\n${extra}`);
  writeFile(dir, `${WS(id)}/task.md`, `# ${id}\n`);
}

const base = repoOnce("metrics-marks", (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  writeFile(dir, ".ai/config.yaml", "forge: none\n");
  writeFile(dir, ".gitignore", ".ai/workspace/\n.ai/runtime/\n");
  for (const g of GLOBAL_DOCS) writeFile(dir, `.ai/knowledge/${g}`, `# ${g}\n`);
  commitAll(dir, "init");
  return dir;
});

/** A copy of the project with the task T-1. */
function project(t: TestCtx): string {
  const dir = base(t);
  addTask(dir, "T-1");
  return dir;
}

/** The context of one command at `offset` seconds after T0. */
const ctxAt = (dir: string, offset: number, env: Record<string, string> = {}): CoreCtx => ({ ...coreCtx(dir, { env }), clock: fixedClock(T0 + offset) });

/** What a command said, and its context. */
function said(dir: string, offset: number, env: Record<string, string> = {}) {
  const got = { out: "", err: "" };
  const io = { out: (s: string) => void (got.out += s), err: (s: string) => void (got.err += s) };
  return { ctx: ctxAt(dir, offset, env), got, io };
}

/** `jig context resolve --task T-1 --stage <stage>` at an offset from T0; `task` null is `--no-task`. */
async function resolve(dir: string, offset: number, stage: string | null, env: Record<string, string> = {}, task: string | null = "T-1") {
  const { ctx, got, io } = said(dir, offset, env);
  const s = await resolveSelectors(ctx, { task: task ?? "", noTask: task === null, stage: stage ?? "", filesArg: "x.ts", filesStdin: false, domainsArg: "", topics: "", ids: "", catalog: false, all: false }, () => Promise.resolve(""), io);
  const code = await resolveContext(ctx, s, io);
  return { code, ...got };
}

/** `jig task autopilot <id> <action> …` at an offset. */
async function autopilot(dir: string, offset: number, action: string, ...args: string[]): Promise<void> {
  const { ctx, io } = said(dir, offset);
  assert.equal(await taskAutopilot(() => Promise.resolve(ctx), ["T-1", action, ...args], io), 0);
}

/** What `jig metrics --json --task <id>` puts in `data`. */
async function metrics(dir: string, id = "T-1"): Promise<{ task: Record<string, unknown>; summary: Record<string, unknown> }> {
  const data = JSON.parse(toJson(await metricsData(coreCtx(dir), { task: id, since: undefined }))) as { tasks: Array<Record<string, unknown>>; summary: Record<string, unknown> };
  return { task: data.tasks[0] as Record<string, unknown>, summary: data.summary };
}

test("resolve marks the stage of a task with no run; the same stage again is no new mark; the answer is what an unmarked resolve gives", async (t) => {
  const dir = project(t);
  const first = await resolve(dir, 0, "implement");
  assert.equal(first.code, 0, first.err);
  assert.equal(marksText(dir), tab(iso(0), "stage", "implement"));
  // A second reader of the same stage (a reviewer, a delegated implementer) does not split it.
  const again = await resolve(dir, 60, "implement");
  assert.deepEqual([again.code, again.out, again.err], [first.code, first.out, first.err]);
  assert.equal(marksText(dir), tab(iso(0), "stage", "implement"));
  const review = await resolve(dir, 120, "review");
  assert.equal(review.code, 0, review.err);
  assert.equal(review.err, "");
  assert.equal(marksText(dir), tab(iso(0), "stage", "implement") + tab(iso(120), "stage", "review"));
  // The first mark closes nothing; the second closes the stretch of implement, with no transcript to tell tokens by.
  assert.deepEqual(
    stageRows(dir).map((l) => [l["stage"], l["from"], l["to"], l["seconds"], l["source"], l["tokens"], l["tokens_source"]]),
    [["implement", iso(0), iso(120), 120, "stage marks", null, "unavailable: no Claude Code session id"]],
  );
  // Back in the first stage after the review: a new stretch.
  await resolve(dir, 200, "implement");
  assert.deepEqual(stageRows(dir).map((l) => [l["stage"], l["seconds"]]), [["implement", 120], ["review", 80]]);
});

test("resolve marks nothing under a run that is on or stopped, with no stage, with no task, or when the task is paused", async (t) => {
  const dir = project(t);
  // No stage, or no task named.
  assert.equal((await resolve(dir, 0, null)).code, 0);
  assert.equal((await resolve(dir, 0, "implement", {}, null)).code, 0);
  assert.equal(marksText(dir), undefined);
  // A run that is on: its journal is the source, and no second line says the same.
  await autopilot(dir, 0, "start");
  assert.equal((await resolve(dir, 10, "implement")).code, 0);
  assert.equal(marksText(dir), undefined);
  await autopilot(dir, 20, "stop", "--reason", "a person is needed");
  assert.equal((await resolve(dir, 30, "review")).code, 0);
  assert.equal(marksText(dir), undefined);
  // A pause asked of the task: the stage is not entered, so it is not marked.
  const other = project(t);
  writeFile(other, ".ai/runtime/queue", "# jig queue 1 — x\nitem\ttask:T-1\t-\t100\t-\nrequest\ttask:T-1\tpause\t2026-11-27T14:00:00Z\twhy\n");
  const paused = await resolve(other, 0, "implement");
  assert.equal(paused.code, 4, paused.err);
  assert.equal(marksText(other), undefined);
  // The pause is taken; the next resolve enters the stage.
  assert.equal((await resolve(other, 10, "implement")).code, 0);
  assert.equal(marksText(other), tab(iso(10), "stage", "implement"));
});

test("after a run's own end a resolve marks nothing (it is the coordinator closing the task); after a person took the run over it does", async (t) => {
  const ended = project(t);
  await autopilot(ended, 0, "start");
  await autopilot(ended, 10, "end", "--reason", "merged");
  assert.equal((await resolve(ended, 20, "consolidate")).code, 0);
  assert.equal(marksText(ended), undefined);
  const taken = project(t);
  await autopilot(taken, 0, "start");
  await autopilot(taken, 10, "stop", "--reason", "a person is needed");
  await autopilot(taken, 20, "handover", "--by", "human", "--answer", "I will finish it");
  assert.equal((await resolve(taken, 30, "review")).code, 0);
  assert.equal(marksText(taken), tab(iso(30), "stage", "review"));
});

test("a resolve after the ship's end (the coordinator closing the task) does not take the total away", async (t) => {
  const dir = project(t);
  writeFile(dir, `${WS("T-1")}/stages`, tab(iso(0), "stage", "implement") + tab(iso(100), "stage", "review") + tab(iso(200), "end", ""));
  assert.equal((await resolve(dir, 900, "consolidate")).code, 0);
  const { task } = await metrics(dir);
  assert.equal((task["seconds"] as Record<string, unknown>)["total"], 200);
  assert.ok(!("seconds.total" in (task["missing"] as object)));
  // The trailing mark opens a stretch that nothing closes: the stages are the two before the end.
  assert.deepEqual((task["stages"] as Array<Record<string, unknown>>).map((s) => [s["stage"], s["seconds"]]), [["implement", 100], ["review", 100]]);
  assert.equal(task["review_rounds"], 1);
});

test("a ship's end closes the last stretch once, and is no mark under a run or for a task with no marks", async (t) => {
  const dir = project(t);
  addTask(dir, "T-2");
  writeFile(dir, `${WS("T-1")}/stages`, tab(iso(0), "stage", "consolidate"));
  await markEnd(ctxAt(dir, 180), "T-1");
  await markEnd(ctxAt(dir, 300), "T-1");
  assert.equal(marksText(dir), tab(iso(0), "stage", "consolidate") + tab(iso(180), "end", ""));
  assert.deepEqual(stageRows(dir).map((l) => [l["stage"], l["from"], l["to"], l["seconds"], l["source"]]), [["consolidate", iso(0), iso(180), 180, "stage marks"]]);
  await markEnd(ctxAt(dir, 300), "T-2");
  assert.equal(marksText(dir, "T-2"), undefined);
  // A run that is on is the source of its own stages.
  writeFile(dir, `${WS("T-2")}/stages`, tab(iso(0), "stage", "implement"));
  addTask(dir, "T-2", "autopilot: on\n");
  await markEnd(ctxAt(dir, 300), "T-2");
  assert.equal(marksText(dir, "T-2"), tab(iso(0), "stage", "implement"));
});

test("a handed-over task: the run's stages are followed by the marks', the rounds add up, a finding without --found-by takes finder and round from both", async (t) => {
  const dir = project(t);
  // jig-task resolves the route's first stage before the run starts: that mark is the run's time, never a stretch of the marks.
  assert.equal((await resolve(dir, 0, "analyze")).code, 0);
  await autopilot(dir, 0, "start");
  await autopilot(dir, 5, "stage", "implement");
  await autopilot(dir, 10, "stage", "review");
  await autopilot(dir, 20, "stop", "--reason", "a person is needed");
  await autopilot(dir, 30, "handover", "--by", "human", "--answer", "I will finish it");
  for (const [offset, stage] of [[40, "implement"], [60, "review"], [80, "verify"]] as const) assert.equal((await resolve(dir, offset, stage)).code, 0);
  const { ctx, io } = said(dir, 90);
  await taskFinding(ctx, ["add", "T-1", "--severity", "P1", "--where", "a.ts:1", "--summary", "s"], io.out, io.err);
  const ledger = fs.readFileSync(path.join(dir, WS("T-1"), "findings"), "utf8").trim().split("\t");
  assert.deepEqual([ledger[7], ledger[8]], ["verify", "2"]);
  const { task } = await metrics(dir);
  assert.equal(task["stages_source"], "autopilot journal and stage marks");
  assert.equal(task["review_rounds"], 2);
  assert.deepEqual((task["stages"] as Array<Record<string, unknown>>).map((s) => s["stage"]), ["start", "implement", "review", "implement", "review"]);
  assert.deepEqual(stageRows(dir).filter((l) => l["source"] === "stage marks").map((l) => [l["stage"], l["from"], l["to"]]), [["implement", iso(40), iso(60)], ["review", iso(60), iso(80)]]);
  const items = (task["findings"] as Record<string, unknown>)["items"] as Array<Record<string, unknown>>;
  assert.equal(items[0]?.["round"], 2);
});

/** The session of a stretch of T-1 from 0 to 600: its transcripts, a subagent, a person, a CI wait, a failed call and strangers. */
function transcripts(t: TestCtx): { config: string } {
  const tr = configDir(tmpDir(t));
  const main = writeMain(tr, [
    toolUse("l1", 1, [{ id: "toolu_root", command: ".ai/scripts/jig context resolve --task T-1 --stage implement --files x" }]),
    assistant("m1", "claude-sonnet-5-5", 10, { input: 1 }),
    toolUse("l2", 20, [{ id: "toolu_sub" }]),
    assistant("m2", "claude-sonnet-5-5", 100, { input: 2 }),
    // The person reads for 120 s, then answers.
    prompt(220, "go on"),
    assistant("m3", "claude-sonnet-5-5", 230, { input: 4 }),
    // A line the runtime wrote on the person's behalf is no prompt.
    prompt(260, "<system reminder>", true),
    toolUse("l3", 300, [{ id: "toolu_ci", command: "gh run watch 99" }]),
    toolResult(360, "toolu_ci"),
    toolUse("l4", 400, [{ id: "toolu_err", command: "ls nowhere" }]),
    toolResult(410, "toolu_err", true),
  ]);
  const sub = writeSub(tr, "a", "toolu_sub", [assistant("s1", "claude-sonnet-5-5", 30, { input: 8 }), toolCall(40, "toolu_read", "Read", { file_path: "a.ts" })]);
  // Another task's agent in the same session, one whose id only begins like T-1, and a subagent nobody of the task started.
  const other = writeSub(tr, "b", "toolu_other", [
    toolUse("o1", 5, [{ id: "toolu_o1", command: ".ai/scripts/jig context resolve --task T-9 --stage implement" }]),
    assistant("o2", "claude-sonnet-5-5", 50, { input: 1000 }),
  ]);
  const near = writeSub(tr, "c", "toolu_near", [
    toolUse("n1", 6, [{ id: "toolu_n1", command: ".ai/scripts/jig context resolve --task T-10 --stage implement" }]),
    assistant("n2", "claude-sonnet-5-5", 60, { input: 2000 }),
  ]);
  for (const f of [main, sub, other, near]) touch(f, 700);
  return { config: tr.config };
}

test("the stretch of a mark carries what the owned transcripts say: session, subagents, tool calls and errors, the split of its time, effort", async (t) => {
  const dir = project(t);
  const { config } = transcripts(t);
  const env = { CLAUDE_CODE_SESSION_ID: "sess-1", CLAUDE_CONFIG_DIR: config, CLAUDE_EFFORT: "high" };
  await resolve(dir, 0, "implement", env);
  await resolve(dir, 600, "review", env);
  const [row] = stageRows(dir);
  assert.ok(row !== undefined);
  // Tokens are the root's and its subagent's (1 + 2 + 4 + 8), not the strangers'.
  assert.equal((row["tokens"] as Array<{ input: number }>).reduce((n, r) => n + r.input, 0), 15);
  assert.equal(row["tokens_source"], "claude-code: 2 transcripts");
  assert.deepEqual(
    { ...row, tokens: undefined, split_source: typeof row["split_source"] },
    {
      v: 1, kind: "stage", at: iso(600), task: "T-1", stage: "implement", from: iso(0), to: iso(600), seconds: 600, tokens: undefined, tokens_source: "claude-code: 2 transcripts",
      source: "stage marks", session: "sess-1", subagents: 1, tool_calls: { Agent: 1, Bash: 3, Read: 1 }, tool_errors: 1, edits: {},
      agents: [{ agent: "a", type: "general-purpose", model: "claude-sonnet-5-5", speed: "standard", start: 8, calls: 1, reread: 0 }],
      person_seconds: 120, ci_seconds: 60, agent_seconds: 420, split_source: "string", effort: "high", effort_source: EFFORT_SOURCE,
    },
  );
  assert.match(row["split_source"] as string, SPLIT);

  // `jig metrics` reads the rows and opens no transcript.
  fs.rmSync(config, { recursive: true, force: true });
  const { task, summary } = await metrics(dir);
  assert.deepEqual([task["sessions"], task["subagents"], task["tool_calls"], task["refusals"]], [["sess-1"], 1, { Agent: 1, Bash: 3, Read: 1 }, {}]);
  assert.equal((task["seconds"] as Record<string, unknown>)["waiting_ci"], 60);
  assert.equal((task["seconds"] as Record<string, unknown>)["waiting_ci_source"], "claude-code transcripts");
  const item = (task["stages_tokens"] as Array<Record<string, unknown>>)[0] as Record<string, unknown>;
  assert.deepEqual(item["agents"], row["agents"]);
  assert.deepEqual(
    { ...item, tokens: undefined, split_source: typeof item["split_source"] },
    {
      stage: "implement", from: iso(0), to: iso(600), seconds: 600, tokens: undefined, tokens_source: "claude-code: 2 transcripts", source: "stage marks", session: "sess-1", subagents: 1,
      tool_calls: { Agent: 1, Bash: 3, Read: 1 }, tool_errors: 1, edits: {}, agents: item["agents"], agent_seconds: 420, person_seconds: 120, ci_seconds: 60, split_source: "string", effort: "high", effort_source: EFFORT_SOURCE,
    },
  );
  const byStage = summary["by_stage"] as Record<string, Record<string, unknown>>;
  assert.deepEqual(byStage["implement"]?.["person_seconds"], { n: 1, mean: 120, median: 120, p90: 120 });
  assert.deepEqual(byStage["implement"]?.["ci_seconds"], { n: 1, mean: 60, median: 60, p90: 60 });
  assert.deepEqual(byStage["implement"]?.["agent_seconds"], { n: 1, mean: 420, median: 420, p90: 420 });
});

test("what is not known is null with its reason, never 0: no session, no transcript of the task; effort does not depend on transcripts", async (t) => {
  const dir = project(t);
  addTask(dir, "T-2");
  const { config } = transcripts(t);
  // No session id at all, and no effort.
  await resolve(dir, 0, "implement");
  await resolve(dir, 100, "review");
  // A session whose transcripts never resolved a stage of this task.
  const strange = { CLAUDE_CODE_SESSION_ID: "sess-1", CLAUDE_CONFIG_DIR: config, CLAUDE_EFFORT: "xhigh" };
  await resolve(dir, 200, "implement", strange, "T-2");
  await resolve(dir, 300, "review", strange, "T-2");
  const nulls = { subagents: null, tool_calls: null, tool_errors: null, edits: null, person_seconds: null, ci_seconds: null, agent_seconds: null, split_source: null, session: null };
  const [a, b] = stageRows(dir);
  assert.ok(a !== undefined && b !== undefined);
  assert.deepEqual([a["task"], a["tokens"], a["tokens_source"], a["effort"], a["effort_source"]], ["T-1", null, "unavailable: no Claude Code session id", null, NO_EFFORT]);
  assert.deepEqual([b["task"], b["tokens"], b["tokens_source"], b["effort"], b["effort_source"]], ["T-2", null, "unavailable: no transcript resolved a stage of this task", "xhigh", EFFORT_SOURCE]);
  for (const row of [a, b]) for (const [k, v] of Object.entries(nulls)) assert.equal(row[k], v, `${row["task"] as string}: ${k}`);
});

// --- refusals of `jig task` -------------------------------------------------------------------------------------------

/** `recordRefusal` of one refused `jig task <words>`: whether it opened the project, and what it said. */
async function refused(dir: string, words: string, code = "not-found") {
  const got = { opened: 0, err: "" };
  await recordRefusal(() => (got.opened++, Promise.resolve(ctxAt(dir, 0))), words.split(" ").filter((w) => w !== ""), code, "jig: error: no such thing", (s) => void (got.err += s));
  return got;
}

const events = (dir: string): Array<[string | null, unknown, unknown]> => readEvents({ root: dir, clock: fixedClock(0) }, "refusal").map((e) => [e.task, e.data["verb"], e.data["code"]]);

test("a refused `jig task <verb> <id>` is an event of the store by its code; a question, a bad id or an unknown task is none", async (t) => {
  const dir = project(t);
  // Every counted verb, with the id where it stands after the verb.
  const counted = ["set T-1 class T9", "ship T-1", "gate T-1", "land T-1", "receipt T-1", "autopilot T-1 stage implement", "start T-1", "pause T-1", "resume T-1", "waive T-1", "finding add T-1", "artifact write T-1 design"];
  for (const words of counted) assert.equal((await refused(dir, words, `code-${words.split(" ")[0] as string}`)).opened, 1, words);
  assert.deepEqual(events(dir), counted.map((w) => ["T-1", w.split(" ")[0], `code-${w.split(" ")[0] as string}`]));
  // A verb that is not counted, a question, a missing id and a malformed id never open the project.
  for (const words of ["list T-1", "new T-1", "current", "", "receipt T-1 --check", "receipt T-1 --since-review", "artifact read T-1 design", "set", "set bad!id class T1", "finding add"]) {
    assert.equal((await refused(dir, words)).opened, 0, words);
  }
  // A task with no state is no task.
  assert.equal((await refused(dir, "set NOPE class T1")).opened, 1);
  assert.equal(events(dir).length, counted.length);
  // No project, or one that cannot be opened: nothing is said or thrown.
  await recordRefusal(undefined, ["set", "T-1"], "x", "m", () => assert.fail("nothing is said"));
  await recordRefusal(() => Promise.reject(new Error("no project")), ["set", "T-1"], "x", "m", () => assert.fail("nothing is said"));
  assert.equal(events(dir).length, counted.length);
  // What `jig metrics` shows of them: the count by code.
  await refused(dir, "set T-1 class T9", "code-set");
  const { task } = await metrics(dir);
  assert.equal((task["refusals"] as Record<string, number>)["code-set"], 2);
  assert.equal(Object.values(task["refusals"] as Record<string, number>).reduce((n, v) => n + v, 0), counted.length + 1);
});

test("a run that is on also keeps the refusal in its loop record, for the watched verbs only", async (t) => {
  const dir = project(t);
  addTask(dir, "T-1", "autopilot: on\n");
  const loops = path.join(dir, WS("T-1"), "loops");
  await refused(dir, "autopilot T-1 stage implement", "failed");
  assert.equal(fs.existsSync(loops), false);
  const second = await refused(dir, "set T-1 class T9", "failed");
  assert.equal(second.err, "");
  assert.match(fs.readFileSync(loops, "utf8"), /\trefusal\ttask set: failed: no such thing\t/);
  assert.match((await refused(dir, "set T-1 class T9", "failed")).err, /^jig: stuck: the same refusal a second time/);
  assert.deepEqual(events(dir).map((e) => e[1]), ["autopilot", "set", "set"]);
});

// --- what `jig metrics` derives ---------------------------------------------------------------------------------------

test("a task with marks and no run: stages, total from the first mark to the end, waiting by its rows, rounds; a task with neither has no source", async (t) => {
  const dir = project(t);
  addTask(dir, "T-2");
  const marks = [
    tab(iso(0), "stage", "analyze"), tab(iso(100), "stage", "implement"), tab(iso(300), "stage", "review"),
    tab(iso(400), "stage", "implement"), tab(iso(500), "stage", "review"),
  ];
  writeFile(dir, `${WS("T-1")}/stages`, marks.join(""));
  const row = (stage: string, from: number, to: number, person: number | null, ci: number | null): Record<string, unknown> => ({
    v: 1, kind: "stage", at: iso(to), task: "T-1", stage, from: iso(from), to: iso(to), seconds: to - from, tokens: null, tokens_source: "unavailable: no Claude Code session id",
    source: "stage marks", person_seconds: person, ci_seconds: ci,
  });
  const rows = [row("analyze", 0, 100, 10, 0), row("implement", 100, 300, 30, 0), row("review", 300, 400, 20, 60), row("implement", 400, 500, 0, 0)];
  writeFile(dir, ".ai/runtime/extract.jsonl", rows.map((l) => JSON.stringify(l)).join("\n") + "\n");
  let { task } = await metrics(dir);
  const missing = task["missing"] as Record<string, string>;
  assert.equal(task["stages_source"], "stage marks");
  assert.deepEqual((task["stages"] as Array<Record<string, unknown>>).map((s) => [s["stage"], s["from"], s["to"], s["seconds"]]), [
    ["analyze", iso(0), iso(100), 100], ["implement", iso(100), iso(300), 200], ["review", iso(300), iso(400), 100], ["implement", iso(400), iso(500), 100],
  ]);
  assert.equal(task["review_rounds"], 2);
  // No `end` yet: no total.
  assert.deepEqual(task["seconds"], { total: null, waiting_person: 60, waiting_ci: 60, waiting_ci_source: "claude-code transcripts" });
  assert.equal(missing["seconds.total"], "no ship ended the stage marks");
  assert.equal(missing["autopilot"], "the task has no autopilot run");
  assert.equal(task["autopilot"], null);
  // An end: the total runs from the first mark.
  fs.appendFileSync(marksFile(dir), tab(iso(600), "end", ""));
  ({ task } = await metrics(dir));
  assert.equal((task["seconds"] as Record<string, unknown>)["total"], 600);
  assert.ok(!("seconds.total" in (task["missing"] as object)));
  // A row from before the split was kept leaves the sums unknown, and says why.
  const old = row("review", 500, 600, null, null);
  delete old["person_seconds"];
  delete old["ci_seconds"];
  fs.appendFileSync(path.join(dir, ".ai/runtime/extract.jsonl"), `${JSON.stringify(old)}\n`);
  ({ task } = await metrics(dir));
  assert.deepEqual(task["seconds"], { total: 600, waiting_person: null, waiting_ci: null, waiting_ci_source: "not recorded" });
  assert.match((task["missing"] as Record<string, string>)["seconds.waiting_person"] ?? "", /not recorded/);
  // A task with neither a run nor marks.
  ({ task } = await metrics(dir, "T-2"));
  assert.equal(task["stages_source"], null);
  assert.equal((task["missing"] as Record<string, string>)["stages_source"], "the task has neither an autopilot run nor stage marks");
  assert.deepEqual(task["seconds"], { total: null, waiting_person: null, waiting_ci: null, waiting_ci_source: "no stage was captured" });
});

test("a task with a run has its stages from the autopilot journal, not from its marks", async (t) => {
  const dir = project(t);
  writeFile(dir, `${WS("T-1")}/autopilot`, [tab(iso(0), "start", "attended"), tab(iso(60), "stage", "implement"), tab(iso(120), "end", "")].join(""));
  writeFile(dir, `${WS("T-1")}/stages`, tab(iso(0), "stage", "analyze"));
  const { task } = await metrics(dir);
  assert.equal(task["stages_source"], "autopilot journal");
  assert.equal((task["stages"] as unknown[]).length, 2);
  assert.equal((task["seconds"] as Record<string, unknown>)["total"], 120);
});
