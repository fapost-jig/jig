// `jig task receipt --check`: a receipt with no merge base, and the design, the T4 spec and the findings it pins.
// Through the core (convention-test-layers, layer 2); moved from task-receipt.test.ts. The behaviour rests on
// adr-20261003-receipt-pins-what-the-review-read (diff and context, not the tree) and adr-20260921-review-receipt-pins-what-was-reviewed.
// The files of `receipt-check-*` split one phase each so that each stays inside the time budget: a check costs about twenty git processes.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { taskFinding } from "../src/core/task/ledger.ts";
import { coreCtx, writeFile, readFile } from "./kit.ts";
import { RECEIPT, check, receiptKey, receiptRepo, receiptText, sign } from "./receipt-kit.ts";

const plain = receiptRepo();
const quiet = (): void => undefined;
const DESIGN = ".ai/workspace/tasks/T-1/design.md";

test("a receipt with no merge base pins the whole tree", async (t) => {
  const dir = await plain(t);
  const file = ".ai/workspace/tasks/T-1/state";
  fs.writeFileSync(
    path.join(dir, file),
    readFile(dir, file)
      .replace(/^base_branch:.*$/m, "base_branch: no-such-branch")
      .replace(/^base_commit:.*$/m, `base_commit: ${"0".repeat(40)}`),
  );
  assert.equal((await sign(dir)).code, 0);
  assert.match(receiptKey(dir, "diff") as string, /^tree:/);
  assert.equal(receiptKey(dir, "context"), "-");
  assert.equal((await check(dir)).out, "receipt: current");
  writeFile(dir, "unrelated.txt", "unrelated\n");
  const c = await check(dir);
  assert.equal(c.code, 1);
  assert.match(c.out, /^receipt: stale \(diff/);

  // A receipt written before `diff` and `context` existed is compared by `tree` (the decision itself: receipt-parts.test.ts).
  fs.rmSync(path.join(dir, "unrelated.txt"));
  const old = receiptText(dir)
    .split("\n")
    .filter((l) => !l.startsWith("diff:") && !l.startsWith("context:"))
    .join("\n");
  writeFile(dir, RECEIPT, old);
  assert.equal((await check(dir)).out, "receipt: current");
  writeFile(dir, "untracked.txt", "new\n");
  const o = await check(dir);
  assert.equal(o.code, 1);
  assert.match(o.out, /^receipt: stale \(tree, reviewed/);
});

test("check names the findings ledger when a finding is added, and the design when it changes", async (t) => {
  const dir = await plain(t);
  writeFile(dir, DESIGN, "# design v1\n");
  assert.equal((await sign(dir)).code, 0);
  await taskFinding(coreCtx(dir), ["add", "T-1", "--severity", "P2", "--where", "-", "--summary", "minor"], quiet, quiet);
  const f = await check(dir);
  assert.equal(f.code, 1);
  assert.match(f.out, /^receipt: stale \(findings/);
  writeFile(dir, DESIGN, "# design v2\n");
  const c = await check(dir);
  assert.equal(c.code, 1);
  assert.match(c.out, /^receipt: stale \(design, findings/);
});

test("for a T4 task the design hash covers the spec too", async (t) => {
  const dir = await receiptRepo({ cls: "T4" })(t);
  writeFile(dir, DESIGN, "# design\n");
  writeFile(dir, ".ai/workspace/tasks/T-1/spec.md", "# spec\n");
  writeFile(dir, ".ai/workspace/tasks/T-1/alternatives.md", "# alt\n");
  assert.equal((await sign(dir)).code, 0);
  writeFile(dir, ".ai/workspace/tasks/T-1/spec.md", "# spec v2\n");
  const c = await check(dir);
  assert.equal(c.code, 1);
  assert.match(c.out, /^receipt: stale \(design/);
});

test("check says none, required for T4, and exits 1 for a T4 task", async (t) => {
  const dir = await receiptRepo({ cls: "T4" })(t);
  assert.deepEqual(await check(dir), { code: 1, out: "receipt: none (required for T4)" });
});
