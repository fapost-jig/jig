// The capture at the end of a stage, through `jig task autopilot <id> stage|stop|end|handover`: what lands in the extract journal,
// what the workspace keeps, and that the capture never changes what the command does. The transcripts are synthetic and the
// clock of every call is set, since a stretch of no length is no stretch.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { fixedClock } from "../src/core/clock.ts";
import { keepChange } from "../src/core/metrics/capture.ts";
import { execWith, git, jigTask, started, taskDir, taskProject, writeFile } from "./task-helpers.ts";
import { PICKUP_SOURCE_PREFIX } from "../src/core/metrics/transcripts.ts";
import { T0, assistant, at, codexCall, codexCount, codexDir, codexMeta, codexTurn, configDir, iso, storeLines, toolUse, touch, writeMain, writeRollout } from "./metrics-helpers.ts";
import { recordLines } from "../src/core/metrics/store.ts";
import type { JournalLine } from "../src/core/metrics/store.ts";

type Args = [number, ...string[]];

/** `jig task autopilot T-1 <args>` at an offset from T0, in a session whose transcripts are in `config`. */
async function ap(dir: string, env: Record<string, string>, [offset, ...args]: Args): Promise<{ code: number; out: string; err: string }> {
  return jigTask(dir, ["autopilot", "T-1", ...args], { env: { ...env, ...at(offset) } });
}

/** A project with T-1 started, and a transcript of the session that ran its autopilot. */
async function scene(t: TestContext): Promise<{ dir: string; env: Record<string, string> }> {
  const dir = taskProject(t);
  await started(dir, "T-1");
  const tr = configDir(dir.replace(/\/?$/, "-claude"));
  const main = writeMain(tr, [
    toolUse("l1", 1, [{ id: "toolu_start", command: ".ai/scripts/jig task autopilot T-1 stage implement" }]),
    assistant("m1", "claude-sonnet-5-5", 10, { input: 1 }),
    assistant("m2", "claude-sonnet-5-5", 100, { input: 2 }),
    assistant("m3", "claude-sonnet-5-5", 200, { input: 4 }),
    assistant("m4", "claude-sonnet-5-5", 270, { input: 8 }),
    assistant("m5", "claude-sonnet-5-5", 380, { input: 16 }),
    assistant("m6", "claude-sonnet-5-5", 450, { input: 32 }),
  ]);
  touch(main, 600);
  t.after(() => fs.rmSync(path.dirname(path.dirname(path.dirname(tr.project))), { recursive: true, force: true }));
  return { dir, env: { CLAUDE_CODE_SESSION_ID: "sess-1", CLAUDE_CONFIG_DIR: tr.config } };
}

const lines = (dir: string): JournalLine[] => storeLines(dir);
const input = (l: { [k: string]: unknown }): number | null => (Array.isArray(l["tokens"]) ? (l["tokens"] as Array<{ input: number }>).reduce((n, r) => n + r.input, 0) : null);

test("a run's stretches are captured at each boundary: the stage that ended, its window, its tokens; the wait for a person is not a stage", async (t) => {
  const { dir, env } = await scene(t);
  const run: Args[] = [
    [0, "start"],
    [60, "stage", "implement"],
    [180, "stage", "verify"],
    [240, "stop", "--reason", "need a person"],
    [300, "answer", "--answer", "go on"],
    [360, "resume"],
    [420, "stage", "consolidate"],
    [480, "end"],
  ];
  for (const a of run) {
    const r = await ap(dir, env, a);
    assert.equal(r.code, 0, `${a.join(" ")}: ${r.err}`);
  }
  const got = lines(dir).filter((l) => l.kind === "stage");
  assert.deepEqual(
    got.map((l) => [l["stage"], l["from"], l["to"], l["seconds"], input(l)]),
    [
      // Before the first stage the run is in `start`.
      ["start", iso(0), iso(60), 60, 1],
      ["implement", iso(60), iso(180), 120, 2],
      ["verify", iso(180), iso(240), 60, 4],
      // 240 to 360 is the wait for a person: no stretch, and the message at 270 belongs to nobody.
      ["verify", iso(360), iso(420), 60, 16],
      ["consolidate", iso(420), iso(480), 60, 32],
    ],
  );
  // The line says when it was written, for what, and where the numbers came from.
  assert.deepEqual(got.map((l) => l["at"]), [iso(60), iso(180), iso(240), iso(420), iso(480)]);
  assert.ok(got.every((l) => l["v"] === 1 && l["task"] === "T-1" && l["tokens_source"] === "claude-code: 1 transcript"));
  // Nothing is remembered between boundaries: the roots are looked for again each time.
  assert.equal(fs.existsSync(path.join(taskDir(dir, "T-1"), "transcripts")), false);
  // And the size of the change is kept for the day the branch is gone.
  assert.equal(fs.readFileSync(path.join(taskDir(dir, "T-1"), "change"), "utf8"), "0 0 0 0\n");
});

