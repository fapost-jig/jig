// The tokens of a task's window read from synthetic Codex session logs (core/metrics/codex.ts): which logs are the task's, how the
// running totals become what each request spent, and every way the answer is "not known". Fixtures in temp directories only.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { codexHome, codexStartContext, codexWindowTokens } from "../src/core/metrics/codex.ts";
import { NO_ROOT_SOURCE } from "../src/core/metrics/transcripts.ts";
import { paths } from "../src/core/os/paths.ts";
import type { TokenQuery } from "../src/core/metrics/transcripts.ts";
import { tmpDir } from "./helpers.ts";
import { commitAll, git, prototype, writeFile } from "./kit.ts";
import { codexCall, codexCount, codexDir, codexMessage, codexMeta, codexOutput, codexSettings, codexTurn, iso, restamp, rollout, touch, writeRollout } from "./metrics-helpers.ts";

const STAGE = "jig task autopilot T-1 stage implement";

/** The window [60 s, 180 s) of a run that began at 0. */
const query = (task = "T-1"): TokenQuery => ({ task, from: iso(60), to: iso(180) });

const row = (model: string, effort: string | undefined, messages: number, input: number, output: number, cache_read: number) => ({
  model,
  speed: "standard",
  messages,
  input,
  output,
  cache_read,
  cache_write_5m: 0,
  cache_write_1h: 0,
  runtime: "codex",
  ...(effort === undefined ? {} : { effort }),
});

test("cumulative totals are differenced, a repeated total and an empty info are not requests, a reset counts from zero, cached input is split off", (t) => {
  const home = codexDir(tmpDir(t));
  const file = writeRollout(home, "root", [
    codexMeta("root"),
    codexTurn(0, "gpt-5-codex", "high"),
    codexCall(1, STAGE),
    codexCount(10, { input: 1000, cached: 800, output: 100 }),
    // Before the window: it only sets what the next total is measured from.
    codexCount(70, { input: 2000, cached: 1500, output: 250 }),
    codexCount(71, { input: 2000, cached: 1500, output: 250 }),
    codexCount(72, null),
    codexTurn(80, "gpt-5-codex", "medium"),
    codexCount(90, { input: 2500, cached: 1900, output: 300 }),
    // The counters fell: a reset, what it holds was spent since.
    codexCount(100, { input: 100, cached: 50, output: 20 }),
    codexCount(180, { input: 9000, cached: 0, output: 9000 }),
  ]);
  touch(file, 600);
  const got = codexWindowTokens({ env: { CODEX_HOME: home }, root: home }, query());
  assert.equal(got.source, "codex: 1 session log");
  assert.deepEqual(got.tokens, [
    // 2000-1000 input of which 1500-800 cached; 250-100 output.
    row("gpt-5-codex", "high", 1, 300, 150, 700),
    row("gpt-5-codex", "medium", 2, 100 + 50, 50 + 20, 400 + 50),
  ]);
});

test("a model or effort that changes mid-file gives its own row, and usage before the first turn_context is of the model 'unknown'", (t) => {
  const home = codexDir(tmpDir(t));
  const file = writeRollout(home, "root", [
    codexMeta("root"),
    codexCall(1, STAGE),
    codexCount(70, { input: 10, cached: 0, output: 1 }),
    codexTurn(75, "gpt-5-codex", "low"),
    codexCount(80, { input: 30, cached: 10, output: 3 }),
    codexTurn(85, "gpt-5.1", undefined),
    codexCount(90, { input: 60, cached: 10, output: 6 }),
    codexTurn(95, "gpt-5-codex", "low"),
    codexCount(100, { input: 61, cached: 10, output: 7 }),
  ]);
  touch(file, 600);
  assert.deepEqual(codexWindowTokens({ env: { CODEX_HOME: home }, root: home }, query()).tokens, [
    row("gpt-5-codex", "low", 2, 10 + 1, 2 + 1, 10),
    // No effort known: the row has no effort key.
    row("gpt-5.1", undefined, 1, 30, 3, 0),
    row("unknown", undefined, 1, 10, 1, 0),
  ]);
});

