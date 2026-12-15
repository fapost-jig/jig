// The branch a write in Jig's own tree goes on and the tree it makes it in: a checkout (this one or another worktree) that has
// the branch is refused and not moved, a branch that diverged from origin is refused, a push from another clone is taken on
// board, a commit a hook refuses leaves nothing waiting (and an earlier edit where it was), a tree a killed write left is
// cleared by the next write and by housekeeping (whole, or gone while git still has it), a worktree whose directory is
// away is kept, a running write's tree is left, and the clone's tree and records are shared by a linked worktree, a
// separate git directory, a submodule and the worktrees of a bare repository.
// Moved from tests/writes.t.sh (task bash-tests-to-ts-7); rests on adr-20261104-a-write-goes-in-jigs-own-tree.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { commitAll } from "./fixture-helpers.ts";
import { snapshot, treeGone } from "./owntree-fixture-helpers.ts";
import { git, jig } from "./task-helpers.ts";
import { ownTree, revisionOf, setLevel } from "./spec-json-helpers.ts";
import { tmpDir } from "./helpers.ts";
import { DEAD_PID, add, bare, codeOf, hasBranch, hook, holdLock, lockRun, otherClone, originRev, rev, run, sibling, treePath, writeOf } from "./writes-tree-helpers.ts";

const GONE = { tree: false, lock: false, worktrees: 1 };

test("a checkout on the branch is refused and not moved", async (t) => {
  const dir = ownTree(t, "commit");
  git(dir, "switch", "-q", "-c", "spec/idea-x");
  fs.appendFileSync(path.join(dir, ".ai/specs/idea-x/spec.md"), "mine\n");
  const before = snapshot(dir);
  const tip = rev(dir, "spec/idea-x");
  const r = await add(bare(dir), "New");
  assert.equal(r.code, 1);
  assert.equal(codeOf(r), "branch-checked-out");
  assert.ok(r.out.includes(path.basename(dir)), r.out);
  assert.deepEqual(snapshot(dir), before);
  assert.equal(rev(dir, "spec/idea-x"), tip);
  assert.deepEqual(treeGone(dir), GONE);
});

test("another worktree on the branch is refused too, and named", async (t) => {
  const dir = ownTree(t, "commit");
  git(dir, "branch", "spec/idea-x");
  git(dir, "worktree", "add", "-q", sibling(t, "elsewhere"), "spec/idea-x");
  const r = await add(bare(dir), "New");
  assert.equal(r.code, 1);
  assert.equal(codeOf(r), "branch-checked-out");
  assert.ok(r.out.includes("elsewhere"), r.out);
});

test("a branch that diverged from origin is refused and left as it is; a push from another clone is taken on board", async (t) => {
  const dir = ownTree(t, "push");
  await add(bare(dir), "First");
  const other = otherClone(t, dir);
  git(other, "switch", "-q", "spec/idea-x");
  git(other, "commit", "-q", "--allow-empty", "-m", "theirs");
  git(other, "push", "-q", "origin", "spec/idea-x");
  // Taken on board: nothing here that origin lacks.
  let r = await add(bare(dir), "Second");
  assert.equal(r.code, 0, r.err + r.out);
  assert.ok(git(dir, "log", "--format=%s", "spec/idea-x").includes("theirs"));
  assert.equal(writeOf(r).pushed, true);
  // And now a commit here that origin does not have, beside another push there.
  git(other, "pull", "-q", "origin", "spec/idea-x");
  git(other, "commit", "-q", "--allow-empty", "-m", "theirs again");
  git(other, "push", "-q", "origin", "spec/idea-x");
  const mine = git(dir, "commit-tree", "-p", "spec/idea-x", "-m", "mine", "spec/idea-x^{tree}").trim();
  git(dir, "update-ref", "refs/heads/spec/idea-x", mine);
  r = await add(bare(dir), "Third");
  assert.equal(r.code, 1);
  assert.equal(codeOf(r), "branch-diverged");
  assert.equal(rev(dir, "spec/idea-x"), mine);
});