test("a stage marked in a Codex log, with no Claude Code session, is captured with the Codex rows and a codex source", async (t) => {
  const dir = taskProject(t);
  await started(dir, "T-1");
  const home = codexDir(dir.replace(/\/?$/, "-codex"));
  t.after(() => fs.rmSync(path.dirname(home), { recursive: true, force: true }));
  const file = writeRollout(home, "root", [
    codexMeta("root"),
    codexTurn(0, "gpt-5-codex", "high"),
    codexCall(1, "jig task autopilot T-1 stage implement"),
    codexCount(10, { input: 100, cached: 60, output: 10 }),
    codexCount(100, { input: 300, cached: 200, output: 30 }),
    codexCount(500, { input: 900, cached: 800, output: 90 }),
  ]);
  touch(file, 600);
  const env = { CODEX_HOME: home };
  for (const a of [[0, "start"], [60, "stage", "implement"], [180, "end"]] as Args[]) {
    const r = await ap(dir, env, a);
    assert.equal(r.code, 0, `${a.join(" ")}: ${r.err}`);
  }
  const got = lines(dir).filter((l) => l.kind === "stage");
  assert.deepEqual(got.map((l) => [l["stage"], l["tokens_source"]]), [["start", "codex: 1 session log"], ["implement", "codex: 1 session log"]]);
  // The stretch 60 s to 180 s holds the request at 100 s: 200 more input, 140 of it cached.
  assert.deepEqual(got[1]?.["tokens"], [{ model: "gpt-5-codex", speed: "standard", messages: 1, input: 60, output: 20, cache_read: 140, cache_write_5m: 0, cache_write_1h: 0, runtime: "codex", effort: "high" }]);
  assert.deepEqual(got[0]?.["context_start"], 100);
  assert.equal(got[0]?.["context_start_source"], "codex");
});

test("a ship inside a stretch of a Codex run splits its Codex tokens too: the part after the ship's start is the requests after it", async (t) => {
  const dir = taskProject(t);
  await started(dir, "T-1");
  const home = codexDir(dir.replace(/\/?$/, "-codex"));
  t.after(() => fs.rmSync(path.dirname(home), { recursive: true, force: true }));
  const file = writeRollout(home, "root", [
    codexMeta("root"),
    codexTurn(0, "gpt-5-codex", "high"),
    codexCall(1, "jig task autopilot T-1 stage implement"),
    codexCount(100, { input: 300, cached: 200, output: 30 }),
    codexCount(150, { input: 700, cached: 500, output: 40 }),
  ]);
  touch(file, 600);
  const env = { CODEX_HOME: home };
  for (const a of [[0, "start"], [60, "stage", "implement"]] as Args[]) assert.equal((await ap(dir, env, a)).code, 0);
  // The ship began at 120, inside the implement stretch (60 to 180): only the request at 150 is after it.
  recordLines({ root: dir, clock: fixedClock(T0 + 130) }, [{ kind: "ship", fields: { task: "T-1", n: 1, from: iso(120), level: "merge", draft: false, pr_url: null, head: null, outcome: "opened", code: null, cause: null, cause_code: null } }]);
  assert.equal((await ap(dir, env, [180, "end"])).code, 0);
  const implement = lines(dir).find((l) => l.kind === "stage" && l["stage"] === "implement") as JournalLine;
  assert.equal(implement["after_pr_from"], iso(120));
  assert.equal(implement["tokens_after_pr_source"], "codex: 1 session log");
  assert.deepEqual(implement["tokens_after_pr"], [{ model: "gpt-5-codex", speed: "standard", messages: 1, input: 100, output: 10, cache_read: 300, cache_write_5m: 0, cache_write_1h: 0, runtime: "codex", effort: "high" }]);
});

