// Two trees of one landing, as a Jig up to 1.5.0 left them when it ran in two checkouts, and a git that cannot list them
// (convention-test-layers, layer 2): which one goes on, what is said of the other, and that a record is never dropped for a
// landing that still stands.

import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import type { ExecFn } from "../src/core/exec.ts";
import { git } from "./kit.ts";
import { SENDS, conflicting, facts, landBase, landRun, landTree, landTreeAt, oldLandTree, refusal, resolveIn, resolvedRun, rev, sendRun, shippedHead, taskFile, taskWorktree } from "./land-kit.ts";
import { has } from "./promote-kit.ts";

const base = landBase("conflict");

test("of two merges of the same commit the one with nothing left to resolve goes on, and the other is named and stays", async (t) => {
  const dir = await base(t);
  const old = landTreeAt(dir, oldLandTree(taskWorktree(dir)), shippedHead(dir));
  const now = landTreeAt(dir, landTree(dir), shippedHead(dir));
  const said = `another tree of a landing of T-1 is left as it is: `;
  const first = await sendRun(dir, "task land");
  has(first.r.out(), `resolve in ${now}:`);
  has(first.r.out(), `${said}${old};`);

  const done = await resolvedRun(dir, conflicting(dir), resolveIn(dir, old));
  assert.equal(done.outcome, "landed");
  has(done.r.out(), `${said}${now};`);
  assert.ok(!fs.existsSync(old));
  assert.ok(fs.existsSync(now), "the other goes only by --abort");
});

test("a resolved merge of a commit the branch has left does not win over the one of today's commit", async (t) => {
  const dir = await base(t);
  const wt = taskWorktree(dir);
  const old = landTreeAt(dir, oldLandTree(wt), shippedHead(dir));
  resolveIn(dir, old);
  git(wt, "commit", "-q", "--allow-empty", "-m", "a fix");
  const sha = rev(wt, "HEAD");
  const now = landTreeAt(dir, landTree(dir), sha);
  const r = landRun(dir, { stub: conflicting(dir) });
  r.forge.shipSends = SENDS;
  await r.landing().send("task land", "T-1", facts(), sha);
  has(r.out(), `resolve in ${now}:\n  ship.txt\n`);
});

test("a tree git will not remove keeps the landing's records", async (t) => {
  const dir = await base(t);
  const old = landTreeAt(dir, oldLandTree(taskWorktree(dir)), shippedHead(dir));
  const now = landTreeAt(dir, landTree(dir), shippedHead(dir));
  git(dir, "worktree", "lock", old);
  const r = landRun(dir);
  has((await refusal(r.landing().abort("task land", "T-1"))).message, `${old} is in the way and git will not remove it`);
  assert.equal(r.out(), `task land: ${now} removed; nothing was sent\n`);
  assert.ok(fs.existsSync(old));
  assert.ok(fs.existsSync(taskFile(dir, "land-conflicts")));
});

test("when git cannot list the worktrees nothing is started, removed or forgotten", async (t) => {
  const dir = await base(t);
  const tree = landTreeAt(dir, oldLandTree(taskWorktree(dir)), shippedHead(dir));
  const deaf = (inner: ExecFn): ExecFn => (cmd, args, opts) =>
    args.includes("worktree") && args.includes("list") ? Promise.resolve({ code: 128, stdout: Buffer.from(""), stderr: Buffer.from("fatal: no\n") }) : inner(cmd, args, opts);
  const r = landRun(dir, { stub: conflicting(dir), wrapExec: deaf });
  r.forge.shipSends = SENDS;
  const why = "git could not list this clone's worktrees, so whether a landing of T-1 is in progress cannot be told";
  has((await refusal(r.landing().abort("task land", "T-1"))).message, why);
  has((await refusal(r.landing().send("task land", "T-1", facts(), shippedHead(dir)))).message, why);
  assert.ok(fs.existsSync(tree));
  assert.ok(fs.existsSync(taskFile(dir, "land-conflicts")));
  assert.ok(!fs.existsSync(landTree(dir)));
});