test("a log that only mentions the command, another task's log and a log not written since the window began are not the task's", (t) => {
  const home = codexDir(tmpDir(t));
  const counted = [codexTurn(0, "m"), codexCount(70, { input: 5, cached: 0, output: 1 })];
  const mention = writeRollout(home, "m1", [codexMeta("m1"), codexMessage(1, "user", `run ${STAGE} when done`), codexMessage(2, "assistant", `I will run ${STAGE}`), ...counted]);
  const echo = writeRollout(home, "m2", [codexMeta("m2"), codexOutput(1, `usage: jig ${STAGE}`), ...counted]);
  const other = writeRollout(home, "o1", [codexMeta("o1"), codexCall(1, "jig task autopilot T-2 stage implement"), ...counted]);
  const old = writeRollout(home, "old", [codexMeta("old"), codexCall(1, STAGE), ...counted]);
  for (const f of [mention, echo, other]) touch(f, 600);
  touch(old, 30);
  assert.deepEqual(codexWindowTokens({ env: { CODEX_HOME: home }, root: home }, query()), { tokens: null, source: NO_ROOT_SOURCE });
  // The same command run as a call, in a file written since the window began, is a root.
  const root = writeRollout(home, "root", [codexMeta("root"), codexTurn(0, "m"), codexCall(1, STAGE), codexCount(70, { input: 7, cached: 0, output: 2 })]);
  touch(root, 600);
  const got = codexWindowTokens({ env: { CODEX_HOME: home }, root: home }, query());
  assert.equal(got.source, "codex: 1 session log");
  assert.deepEqual(got.tokens, [row("m", undefined, 1, 7, 2, 0)]);
});

test("the subagents of an owned thread are counted, by either name of the parent, nested ones too, and an unrelated one is not", (t) => {
  const home = codexDir(tmpDir(t));
  const used = (n: number) => [codexTurn(0, "m"), codexCount(70, { input: n, cached: 0, output: 0 })];
  const files = [
    writeRollout(home, "root", [codexMeta("root"), codexCall(1, STAGE), ...used(1)]),
    // Through source.subagent.thread_spawn, and through the top-level parent_thread_id.
    writeRollout(home, "kid1", [codexMeta("kid1", { spawnedBy: "root" }), ...used(10)]),
    writeRollout(home, "kid2", [codexMeta("kid2", { parent: "root" }), ...used(100)]),
    // Nested, and written before its parent was: the fixed point does not depend on the order of the files.
    writeRollout(home, "a-grandkid", [codexMeta("grandkid", { spawnedBy: "kid1" }), ...used(1000)]),
    writeRollout(home, "stranger", [codexMeta("stranger", { spawnedBy: "somebody-else" }), ...used(10000)]),
    writeRollout(home, "loner", [codexMeta("loner"), ...used(100000)]),
  ];
  for (const f of files) touch(f, 600);
  const got = codexWindowTokens({ env: { CODEX_HOME: home }, root: home }, query());
  assert.equal(got.source, "codex: 4 session logs");
  assert.deepEqual(got.tokens, [row("m", undefined, 4, 1111, 0, 0)]);
});

test("a coordinator whose calls only carry the agent's brief is not a root, so neither it nor the other tasks' agents it spawned are counted", (t) => {
  const home = codexDir(tmpDir(t));
  const brief = `Keep the journal: \`.ai/scripts/${STAGE.replace(" implement", " <name>")}\` on entering a stage.`;
  const used = (n: number) => [codexTurn(0, "m"), codexCount(70, { input: n, cached: 0, output: 0 })];
  const files = [
    writeRollout(home, "coord", [
      codexMeta("coord"),
      // A spawn call, a shell call that hands the brief to another process, and a patch that writes it: none ran the command.
      rollout(1, "response_item", { type: "function_call", name: "spawn_agent", arguments: JSON.stringify({ message: brief }), call_id: "c2" }),
      codexCall(2, `codex exec '${brief}'`),
      codexCall(3, `codex exec "Mark each stage: jig task autopilot T-1 stage <name>."`),
      rollout(4, "response_item", { type: "custom_tool_call", name: "apply_patch", input: `*** Add File: brief.md\n+${STAGE}`, call_id: "c3" }),
      ...used(1000000),
    ]),
    writeRollout(home, "agent1", [codexMeta("agent1", { spawnedBy: "coord" }), codexCall(5, `cd /w && .ai/scripts/${STAGE}`), ...used(10)]),
    writeRollout(home, "agent2", [codexMeta("agent2", { spawnedBy: "coord" }), codexCall(5, ".ai/scripts/jig task autopilot T-2 stage implement"), ...used(500)]),
  ];
  for (const f of files) touch(f, 600);
  const got = codexWindowTokens({ env: { CODEX_HOME: home }, root: home }, query());
  assert.equal(got.source, "codex: 1 session log");
  assert.deepEqual(got.tokens, [row("m", undefined, 1, 10, 0, 0)]);
});

