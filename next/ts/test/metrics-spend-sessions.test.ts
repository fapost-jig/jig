// Which sessions the project's spend counts (core/metrics/spend.ts; convention-test-layers, layer 2): those of the folders of the
// project's directories and of the directories git tracks in them, only when they began in the project, and which days of the
// first capture may be incomplete. The transcripts are synthetic; no test reads a real one.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { captureSpend, folderName, spendData } from "../src/core/metrics/spend.ts";
import { readEvents } from "../src/core/metrics/store.ts";
import { tmpDir } from "./helpers.ts";
import { commitAll, repoOnce, writeFile } from "./kit.ts";
import { addTask, buildProject, ctxOf, days, extraWorktree, msg, totalOf, transcript } from "./metrics-spend-helpers.ts";

const project = repoOnce("metrics-spend-sessions", buildProject);

test("a session started in a directory git tracks, of any checkout or task worktree, counts; one in an untracked directory is not read", async (t) => {
  const dir = project(t);
  const config = tmpDir(t);
  writeFile(dir, "next/ts/a.txt", "a\n");
  writeFile(dir, "док/a.txt", "a\n");
  commitAll(dir, "directories");
  const extra = extraWorktree(t, dir);
  writeFile(extra, "only-extra/a.txt", "a\n");
  commitAll(extra, "a directory of this branch alone");
  addTask(dir, "T-live");
  const session = (at: string, input: number): void => void transcript(config, folderName(at), "a.jsonl", [msg(`f${input}`, "2026-11-27T09:00:00Z", { input, cwd: at })]);
  session(path.join(dir, "next", "ts"), 1);
  session(path.join(dir, "док"), 2);
  session(path.join(`${dir}.worktrees`, "T-live", "next", "ts"), 4);
  session(path.join(dir, "only-extra"), 8);
  session(path.join(dir, "untracked"), 1e9);
  // A neighbour beside the checkout whose folder is that of the tracked next/ts.
  transcript(config, folderName(path.join(dir, "next", "ts")), "neighbour.jsonl", [msg("n1", "2026-11-27T09:00:00Z", { input: 1e9, cwd: `${dir}-next-ts` })]);
  const ctx = ctxOf(dir, "2026-11-27T14:00:00Z", { CLAUDE_CONFIG_DIR: config });
  await captureSpend(ctx);
  assert.deepEqual(days(ctx).map((r) => totalOf(r["tokens"])), [15]);
});

test("a session of a folder with the same name is counted only when it began in the project; when none did, the reason is kept", async (t) => {
  const dir = project(t);
  const config = tmpDir(t);
  // Another directory whose path encodes to the same folder name: `jig/ts-x` beside `jig-ts-x`.
  const foreign = path.join(path.dirname(dir), path.basename(dir).replace("-", path.sep));
  assert.equal(folderName(foreign), folderName(dir));
  assert.ok(!foreign.startsWith(`${dir}${path.sep}`) && foreign !== dir);
  // The worktree directory is reached through a link, and a removed task worktree's session names the physical path.
  const real = tmpDir(t);
  const link = `${dir}.link`;
  fs.symlinkSync(real, link, "junction");
  t.after(() => fs.rmSync(link, { force: true }));
  writeFile(dir, ".ai/config.yaml", `git.base_branch: main\nforge: none\nhousekeeping.fetch: false\ngit.worktree_root: ${link}\n`);
  addTask(dir, "T-live");
  const own = folderName(dir);
  const at = "2026-11-26T09:00:00Z";
  transcript(config, own, "own.jsonl", [msg("o1", at, { input: 1, cwd: dir }), msg("o2", at, { input: 2, cwd: foreign })]);
  transcript(config, own, "below.jsonl", [msg("o3", at, { input: 8, cwd: path.join(dir, "below") })]);
  transcript(config, own, "nameless.jsonl", [msg("o4", at, { input: 4 })]);
  transcript(config, folderName(path.join(real, "T-live")), "removed.jsonl", [msg("o5", at, { input: 16, cwd: path.join(real, "T-live") })]);
  transcript(config, own, "other.jsonl", [msg("x1", at, { input: 1e9, cwd: foreign })]);
  transcript(config, own, "other/subagents/agent-a.jsonl", [msg("x2", at, { input: 1e9 })]);
  const env = { CLAUDE_CONFIG_DIR: config };
  const ctx = ctxOf(dir, "2026-11-27T14:00:00Z", env);
  await captureSpend(ctx);
  assert.deepEqual(days(ctx).map((r) => totalOf(r["tokens"])), [31]);
  // A quiet day on which only the neighbour worked: the project's sessions are still there, so this is no reason to report.
  transcript(config, own, "other2.jsonl", [msg("x3", "2026-11-27T13:00:00Z", { input: 1e9, cwd: foreign })]);
  await captureSpend(ctxOf(dir, "2026-11-27T14:00:00Z", env));
  assert.deepEqual(readEvents(ctx, "spend_unavailable"), []);
  // Nothing but the neighbour's sessions.
  const theirs = tmpDir(t);
  transcript(theirs, own, "other.jsonl", [msg("x4", at, { input: 1e9, cwd: foreign })]);
  const alone = ctxOf(project(t), "2026-11-27T14:00:00Z", { CLAUDE_CONFIG_DIR: theirs });
  transcript(theirs, folderName(alone.root), "mine.jsonl", [msg("x5", at, { input: 1e9, cwd: foreign })]);
  await captureSpend(alone);
  assert.deepEqual(days(alone), []);
  assert.match((spendData(alone) as { missing: Record<string, string> }).missing["tokens"] ?? "", /ran outside its directories/);
});

test("the first capture marks partial every day up to the oldest day a kept session was last written; later captures keep that", async (t) => {
  const dir = project(t);
  const config = tmpDir(t);
  const own = folderName(dir);
  const line = (id: string, day: string, cwd = dir): string => msg(id, `${day}T09:00:00Z`, { input: 1, cwd });
  // A live session with an old subagent file: what deletes transcripts goes by the session, so the file does not set the horizon.
  transcript(config, own, "live.jsonl", [line("p1", "2026-11-26"), line("p2", "2026-11-28")]);
  transcript(config, own, "live/subagents/agent-old.jsonl", [line("p3", "2026-11-25")]);
  const late = msg("p4", "2026-11-29T00:10:00Z", { input: 1, cwd: dir });
  transcript(config, own, "late.jsonl", [late]);
  // A neighbour's session says nothing about what was kept of this project.
  transcript(config, own, "other.jsonl", [line("p5", "2026-11-24", path.dirname(dir))]);
  const env = { CLAUDE_CONFIG_DIR: config };
  // Within the hour after the oldest session's day: that day is still open and is read again.
  const ctx = ctxOf(dir, "2026-11-29T00:30:00Z", env);
  await captureSpend(ctx);
  const marks = (): unknown[] => days(ctx).map((r) => [r["day"], r["partial"]]);
  const first = [["2026-11-25", true], ["2026-11-26", true], ["2026-11-28", true], ["2026-11-29", false]];
  assert.deepEqual(marks(), first);
  transcript(config, own, "late.jsonl", [late, line("p6", "2026-11-30")]);
  await captureSpend(ctxOf(dir, "2026-12-01T12:00:00Z", env));
  assert.deepEqual(marks(), [...first, ["2026-11-30", false]]);
  assert.equal(days(ctx)[2]?.["captured_at"], "2026-12-01T12:00:00Z");
});
