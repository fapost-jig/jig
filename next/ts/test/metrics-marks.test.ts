// The stage marks of a task with no autopilot run (task metrics-attended-stages): `jig context resolve --task <id> --stage <s>` marks
// the stage in the workspace file `stages`, each mark closes the stretch before it as a `stage` row of the metrics store, a ship
// that commits ends the last one; what the transcripts say of a stretch (session, subagents, tool calls, the split of its time,
// effort); the refusals of Jig counted by code; and what `jig metrics --json` derives from all that. The transcripts are synthetic.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { readEvents } from "../src/core/metrics/store.ts";
import { GLOBAL_DOCS } from "../src/core/storage/knowledge.ts";
import { assistant, at, configDir, iso, prompt, storeLines, toolCall, toolResult, toolUse, touch, writeMain, writeSub } from "./metrics-helpers.ts";
import type { JournalLine } from "../src/core/metrics/store.ts";
import { shipSetup } from "./task-prdo-helpers.ts";
import { SHIP } from "./task-staging-helpers.ts";
import { jig, jigTask, ok, started, taskDir, taskProject, writeFile } from "./task-helpers.ts";

const tab = (...f: string[]): string => `${f.join("\t")}\n`;
const marksFile = (dir: string, id = "T-1"): string => path.join(taskDir(dir, id), "stages");
const marksText = (dir: string, id = "T-1"): string | undefined => (fs.existsSync(marksFile(dir, id)) ? fs.readFileSync(marksFile(dir, id), "utf8") : undefined);
const stageRows = (dir: string): JournalLine[] => storeLines(dir).filter((l) => l.kind === "stage");
const SPLIT = /idle before a person's prompt/;
const EFFORT_SOURCE = "CLAUDE_EFFORT of the session that closed the stage; a subagent's effort is not known";
const NO_EFFORT = "unavailable: the runtime named no effort (CLAUDE_EFFORT is unset)";

/** A project with T-1 filed and started, and the global documents `jig context` needs. */
async function project(t: TestContext): Promise<string> {
  const dir = taskProject(t);
  for (const g of GLOBAL_DOCS) writeFile(dir, `.ai/knowledge/${g}`, `# ${g}\n`);
  await started(dir, "T-1");
  return dir;
}

/** `jig context resolve --task T-1 --stage <stage>` at an offset from T0. */
const resolve = (dir: string, offset: number, stage: string | null, env: Record<string, string> = {}, extra: readonly string[] = ["--task", "T-1"]) =>
  jig(dir, ["context", "resolve", ...extra, ...(stage === null ? [] : ["--stage", stage]), "--files", "x.ts"], { env: { ...env, ...at(offset) } });

test("resolve marks the stage of a task with no run; the same stage again is no new mark; the answer is what an unmarked resolve gives", async (t) => {
  const dir = await project(t);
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
  const rows = stageRows(dir);
  assert.deepEqual(
    rows.map((l) => [l["stage"], l["from"], l["to"], l["seconds"], l["source"], l["tokens"], l["tokens_source"]]),
    [["implement", iso(0), iso(120), 120, "stage marks", null, "unavailable: no Claude Code session id"]],
  );
  // Back in the first stage after the review: a new stretch.
  await resolve(dir, 200, "implement");
  assert.deepEqual(stageRows(dir).map((l) => [l["stage"], l["seconds"]]), [["implement", 120], ["review", 80]]);
});

test("resolve marks nothing under a run that is on or stopped, with no stage, with no task, or when the task is paused", async (t) => {
  const dir = await project(t);
  // No stage, no task named, or no task at all.
  assert.equal((await resolve(dir, 0, null)).code, 0);
  assert.equal((await resolve(dir, 0, "implement", {}, ["--no-task"])).code, 0);
  assert.equal(marksText(dir), undefined);
  // A run that is on: its journal is the source, and no second line says the same.
  await ok(dir, ["task", "autopilot", "T-1", "start"], { env: at(0) });
  assert.equal((await resolve(dir, 10, "implement")).code, 0);
  assert.equal(marksText(dir), undefined);
  await ok(dir, ["task", "autopilot", "T-1", "stop", "--reason", "a person is needed"], { env: at(20) });
  assert.equal((await resolve(dir, 30, "review")).code, 0);
  assert.equal(marksText(dir), undefined);
  // A pause asked of the task: the stage is not entered, so it is not marked.
  const other = await project(t);
  writeFile(other, ".ai/runtime/queue", "# jig queue 1 — x\nitem\ttask:T-1\t-\t100\t-\nrequest\ttask:T-1\tpause\t2026-11-27T14:00:00Z\twhy\n");
  const paused = await resolve(other, 0, "implement");
  assert.equal(paused.code, 4, paused.err);
  assert.equal(marksText(other), undefined);
  // The pause is taken; the next resolve enters the stage.
  assert.equal((await resolve(other, 10, "implement")).code, 0);
  assert.equal(marksText(other), tab(iso(10), "stage", "implement"));
});

