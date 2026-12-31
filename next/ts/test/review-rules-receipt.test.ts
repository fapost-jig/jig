// `jig task receipt --stage` writes the receipt and then warns once about the rule documents nobody acknowledged at a review
// stage (task receipt-needs-review-guard; convention-test-layers, layer 2). It refuses nothing.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { acknowledge } from "../src/core/context/ledger.ts";
import { paths } from "../src/core/os/paths.ts";
import { taskNew } from "../src/core/task/new.ts";
import { taskStart } from "../src/core/task/start.ts";
import { coreCtx, git, writeFile } from "./kit.ts";
import { makeProject, tmpDir } from "./helpers.ts";
import { commitConvention, commitGlobals, receiptRepo, receiptText, sign } from "./receipt-kit.ts";

const quiet = (): void => undefined;
const RULES = ".ai/knowledge/RULES.md";
const WORK = ".ai/knowledge/rule-work.md";
const HEAD = /^jig: warning: task receipt: 2 of 2 rule document\(s\) the task's change binds have no acknowledgement at a review stage:\n/;

const convention = receiptRepo({ convention: true });

test("a receipt is written the same with and without the warning", async (t) => {
  const dir = await convention(t);
  writeFile(dir, "work.txt", "one\n");
  const warned = await sign(dir);
  assert.equal(warned.code, 0, warned.err);
  assert.match(warned.err, HEAD);
  assert.equal(warned.err.match(/jig: warning:/g)?.length, 1);
  assert.match(warned.err, new RegExp(`\\nread them, then: jig context acknowledge --task T-1 --stage review --files ${RULES.replace(/\./g, "\\.")},[^ \\n]+\\n$`));
  assert.equal(warned.out, receiptText(dir));
  const before = receiptText(dir);

  await acknowledge(coreCtx(dir), { task: "T-1", filesArg: `${RULES},${WORK}`, filesStdin: false, stage: "review", revoke: false }, async () => "", { out: quiet, err: quiet });
  const silent = await sign(dir);
  assert.deepEqual([silent.code, silent.err], [0, ""]);
  assert.equal(receiptText(dir), before);
});

test("a receipt signed from another checkout reads the task's own change and names where to run the command", async (t) => {
  // A linked worktree is not copied (its pointers are absolute), so the project is built here.
  const dir = path.join(tmpDir(t), "repo");
  fs.mkdirSync(dir);
  makeProject(dir, "git.base_branch: main\n");
  writeFile(dir, ".gitignore", ".ai/workspace/\n.ai/runtime/\n.ai/config.local.yaml\n");
  writeFile(dir, "README.md", "# fixture\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "snapshot");
  commitGlobals(dir);
  commitConvention(dir);
  const c = coreCtx(dir);
  await taskNew(c, ["T-1", "--class", "T2"], async () => "", quiet);
  await taskStart(c, ["T-1", "--worktree"], quiet);
  const wt = /^worktree (.*)\nHEAD .*\nbranch refs\/heads\/task\/T-1$/m.exec(git(dir, "worktree", "list", "--porcelain"))?.[1] as string;
  fs.writeFileSync(path.join(wt, "work.txt"), "the task work\n");
  const r = await sign(dir);
  assert.equal(r.code, 0, r.err);
  assert.match(r.err, HEAD);
  assert.ok(r.err.includes(`\nread them, then, in ${paths.fromOs(fs.realpathSync(wt))}: jig context acknowledge --task T-1`), r.err);
});