test("the history a spawned agent's log copied from a coordinator that is not the task's is not the agent's spend, nor its start context", (t) => {
  const home = codexDir(tmpDir(t));
  // The coordinator spent before the window and inside it, then spawned T-1's agent. Codex copies that history into the agent's
  // log with the time of the copy, then writes thread_settings_applied: what is before it only sets the agent's starting total.
  const history = [codexTurn(0, "m"), codexCount(30, { input: 500000, cached: 0, output: 0 }), codexCount(70, { input: 1000000, cached: 0, output: 0 })];
  const files = [
    writeRollout(home, "coord", [codexMeta("coord"), ...history]),
    writeRollout(home, "agent", [
      codexMeta("agent", { spawnedBy: "coord", forkedFrom: "coord" }),
      ...history.map((l) => restamp(l, 75)),
      codexSettings(75, "agent"),
      codexCall(80, STAGE),
      codexCount(90, { input: 1000010, cached: 0, output: 2 }, { input: 10, cached: 0, output: 2 }),
    ]),
  ];
  for (const f of files) touch(f, 600);
  const env = { CODEX_HOME: home };
  const got = codexWindowTokens({ env, root: home }, query());
  assert.equal(got.source, "codex: 1 session log");
  assert.deepEqual(got.tokens, [row("m", undefined, 1, 10, 2, 0)]);
  assert.deepEqual(codexStartContext({ env, root: home }, { task: "T-1", from: iso(60) }), { tokens: 10, source: "codex" });
});

test("without the settings event, a copied line is told by its payload whatever its time", (t) => {
  const home = codexDir(tmpDir(t));
  const history = [codexTurn(0, "m"), codexCount(70, { input: 1000000, cached: 0, output: 0 })];
  const files = [
    writeRollout(home, "coord", [codexMeta("coord"), ...history]),
    writeRollout(home, "agent", [
      codexMeta("agent", { spawnedBy: "coord" }),
      ...history.map((l) => restamp(l, 75)),
      codexCall(80, STAGE),
      codexCount(90, { input: 1000010, cached: 0, output: 2 }, { input: 10, cached: 0, output: 2 }),
    ]),
  ];
  for (const f of files) touch(f, 600);
  const env = { CODEX_HOME: home };
  assert.deepEqual(codexWindowTokens({ env, root: home }, query()).tokens, [row("m", undefined, 1, 10, 2, 0)]);
  assert.deepEqual(codexStartContext({ env, root: home }, { task: "T-1", from: iso(60) }), { tokens: 10, source: "codex" });
});

test("with no HOME, as under PowerShell on Windows, the home is %USERPROFILE%/.codex", () => {
  // Joined as the core joins paths: on Windows that is the internal form (`C:/x`; an MSYS-style `/h` is the drive `H:`).
  assert.equal(codexHome({ USERPROFILE: "/users/me" }), paths.join("/users/me", ".codex"));
  assert.equal(codexHome({ HOME: "/home/me", USERPROFILE: "/users/me" }), paths.join("/home/me", ".codex"));
});

test("the stage command run on Windows, by jig.cmd or jig.ps1 under a backslash path or a variable, makes a root", (t) => {
  const home = codexDir(tmpDir(t));
  const commands = [
    ".ai\\scripts\\jig.cmd task autopilot T-1 stage implement",
    "& .ai/scripts/jig.ps1 task autopilot T-1 stage implement",
    '"$ROOT/.ai/scripts/jig" task autopilot T-1 stage implement',
    "C:\\w\\.ai\\scripts\\jig task autopilot T-1 stage review",
  ];
  for (const [i, command] of commands.entries()) {
    touch(writeRollout(home, `w${i}`, [codexMeta(`w${i}`), codexTurn(0, "m"), codexCall(1, command), codexCount(70, { input: 1, cached: 0, output: 0 })]), 600);
  }
  assert.equal(codexWindowTokens({ env: { CODEX_HOME: home }, root: home }, query()).source, "codex: 4 session logs");
});

