// A landing whose pull request conflicts with the staging branch (convention-test-layers, layer 2): `Landing.send` makes the
// direct merge in a temporary tree of origin's staging branch and stops there for the agent, a person's landing is refused
// instead, and `Landing.resolved` and `Landing.abort` check what the agent left. What the resolution commits and pushes is
// land-push.test.ts. Moved from task-land.test.ts and task-land-human.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { git } from "./kit.ts";
import { SENDS, configSet, conflicting, facts, landBase, landRun, landTree, refusal, rev, rewriteState, sendRun, shippedHead, taskFile } from "./land-kit.ts";
import type { LandRun } from "./land-kit.ts";
import { has, lacks } from "./promote-kit.ts";
import type { Landing } from "../src/core/task/land.ts";

const base = landBase("conflict");

test("a conflict stops for the agent in a temporary tree of origin's staging branch, and asked again it is the same stop", async (t) => {
  const dir = await base(t);
  const tree = landTree(dir);
  const stub = conflicting(dir);
  const before = rev(dir, "HEAD");
  const { r, l } = await sendRun(dir, "task ship", { stub });
  assert.equal(l.rc, 5);
  has(r.out(), `task ship: task/T-1 conflicts with staging; resolve in ${tree}:\n  ship.txt\n`);
  has(r.out(), "jig task land T-1 --resolved --note-file <file>");
  has(r.out(), "jig task land T-1 --abort gives up");
  assert.equal(git(tree, "rev-parse", "MERGE_HEAD").trim(), shippedHead(dir), "the merge is in progress in the tree, of the task's tip");
  assert.equal(git(tree, "rev-parse", "HEAD").trim(), rev(dir, "origin/staging"));
  assert.equal(fs.readFileSync(taskFile(dir, "land-conflicts"), "utf8"), "ship.txt\n");
  assert.equal(stub.mergeArgv, undefined);

  // The person's checkout is not touched.
  assert.equal(git(dir, "symbolic-ref", "--short", "HEAD").trim(), "task/T-1");
  assert.equal(rev(dir, "HEAD"), before);
  assert.equal(git(dir, "status", "--porcelain", "--untracked-files=no").trim(), "");
  assert.ok(!fs.existsSync(path.join(dir, ".git", "MERGE_HEAD")), "no merge in the person's checkout");

  // Asked again, the same stop: nothing is started over.
  const tip = git(tree, "rev-parse", "HEAD");
  const again = await sendRun(dir, "task land");
  assert.equal(again.l.rc, 5);
  has(again.r.out(), `task land: task/T-1 conflicts with staging; resolve in ${tree}:\n  ship.txt\n`);
  assert.equal(git(tree, "rev-parse", "HEAD"), tip);
});

test("a person's landing of a conflict is refused for the agent to resolve, and makes no tree and starts no merge", async (t) => {
  const dir = await base(t);
  const stub = conflicting(dir);
  const r = landRun(dir, { stub });
  r.forge.shipSends = SENDS;
  const said = await refusal(r.landing({ byHuman: true }).send("task land", "T-1", facts(), shippedHead(dir)));
  assert.equal(said.code, "conflict");
  assert.equal(said.message, "task land: the pull request conflicts with staging; the agent lands it: jig task land T-1, which merges it in a temporary tree and resolves the conflict");
  assert.ok(!fs.existsSync(landTree(dir)), "a person's landing must not make the temporary tree");
  assert.equal(stub.mergeArgv, undefined);
  assert.ok(!fs.existsSync(taskFile(dir, "land-conflicts")));
  assert.equal(git(dir, "worktree", "list").trim().split("\n").length, 1);
});

test("a person's landing while the agent is resolving a conflict is refused too, and the tree is left alone", async (t) => {
  const dir = await base(t);
  const tree = landTree(dir);
  await sendRun(dir, "task land");
  const r = landRun(dir, { stub: conflicting(dir) });
  r.forge.shipSends = SENDS;
  const said = await refusal(r.landing({ byHuman: true }).send("task land", "T-1", facts(), shippedHead(dir)));
  assert.deepEqual(said, { code: "conflict", message: `task land: T-1 conflicts with staging and the agent is resolving it in ${tree}; the agent lands it: jig task land T-1` });
  assert.ok(fs.existsSync(tree));
});