test("a commit a hook refuses leaves nothing waiting, and an earlier edit where it was", async (t) => {
  const dir = ownTree(t, "commit");
  // A hook in the project's own hooks directory, which a tree runs like any checkout.
  const file = hook(dir, "pre-commit", "echo needs-node-modules >&2\nexit 1\n");
  let r = await add(bare(dir), "New");
  assert.equal(r.code, 1);
  assert.equal(codeOf(r), "commit-refused");
  assert.ok(r.out.includes("needs-node-modules"), r.out);
  assert.equal(git(dir, "rev-list", "--count", "main..spec/idea-x").trim(), "0");
  assert.ok((await run(bare(dir), ["writes", "--json"])).out.includes('"writes":[]'));
  assert.deepEqual(treeGone(dir), GONE);

  fs.rmSync(file);
  assert.equal((await add(bare(dir), "First")).code, 0);
  const tip = rev(dir, "spec/idea-x");
  hook(dir, "pre-commit", "echo needs-node-modules >&2\nexit 1\n");
  r = await add(bare(dir), "Second");
  assert.equal(r.code, 1);
  assert.equal(codeOf(r), "commit-refused");
  // This edit is not committed; the one before it still waits where it was.
  assert.equal(rev(dir, "spec/idea-x"), tip);
  assert.ok((await run(bare(dir), ["writes", "--json"])).out.includes('"branch":"spec/idea-x"'));
  assert.deepEqual(treeGone(dir), GONE);
});

test("a tree a killed write left is cleared by the next write", async (t) => {
  const dir = ownTree(t, "commit");
  fs.mkdirSync(path.join(dir, ".git/jig"), { recursive: true });
  git(dir, "worktree", "add", "-q", "--detach", treePath(dir), "HEAD");
  fs.appendFileSync(path.join(treePath(dir), ".ai/specs/idea-x/spec.md"), "dirt\n");
  const r = await add(bare(dir), "New");
  assert.equal(r.code, 0, r.err + r.out);
  assert.deepEqual(treeGone(dir), GONE);
});

test("housekeeping clears a tree a killed write left, and the branch it held is free again", async (t) => {
  const dir = ownTree(t, "commit");
  fs.mkdirSync(path.join(dir, ".git/jig"), { recursive: true });
  git(dir, "worktree", "add", "-q", "-b", "spec/idea-x", treePath(dir), "HEAD");
  await run(bare(dir), ["housekeeping"]);
  assert.deepEqual(treeGone(dir), GONE);
  git(dir, "switch", "-q", "spec/idea-x");
  assert.equal(git(dir, "symbolic-ref", "--short", "HEAD").trim(), "spec/idea-x");
});

test("a write and housekeeping get past their own tree that is gone and still registered", async (t) => {
  const dir = ownTree(t, "commit");
  fs.mkdirSync(path.join(dir, ".git/jig"), { recursive: true });
  git(dir, "worktree", "add", "-q", "--detach", treePath(dir), "HEAD");
  fs.rmSync(treePath(dir), { recursive: true, force: true });
  const r = await add(bare(dir), "New");
  assert.equal(r.code, 0, r.err + r.out);
  assert.deepEqual(treeGone(dir), GONE);

  const next = ownTree(t, "commit");
  fs.mkdirSync(path.join(next, ".git/jig"), { recursive: true });
  git(next, "worktree", "add", "-q", "-b", "spec/idea-x", treePath(next), "HEAD");
  fs.rmSync(treePath(next), { recursive: true, force: true });
  await run(bare(next), ["housekeeping"]);
  assert.deepEqual(treeGone(next), GONE);
});

test("a write and housekeeping keep a worktree whose directory is away", async (t) => {
  // An unmounted volume, a folder being renamed: nothing was removed by anybody.
  const dir = ownTree(t, "commit");
  const away = sibling(t, "away");
  git(dir, "worktree", "add", "-q", "-b", "task/away", away, "HEAD");
  const elsewhere = sibling(t, "elsewhere");
  fs.renameSync(away, elsewhere);
  const r = await add(bare(dir), "New");
  assert.equal(r.code, 0, r.err + r.out);
  await run(bare(dir), ["housekeeping"]);
  assert.equal(git(dir, "worktree", "list", "--porcelain").split("\n").filter((l) => l.startsWith("worktree ")).length, 2);
  fs.renameSync(elsewhere, away);
  assert.equal(git(away, "symbolic-ref", "--short", "HEAD").trim(), "task/away");
  assert.throws(() => git(dir, "switch", "-q", "task/away"), "the branch of a worktree that was away came free");
});

test("housekeeping leaves the tree of a running write", async (t) => {
  const dir = ownTree(t, "commit");
  fs.mkdirSync(path.join(dir, ".git/jig"), { recursive: true });
  git(dir, "worktree", "add", "-q", "--detach", treePath(dir), "HEAD");
  holdLock(dir);
  await run(bare(dir), ["housekeeping"]);
  assert.ok(fs.existsSync(treePath(dir)));
  assert.ok(fs.existsSync(lockRun(dir)));
});

