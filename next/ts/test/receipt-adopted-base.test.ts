// Merging the base into a round's branch does not enter the round's change: the receipt stays current and `jig context` names no
// file of the base, while the resolution of a conflict does enter it (task review-round-on-open-pr; layer 2).

import assert from "node:assert/strict";
import { test } from "node:test";
import { gitLooks } from "../src/core/exec.ts";
import { touchedFiles } from "../src/core/git/read.ts";
import { adoptedFloor } from "../src/core/task/adopted.ts";
import { taskReceipt } from "../src/core/task/receipt.ts";
import { taskStart } from "../src/core/task/start.ts";
import { coreCtx, git, writeFile } from "./kit.ts";
import { file, quiet, roundRepo } from "./adopted-kit.ts";

const env = (): Record<string, string> => (process.env["TMPDIR"] === undefined ? {} : { TMPDIR: process.env["TMPDIR"] });
const repo = roundRepo("receipt-adopted-base");

async function taken(t: Parameters<typeof repo>[0]): Promise<string> {
  const dir = repo(t);
  await file(dir, "R-1");
  await taskStart(coreCtx(dir), ["R-1", "--on-branch", "finish/x", "--base", "main"], quiet);
  writeFile(dir, "fix.txt", "fix\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "fix");
  return dir;
}

/** A commit of main that writes `name`, merged into the round's branch; conflicts are resolved as `resolution`. */
function mergeBase(dir: string, name: string, resolution?: string): void {
  git(dir, "switch", "-q", "main");
  writeFile(dir, name, "from main\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "base moves");
  git(dir, "switch", "-q", "finish/x");
  if (resolution === undefined) git(dir, "merge", "-q", "--no-ff", "-m", "merge main", "main");
  else {
    try {
      git(dir, "merge", "-q", "-m", "merge main", "main");
    } catch {
      writeFile(dir, name, resolution);
      git(dir, "add", "-A");
      git(dir, "commit", "-q", "-m", "resolve");
    }
  }
}

test("a receipt stays current after the base is merged in, and the base's files are not the round's", async (t) => {
  const dir = await taken(t);
  let out = "";
  const sign = async (args: string[]): Promise<number> => taskReceipt(coreCtx(dir, { env: env() }), args, (b) => (out += b.toString()), quiet);
  assert.equal(await sign(["R-1", "--stage", "review"]), 0);
  mergeBase(dir, "foreign.txt");
  await sign(["R-1", "--check"]);
  assert.match(out, /current/);
  assert.ok(!out.includes("stale"), out);
  const floor = await adoptedFloor(coreCtx(dir), "R-1", dir);
  assert.equal(floor?.warning, undefined);
  assert.equal((await adoptedFloor(coreCtx(dir), "R-1", dir))?.commit, floor?.commit, "the same input, the same commit");
  assert.deepEqual(await touchedFiles(coreCtx(dir), "main", floor?.commit), ["fix.txt"]);
  assert.ok(gitLooks(["commit-tree", "x"]) && gitLooks(["merge-tree", "--write-tree", "a", "b"]));
});

test("the resolution of a conflict with the base is in the round's change", async (t) => {
  const dir = await taken(t);
  mergeBase(dir, "epic.txt", "resolved\n");
  const floor = await adoptedFloor(coreCtx(dir), "R-1", dir);
  assert.deepEqual(await touchedFiles(coreCtx(dir), "main", floor?.commit), ["epic.txt", "fix.txt"]);
});