test("only the stretch before the first stage carries the size of the context the agent started with; the others do not have the field", async (t) => {
  const { dir, env } = await scene(t);
  for (const a of [[0, "start"], [60, "stage", "implement"], [180, "stage", "verify"], [240, "end"]] as Args[]) {
    const r = await ap(dir, env, a);
    assert.equal(r.code, 0, `${a.join(" ")}: ${r.err}`);
  }
  const got = lines(dir).filter((l) => l.kind === "stage");
  assert.deepEqual(got.map((l) => l["stage"]), ["start", "implement", "verify"]);
  // The earliest request of the root transcript is the one at 10 s, whose input is 1.
  assert.equal(got[0]?.["context_start"], 1);
  assert.equal(got[0]?.["context_start_source"], "claude-code");
  for (const l of got.slice(1)) assert.ok(!("context_start" in l) && !("context_start_source" in l), JSON.stringify(l));
});

test("a run that stops before its first stage and resumes gives both start stretches the context of the run's first request", async (t) => {
  const { dir, env } = await scene(t);
  for (const a of [[0, "start", "--runner", "session"], [20, "stop", "--reason", "which class?"], [30, "answer", "--answer", "T2"], [40, "resume"], [60, "stage", "implement"], [120, "end"]] as Args[]) {
    const r = await ap(dir, env, a);
    assert.equal(r.code, 0, `${a.join(" ")}: ${r.err}`);
  }
  const got = lines(dir).filter((l) => l.kind === "stage");
  assert.deepEqual(got.map((l) => [l["stage"], l["from"]]).slice(0, 2), [["start", iso(0)], ["start", iso(40)]]);
  // The first request at or after the run's start (10 s, input 1), not the first after the resume (100 s, input 2).
  assert.deepEqual(got.slice(0, 2).map((l) => l["context_start"]), [1, 1]);
  assert.ok(!("context_start" in (got[2] ?? {})));
});

test("a start stretch with no session id carries a null context with the reason", async (t) => {
  const { dir } = await scene(t);
  for (const a of [[0, "start"], [60, "stage", "implement"]] as Args[]) await ap(dir, {}, a);
  const got = lines(dir).filter((l) => l.kind === "stage");
  assert.deepEqual(got.map((l) => [l["stage"], l["context_start"], l["context_start_source"]]), [["start", null, "unavailable: no Claude Code session id"]]);
});

test("without a session id the stretch is still written, its tokens null with the reason; a handover closes a stop's stretch as a wait", async (t) => {
  const { dir } = await scene(t);
  for (const a of [[0, "start"], [60, "stage", "implement"], [120, "stop", "--reason", "gate"], [200, "handover", "--by", "human", "--answer", "mine"]] as Args[]) {
    const r = await ap(dir, {}, a);
    assert.equal(r.code, 0, `${a.join(" ")}: ${r.err}`);
  }
  const got = lines(dir).filter((l) => l.kind === "stage");
  assert.deepEqual(
    got.map((l) => [l["stage"], l["seconds"], l["tokens"], l["tokens_source"]]),
    [
      ["start", 60, null, "unavailable: no Claude Code session id"],
      ["implement", 60, null, "unavailable: no Claude Code session id"],
    ],
  );
  assert.equal(fs.existsSync(path.join(taskDir(dir, "T-1"), "transcripts")), false);
});

test("a stretch of no length is not written, and the repair limit's stop is a boundary like any stop", async (t) => {
  const { dir, env } = await scene(t);
  for (const a of [[0, "start"], [0, "stage", "implement"], [100, "repair", "--reason", "a"], [110, "repair", "--reason", "b"]] as Args[]) await ap(dir, env, a);
  assert.deepEqual(lines(dir).filter((l) => l.kind === "stage"), [], "stage at the second of start: nothing yet");
  const third = await ap(dir, env, [160, "repair", "--reason", "c"]);
  assert.equal(third.code, 3);
  const got = lines(dir).filter((l) => l.kind === "stage");
  assert.deepEqual(got.map((l) => [l["stage"], l["from"], l["to"]]), [["implement", iso(0), iso(160)]]);
});

