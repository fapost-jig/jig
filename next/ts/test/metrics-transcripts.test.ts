// The tokens of a task's window read from synthetic Claude Code transcripts (core/metrics/transcripts.ts): which files are the
// task's, which lines count once, which are left out, and every way the answer is "not known".

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { NO_ROOT_SOURCE, addTokens, startContext, totalTokens, windowTokens } from "../src/core/metrics/transcripts.ts";
import type { TokenQuery } from "../src/core/metrics/transcripts.ts";
import { tmpDir } from "./helpers.ts";
import { assistant, codexCall, codexCount, codexDir, codexMeta, codexTurn, configDir, iso, toolUse, touch, writeMain, writeRollout, writeSub } from "./metrics-helpers.ts";

/** The project of the contexts: no log here names a directory, so any root keeps them. */
const ROOT = "/project";

const STAGE = "autopilot T-1 stage implement";

/** The query of the window [60 s, 180 s) of a run that began at 0. */
const query = (task = "T-1"): TokenQuery => ({ task, from: iso(60), to: iso(180) });

/** A session of two tasks: T-1's main thread with an owned subagent and its nested one, and a foreign subagent of the same session. */
function scene(t: { after(fn: () => void): void }): { env: Record<string, string>; files: string[] } {
  const root = tmpDir(t);
  const tr = configDir(root);
  const main = writeMain(tr, [
    toolUse("l1", 1, [{ id: "toolu_start", command: `jig task ${STAGE}` }, { id: "toolu_sub1" }]),
    assistant("m-before", "claude-sonnet-5-5", 10, { input: 777 }),
    assistant("m-from", "claude-sonnet-5-5", 60, { input: 100, output: 50, read: 1000, write: { m5: 200, h1: 300 } }),
    assistant("m-from", "claude-sonnet-5-5", 60, { input: 100, output: 50, read: 1000, write: { m5: 200, h1: 300 } }),
    assistant("m-synthetic", "<synthetic>", 71, { input: 999 }),
    assistant("m-unknown", "claude-unknown-1", 72, { input: 10, output: 5 }),
    assistant("m-fast", "claude-sonnet-5-5", 73, { input: 7, output: 3, speed: "fast" }),
    assistant("m-to", "claude-sonnet-5-5", 180, { input: 888 }),
  ]);
  const sub1 = writeSub(tr, "one", "toolu_sub1", [
    toolUse("l2", 75, [{ id: "toolu_sub2" }]),
    assistant("s1", "claude-haiku-4-5", 80, { input: 20, output: 10, oldWrite: 40 }),
  ]);
  const sub2 = writeSub(tr, "two", "toolu_sub2", [assistant("s2", "claude-sonnet-5-5", 90, { input: 1, output: 1 })]);
  const foreign = writeSub(tr, "other", "toolu_somebody_elses", [assistant("f1", "claude-sonnet-5-5", 85, { input: 5000 })]);
  // Another session's transcripts are never looked at.
  const stranger = writeMain(tr, [toolUse("x", 1, [{ id: "t", command: `jig task ${STAGE}` }]), assistant("x1", "claude-sonnet-5-5", 100, { input: 4242 })], "sess-2");
  for (const f of [main, sub1, sub2, foreign, stranger]) touch(f, 600);
  return { env: { CLAUDE_CODE_SESSION_ID: "sess-1", CLAUDE_CONFIG_DIR: tr.config }, files: [main, sub1, sub2] };
}

