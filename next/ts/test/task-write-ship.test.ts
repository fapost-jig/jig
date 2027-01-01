// A P0 recorded while `task ship` was being checked stops it before the commit, with the index as it was, so that the fix
// goes into the next run's commit. `spec ship`'s side is task-write-spec-ship.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { git, writeFile } from "./kit.ts";
import { landBase, localSet, refusal, taskFile } from "./land-kit.ts";
import { commitPhase, prepared, shipRun } from "./ship-kit.ts";
import { hold } from "./task-write-kit.ts";
import { finding } from "./receipt-kit.ts";

const direct = landBase("direct");
const P0 = finding("F1", "P0", "open", "-", "data is lost");

/** T-1 with nothing staged: a changed file with a Cyrillic name and a rename, both for the ship to stage. */
async function loose(t: Parameters<typeof direct>[0]): Promise<string> {
  const dir = await direct(t);
  writeFile(dir, "файл.txt", "one\n");
  writeFile(dir, "old.txt", "a file that is renamed, with enough in it to be one\n");
  git(dir, "add", "файл.txt", "old.txt");
  git(dir, "commit", "-q", "-m", "work");
  writeFile(dir, "файл.txt", "two\n");
  fs.renameSync(`${dir}/old.txt`, `${dir}/new.txt`);
  git(dir, "add", "-N", "new.txt");
  localSet(dir, "agent.git", "commit");
  return dir;
}

const status = (dir: string): string => git(dir, "-c", "core.quotePath=false", "status", "--porcelain", "--no-renames");

test("a P0 recorded during task ship stops the commit and leaves the index, and the fix goes into the next commit", async (t) => {
  const dir = await loose(t);
  const before = status(dir);
  const head = git(dir, "rev-parse", "HEAD");
  const run = shipRun(t, dir);
  const { sh, f, m } = await prepared(run);
  fs.writeFileSync(taskFile(dir, "findings"), P0);
  const r = await refusal(sh.commit(f, m));
  assert.equal(r.code, "failed");
  assert.match(r.message, /^task ship: a finding was recorded while this ship was being checked, and nothing was committed: 1 blocking finding \(F1 P0 open -\); fix it and /);
  assert.match(r.message, /git add/);
  assert.equal(git(dir, "rev-parse", "HEAD"), head);
  assert.equal(status(dir), before);

  writeFile(dir, "файл.txt", "fixed\n");
  fs.writeFileSync(taskFile(dir, "findings"), finding("F1", "P0", "closed", "-", "data is lost"));
  await commitPhase(t, dir);
  assert.equal(git(dir, "show", "HEAD:файл.txt"), "fixed\n");
  assert.deepEqual(git(dir, "-c", "core.quotePath=false", "show", "--name-only", "--no-renames", "--format=", "HEAD").trim().split("\n").sort(), ["new.txt", "old.txt", "файл.txt"]);
});

test("a ship that finds the task busy when it is about to commit gives the index back too, and an open merge stays open", async (t) => {
  const dir = await loose(t);
  const side = git(dir, "commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "side").trim();
  fs.writeFileSync(`${dir}/.git/MERGE_HEAD`, `${side}\n`);
  const before = status(dir);
  const release = hold(t, dir);
  const run = shipRun(t, dir);
  const { sh, f, m } = await prepared(run);
  (run.ctx as { lockWaitMs?: number }).lockWaitMs = 50;
  const r = await refusal(sh.commit(f, m));
  assert.equal(r.code, "write-busy");
  assert.equal(status(dir), before);
  assert.equal(git(dir, "rev-parse", "MERGE_HEAD").trim(), side);
  release();
});