test("after a run's own end a resolve marks nothing (it is the coordinator closing the task); after a person took the run over it does", async (t) => {
  const ended = await project(t);
  await ok(ended, ["task", "autopilot", "T-1", "start"], { env: at(0) });
  await ok(ended, ["task", "autopilot", "T-1", "end", "--reason", "merged"], { env: at(10) });
  assert.equal((await resolve(ended, 20, "consolidate")).code, 0);
  assert.equal(marksText(ended), undefined);
  const taken = await project(t);
  await ok(taken, ["task", "autopilot", "T-1", "start"], { env: at(0) });
  await ok(taken, ["task", "autopilot", "T-1", "stop", "--reason", "a person is needed"], { env: at(10) });
  await ok(taken, ["task", "autopilot", "T-1", "handover", "--by", "human", "--answer", "I will finish it"], { env: at(20) });
  assert.equal((await resolve(taken, 30, "review")).code, 0);
  assert.equal(marksText(taken), tab(iso(30), "stage", "review"));
});

test("a resolve after the ship's end (the coordinator closing the task) does not take the total away", async (t) => {
  const dir = await project(t);
  writeFile(dir, ".ai/workspace/tasks/T-1/stages", tab(iso(0), "stage", "implement") + tab(iso(100), "stage", "review") + tab(iso(200), "end", ""));
  assert.equal((await resolve(dir, 900, "consolidate")).code, 0);
  const m = await jig(dir, ["metrics", "--json", "--task", "T-1"]);
  const task = (JSON.parse(m.out) as { data: { tasks: Array<Record<string, unknown>> } }).data.tasks[0] as Record<string, unknown>;
  assert.equal((task["seconds"] as Record<string, unknown>)["total"], 200);
  assert.ok(!("seconds.total" in (task["missing"] as object)));
  // The trailing mark opens a stretch that nothing closes: the stages are the two before the end.
  assert.deepEqual((task["stages"] as Array<Record<string, unknown>>).map((s) => [s["stage"], s["seconds"]]), [["implement", 100], ["review", 100]]);
  assert.equal(task["review_rounds"], 1);
});

test("a handed-over task: the run's stages are followed by the marks', the rounds add up, a finding without --found-by takes finder and round from both", async (t) => {
  const dir = await project(t);
  // jig-task resolves the route's first stage before the run starts: that mark is the run's time, never a stretch of the marks.
  assert.equal((await resolve(dir, 0, "analyze")).code, 0);
  await ok(dir, ["task", "autopilot", "T-1", "start"], { env: at(0) });
  await ok(dir, ["task", "autopilot", "T-1", "stage", "implement"], { env: at(5) });
  await ok(dir, ["task", "autopilot", "T-1", "stage", "review"], { env: at(10) });
  await ok(dir, ["task", "autopilot", "T-1", "stop", "--reason", "a person is needed"], { env: at(20) });
  await ok(dir, ["task", "autopilot", "T-1", "handover", "--by", "human", "--answer", "I will finish it"], { env: at(30) });
  for (const [offset, stage] of [[40, "implement"], [60, "review"], [80, "verify"]] as const) assert.equal((await resolve(dir, offset, stage)).code, 0);
  const add = await jigTask(dir, ["finding", "add", "T-1", "--severity", "P1", "--where", "a.ts:1", "--summary", "s"], { env: at(90) });
  assert.equal(add.code, 0, add.err);
  const ledger = fs.readFileSync(path.join(taskDir(dir, "T-1"), "findings"), "utf8").trim().split("\t");
  assert.deepEqual([ledger[7], ledger[8]], ["verify", "2"]);
  const m = await jig(dir, ["metrics", "--json", "--task", "T-1"]);
  const task = (JSON.parse(m.out) as { data: { tasks: Array<Record<string, unknown>> } }).data.tasks[0] as Record<string, unknown>;
  assert.equal(task["stages_source"], "autopilot journal and stage marks");
  assert.equal(task["review_rounds"], 2);
  const names = (task["stages"] as Array<Record<string, unknown>>).map((s) => s["stage"]);
  assert.deepEqual(names, ["start", "implement", "review", "implement", "review"]);
  assert.deepEqual(stageRows(dir).filter((l) => l["source"] === "stage marks").map((l) => [l["stage"], l["from"], l["to"]]), [["implement", iso(40), iso(60)], ["review", iso(60), iso(80)]]);
  const items = ((task["findings"] as Record<string, unknown>)["items"] as Array<Record<string, unknown>>);
  assert.equal(items[0]?.["round"], 2);
});