test("the window counts the task's own transcript and its subagents, nested ones too, once per message, and nobody else's", (t) => {
  const { env } = scene(t);
  const got = windowTokens({ env, root: ROOT }, query());
  assert.equal(got.source, "claude-code: 3 transcripts");
  assert.deepEqual(got.tokens, [
    // The old shape of a cache write, `cache_creation_input_tokens` alone, is five-minute.
    { model: "claude-haiku-4-5", speed: "standard", messages: 1, input: 20, output: 10, cache_read: 0, cache_write_5m: 40, cache_write_1h: 0 },
    // m-from (twice in the file, once counted; at the start of the window, which is included) and the nested subagent's message.
    { model: "claude-sonnet-5-5", speed: "fast", messages: 1, input: 7, output: 3, cache_read: 0, cache_write_5m: 0, cache_write_1h: 0 },
    { model: "claude-sonnet-5-5", speed: "standard", messages: 2, input: 101, output: 51, cache_read: 1000, cache_write_5m: 200, cache_write_1h: 300 },
    { model: "claude-unknown-1", speed: "standard", messages: 1, input: 10, output: 5, cache_read: 0, cache_write_5m: 0, cache_write_1h: 0 },
  ]);
  assert.equal(totalTokens(got.tokens ?? []), 20 + 10 + 40 + 7 + 3 + 101 + 51 + 1000 + 200 + 300 + 15);
});

test("an empty window is [] (a measured zero), and the roots are found again at every call", (t) => {
  const { env } = scene(t);
  const empty = windowTokens({ env, root: ROOT }, { task: "T-1", from: iso(300), to: iso(400) });
  assert.deepEqual(empty, { tokens: [], source: "claude-code: 3 transcripts" });
  assert.deepEqual(windowTokens({ env, root: ROOT }, query()), windowTokens({ env, root: ROOT }, query()));
});

test("a transcript not written since the stretch began is not the task's, even when it ran the same command", (t) => {
  const { env, files } = scene(t);
  for (const f of files) touch(f, 30);
  assert.deepEqual(windowTokens({ env, root: ROOT }, query()), { tokens: null, source: "unavailable: no transcript marked a stage of this task" });
});

test("no session id, an unsafe one, no configuration directory, another task's id and a bad window each say why there are no tokens", (t) => {
  const { env } = scene(t);
  const why = (e: Record<string, string>, q: TokenQuery = query()): string => windowTokens({ env: e, root: ROOT }, q).source;
  assert.equal(why({ ...env, CLAUDE_CODE_SESSION_ID: "" }), "unavailable: no Claude Code session id");
  assert.equal(why({ ...env, CLAUDE_CODE_SESSION_ID: "../sess-1" }), "unavailable: no Claude Code session id");
  assert.equal(why({ CLAUDE_CODE_SESSION_ID: "sess-1" }), "unavailable: no Claude Code configuration directory");
  assert.equal(why(env, query("T-9")), "unavailable: no transcript marked a stage of this task");
  assert.equal(why(env, { ...query(), to: "never" }), "unavailable: the window has no readable times");
  assert.equal(windowTokens({ env: { ...env, CLAUDE_CONFIG_DIR: "", HOME: path.join(tmpDir(t), "nobody") }, root: ROOT }, query()).tokens, null);
});

test("the configuration directory defaults to $HOME/.claude", (t) => {
  const { env } = scene(t);
  const home = tmpDir(t);
  fs.mkdirSync(path.join(home, ".claude"), { recursive: true });
  fs.renameSync(path.join(env["CLAUDE_CONFIG_DIR"] as string, "projects"), path.join(home, ".claude", "projects"));
  const got = windowTokens({ env: { CLAUDE_CODE_SESSION_ID: "sess-1", HOME: home }, root: ROOT }, query());
  assert.equal(got.source, "claude-code: 3 transcripts");
});

test("addTokens sums rows by model and speed", () => {
  const r = (input: number) => ({ model: "m", speed: "standard", messages: 1, input, output: 1, cache_read: 0, cache_write_5m: 0, cache_write_1h: 0 });
  assert.deepEqual(addTokens([[r(1)], [r(2)], []]), [{ ...r(3), messages: 2, output: 2 }]);
});

