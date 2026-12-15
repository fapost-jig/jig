// What holds a write in Jig's own tree off, and what it leaves: a refusal that cuts no branch, a change of nothing, a stale
// revision (claimed after the tree is made), the clone's lock (a live holder, a dead one taken back under a claim of its own,
// two writers taking one back, a record that changed under the claim, a claim a stopped writer left), a stalled origin that
// costs the push and not the lock, the bound of a network call under the lock, and a lock the ttl passed that the next writer
// now holds. Moved from tests/writes.t.sh, the section "what holds a write off" (task bash-tests-to-ts-7); rests on
// adr-20261104-a-write-goes-in-jigs-own-tree.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { treeGone } from "./owntree-fixture-helpers.ts";
import { net } from "../src/core/forge/net.ts";
import type { NetDeadline } from "../src/core/forge/net.ts";
import type { ExecFn } from "../src/core/exec.ts";
import { git } from "./task-helpers.ts";
import { handleOf, ownTree, revisionOf } from "./spec-json-helpers.ts";
import { DEAD_PID, add, atRecordStat, bare, codeOf, hasBranch, holdLock, hook, inTheWindow, lockRun, rev, run, treePath, writeOf } from "./writes-tree-helpers.ts";

const GONE = { tree: false, lock: false, worktrees: 1 };

/** `.ai/runtime/revision/99999999999`: the revision another writer raised. */
const raiseRevision = (dir: string): void => {
  fs.mkdirSync(path.join(dir, ".ai/runtime/revision"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".ai/runtime/revision/99999999999"), "");
};

/** A hook on the checkout of the tree that raises the revision, the way another writer would have while the tree was made. */
const raiseOnCheckout = (dir: string): void => void hook(dir, "post-checkout", "d=$(git rev-parse --git-common-dir)/../.ai/runtime/revision\nmkdir -p \"$d\"\n: > \"$d/99999999999\"\nexit 0\n");

test("a refused write leaves no branch behind, so a later spec new is free to make one", async (t) => {
  const dir = ownTree(t, "commit");
  let r = await run(bare(dir), ["spec", "item", "add", "nope", "--phase", "1", "--text", "x", "--json"]);
  assert.equal(r.code, 1);
  assert.equal(codeOf(r), "not-found");
  assert.equal(hasBranch(dir, "spec/nope"), false, "a refused write left its branch");
  r = await run(bare(dir), ["spec", "new", "nope"]);
  assert.equal(r.code, 0, r.err + r.out);
});

test("a write that changes nothing cuts no branch and says so", async (t) => {
  const dir = ownTree(t, "commit");
  const alpha = await handleOf(dir, "Alpha item continued here");
  const r = await run(bare(dir), ["spec", "item", "move", "idea-x", alpha, "--top", "--json"]);
  assert.equal(r.code, 0, r.err + r.out);
  assert.ok(r.out.includes('"commit":null'), r.out);
  assert.ok(r.out.includes('"committed":false'), r.out);
  assert.equal(hasBranch(dir, "spec/idea-x"), false, "a write that changed nothing left a branch");
});

test("a revision overtaken is refused and writes nothing, and the claim catches one raised while the tree was made", async (t) => {
  const dir = ownTree(t, "commit");
  const rv = String(await revisionOf(dir));
  const item = (text: string, ...more: string[]) => run(bare(dir), ["spec", "item", "add", "idea-x", "--phase", "2", "--text", text, ...more, "--json"]);
  assert.equal((await item("First", "--revision", rv)).code, 0);
  const tip = rev(dir, "spec/idea-x");
  let r = await item("Second", "--revision", rv);
  assert.equal(r.code, 1);
  assert.equal(codeOf(r), "stale-revision");
  assert.equal(rev(dir, "spec/idea-x"), tip);
  assert.deepEqual(treeGone(dir), GONE);

  // Overtaken while the branch was being resolved: the cheap check passed, the claim catches it.
  const next = ownTree(t, "commit");
  const nrv = String(await revisionOf(next));
  raiseOnCheckout(next);
  r = await run(bare(next), ["spec", "item", "add", "idea-x", "--phase", "2", "--text", "New", "--revision", nrv, "--json"]);
  assert.equal(r.code, 1);
  assert.equal(codeOf(r), "stale-revision");
  assert.equal(fs.existsSync(path.join(next, ".ai/runtime/writes/spec-idea-x")), false, "a refused write left a record");
  assert.equal(hasBranch(next, "spec/idea-x"), false, "a refused write left its branch");
  assert.deepEqual(treeGone(next), GONE);
});

test("a caller that gave no revision is not refused for a write made meanwhile", async (t) => {
  const dir = ownTree(t, "commit");
  raiseOnCheckout(dir);
  const r = await add(bare(dir), "New");
  assert.equal(r.code, 0, r.err + r.out);
  assert.equal(writeOf(r).committed, true);
  assert.ok(git(dir, "show", `${rev(dir, "spec/idea-x")}:.ai/specs/idea-x/roadmap.md`).includes("- [ ] New"));
  assert.deepEqual(treeGone(dir), GONE);
});