test("a capture that cannot write changes nothing for the command: its output, its exit status and the journal of the run", async (t) => {
  const { dir, env } = await scene(t);
  await ap(dir, env, [0, "start"]);
  // The store is a directory: no row can be written to it. The capture says so on stderr, once, and changes nothing else.
  fs.mkdirSync(path.join(dir, ".ai", "runtime", "jig.db"), { recursive: true });
  const r = await ap(dir, env, [60, "stage", "implement"]);
  assert.deepEqual([r.code, r.out], [0, "stage: implement\n"]);
  assert.match(r.err, /^jig: metrics: could not write \.ai\/runtime\/jig\.db: .+\n$/);
  assert.match(fs.readFileSync(path.join(taskDir(dir, "T-1"), "autopilot"), "utf8"), /\tstage\timplement\n$/);
});

test("the change size is kept by a ship (overwriting) before the branch goes, and an end only fills a file that is not there", async (t) => {
  const dir = taskProject(t);
  await started(dir, "T-1");
  const ctx = { root: dir, exec: execWith(dir, undefined), clock: fixedClock(1795788180), env: { HOME: dir }, keys: { local: new Set<string>(), localOnly: new Set<string>() }, lib: undefined };
  const file = path.join(taskDir(dir, "T-1"), "change");
  writeFile(dir, "a.txt", "one\ntwo\n");
  git(dir, "add", "a.txt");
  git(dir, "commit", "-q", "-m", "work");
  await keepChange(ctx, "T-1", false);
  assert.equal(fs.readFileSync(file, "utf8"), "1 1 2 0\n");
  writeFile(dir, "b.txt", "three\n");
  git(dir, "add", "b.txt");
  git(dir, "commit", "-q", "-m", "more");
  await keepChange(ctx, "T-1", false);
  assert.equal(fs.readFileSync(file, "utf8"), "1 1 2 0\n", "an end does not replace what a ship kept");
  await keepChange(ctx, "T-1", true);
  assert.equal(fs.readFileSync(file, "utf8"), "2 2 3 0\n");
  git(dir, "checkout", "-q", "main");
  git(dir, "branch", "-q", "-D", "task/T-1");
  await keepChange(ctx, "T-1", true);
  assert.equal(fs.readFileSync(file, "utf8"), "2 2 3 0\n", "the branch is gone: what was kept stays");
});

test("a run Jig stops for going in circles closes its stretch at that stop, as a stop of the agent's own does", async (t) => {
  const { dir, env } = await scene(t);
  for (const a of [
    [0, "start"],
    [60, "stage", "implement"],
  ] as Args[]) {
    const r = await ap(dir, env, a);
    assert.equal(r.code, 0, `${a.join(" ")}: ${r.err}`);
  }
  // Three identical refusals: the third stops the run (core/task/stuck.ts).
  for (const [offset, cls] of [[100, "T9"], [150, "T8"], [200, "T7"]] as const) {
    const r = await jigTask(dir, ["set", "T-1", "class", cls], { env: { ...env, ...at(offset) } });
    assert.equal(r.code, 1, r.err);
  }
  const got = lines(dir).filter((l) => l.kind === "stage");
  assert.deepEqual(
    got.map((l) => [l["stage"], l["from"], l["to"], l["seconds"]]),
    [
      ["start", iso(0), iso(60), 60],
      ["implement", iso(60), iso(200), 140],
    ],
  );
});

test("a stretch no transcript of the task marked, closed by the coordinator after a pickup, is written as not the task's; without a pickup it keeps its reason", async (t) => {
  const run = async (pickup: boolean): Promise<Array<{ [k: string]: unknown }>> => {
    const dir = taskProject(t);
    await started(dir, "T-1");
    const tr = configDir(dir.replace(/\/?$/, "-claude"));
    // The session that ends the run never ran `autopilot T-1 stage`: it is a coordinator's.
    touch(writeMain(tr, [assistant("m1", "claude-opus-5", 10, { input: 50_000 })]), 600);
    t.after(() => fs.rmSync(path.dirname(path.dirname(path.dirname(tr.project))), { recursive: true, force: true }));
    const env = { CLAUDE_CODE_SESSION_ID: "sess-1", CLAUDE_CONFIG_DIR: tr.config };
    const steps: Args[] = pickup ? [[0, "start"], [30, "pickup", "--reason", "ship was left"], [90, "end"]] : [[0, "start"], [90, "end"]];
    for (const a of steps) {
      const r = await ap(dir, env, a);
      assert.equal(r.code, 0, `${a.join(" ")}: ${r.err}`);
    }
    return lines(dir).filter((l) => l.kind === "stage");
  };
  const picked = await run(true);
  assert.deepEqual(picked.map((l) => [l["stage"], l["tokens"]]), [["start", null]]);
  assert.equal(picked[0]?.["tokens_source"], `${PICKUP_SOURCE_PREFIX}, whose tokens are not the task's`);
  const plain = await run(false);
  assert.equal(plain[0]?.["tokens_source"], "unavailable: no transcript marked a stage of this task");
});

