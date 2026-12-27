// The receipt of a round taken on an existing branch pins the round's own change, not the whole branch, and warns when the branch
// was rewritten under it (task review-round-on-open-pr; layer 2).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { reviewMergeBase, taskReceipt } from "../src/core/task/receipt.ts";
import { taskStart } from "../src/core/task/start.ts";
import { coreCtx, git, writeFile } from "./kit.ts";
import { file, quiet, roundRepo } from "./adopted-kit.ts";

// The throwaway index of a receipt goes where the process's temporary directory is.
const env = (): Record<string, string> => (process.env["TMPDIR"] === undefined ? {} : { TMPDIR: process.env["TMPDIR"] });

const repo = roundRepo("receipt-adopted");

async function sign(dir: string, id: string): Promise<{ code: number; out: string; err: string }> {
  let out = "";
  let err = "";
  const code = await taskReceipt(coreCtx(dir, { env: env() }), [id, "--stage", "review"], (b) => (out += b.toString()), (s) => (err += s));
  return { code, out, err };
}

test("the receipt's floor is the tip the round took, so the epic is not pinned, and a change before it moves nothing", async (t) => {
  const dir = repo(t);
  await file(dir, "R-1");
  await taskStart(coreCtx(dir), ["R-1", "--on-branch", "finish/x", "--base", "main"], quiet);
  const taken = git(dir, "rev-parse", "HEAD").trim();
  assert.equal(await reviewMergeBase(coreCtx(dir), "R-1", dir), taken);
  writeFile(dir, "fix.txt", "fix\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "fix");
  const first = await sign(dir, "R-1");
  assert.equal(first.code, 0, first.err);
  assert.equal(first.err, "");
  // The receipt measured the diff from the tip taken, not from the base: epic.txt is not in the round.
  const written = fs.readFileSync(path.join(dir, ".ai", "workspace", "tasks", "R-1", "receipt"), "utf8");
  assert.match(written, new RegExp(`^merge_base: ${taken}$`, "m"));
  const check = async (): Promise<string> => {
    let out = "";
    await taskReceipt(coreCtx(dir, { env: env() }), ["R-1", "--check"], (b) => (out += b.toString()), quiet);
    return out;
  };
  assert.match(await check(), /current/);
  // The pull request's own earlier commit is not the round's: the floor is the tip taken, whatever main does.
  assert.equal(await reviewMergeBase(coreCtx(dir), "R-1", dir), taken);
});

test("a branch rewritten under the round falls back to the merge base and the signing says so", async (t) => {
  const dir = repo(t);
  await file(dir, "R-2");
  await taskStart(coreCtx(dir), ["R-2", "--on-branch", "finish/x", "--base", "main"], quiet);
  git(dir, "reset", "-q", "--hard", "main");
  writeFile(dir, "other.txt", "rewritten\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "rewritten");
  assert.equal(await reviewMergeBase(coreCtx(dir), "R-2", dir), git(dir, "rev-parse", "main").trim());
  const r = await sign(dir, "R-2");
  assert.equal(r.code, 0, r.err);
  assert.match(r.err, /was rewritten/);
});