test("a coordinator that started two tasks and the agent of each: every task gets its own agent and descendants, the coordinator nothing", (t) => {
  const root = tmpDir(t);
  const tr = configDir(root);
  const coordinator = writeMain(tr, [
    toolUse("c1", 1, [{ id: "toolu_a", command: "jig task autopilot A start" }, { id: "toolu_b", command: "jig task autopilot B start" }]),
    toolUse("c2", 2, [{ id: "toolu_agent_a" }, { id: "toolu_agent_b" }]),
    assistant("coord", "claude-opus-5", 100, { input: 9000 }),
  ]);
  const agentA = writeSub(tr, "a", "toolu_agent_a", [
    toolUse("a1", 70, [{ id: "toolu_a_stage", command: "jig task autopilot A stage implement" }, { id: "toolu_a_helper" }]),
    assistant("a-own", "claude-sonnet-5-5", 100, { input: 1 }),
  ]);
  const helperA = writeSub(tr, "a-helper", "toolu_a_helper", [assistant("a-helper", "claude-sonnet-5-5", 110, { input: 10 })]);
  const agentB = writeSub(tr, "b", "toolu_agent_b", [
    toolUse("b1", 70, [{ id: "toolu_b_stage", command: "jig task autopilot B stage implement" }]),
    assistant("b-own", "claude-sonnet-5-5", 100, { input: 100 }),
  ]);
  for (const f of [coordinator, agentA, helperA, agentB]) touch(f, 600);
  const env = { CLAUDE_CODE_SESSION_ID: "sess-1", CLAUDE_CONFIG_DIR: tr.config };
  const input = (task: string): number | undefined => windowTokens({ env, root: ROOT }, { task, from: iso(60), to: iso(180) }).tokens?.reduce((n, r) => n + r.input, 0);
  assert.equal(input("A"), 11);
  assert.equal(input("B"), 100);
  assert.equal(windowTokens({ env, root: ROOT }, { task: "A", from: iso(60), to: iso(180) }).source, "claude-code: 2 transcripts");
  assert.equal(windowTokens({ env, root: ROOT }, { task: "C", from: iso(60), to: iso(180) }).tokens, null);
});

// --- startContext ------------------------------------------------------------------------------------------------------------

test("startContext is the first request of the task's root transcript: input and every cache token, the earliest by time, not by place in the file", (t) => {
  const root = tmpDir(t);
  const tr = configDir(root);
  const main = writeMain(tr, [
    toolUse("l1", 5, [{ id: "toolu_start", command: `jig task ${STAGE}` }]),
    // Written after the later one, but earlier in time; the synthetic message before both is no request.
    assistant("m-late", "claude-sonnet-5-5", 50, { input: 9, read: 900 }),
    assistant("m-first", "claude-sonnet-5-5", 12, { input: 3, read: 20_000, write: { m5: 4000, h1: 50 }, output: 77 }),
    assistant("m-synthetic", "<synthetic>", 1, { input: 99_999 }),
  ]);
  touch(main, 600);
  const env = { CLAUDE_CODE_SESSION_ID: "sess-1", CLAUDE_CONFIG_DIR: tr.config };
  assert.deepEqual(startContext({ env, root: ROOT }, { task: "T-1", from: iso(0) }), { tokens: 3 + 20_000 + 4000 + 50, source: "claude-code" });
  // The old shape of a cache write counts as five-minute, as in a window's sum.
  const old = writeMain(tr, [toolUse("l1", 5, [{ id: "t", command: `jig task ${STAGE}` }]), assistant("m", "claude-sonnet-5-5", 12, { input: 1, oldWrite: 6 })]);
  touch(old, 600);
  assert.equal(startContext({ env, root: ROOT }, { task: "T-1", from: iso(0) }).tokens, 7);
});