test("a stretch of a run carries what the transcripts say of it, and says which journal it comes from; without a session they are null with a reason", async (t) => {
  const { dir, env } = await scene(t);
  for (const a of [[0, "start"], [60, "stage", "implement"], [180, "end"]] as Args[]) {
    const r = await ap(dir, { ...env, CLAUDE_EFFORT: "medium" }, a);
    assert.equal(r.code, 0, `${a.join(" ")}: ${r.err}`);
  }
  const got = lines(dir).filter((l) => l.kind === "stage");
  assert.deepEqual(
    got.map((l) => [l["stage"], l["source"], l["session"], l["subagents"], l["tool_calls"], l["tool_errors"], l["person_seconds"], l["ci_seconds"], l["agent_seconds"], l["effort"]]),
    [
      ["start", "autopilot journal", "sess-1", 0, { Bash: 1 }, 0, 0, 0, 60, "medium"],
      ["implement", "autopilot journal", "sess-1", 0, {}, 0, 0, 0, 120, "medium"],
    ],
  );
  assert.ok(got.every((l) => typeof l["split_source"] === "string" && l["effort_source"] === "CLAUDE_EFFORT of the session that closed the stage; a subagent's effort is not known"));
  // The same run in a process with no session: nothing of the transcripts is known, and the line says so, not 0.
  const bare = await scene(t);
  for (const a of [[0, "start"], [60, "stage", "implement"]] as Args[]) await ap(bare.dir, {}, a);
  const [row] = lines(bare.dir).filter((l) => l.kind === "stage");
  assert.deepEqual(
    [row?.["source"], row?.["session"], row?.["subagents"], row?.["tool_calls"], row?.["person_seconds"], row?.["agent_seconds"], row?.["split_source"], row?.["effort"], row?.["tokens_source"]],
    ["autopilot journal", null, null, null, null, null, null, null, "unavailable: no Claude Code session id"],
  );
});

test("a ship splits the stretch it falls in: the part after its start is kept beside the whole; a stretch wholly after it has all its tokens there; no ship, no split", async (t) => {
  const sum = (v: unknown): number | null => (Array.isArray(v) ? (v as Array<{ input: number }>).reduce((n, r) => n + r.input, 0) : null);
  const run = async (shipped: boolean): Promise<JournalLine[]> => {
    const { dir, env } = await scene(t);
    const steps: Args[] = [[0, "start"], [60, "stage", "implement"], [180, "stage", "verify"]];
    for (const a of steps) assert.equal((await ap(dir, env, a)).code, 0);
    // The ship began at 300 and ended at 310, in the middle of the verify stretch (180 to 420).
    if (shipped) recordLines({ root: dir, clock: fixedClock(T0 + 310) }, [{ kind: "ship", fields: { task: "T-1", n: 1, from: iso(300), level: "merge", draft: false, pr_url: null, head: null, outcome: "opened", code: null, cause: null, cause_code: null } }]);
    for (const a of [[420, "stage", "consolidate"], [480, "end"]] as Args[]) assert.equal((await ap(dir, env, a)).code, 0);
    return lines(dir).filter((l) => l.kind === "stage");
  };
  const got = await run(true);
  // implement ended before the ship: nothing is split. verify holds m3, m4 and m5 (4, 8, 16); the ship's start at 300 leaves m5.
  assert.deepEqual(got.map((l) => [l["stage"], input(l), "tokens_after_pr" in l]), [["start", 1, false], ["implement", 2, false], ["verify", 28, true], ["consolidate", 32, true]]);
  const verify = got[2] as JournalLine;
  assert.equal(sum(verify["tokens_after_pr"]), 16);
  assert.equal(verify["after_pr_from"], iso(300));
  assert.equal(typeof verify["tokens_after_pr_source"], "string");
  const consolidate = got[3] as JournalLine;
  assert.equal(sum(consolidate["tokens_after_pr"]), 32);
  assert.equal(consolidate["after_pr_from"], iso(420));
  const none = await run(false);
  assert.ok(none.every((l) => !("tokens_after_pr" in l) && !("after_pr_from" in l)));
});