test("a running write holds another off, and a holder that is gone does not", async (t) => {
  const dir = ownTree(t, "commit");
  holdLock(dir);
  let r = await add(bare(dir), "New");
  assert.equal(r.code, 1);
  assert.equal(codeOf(r), "write-busy");
  assert.ok(r.out.includes("elsewhere"), r.out);
  assert.ok(fs.existsSync(lockRun(dir)));
  holdLock(dir, DEAD_PID);
  r = await add(bare(dir), "New");
  assert.equal(r.code, 0, r.err + r.out);
  assert.deepEqual(treeGone(dir), GONE);
  // The take-back's own claim went with it.
  assert.equal(fs.existsSync(path.join(dir, ".ai/runtime/writes/lock/busy")), false);
});

test("two writers taking back one dead lock: the claim of the first stands, the second is refused", async (t) => {
  // Both found the holder gone; the other took the lock back and claimed it first. The record that stands is a live one now.
  const dir = ownTree(t, "commit");
  holdLock(dir, DEAD_PID);
  const w = atRecordStat(t, 3, () => holdLock(dir));
  const r = await add(bare(dir), "New");
  assert.ok(w.fired, "the window never opened");
  assert.equal(r.code, 1);
  assert.equal(codeOf(r), "write-busy");
  assert.ok(fs.readFileSync(lockRun(dir), "utf8").includes(`pid: ${process.ppid}`));
  assert.equal(hasBranch(dir, "spec/idea-x"), false, "a second writer went on beside the first");
});

test("a take-back leaves a record that changed under its claim, and takes its claim away", async (t) => {
  const dir = ownTree(t, "commit");
  holdLock(dir, DEAD_PID);
  const w = atRecordStat(t, 4, () => holdLock(dir));
  const r = await add(bare(dir), "New");
  assert.ok(w.fired, "the window never opened");
  assert.equal(r.code, 1);
  assert.equal(codeOf(r), "write-busy");
  assert.ok(fs.readFileSync(lockRun(dir), "utf8").includes(`pid: ${process.ppid}`));
  assert.deepEqual(
    fs.readdirSync(path.dirname(lockRun(dir))).filter((n) => n.startsWith("clear.")),
    [],
    "the take-back's claim stayed",
  );
});

test("a take-back another has claimed is refused and the claim named, and goes on once it is deleted", async (t) => {
  // A writer stopped inside its take-back left the claim: the record stays, and the refusal names what a person deletes.
  const dir = ownTree(t, "commit");
  holdLock(dir, DEAD_PID);
  const mtime = Math.floor(fs.statSync(lockRun(dir)).mtimeMs / 1000);
  const claim = path.join(path.dirname(lockRun(dir)), `clear.${DEAD_PID}.${mtime}`);
  fs.writeFileSync(claim, "");
  let r = await add(bare(dir), "New");
  assert.equal(r.code, 1);
  assert.equal(codeOf(r), "write-busy");
  assert.ok(r.out.includes(`clear.${DEAD_PID}.${mtime}`), r.out);
  assert.ok(fs.readFileSync(lockRun(dir), "utf8").includes(`pid: ${DEAD_PID}`));
  fs.rmSync(claim);
  r = await add(bare(dir), "New");
  assert.equal(r.code, 0, r.err + r.out);
});

test("a stalled origin costs the write its push, not the lock: every network call is bounded by its budget", async (t) => {
  const dir = ownTree(t, "push");
  const bounded: number[] = [];
  const wrapExec = (inner: ExecFn): ExecFn => (cmd, args, opts) => {
    if (cmd === "git" && (args.includes("ls-remote") || args.includes("fetch") || args.includes("push"))) {
      if (opts?.timeoutMs === undefined) throw new Error(`a network call under the lock with no bound: git ${args.join(" ")}`);
      bounded.push(opts.timeoutMs);
      // Origin never answers: the call is cut off at its budget.
      return Promise.resolve({ code: 143, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), timedOut: true });
    }
    return inner(cmd, args, opts);
  };
  const r = await add(bare(dir), "New", { env: { JIG_NET_CALL: "1" }, wrapExec });
  assert.equal(r.code, 0, r.err + r.out);
  assert.equal(writeOf(r).committed, true);
  assert.equal(writeOf(r).pushed, false);
  assert.ok(r.out.includes("no answer within 1s; cut off"), r.out);
  assert.ok(bounded.length >= 2, `${bounded.length} network calls were made`);
  assert.ok(bounded.every((ms) => ms <= 1000), bounded.join(","));
  assert.equal(fs.existsSync(lockRun(dir)), false, "the lock outlives the write");
  const l = await run(bare(dir), ["writes", "--json"]);
  assert.ok(l.out.includes('"target":"spec:idea-x"'), l.out);
});