test("the stage command given as an argument list with no shell, to a function_call or a local_shell_call, makes a root", (t) => {
  const home = codexDir(tmpDir(t));
  const argv = [".ai/scripts/jig", "task", "autopilot", "T-1", "stage", "implement"];
  const calls = [
    rollout(1, "response_item", { type: "function_call", name: "shell", arguments: JSON.stringify({ command: argv }), call_id: "c1" }),
    rollout(1, "response_item", { type: "local_shell_call", call_id: "c2", status: "completed", action: { type: "exec", command: argv } }),
  ];
  for (const [i, call] of calls.entries()) {
    touch(writeRollout(home, `a${i}`, [codexMeta(`a${i}`), codexTurn(0, "m"), call, codexCount(70, { input: 1, cached: 0, output: 0 })]), 600);
  }
  assert.equal(codexWindowTokens({ env: { CODEX_HOME: home }, root: home }, query()).source, "codex: 2 session logs");
});

test("a spawned thread that is no fork copied nothing: a thread_settings_applied in the middle of its log takes none of its spend", (t) => {
  const home = codexDir(tmpDir(t));
  const files = [
    writeRollout(home, "root", [codexMeta("root"), codexCall(1, STAGE)]),
    // Codex writes the event when the thread's settings change, not only after a fork's copy.
    writeRollout(home, "kid", [
      codexMeta("kid", { spawnedBy: "root" }),
      codexTurn(0, "m"),
      codexCount(70, { input: 10, cached: 0, output: 1 }),
      codexCount(90, { input: 30, cached: 0, output: 2 }),
      codexSettings(100, "kid"),
      codexCount(110, { input: 60, cached: 0, output: 3 }),
    ]),
  ];
  for (const f of files) touch(f, 600);
  assert.deepEqual(codexWindowTokens({ env: { CODEX_HOME: home }, root: home }, query()).tokens, [row("m", undefined, 3, 60, 3, 0)]);
});

test("a subagent's log that copied its owned parent's history counts it once", (t) => {
  const home = codexDir(tmpDir(t));
  const parent = [codexTurn(0, "m"), codexCount(70, { input: 100, cached: 0, output: 5 })];
  const files = [
    writeRollout(home, "root", [codexMeta("root"), codexCall(1, STAGE), ...parent]),
    writeRollout(home, "fork", [codexMeta("fork", { spawnedBy: "root", forkedFrom: "root" }), ...parent.map((l) => restamp(l, 80)), codexSettings(80, "fork"), codexCount(90, { input: 130, cached: 0, output: 7 })]),
  ];
  for (const f of files) touch(f, 600);
  const got = codexWindowTokens({ env: { CODEX_HOME: home }, root: home }, query());
  assert.deepEqual(got.tokens, [row("m", undefined, 2, 130, 7, 0)]);
});

test("a file of an older day's directory that was appended to since the window began is looked at", (t) => {
  const home = codexDir(tmpDir(t));
  const file = writeRollout(home, "root", [codexMeta("root"), codexTurn(0, "m"), codexCall(1, STAGE), codexCount(70, { input: 3, cached: 0, output: 0 })], "2026/10/01");
  touch(file, 600);
  assert.equal(codexWindowTokens({ env: { CODEX_HOME: home }, root: home }, query()).source, "codex: 1 session log");
});

test("codexStartContext is the whole input of the first request from the run's start on, of the root whose first stage call is the earliest", (t) => {
  const home = codexDir(tmpDir(t));
  const early = writeRollout(home, "early", [
    codexMeta("early"),
    codexTurn(0, "m"),
    // Before the start: not it.
    codexCount(5, { input: 111, cached: 100, output: 1 }),
    codexCall(20, STAGE),
    // The first request from 10 s on: its input includes the cached part.
    codexCount(30, { input: 1300, cached: 1000, output: 5 }, { input: 1189, cached: 1000, output: 4 }),
    codexCount(40, { input: 2600, cached: 2000, output: 9 }),
  ]);
  const late = writeRollout(home, "late", [codexMeta("late"), codexCall(50, STAGE), codexCount(51, { input: 5, cached: 0, output: 0 })]);
  const sub = writeRollout(home, "sub", [codexMeta("sub", { spawnedBy: "early" }), codexCount(12, { input: 9, cached: 0, output: 0 })]);
  for (const f of [early, late, sub]) touch(f, 600);
  assert.deepEqual(codexStartContext({ env: { CODEX_HOME: home }, root: home }, { task: "T-1", from: iso(10) }), { tokens: 1189, source: "codex" });
  assert.deepEqual(codexStartContext({ env: { CODEX_HOME: home }, root: home }, { task: "T-9", from: iso(10) }), { tokens: null, source: NO_ROOT_SOURCE });
  assert.equal(codexStartContext({ env: { CODEX_HOME: home }, root: home }, { task: "T-1", from: iso(45) }).tokens, null, "the root's requests are all before the start");
  assert.equal(codexStartContext({ env: { CODEX_HOME: home }, root: home }, { task: "T-1", from: "never" }).source, "unavailable: the run has no readable start time");
});