test("writes from a linked worktree share the clone's tree and records", async (t) => {
  const dir = ownTree(t, "commit");
  const wt = sibling(t, "wt");
  git(dir, "worktree", "add", "-q", "-b", "task/other", wt, "HEAD");
  const r = await jig(wt, ["spec", "item", "add", "idea-x", "--phase", "2", "--text", "New", "--json"]);
  assert.equal(r.code, 0, r.err + r.out);
  assert.ok(fs.existsSync(path.join(dir, ".ai/runtime/writes/spec-idea-x")));
  assert.equal(git(dir, "rev-list", "--count", "main..spec/idea-x").trim(), "1");
  assert.equal(fs.existsSync(treePath(dir)), false);
  assert.ok((await jig(dir, ["writes"])).out.includes("spec:idea-x  spec/idea-x -> main"));
});

// --- a clone whose git directory is not named .git ---------------------------------------------------------------

/** `_w_odd_doc`: a proposed document, committed, for a knowledge decision to go on. */
function oddDoc(dir: string): void {
  fs.mkdirSync(path.join(dir, ".ai/knowledge/features"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, ".ai/knowledge/features/alpha.md"),
    '---\nid: feature-alpha\ntype: feature\nstatus: proposed\ndomains: [one]\npaths: ["src/**"]\nsummary: "Alpha."\n---\n# Alpha\n',
  );
  commitAll(dir, "a proposal");
}

/** `_w_odd_decide`: a knowledge decision against the revision a read just gave, once a write has raised it. */
async function oddDecide(dir: string): Promise<void> {
  assert.equal((await add(bare(dir), "First")).code, 0);
  const r = await jig(dir, ["knowledge", "accept", "feature-alpha", "--revision", String(await revisionOf(dir)), "--json"]);
  assert.equal(r.code, 0, r.err + r.out);
  assert.ok(r.out.includes('"committed":true'), r.out);
  assert.match(git(dir, "show", `${rev(dir, "knowledge/decisions")}:.ai/knowledge/features/alpha.md`), /^status: active$/m);
}

/** `_w_odd_shares <other-checkout>`: this checkout's write is seen from the other, its revision is the other's, and a running write there holds this one off. */
async function oddShares(dir: string, other: string): Promise<void> {
  await oddDecide(dir);
  assert.equal(await revisionOf(dir), await revisionOf(other));
  assert.ok((await jig(other, ["writes"])).out.includes("knowledge  knowledge/decisions -> main"));
  const common = path.resolve(dir, git(dir, "rev-parse", "--git-common-dir").trim());
  const lock = path.join(common, "jig/writes/lock/busy");
  fs.mkdirSync(lock, { recursive: true });
  git(dir, "worktree", "add", "-q", "--detach", path.join(common, "jig/tree"), "HEAD");
  fs.writeFileSync(path.join(lock, "run"), `checkout: elsewhere\npid: ${process.ppid}\n`);
  const r = await jig(other, ["spec", "item", "add", "idea-x", "--phase", "2", "--text", "Held off", "--json"]);
  assert.equal(r.code, 1);
  assert.equal(codeOf(r), "write-busy");
  assert.ok(fs.existsSync(path.join(common, "jig/tree/.git")), "a second writer swept a live tree");
  assert.ok(fs.existsSync(path.join(lock, "run")), "a second writer took the lock");
}

test("writes work with a separate git directory", async (t) => {
  const dir = ownTree(t, "commit");
  oddDoc(dir);
  git(dir, "push", "-q", "origin", "main");
  git(dir, "init", "-q", `--separate-git-dir=${sibling(t, "gitdir")}`);
  const wt = sibling(t, "wt");
  git(dir, "worktree", "add", "-q", "-b", "task/other", wt, "HEAD");
  setLevel(wt, "commit");
  await oddShares(dir, wt);
});

test("writes work in a submodule", async (t) => {
  const sub = ownTree(t, "commit");
  oddDoc(sub);
  const sup = sibling(t, "super");
  fs.mkdirSync(sup);
  git(sup, "init", "-q", "-b", "main", ".");
  git(sup, "commit", "-q", "--allow-empty", "-m", "the superproject");
  git(sup, "-c", "protocol.file.allow=always", "submodule", "--quiet", "add", sub, "sub");
  const inside = path.join(sup, "sub");
  setLevel(inside, "commit");
  await oddDecide(inside);
  const common = path.resolve(inside, git(inside, "rev-parse", "--git-common-dir").trim());
  assert.equal(fs.existsSync(path.join(common, "jig/tree")), false, "the tree outlives the write");
});

test("writes work in the worktrees of a bare repository", async (t) => {
  const dir = ownTree(t, "commit");
  oddDoc(dir);
  const bareRepo = sibling(t, "bare");
  git(dir, "clone", "-q", "--bare", ".", bareRepo);
  const one = sibling(t, "one");
  const two = sibling(t, "two");
  git(bareRepo, "worktree", "add", "-q", one, "main");
  git(bareRepo, "worktree", "add", "-q", "-b", "task/other", two, "main");
  setLevel(one, "commit");
  setLevel(two, "commit");
  await oddShares(one, two);
});