/** A process runner that answers each call at once, and says how it was asked. */
function fakeExec(answer: (call: number) => { code: number; out: string; err?: string; timedOut?: boolean }): { exec: ExecFn; asked: Array<number | undefined> } {
  const asked: Array<number | undefined> = [];
  return {
    asked,
    exec: (_cmd, _args, opts) => {
      asked.push(opts?.timeoutMs);
      const a = answer(asked.length);
      return Promise.resolve({ code: a.code, stdout: Buffer.from(a.out), stderr: Buffer.from(a.err ?? ""), ...(a.timedOut === true ? { timedOut: true } : {}) });
    },
  };
}

test("a network call with no deadline is the call itself: its output and exit code come back, unbounded", async () => {
  const { exec, asked } = fakeExec(() => ({ code: 3, out: "out", err: "err" }));
  const r = await net({ exec, env: {} }, { at: undefined }, "git", ["ls-remote"]);
  assert.deepEqual(r, { code: 3, stdout: "out", stderr: "err" });
  assert.deepEqual(asked, [undefined]);
});

test("a network call under a deadline is cut off at its budget, and one past the deadline is not started", async () => {
  const now = Math.floor(Date.now() / 1000);
  const deadline: NetDeadline = { at: now + 600 };
  const { exec, asked } = fakeExec((n) => (n === 1 ? { code: 143, out: "partial", timedOut: true } : { code: 2, out: "whole" }));
  const ctx = { exec, env: { JIG_NET_CALL: "1" } };
  const cut = await net(ctx, deadline, "git", ["fetch"]);
  assert.equal(cut.code, 124);
  assert.equal(cut.stderr, "git: no answer within 1s; cut off\n");
  assert.ok(!cut.stdout.includes("partial"));
  const whole = await net(ctx, deadline, "git", ["fetch"]);
  assert.deepEqual([whole.code, whole.stdout], [2, "whole"]);
  assert.deepEqual(asked, [1000, 1000]);
  // With the default cap a call may take the 120 seconds, and the time left bounds it when that is less.
  await net({ exec, env: {} }, { at: now + 600 }, "git", ["fetch"]);
  await net({ exec, env: {} }, { at: now + 30 }, "git", ["fetch"]);
  assert.equal(asked[2], 120000);
  assert.ok((asked[3] ?? 0) <= 30000 && (asked[3] ?? 0) >= 29000, String(asked[3]));
  deadline.at = now - 1;
  const late = await net(ctx, deadline, "git", ["fetch"]);
  assert.equal(late.code, 124);
  assert.equal(late.stderr, "git: not started, no time left for the network under the lock\n");
  assert.equal(asked.length, 4, "a call past the deadline was started");
});

test("past the ttl a write leaves the next writer's tree and lock alone", async (t) => {
  // The holder stalled past the ttl, and the next writer has cleared its lock and made the tree when it wakes.
  const dir = ownTree(t, "commit");
  const w = inTheWindow(() => {
    holdLock(dir);
    git(dir, "worktree", "add", "-q", "--detach", treePath(dir), "HEAD");
  });
  const r = await add(bare(dir), "New", { wrapExec: w.wrapExec });
  assert.ok(w.state.fired);
  assert.equal(r.code, 1);
  assert.equal(codeOf(r), "write-busy");
  assert.ok(fs.existsSync(path.join(treePath(dir), ".git")), "the next writer's tree went");
  assert.ok(fs.readFileSync(lockRun(dir), "utf8").includes(`pid: ${process.ppid}`));
  assert.equal(hasBranch(dir, "spec/idea-x"), false, "a write went on in another writer's tree");
});

test("a tree in the way that this write did not make is not taken for its own", async (t) => {
  const dir = ownTree(t, "commit");
  const w = inTheWindow(() => git(dir, "worktree", "add", "-q", "--detach", treePath(dir), "HEAD"));
  const r = await add(bare(dir), "New", { wrapExec: w.wrapExec });
  assert.ok(w.state.fired);
  assert.equal(r.code, 1);
  assert.equal(codeOf(r), "write-busy");
  assert.ok(fs.existsSync(path.join(treePath(dir), ".git")), "a tree this write did not make went");
  assert.equal(fs.existsSync(lockRun(dir)), false, "the lock outlives the write");
});

test("a write that lost the lock after making the tree leaves both", async (t) => {
  // The ttl passes while the write is in its tree: from then on the path and the lock may be the next writer's.
  const dir = ownTree(t, "commit");
  hook(dir, "post-checkout", `printf 'checkout: elsewhere\\npid: ${process.ppid}\\n' > "$(git rev-parse --git-common-dir)/../.ai/runtime/writes/lock/busy/run"\nexit 0\n`);
  const r = await add(bare(dir), "New");
  assert.ok(fs.existsSync(path.join(treePath(dir), ".git")), `the tree went without the lock: ${r.out}${r.err}`);
  assert.ok(fs.readFileSync(lockRun(dir), "utf8").includes(`pid: ${process.ppid}`));
});