test("no home, no sessions directory and no root each say why; the home is CODEX_HOME or $HOME/.codex", (t) => {
  const root = tmpDir(t);
  const home = codexDir(root);
  assert.equal(codexHome({ CODEX_HOME: "/c", HOME: "/h" }), "/c");
  assert.equal(codexHome({ CODEX_HOME: "", HOME: "/h" }), paths.join("/h", ".codex"));
  assert.equal(codexHome({}), undefined);
  assert.deepEqual(codexWindowTokens({ env: {}, root }, query()), { tokens: null, source: "unavailable: no Codex home directory" });
  assert.deepEqual(codexWindowTokens({ env: { CODEX_HOME: `${root}/nowhere` }, root }, query()), { tokens: null, source: "unavailable: no Codex session logs" });
  assert.deepEqual(codexWindowTokens({ env: { CODEX_HOME: home }, root: home }, query()), { tokens: null, source: NO_ROOT_SOURCE });
  assert.equal(codexWindowTokens({ env: { CODEX_HOME: home }, root: home }, { ...query(), to: "never" }).source, "unavailable: the window has no readable times");
  assert.equal(codexStartContext({ env: {}, root }, { task: "T-1", from: iso(0) }).source, "unavailable: no Codex home directory");
});

/** A Codex home of these logs, each written since the window began unless it says when, and the context of the project at `root`. */
function scene(t: { after(fn: () => void): void }, root: string, logs: Record<string, readonly string[]>, written: Record<string, number> = {}): { env: Record<string, string>; root: string } {
  const home = codexDir(tmpDir(t));
  for (const [id, lines] of Object.entries(logs)) touch(writeRollout(home, id, lines), written[id] ?? 600);
  return { env: { CODEX_HOME: home }, root };
}

/** A parent that ran the stage command and spent once before the window, and the line a fork copies from it. */
const spent = codexCount(30, { input: 1000, cached: 0, output: 50 });
const parentLog = [codexMeta("root"), codexTurn(0, "m"), codexCall(1, STAGE), spent];
const own = codexCount(90, { input: 1030, cached: 0, output: 52 }, { input: 30, cached: 0, output: 2 });

test("a fork with no settings event does not count again what its owned parent spent before the window", (t) => {
  const ctx = scene(t, tmpDir(t), { root: parentLog, fork: [codexMeta("fork", { spawnedBy: "root", forkedFrom: "root" }), restamp(spent, 80), own] });
  assert.deepEqual(codexWindowTokens(ctx, query()).tokens, [row("unknown", undefined, 1, 30, 2, 0)]);
});

test("a request in the window whose copy is stamped after it is counted once", (t) => {
  const inside = codexCount(70, { input: 10, cached: 0, output: 1 });
  const ctx = scene(t, tmpDir(t), {
    root: [codexMeta("root"), codexTurn(0, "m"), codexCall(1, STAGE), inside],
    fork: [codexMeta("fork", { spawnedBy: "root", forkedFrom: "root" }), restamp(inside, 200)],
  });
  assert.deepEqual(codexWindowTokens(ctx, query()).tokens, [row("m", undefined, 1, 10, 1, 0)]);
});

test("a parent last written before the window is read for the fork that copied it, its spend is not counted and it starts no context", (t) => {
  // The fork copied the stage call too, so it is a root itself; its parent's file was not written since the window began.
  const ctx = scene(t, tmpDir(t), { root: parentLog, fork: [codexMeta("fork", { forkedFrom: "root" }), restamp(codexCall(1, STAGE), 80), restamp(spent, 80), own] }, { root: 30 });
  const got = codexWindowTokens(ctx, query());
  assert.deepEqual(got, { tokens: [row("unknown", undefined, 1, 30, 2, 0)], source: "codex: 1 session log" });
  assert.deepEqual(codexStartContext(ctx, { task: "T-1", from: iso(60) }), { tokens: 30, source: "codex" });
});

/** A log of the task's stage command whose session ran in `cwd`, with one request of `input` tokens. */
const inCwd = (id: string, cwd: string | undefined, input: number, call = codexCall(1, STAGE)): string[] => [
  codexMeta(id, cwd === undefined ? {} : { cwd }),
  call,
  codexCount(70, { input, cached: 0, output: 0 }),
];