/** The session of a stretch of T-1 from 0 to 600: its transcripts, a subagent, a person, a CI wait, a failed call and strangers. */
function transcripts(t: TestContext, dir: string): { config: string } {
  const tr = configDir(dir.replace(/\/?$/, "-claude"));
  t.after(() => fs.rmSync(path.dirname(path.dirname(path.dirname(tr.project))), { recursive: true, force: true }));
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
  const dir = await project(t);
  const { config } = transcripts(t, dir);
  const env = { CLAUDE_CODE_SESSION_ID: "sess-1", CLAUDE_CONFIG_DIR: config, CLAUDE_EFFORT: "high" };
  await resolve(dir, 0, "implement", env);
  await resolve(dir, 600, "review", env);
  const [row] = stageRows(dir);
  assert.ok(row !== undefined);
  const input = (row["tokens"] as Array<{ input: number }>).reduce((n, r) => n + r.input, 0);
  // Tokens are the root's and its subagent's (1 + 2 + 4 + 8), not the strangers'.
  assert.equal(input, 15);
  assert.equal(row["tokens_source"], "claude-code: 2 transcripts");
  assert.deepEqual(
    { ...row, tokens: undefined, split_source: typeof row["split_source"] },
    {
      v: 1, kind: "stage", at: iso(600), task: "T-1", stage: "implement", from: iso(0), to: iso(600), seconds: 600, tokens: undefined, tokens_source: "claude-code: 2 transcripts",
      source: "stage marks", session: "sess-1", subagents: 1, tool_calls: { Agent: 1, Bash: 3, Read: 1 }, tool_errors: 1,
      person_seconds: 120, ci_seconds: 60, agent_seconds: 420, split_source: "string", effort: "high", effort_source: EFFORT_SOURCE,
    },
  );
  assert.match(row["split_source"] as string, SPLIT);

  // `jig metrics --json` reads the rows and opens no transcript.
  fs.rmSync(config, { recursive: true, force: true });
  const m = await jig(dir, ["metrics", "--json", "--task", "T-1"]);
  assert.equal(m.code, 0, m.err);
  const task = (JSON.parse(m.out) as { data: { tasks: Array<Record<string, unknown>> } }).data.tasks[0] as Record<string, unknown>;
  assert.deepEqual([task["sessions"], task["subagents"], task["tool_calls"], task["refusals"]], [["sess-1"], 1, { Agent: 1, Bash: 3, Read: 1 }, {}]);
  assert.deepEqual((task["seconds"] as Record<string, unknown>)["waiting_ci"], 60);
  assert.equal((task["seconds"] as Record<string, unknown>)["waiting_ci_source"], "claude-code transcripts");
  const item = (task["stages_tokens"] as Array<Record<string, unknown>>)[0] as Record<string, unknown>;
  assert.deepEqual(
    { ...item, tokens: undefined, split_source: typeof item["split_source"] },
    {
      stage: "implement", from: iso(0), to: iso(600), seconds: 600, tokens: undefined, tokens_source: "claude-code: 2 transcripts", source: "stage marks", session: "sess-1", subagents: 1,
      tool_calls: { Agent: 1, Bash: 3, Read: 1 }, tool_errors: 1, agent_seconds: 420, person_seconds: 120, ci_seconds: 60, split_source: "string", effort: "high", effort_source: EFFORT_SOURCE,
    },
  );
  const byStage = (JSON.parse(m.out) as { data: { summary: { by_stage: Record<string, Record<string, unknown>> } } }).data.summary.by_stage;
  assert.deepEqual(byStage["implement"]?.["person_seconds"], { n: 1, mean: 120, median: 120, p90: 120 });
  assert.deepEqual(byStage["implement"]?.["ci_seconds"], { n: 1, mean: 60, median: 60, p90: 60 });
  assert.deepEqual(byStage["implement"]?.["agent_seconds"], { n: 1, mean: 420, median: 420, p90: 420 });
});

