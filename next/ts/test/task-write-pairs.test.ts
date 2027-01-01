// Two writes of one task never leave what Jig refuses one command to write: the rules are read again under the lock.

import assert from "node:assert/strict";
import { test } from "node:test";
import { JigError } from "../src/core/errors.ts";
import type { JigCtx } from "../src/core/context.ts";
import { taskArchiveMove } from "../src/core/task/archive.ts";
import { taskFinding } from "../src/core/task/ledger.ts";
import { taskSet } from "../src/core/task/set.ts";
import { FINDINGS, STATE, addLine, atClock, ledgerLine, project, quiet, text } from "./task-write-kit.ts";
import fs from "node:fs";
import path from "node:path";

const refused = (run: Promise<unknown>, words: RegExp): Promise<void> => assert.rejects(run, (e) => e instanceof JigError && words.test(e.message));

const pairs: [string, string, string[], RegExp][] = [
  ["class T3 on a task made a hotfix", "route_depth: hotfix\n", ["class", "T3"], /runs the hotfix route/],
  ["hotfix on a task that started", "branch: main\n", ["route_depth", "hotfix"], /has started/],
  ["an executor on a task that started", "branch: main\n", ["executor_review_runtime", "codex"], /executor choice is fixed/],
  ["a status on a task archived meanwhile", "status: archived\n", ["status", "active"], /is archived/],
  ["knowledge taken back on a closed task", "status: consolidated\n", ["knowledge_consolidated", "false"], /cannot be false on a consolidated task/],
];

for (const [name, second, set, words] of pairs) {
  test(`task set: ${name} is refused`, async (t) => {
    const dir = project(t);
    const file = path.join(dir, STATE);
    // The key the other write sets is not in the state yet.
    fs.writeFileSync(file, text(dir, STATE).split("\n").filter((l) => l !== "" && !l.startsWith(`${second.split(":")[0]}:`)).map((l) => `${l}\n`).join(""));
    const ctx = atClock(dir, () => addLine(dir, STATE, second));
    await refused(taskSet(ctx, ["T-1", ...set], quiet), words);
    assert.ok(text(dir, STATE).includes(second), "the other write stays");
    assert.ok(!text(dir, STATE).includes(`${set[0]}: ${set[1]}\n`) || second.startsWith(`${set[0]}:`));
  });
}

test("finding set reads the status again: a finding closed meanwhile does not go back", async (t) => {
  const dir = project(t);
  addLine(dir, FINDINGS, ledgerLine("F1", "P1", "open", "s"));
  const closed = ledgerLine("F1", "P1", "closed", "s");
  const ctx = atClock(dir, () => fs.writeFileSync(path.join(dir, FINDINGS), closed));
  await refused(taskFinding(ctx, ["set", "T-1", "F1", "fixed"], quiet, quiet), /F1 is closed; only `open` follows it/);
  assert.equal(text(dir, FINDINGS), closed);
});

test("a command with a checked revision refuses a state that changed under it", async (t) => {
  const dir = project(t);
  const ctx: JigCtx = atClock(dir, () => addLine(dir, STATE, "domains: other\n"));
  await assert.rejects(taskArchiveMove(ctx, "archive", ["T-1"], quiet), (e) => e instanceof JigError && e.code === "stale-revision");
  assert.match(text(dir, STATE), /^status: active$/m);
  assert.match(text(dir, STATE), /^domains: other$/m);
});