test("a log of the same task id that ran in another clone is not a root", (t) => {
  const here = tmpDir(t);
  const ctx = scene(t, here, { here: inCwd("here", here, 5), there: inCwd("there", tmpDir(t), 1000) });
  assert.deepEqual(codexWindowTokens(ctx, query()), { tokens: [row("unknown", undefined, 1, 5, 0, 0)], source: "codex: 1 session log" });
});

test("the first turn_context names the cwd of a log whose session_meta names none", (t) => {
  const here = tmpDir(t);
  const elsewhere = [codexMeta("there"), codexTurn(0, "m", undefined, tmpDir(t)), codexCall(1, STAGE), codexCount(70, { input: 1000, cached: 0, output: 0 })];
  const ctx = scene(t, here, { here: [codexMeta("here"), codexTurn(0, "m", undefined, here), codexCall(1, STAGE), codexCount(70, { input: 5, cached: 0, output: 0 })], there: elsewhere });
  assert.deepEqual(codexWindowTokens(ctx, query()).tokens, [row("m", undefined, 1, 5, 0, 0)]);
});

test("a session started outside the clone is a root when the stage call's own workdir is inside it", (t) => {
  const here = tmpDir(t);
  const away = tmpDir(t);
  const argv = [".ai/scripts/jig", "task", "autopilot", "T-1", "stage", "implement"];
  const shell = rollout(1, "response_item", { type: "local_shell_call", call_id: "c2", status: "completed", action: { type: "exec", command: argv, working_directory: path.join(here, "sub") } });
  const ctx = scene(t, here, {
    fn: inCwd("fn", away, 1, codexCall(1, STAGE, here)),
    sh: inCwd("sh", away, 10, shell),
    // A log that names no cwd and no workdir stays a root, one whose only named place is elsewhere does not.
    bare: inCwd("bare", undefined, 100),
    out: inCwd("out", undefined, 1000, codexCall(1, STAGE, away)),
  });
  assert.deepEqual(codexWindowTokens(ctx, query()).tokens, [row("unknown", undefined, 3, 111, 0, 0)]);
});

test("the start context is of the clone's own root, not of an earlier root of the same task elsewhere", (t) => {
  const here = tmpDir(t);
  const ctx = scene(t, here, {
    there: [codexMeta("there", { cwd: tmpDir(t) }), codexCall(1, STAGE), codexCount(10, { input: 999, cached: 0, output: 0 })],
    here: [codexMeta("here", { cwd: here }), codexCall(20, STAGE), codexCount(30, { input: 5, cached: 0, output: 0 })],
  });
  assert.deepEqual(codexStartContext(ctx, { task: "T-1", from: iso(0) }), { tokens: 5, source: "codex" });
});

/** A repository with a linked worktree beside it, built once; used read-only. */
const checkouts = (): string =>
  prototype("codex-checkouts", (p) => {
    const dir = tmpDir(p);
    const main = path.join(dir, "project");
    fs.mkdirSync(main);
    git(main, "init", "-q", "-b", "main", ".");
    writeFile(main, "a", "a\n");
    commitAll(main, "init");
    git(main, "worktree", "add", "-q", "-b", "task/t", "../project.worktrees/t");
    fs.symlinkSync(main, path.join(dir, "link"), "junction");
    return dir;
  });

test("the main checkout, a worktree beside it and a path through a link are all this clone", (t) => {
  const dir = checkouts();
  const main = path.join(dir, "project");
  const tree = path.join(dir, "project.worktrees", "t");
  const logs = { main: inCwd("main", fs.realpathSync.native(main), 1), tree: inCwd("tree", tree, 10), link: inCwd("link", path.join(dir, "link"), 100) };
  for (const root of [main, tree]) assert.deepEqual(codexWindowTokens(scene(t, root, logs), query()).tokens, [row("unknown", undefined, 3, 111, 0, 0)], root);
});

test("a coordinator outside the clone still marks its copied history as not the task's", (t) => {
  const here = tmpDir(t);
  const history = codexCount(70, { input: 1000000, cached: 0, output: 0 });
  const ctx = scene(t, here, {
    coord: [codexMeta("coord", { cwd: tmpDir(t) }), history],
    agent: [codexMeta("agent", { spawnedBy: "coord", cwd: here }), restamp(history, 75), codexCall(80, STAGE), codexCount(90, { input: 1000010, cached: 0, output: 2 })],
  });
  assert.deepEqual(codexWindowTokens(ctx, query()).tokens, [row("unknown", undefined, 1, 10, 2, 0)]);
});