test("what is not known is null with its reason, never 0: no session, no transcript of the task; effort does not depend on transcripts", async (t) => {
  const dir = await project(t);
  const { config } = transcripts(t, dir);
  // No session id at all, and no effort.
  await resolve(dir, 0, "implement");
  await resolve(dir, 100, "review");
  // A session whose transcripts never resolved a stage of this task.
  const strange = { CLAUDE_CODE_SESSION_ID: "sess-1", CLAUDE_CONFIG_DIR: config, CLAUDE_EFFORT: "xhigh" };
  await ok(dir, ["task", "new", "T-2"]);
  await resolve(dir, 200, "implement", strange, ["--task", "T-2"]);
  await resolve(dir, 300, "review", strange, ["--task", "T-2"]);
  const nulls = { subagents: null, tool_calls: null, tool_errors: null, person_seconds: null, ci_seconds: null, agent_seconds: null, split_source: null, session: null };
  const [a, b] = stageRows(dir);
  assert.ok(a !== undefined && b !== undefined);
  assert.deepEqual([a["task"], a["tokens"], a["tokens_source"], a["effort"], a["effort_source"]], ["T-1", null, "unavailable: no Claude Code session id", null, NO_EFFORT]);
  assert.deepEqual([b["task"], b["tokens"], b["tokens_source"], b["effort"], b["effort_source"]], ["T-2", null, "unavailable: no transcript resolved a stage of this task", "xhigh", EFFORT_SOURCE]);
  for (const row of [a, b]) for (const [k, v] of Object.entries(nulls)) assert.equal(row[k], v, `${row["task"] as string}: ${k}`);
});

test("a ship that commits ends the stage marks and closes the last stretch; a draft and a refused ship write nothing", async (t) => {
  const s = await shipSetup(t, "commit", "");
  const stages = path.join(s.dir, ".ai", "workspace", "tasks", "T-1", "stages");
  fs.writeFileSync(stages, tab(iso(0), "stage", "consolidate"));
  // Refused before the commit: the knowledge decision is not recorded.
  const state = path.join(s.dir, ".ai", "workspace", "tasks", "T-1", "state");
  const kept = fs.readFileSync(state, "utf8");
  fs.writeFileSync(state, kept.replace("knowledge_consolidated: true", "knowledge_consolidated: false"));
  assert.equal((await s.run(...SHIP)).code, 1);
  assert.equal(fs.readFileSync(stages, "utf8"), tab(iso(0), "stage", "consolidate"));
  fs.writeFileSync(state, kept);
  // A draft is not a ship of the task's work.
  const draft = await s.run(...SHIP, "--draft");
  assert.equal(draft.code, 0, draft.all);
  assert.equal(fs.readFileSync(stages, "utf8"), tab(iso(0), "stage", "consolidate"));
  assert.deepEqual(storeLines(s.dir).filter((l) => l.kind === "stage"), []);
  s.git("reset", "-q", "--soft", "HEAD~1");
  s.stageChange();
  const r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.equal(fs.readFileSync(stages, "utf8"), tab(iso(0), "stage", "consolidate") + tab(iso(180), "end", ""));
  assert.deepEqual(
    storeLines(s.dir).filter((l) => l.kind === "stage").map((l) => [l["stage"], l["from"], l["to"], l["seconds"], l["source"]]),
    [["consolidate", iso(0), iso(180), 180, "stage marks"]],
  );
});

test("a refused `jig task <verb> <id>` is an event of the store by its code, in silence; a question, a bad id or an unknown task is none", async (t) => {
  const dir = await project(t);
  const set = await jigTask(dir, ["set", "T-1", "class", "T9"]);
  assert.equal(set.code, 1);
  assert.equal(set.out, "");
  assert.equal(set.err.split("\n").filter((l) => l !== "").length, 1, set.err);
  assert.match(set.err, /^jig: error: /);
  // `autopilot` is not one of the verbs a run's loop record watches, and is counted all the same.
  const ap = await jigTask(dir, ["autopilot", "T-1", "stage", "implement"]);
  assert.equal(ap.code, 1, ap.err);
  // Questions, a malformed id, an unknown task.
  assert.equal((await jigTask(dir, ["artifact", "read", "T-1", "design"])).code, 1);
  await jigTask(dir, ["receipt", "T-1", "--check"]);
  assert.equal((await jigTask(dir, ["set", "bad id!", "class", "T1"])).code, 1);
  assert.equal((await jigTask(dir, ["set", "NOPE", "class", "T1"])).code, 1);
  assert.equal((await jigTask(dir, ["set"])).code, 1);
  const events = readEvents({ root: dir, clock: { epoch: () => 0 } }, "refusal");
  assert.deepEqual(events.map((e) => [e.task, e.data["verb"]]), [["T-1", "set"], ["T-1", "autopilot"]]);
  assert.ok(events.every((e) => typeof e.data["code"] === "string" && e.data["code"] !== "" && typeof e.at === "string"));
  const m = await jig(dir, ["metrics", "--json", "--task", "T-1"]);
  const task = (JSON.parse(m.out) as { data: { tasks: Array<Record<string, unknown>> } }).data.tasks[0] as Record<string, unknown>;
  const code = events[0]?.data["code"] as string;
  assert.deepEqual(task["refusals"], events[1]?.data["code"] === code ? { [code]: 2 } : { [code]: 1, [events[1]?.data["code"] as string]: 1 });
});