test("the tree is named by the physical path, whatever way git.worktree_root is spelled", async (t) => {
  const dir = await base(t);
  fs.mkdirSync(`${dir}.worktrees`, { recursive: true });
  // A symbolic link, else an NTFS junction, which needs no privilege ("junction" is ignored off Windows).
  fs.symlinkSync(`${dir}.worktrees`, `${dir}.link`, "junction");
  t.after(() => fs.rmSync(`${dir}.link`, { force: true }));
  configSet(dir, "git.worktree_root", `${dir}.link`);
  const { r } = await sendRun(dir, "task land");
  has(r.out(), `resolve in ${landTree(dir)}:`);
  lacks(r.out(), ".link");
});

test("under a git.branch_template of the project's own the stop names the task's real branch", async (t) => {
  const dir = await base(t);
  git(dir, "branch", "-q", "-m", "task/T-1", "wip/T-1");
  rewriteState(dir, (x) => x.replace(/^branch: task\/T-1$/m, "branch: wip/T-1"));
  configSet(dir, "git.branch_template", "wip/{id}");
  const { r } = await sendRun(dir, "task ship", { f: { branch: "wip/T-1" } });
  has(r.out(), "task ship: wip/T-1 conflicts with staging; resolve in");
  lacks(r.out(), "task/T-1");
});

// --- what the agent left in the tree ------------------------------------------------------------------------------------

/** A stop in the tree, and the landing that will resolve it. */
async function stopped(dir: string): Promise<{ r: LandRun; l: Landing; tree: string }> {
  await sendRun(dir, "task ship");
  const r = landRun(dir, { stub: conflicting(dir) });
  r.forge.shipSends = SENDS;
  return { r, l: r.landing(), tree: landTree(dir) };
}

const note = (dir: string): string => {
  fs.writeFileSync(`${dir}.note`, "note\n");
  return `${dir}.note`;
};

test("--resolved takes only a finished resolution: a path still unmerged is named, and so are conflict markers that were added", async (t) => {
  const dir = await base(t);
  const { l, tree } = await stopped(dir);
  const said = await refusal(l.resolved("task land", "T-1", facts(), shippedHead(dir), note(dir)));
  assert.equal(said.code, "failed");
  has(said.message, `task land: 1 path(s) in ${tree} are still unmerged or not added:\n  ship.txt\nResolve them and git add, then run again`);

  git(tree, "add", "ship.txt");
  const marked = await refusal(l.resolved("task land", "T-1", facts(), shippedHead(dir), note(dir)));
  has(marked.message, `task land: conflict markers left in ${tree}:`);
  has(marked.message, "ship.txt");
});

test("--resolved of a branch that moved since the merge started is refused, and --abort takes the tree away", async (t) => {
  const dir = await base(t);
  const { r, l, tree } = await stopped(dir);
  const moved = rev(dir, "main");
  const said = await refusal(l.resolved("task land", "T-1", facts(), moved, note(dir)));
  has(said.message, `task land: task/T-1 moved since the merge started (${shippedHead(dir)} -> ${moved})`);
  has(said.message, "run jig task land T-1 --abort, then land again");

  await l.abort("task land", "T-1");
  assert.equal(r.out(), `task land: ${tree} removed; nothing was sent\n`);
  assert.ok(!fs.existsSync(tree), "--abort removes the tree");
  assert.ok(!git(dir, "worktree", "list", "--porcelain").includes(".land-T-1"));
  assert.ok(!fs.existsSync(taskFile(dir, "land-conflicts")));
  const none = await refusal(landRun(dir).landing().resolved("task land", "T-1", facts(), shippedHead(dir), note(dir)));
  assert.equal(none.message, "task land: nothing to resolve: no landing in progress for T-1; run jig task land T-1");
});

test("--abort with no landing in progress says so", async (t) => {
  const dir = await base(t);
  const r = landRun(dir);
  await r.landing().abort("task land", "T-1");
  assert.equal(r.out(), "task land: no landing in progress for T-1\n");
});