test("startContext takes the root whose first stage call is the earliest, and never the coordinator's or a subagent that did not mark a stage", (t) => {
  const root = tmpDir(t);
  const tr = configDir(root);
  const coordinator = writeMain(tr, [
    toolUse("c1", 1, [{ id: "toolu_a", command: "jig task autopilot A start" }, { id: "toolu_agent_a" }]),
    assistant("coord", "claude-opus-5", 2, { input: 50_000 }),
  ]);
  const agentA = writeSub(tr, "a", "toolu_agent_a", [
    assistant("a-first", "claude-sonnet-5-5", 10, { input: 57_000 }),
    toolUse("a1", 70, [{ id: "toolu_a_stage", command: "jig task autopilot A stage implement" }, { id: "toolu_a_helper" }]),
  ]);
  const helperA = writeSub(tr, "a-helper", "toolu_a_helper", [assistant("h", "claude-sonnet-5-5", 80, { input: 5 })]);
  // A second file that also marked a stage of A, later: the earlier one wins.
  const later = writeSub(tr, "a2", "toolu_agent_a2", [assistant("a2-first", "claude-sonnet-5-5", 100, { input: 1 }), toolUse("a2", 200, [{ id: "x", command: "jig task autopilot A stage verify" }])]);
  for (const f of [coordinator, agentA, helperA, later]) touch(f, 600);
  const env = { CLAUDE_CODE_SESSION_ID: "sess-1", CLAUDE_CONFIG_DIR: tr.config };
  assert.deepEqual(startContext({ env, root: ROOT }, { task: "A", from: iso(0) }), { tokens: 57_000, source: "claude-code" });
});

test("startContext says why it does not know, and never throws", (t) => {
  const root = tmpDir(t);
  const tr = configDir(root);
  const empty = writeMain(tr, [toolUse("l1", 5, [{ id: "t", command: `jig task ${STAGE}` }]), assistant("m", "<synthetic>", 6, { input: 1 })]);
  touch(empty, 600);
  const env = { CLAUDE_CODE_SESSION_ID: "sess-1", CLAUDE_CONFIG_DIR: tr.config };
  const why = (e: Record<string, string>, q = { task: "T-1", from: iso(0) }): string => startContext({ env: e, root: ROOT }, q).source;
  assert.equal(why(env), "unavailable: the task's transcript has no request");
  assert.equal(why({ ...env, CLAUDE_CODE_SESSION_ID: "" }), "unavailable: no Claude Code session id");
  assert.equal(why({ CLAUDE_CODE_SESSION_ID: "sess-1" }), "unavailable: no Claude Code configuration directory");
  assert.equal(why(env, { task: "T-9", from: iso(0) }), "unavailable: no transcript marked a stage of this task");
  assert.equal(why(env, { task: "T-1", from: "never" }), "unavailable: the run has no readable start time");
  touch(empty, -100);
  assert.equal(why(env, { task: "T-1", from: iso(0) }), "unavailable: no transcript marked a stage of this task");
  assert.equal(startContext({ env: { ...env, CLAUDE_CONFIG_DIR: path.join(root, "absent") }, root: ROOT }, { task: "T-1", from: iso(0) }).tokens, null);
});

test("startContext takes the first request from the run's start on: an older request of a long session before the start is not it", (t) => {
  const root = tmpDir(t);
  const tr = configDir(root);
  // A coordinator-like root main transcript that was running before the run began: the request at 3 s is not the run's.
  const main = writeMain(tr, [
    assistant("m-old", "claude-sonnet-5-5", 3, { input: 111, read: 1000 }),
    toolUse("l1", 12, [{ id: "toolu_start", command: `jig task ${STAGE}` }]),
    assistant("m-run", "claude-sonnet-5-5", 14, { input: 7, read: 300 }),
    assistant("m-later", "claude-sonnet-5-5", 30, { input: 9_000 }),
  ]);
  touch(main, 600);
  const env = { CLAUDE_CODE_SESSION_ID: "sess-1", CLAUDE_CONFIG_DIR: tr.config };
  assert.deepEqual(startContext({ env, root: ROOT }, { task: "T-1", from: iso(10) }), { tokens: 307, source: "claude-code" });
  assert.equal(startContext({ env, root: ROOT }, { task: "T-1", from: iso(0) }).tokens, 1111);
  // Nothing at or after the start: no request, not the older one.
  assert.equal(startContext({ env, root: ROOT }, { task: "T-1", from: iso(100) }).tokens, null);
});

