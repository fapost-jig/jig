// Staging moves while a resolution the person agreed to is sent (convention-test-layers, layer 2;
// adr-20261225-the-agent-lands-below-merge-at-the-persons-word): with no new conflict it goes out under the same word, others'
// work beside a clean change of the task included. What stops for another word is land-asked-replay.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { conflicting, landBase, localSet, resolve, resolvedRun, rev, rewriteState, sendRun } from "./land-kit.ts";
import { Hist } from "./promote-kit.ts";
import { commitAll, git, writeFile } from "./kit.ts";

const base = landBase("conflict");

/** Origin's staging branch moves on: another task writes `files`. */
function moves(dir: string, files: Record<string, string>): void {
  new Hist("fixture").commit("staging", "staging: another task's work", files).apply(dir);
}

test("staging moves with no new conflict: the resolution the person agreed to is sent again under the same word", async (t) => {
  const dir = await base(t);
  localSet(dir, "agent.git_staging", "pr");
  const stub = conflicting(dir);
  await sendRun(dir, "task land", { stub, asked: "land it" });
  const note = resolve(dir);
  moves(dir, { "ship.txt": "staging change\n", "other.txt": "someone else\n" });
  const r = await resolvedRun(dir, stub, note, {}, "yes");
  assert.equal(r.outcome, "landed", r.r.out());
});

test("staging moves beside a change of the task that merges cleanly: no conflict there, so no question", async (t) => {
  const dir = await base(t);
  localSet(dir, "agent.git_staging", "pr");
  const [one = "", two = "", ...rest] = fs.readFileSync(path.join(dir, ".gitignore"), "utf8").split("\n");
  const ignore = (first: string[], second: string[]): string => [...first, one, two, ...second, ...rest].join("\n");
  writeFile(dir, ".gitignore", ignore(["# the task"], []));
  commitAll(dir, "Ship T-1: a clean change too");
  git(dir, "push", "-q", "origin", "task/T-1");
  const tip = rev(dir, "HEAD");
  rewriteState(dir, (x) => x.replace(/^shipped_head: .*$/m, `shipped_head: ${tip}`));
  const stub = conflicting(dir);
  await sendRun(dir, "task land", { stub, asked: "land it" });
  const note = resolve(dir);
  moves(dir, { "ship.txt": "staging change\n", ".gitignore": ignore([], ["# someone else"]) });
  const r = await resolvedRun(dir, stub, note, {}, "yes");
  assert.equal(r.outcome, "landed", r.r.out());
});
