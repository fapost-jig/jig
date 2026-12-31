// What `jig queue next` says of a dependency on a started task: in progress or paused, never `unknown` with the
// housekeeping advice; `unknown` stays for what nothing tells. Test layer 1: files on disk, no git.

import assert from "node:assert/strict";
import { test } from "node:test";
import { adviceJson, adviceText, queueAdvice } from "../src/core/queue/next.ts";
import { tmpDir } from "./helpers.ts";
import { coreCtx, writeFile } from "./kit.ts";
import type { TestCtx } from "./kit.ts";

const STARTED = { status: "active", branch: "task/x", base_commit: "0123456789" };

/** Each dependency of `task:w`, by its id, with its task's state. */
const DEPS: Record<string, Record<string, string>> = {
  plain: STARTED,
  run: { ...STARTED, autopilot: "on" },
  other: STARTED,
  mine: STARTED,
  paused: { ...STARTED, paused: "true" },
  ready: { ...STARTED, status: "ready" },
  nostatus: { branch: "task/x", base_commit: "0123456789" },
  nobase: { status: "active", branch: "task/x" },
  ended: { ...STARTED, autopilot: "done" },
};

function project(t: TestCtx): string {
  const dir = tmpDir(t);
  const state = (id: string, keys: Record<string, string>): void =>
    writeFile(dir, `.ai/workspace/tasks/${id}/state`, Object.entries(keys).map(([k, v]) => `${k}: ${v}\n`).join(""));
  state("w", { status: "active" });
  for (const [id, keys] of Object.entries(DEPS)) state(id, keys);
  writeFile(dir, ".ai/workspace/tasks/ended/autopilot", "2026-11-27T09:00:00Z\tstart\t\n2026-11-27T10:00:00Z\tend\tnot merged: CI is red\n");
  // Only `run` is queued itself: a dependency is told the same whether the queue holds it or not.
  const items = ["w", "run"].map((id, i) => `item\ttask:${id}\t-\t${(i + 1) * 100}\t2\n`);
  const deps = Object.keys(DEPS).map((id) => `dep\ttask:w\ttask:${id}\tr\n`);
  writeFile(dir, ".ai/runtime/queue", `# jig queue 1 — written by \`jig queue\` only; do not edit by hand\n${items.join("")}${deps.join("")}`);
  for (const [id, session] of [["other", "them"], ["mine", "me"]]) {
    writeFile(dir, `.ai/runtime/taken/${id}/${session}`, "checkout: /elsewhere/tree\nsince: 2026-11-27T10:00:00Z\n");
  }
  return dir;
}

test("a started dependency is in progress or paused, what nothing tells stays unknown, and the JSON keeps one value", async (t) => {
  const ctx = coreCtx(project(t), { env: { CLAUDE_CODE_SESSION_ID: "me" } });
  const { advice, notQueued } = await queueAdvice(ctx);
  const lines = adviceText(ctx, advice, notQueued)
    .split("\n")
    .filter((l) => l.startsWith("  task:w waits for "))
    .map((l) => l.replace(/last active \d+s ago/, "last active N ago"));
  const line = (id: string, words: string): string => `  task:w waits for task:${id}: ${words}`;
  assert.deepEqual(lines, [
    line("plain", "in progress"),
    line("run", "in progress"),
    line("other", "in progress, taken by another session in /elsewhere/tree, since 2026-11-27T10:00:00Z, last active N ago"),
    line("mine", "in progress"),
    line("paused", "paused — jig task resume paused"),
    line("ready", "unknown — jig housekeeping"),
    line("nostatus", "unknown — jig housekeeping"),
    line("nobase", "unknown — jig housekeeping"),
    line("ended", "unknown — jig housekeeping"),
  ]);
  const json = JSON.parse(adviceJson(advice, notQueued)) as { waiting: unknown[] };
  assert.deepEqual(
    json.waiting,
    Object.keys(DEPS).map((id) => ({ ref: "task:w", on: `task:${id}`, state: "unknown", reason: "r" })),
  );
  assert.deepEqual(ctx.gitCalls, []);
});