test("addTokens keeps runtime and effort apart: rows differ by them, a Claude row gains neither key, and the order is model, speed, runtime, effort", () => {
  const r = (over: object) => ({ model: "m", speed: "standard", messages: 1, input: 1, output: 1, cache_read: 0, cache_write_5m: 0, cache_write_1h: 0, ...over });
  const got = addTokens([[r({ runtime: "codex", effort: "low" }), r({}), r({ runtime: "codex", effort: "high" })], [r({ runtime: "codex", effort: "low" }), r({})]]);
  assert.deepEqual(got, [r({ messages: 2, input: 2, output: 2 }), r({ runtime: "codex", effort: "high" }), r({ runtime: "codex", effort: "low", messages: 2, input: 2, output: 2 })]);
});

test("Claude Code and Codex in one window are summed, and the source names both; one side alone is that side", (t) => {
  const { env } = scene(t);
  const home = codexDir(tmpDir(t));
  const file = writeRollout(home, "root", [codexMeta("root"), codexTurn(0, "gpt-5-codex", "high"), codexCall(1, `jig task ${STAGE}`), codexCount(100, { input: 50, cached: 20, output: 5 })]);
  touch(file, 600);
  const both = windowTokens({ env: { ...env, CODEX_HOME: home }, root: ROOT }, query());
  assert.equal(both.source, "claude-code: 3 transcripts; codex: 1 session log");
  assert.deepEqual(both.tokens?.filter((r) => r.runtime === "codex"), [{ model: "gpt-5-codex", speed: "standard", messages: 1, input: 30, output: 5, cache_read: 20, cache_write_5m: 0, cache_write_1h: 0, runtime: "codex", effort: "high" }]);
  assert.equal(both.tokens?.filter((r) => r.runtime === undefined).length, 4);
  // Codex alone: no Claude Code session id.
  assert.equal(windowTokens({ env: { CODEX_HOME: home }, root: ROOT }, query()).source, "codex: 1 session log");
  // Claude Code alone: a Codex home that did not mark the stage.
  assert.equal(windowTokens({ env: { ...env, CODEX_HOME: home }, root: ROOT }, query("T-9")).source, NO_ROOT_SOURCE);
  assert.equal(windowTokens({ env: { ...env, CODEX_HOME: codexDir(tmpDir(t)) }, root: ROOT }, query()).source, "claude-code: 3 transcripts");
});

test("without a Claude Code session id, a Codex sessions directory that marked no stage says NO_ROOT_SOURCE (what a pickup is told by); no such directory keeps the old reason", (t) => {
  const home = codexDir(tmpDir(t));
  assert.deepEqual(windowTokens({ env: { CODEX_HOME: home }, root: ROOT }, query()), { tokens: null, source: NO_ROOT_SOURCE });
  assert.equal(windowTokens({ env: { CODEX_HOME: `${home}/gone` }, root: ROOT }, query()).source, "unavailable: no Claude Code session id");
  assert.equal(windowTokens({ env: {}, root: ROOT }, query()).source, "unavailable: no Claude Code session id");
});

test("startContext falls back to Codex when Claude Code has none, and keeps Claude's when it has one", (t) => {
  const home = codexDir(tmpDir(t));
  const file = writeRollout(home, "root", [codexMeta("root"), codexCall(1, `jig task ${STAGE}`), codexCount(100, { input: 500, cached: 400, output: 5 })]);
  touch(file, 600);
  assert.deepEqual(startContext({ env: { CODEX_HOME: home }, root: ROOT }, { task: "T-1", from: iso(0) }), { tokens: 500, source: "codex" });
  assert.deepEqual(startContext({ env: { CODEX_HOME: home }, root: ROOT }, { task: "T-9", from: iso(0) }), { tokens: null, source: NO_ROOT_SOURCE });
  const { env } = scene(t);
  assert.equal(startContext({ env: { ...env, CODEX_HOME: home }, root: ROOT }, { task: "T-1", from: iso(0) }).source, "claude-code");
});