test("a task with marks and no run: stages, total from the first mark to the end, waiting by its rows, rounds; a task with neither has no source", async (t) => {
  const dir = await project(t);
  await ok(dir, ["task", "new", "T-2"]);
  const marks = [
    tab(iso(0), "stage", "analyze"), tab(iso(100), "stage", "implement"), tab(iso(300), "stage", "review"),
    tab(iso(400), "stage", "implement"), tab(iso(500), "stage", "review"),
  ];
  writeFile(dir, ".ai/workspace/tasks/T-1/stages", marks.join(""));
  const row = (stage: string, from: number, to: number, person: number | null, ci: number | null): Record<string, unknown> => ({
    v: 1, kind: "stage", at: iso(to), task: "T-1", stage, from: iso(from), to: iso(to), seconds: to - from, tokens: null, tokens_source: "unavailable: no Claude Code session id",
    source: "stage marks", person_seconds: person, ci_seconds: ci,
  });
  const rows = [row("analyze", 0, 100, 10, 0), row("implement", 100, 300, 30, 0), row("review", 300, 400, 20, 60), row("implement", 400, 500, 0, 0)];
  writeFile(dir, ".ai/runtime/extract.jsonl", rows.map((l) => JSON.stringify(l)).join("\n") + "\n");
  const derived = async (id = "T-1"): Promise<Record<string, unknown>> => {
    const r = await jig(dir, ["metrics", "--json", "--task", id]);
    assert.equal(r.code, 0, r.err);
    return (JSON.parse(r.out) as { data: { tasks: Array<Record<string, unknown>> } }).data.tasks[0] as Record<string, unknown>;
  };
  let task = await derived();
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
  fs.appendFileSync(path.join(taskDir(dir, "T-1"), "stages"), tab(iso(600), "end", ""));
  task = await derived();
  assert.equal((task["seconds"] as Record<string, unknown>)["total"], 600);
  assert.ok(!("seconds.total" in (task["missing"] as object)));
  // A row from before the split was kept leaves the sums unknown, and says why.
  const old = row("review", 500, 600, null, null);
  delete old["person_seconds"];
  delete old["ci_seconds"];
  fs.appendFileSync(path.join(dir, ".ai/runtime/extract.jsonl"), `${JSON.stringify(old)}\n`);
  task = await derived();
  assert.deepEqual(task["seconds"], { total: 600, waiting_person: null, waiting_ci: null, waiting_ci_source: "not recorded" });
  assert.match((task["missing"] as Record<string, string>)["seconds.waiting_person"] ?? "", /not recorded/);
  // A task with neither a run nor marks.
  task = await derived("T-2");
  assert.equal(task["stages_source"], null);
  assert.equal((task["missing"] as Record<string, string>)["stages_source"], "the task has neither an autopilot run nor stage marks");
  assert.deepEqual(task["seconds"], { total: null, waiting_person: null, waiting_ci: null, waiting_ci_source: "no stage was captured" });
});

test("a task with a run has its stages from the autopilot journal; its waiting for CI is the sum of its stretches", async (t) => {
  const dir = await project(t);
  writeFile(dir, ".ai/workspace/tasks/T-1/autopilot", [tab(iso(0), "start", "attended"), tab(iso(60), "stage", "implement"), tab(iso(120), "end", "")].join(""));
  writeFile(dir, ".ai/workspace/tasks/T-1/stages", tab(iso(0), "stage", "analyze"));
  const r = await jig(dir, ["metrics", "--json", "--task", "T-1"]);
  const task = (JSON.parse(r.out) as { data: { tasks: Array<Record<string, unknown>> } }).data.tasks[0] as Record<string, unknown>;
  assert.equal(task["stages_source"], "autopilot journal");
  assert.equal((task["stages"] as unknown[]).length, 2);
  assert.equal((task["seconds"] as Record<string, unknown>)["total"], 120);
});
