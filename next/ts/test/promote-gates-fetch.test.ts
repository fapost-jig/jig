// What `jig task promote` refuses once it must reach origin (convention-test-layers, layer 2): a clone too shallow to judge, a
// branch origin lacks (told in any language) or cannot be fetched, the tested commit named off staging or unknown, and several
// tasks against a tested commit that is none. The rights and the flow are promote-gates.test.ts. Moved from task-promote.test.ts
// and task-promote-several.test.ts.

import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { testedCommit } from "../src/core/task/promote.ts";
import { tmpDir } from "./helpers.ts";
import { git } from "./kit.ts";
import { commit, gitFailsOn, germanGit, has, lacks, promoteBase, promoteCall, promoteRun, refusal, remoteRef } from "./promote-kit.ts";

const base = promoteBase("workspace");

test("a clone with its history cut short is refused", async (t) => {
  const dir = await base(t);
  const parent = tmpDir(t);
  const shallow = path.join(parent, "shallow");
  git(parent, "clone", "-q", "--depth", "1", "--no-single-branch", `file://${path.join(dir, "origin.git").replaceAll("\\", "/")}`, shallow);
  const r = await promoteCall(shallow, ["T-1"], { env: { CI: "true" } });
  assert.equal(r.refused?.code, "shallow-clone");
  has(r.refused?.message ?? "", "task promote: this clone is shallow");
  assert.equal(r.forge.createArgv, undefined);
});

test("a task with no branch on origin is refused, whatever language git speaks", async (t) => {
  const dir = await base(t);
  const plain = await promoteCall(dir, ["T-9"]);
  assert.equal(plain.refused?.code, "not-found");
  has(plain.refused?.message ?? "", "task promote: origin has no branch task/T-9; what was not pushed was not tested");
  const german = await promoteCall(dir, ["T-9"], { wrapExec: germanGit });
  assert.equal(german.refused?.code, "not-found");
  has(german.refused?.message ?? "", "task promote: origin has no branch task/T-9; what was not pushed was not tested");
});

// A fetch that fails is a refusal, not a warning: judged on a stale origin/task/T-1, the pull request would open on origin's
// real branch, which here holds a fix pushed from another clone after the test.
test("a branch that cannot be fetched is refused; once fetched, a fix of another clone is untested", async (t) => {
  const dir = await base(t);
  const parent = tmpDir(t);
  const other = path.join(parent, "other");
  git(parent, "clone", "-q", "-b", "task/T-1", path.join(dir, "origin.git"), other);
  commit(other, "late.txt", "late", "Untested fix");
  git(other, "push", "-q", "origin", "task/T-1");
  const theirs = remoteRef(dir, "refs/heads/task/T-1");
  const failed = await promoteCall(dir, ["T-1"], { wrapExec: gitFailsOn("fetch") });
  has(failed.refused?.message ?? "", "task promote: could not fetch main from origin, so it cannot be judged as origin has it now. Nothing was pushed and no pull request opened");
  has(failed.refused?.message ?? "", "could not read from remote repository");
  assert.equal(failed.forge.createArgv, undefined);
  assert.equal(remoteRef(dir, "refs/heads/task/T-1"), theirs);
  const fetched = await promoteCall(dir, ["T-1"]);
  has(fetched.refused?.message ?? "", "Untested fix");
  assert.equal(fetched.forge.createArgv, undefined);
});

test("the tested commit must be one of origin's staging", async (t) => {
  const dir = await base(t);
  git(dir, "checkout", "-q", "-b", "elsewhere", "main");
  commit(dir, "x.txt", "x", "elsewhere");
  const p = promoteRun(dir);
  const off = await refusal(testedCommit(p.ctx, "elsewhere", "main", "staging"));
  has(off.message, "task promote: elsewhere is not a commit of origin/staging");
  const none = await refusal(testedCommit(p.ctx, "0123456789abcdef0123456789abcdef01234567", "main", "staging"));
  assert.equal(none.code, "not-found");
  has(none.message, "names no commit here; fetch it and run again");
  const main = await testedCommit(p.ctx, "main", "main", "staging");
  assert.equal(main.csha, main.baseSha, "main is a commit of staging");
});

// What would refuse every task refuses the run before the first one.
test("several tasks against a tested commit off staging are refused before the first", async (t) => {
  const dir = await base(t);
  commit(dir, "off.txt", "off", "Not on staging");
  const r = await promoteCall(dir, ["--commit", "HEAD", "T-1", "T-2"]);
  has(r.refused?.message ?? "", "is not a commit of origin/staging");
  lacks(r.out, "promoting");
  assert.equal(r.forge.createArgv, undefined);
});

