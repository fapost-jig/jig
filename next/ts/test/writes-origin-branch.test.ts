// What a write does with the branch and the base when origin and this clone disagree: a branch origin dropped or this clone
// lost, what a person has not pushed on their base, "pushed" said only when origin holds the tip, the edits a failed push left,
// a branch origin deleted that a person may hold, and what a refused write leaves of the tracking ref. Never a force.
// Moved from tests/writes.t.sh (task bash-tests-to-ts-7); rests on adr-20261104-a-write-goes-in-jigs-own-tree.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { ExecFn } from "../src/core/exec.ts";
import { cleanEnv, proc } from "./helpers.ts";
import { gitEnv, git } from "./task-helpers.ts";
import { ownTree, setLevel } from "./spec-json-helpers.ts";
import { treeGone } from "./owntree-fixture-helpers.ts";
import { add, bare, codeOf, hasBranch, mergedAndMovedOn, originRev, rev, run, withGh, writeOf } from "./writes-tree-helpers.ts";
import { breakPush, dropOnOrigin, localEpic, localHas, mendPush, openEpic, originHas, personCommit, squashedAndDeleted } from "./writes-history-helpers.ts";

const GONE = { tree: false, lock: false, worktrees: 1 };

test("after the branch was deleted on origin a new name is cut, and the old branch and its edits stay here", async (t) => {
  const rig = bare(ownTree(t, "push"));
  const { dir } = rig;
  await add(rig, "First");
  const old = rev(dir, "spec/idea-x");
  dropOnOrigin(dir, "spec/idea-x");
  const r = await add(rig, "Second");
  assert.equal(r.code, 0, r.err + r.out);
  assert.equal(writeOf(r).branch, "spec/idea-x-2");
  assert.equal(rev(dir, "spec/idea-x"), old);
  assert.equal(localHas(dir, "refs/remotes/origin/spec/idea-x"), "", "a ref origin no longer has stayed");
});

test("after a local branch was deleted it is recreated from origin's, and goes on from there", async (t) => {
  const rig = bare(ownTree(t, "push"));
  const { dir } = rig;
  await add(rig, "First");
  git(dir, "branch", "-q", "-D", "spec/idea-x");
  const r = await add(rig, "Second");
  assert.equal(r.code, 0, r.err + r.out);
  const w = writeOf(r);
  assert.equal(w.branch, "spec/idea-x");
  assert.equal(w.commits, 2);
});

test("a write never forces a push, resets hard, cleans or deletes a branch outright", async (t) => {
  const rig = bare(ownTree(t, "push"));
  const { dir } = rig;
  const calls: string[] = [];
  const wrapExec = (inner: ExecFn): ExecFn => (cmd, args, opts) => {
    calls.push(`${cmd} ${args.join(" ")}`);
    return inner(cmd, args, opts);
  };
  await run(rig, ["spec", "item", "add", "idea-x", "--phase", "2", "--text", "First", "--json"], { wrapExec });
  await run(rig, ["spec", "item", "add", "idea-x", "--phase", "2", "--text", "Second", "--json"], { wrapExec });
  assert.ok(calls.some((c) => / push /.test(` ${c} `)), "a push was made");
  for (const c of calls) {
    if (/ push /.test(` ${c} `)) assert.doesNotMatch(c, /--force|--force-with-lease| -f /, c);
    assert.doesNotMatch(c, /reset --hard| clean | branch -D | branch --delete --force/, c);
  }
  // And the code that makes the calls has none of them either.
  const sources = ["core/owntree/owntree.ts", "core/owntree/writes.ts", "core/owntree/lock.ts", "core/owntree/record.ts"].map((f) => fs.readFileSync(path.join(import.meta.dirname, "..", "src", f), "utf8")).join("\n");
  assert.doesNotMatch(sources, /push.*--force|reset", "--hard|"clean"|"branch", "-D"/);
  assert.equal(hasBranch(dir, "spec/idea-x"), true);
});

test("a write leaves out what a person has not pushed on their base", async (t) => {
  const rig = bare(ownTree(t, "push"));
  const { dir } = rig;
  const base = rev(dir, "origin/main");
  personCommit(dir, "unpushed on main");
  const r = await add(rig, "New");
  assert.equal(r.code, 0, r.err + r.out);
  assert.equal(writeOf(r).commits, 1);
  assert.equal(rev(dir, "spec/idea-x^"), base);
  assert.equal(git(path.join(dir, "origin.git"), "rev-list", "--count", "main..spec/idea-x").trim(), "1");
  assert.equal(JSON.parse((await run(rig, ["writes", "--json"])).out).data.writes[0].commits, 1);
});

test("a write is not held up by a base that diverged here", async (t) => {
  const rig = bare(ownTree(t, "commit"));
  const { dir } = rig;
  const other = path.join(path.dirname(dir), `${path.basename(dir)}.other`);
  t.after(() => fs.rmSync(other, { recursive: true, force: true }));
  git(dir, "worktree", "add", "-q", "--detach", other, "HEAD");
  fs.writeFileSync(path.join(other, "theirs.txt"), "theirs\n");
  git(other, "add", "theirs.txt");
  git(other, "commit", "-q", "-m", "theirs");
  git(other, "push", "-q", "origin", "HEAD:refs/heads/main");
  git(dir, "fetch", "-q", "origin");
  personCommit(dir, "unpushed on main");
  const r = await add(rig, "New");
  assert.equal(r.code, 0, r.err + r.out);
  assert.equal(rev(dir, "spec/idea-x^"), rev(dir, "origin/main"));
});

test("a write says pushed only when origin holds the tip: after a failed push, and once a lower level did not push", async (t) => {
  const rig = bare(ownTree(t, "push"));
  const { dir } = rig;
  let r = await add(rig, "First");
  assert.equal(writeOf(r).pushed, true);
  breakPush(dir);
  r = await add(rig, "Second");
  assert.equal(r.code, 0, r.err + r.out);
  assert.equal(writeOf(r).pushed, false);
  assert.ok(r.out.includes("git push failed"), r.out);
  assert.equal(JSON.parse((await run(rig, ["writes", "--json"])).out).data.writes[0].pushed, false);
  assert.ok((await run(rig, ["writes"])).out.includes("not pushed"));
  mendPush(dir);
  r = await run(rig, ["writes", "ship", "spec:idea-x", "--json"]);
  assert.equal(JSON.parse(r.out).data.write.pushed, true);
  assert.ok((await run(rig, ["writes"])).out.includes("pushed, no pull request"));
  // At a lower level the tip stays here, and the answer says so, in the write and in the list.
  setLevel(dir, "commit");
  r = await add(rig, "Third");
  assert.equal(r.code, 0, r.err + r.out);
  assert.equal(writeOf(r).pushed, false);
  assert.equal(JSON.parse((await run(rig, ["writes", "--json"])).out).data.writes[0].pushed, false);
});

test("a refused write keeps the tracking ref, so the next write sees what the first did; the commit prunes it", async (t) => {
  const rig = bare(ownTree(t, "push"));
  const { dir } = rig;
  git(dir, "switch", "-q", "-c", "spec/idea-x");
  fs.writeFileSync(path.join(dir, "shipped.txt"), "shipped\n");
  git(dir, "add", "shipped.txt");
  git(dir, "commit", "-q", "-m", "shipped");
  git(dir, "push", "-q", "origin", "spec/idea-x");
  git(dir, "switch", "-q", "main");
  dropOnOrigin(dir, "spec/idea-x");
  const stale = rev(dir, "refs/remotes/origin/spec/idea-x");
  let r = await run(rig, ["spec", "item", "add", "idea-x", "--phase", "9", "--text", "Nowhere", "--json"]);
  assert.equal(r.code, 1);
  assert.equal(rev(dir, "refs/remotes/origin/spec/idea-x"), stale);
  r = await add(rig, "New");
  assert.equal(r.code, 0, r.err + r.out);
  assert.equal(writeOf(r).branch, "spec/idea-x-2");
  // At the commit, what `fetch --prune` would have done is done.
  assert.equal(localHas(dir, "refs/remotes/origin/spec/idea-x"), "");
  assert.equal(rev(dir, "spec/idea-x"), stale);
});

test("a clone with no origin says nothing of a push when a person's commits are in the way", async (t) => {
  const rig = bare(ownTree(t, "commit"));
  const { dir } = rig;
  git(dir, "remote", "remove", "origin");
  git(dir, "switch", "-q", "-c", "spec/idea-x");
  fs.writeFileSync(path.join(dir, "wip.txt"), "wip\n");
  git(dir, "add", "wip.txt");
  git(dir, "commit", "-q", "-m", "my unfinished wip");
  git(dir, "switch", "-q", "main");
  const r = await add(rig, "New");
  assert.equal(r.code, 1);
  assert.equal(codeOf(r), "branch-has-other-commits");
  assert.ok(r.out.includes("merge them yourself"), r.out);
  assert.ok(!r.out.includes("push"), r.out);
});

test("a branch origin deleted is not taken for one it holds, and nor is an epic for a base it has", async (t) => {
  const rig = bare(ownTree(t, "push"));
  const { dir } = rig;
  git(dir, "switch", "-q", "-c", "wip");
  fs.writeFileSync(path.join(dir, "secret.txt"), "secret wip\n");
  git(dir, "add", "secret.txt");
  git(dir, "commit", "-q", "-m", "secret wip");
  git(dir, "push", "-q", "origin", "wip");
  git(dir, "switch", "-q", "main");
  git(dir, "branch", "-q", "spec/idea-x", "wip");
  // Deleted on origin, by a forge's button: this clone still has origin/wip.
  dropOnOrigin(dir, "wip");
  let r = await add(rig, "New");
  assert.equal(r.code, 1);
  assert.equal(codeOf(r), "branch-has-other-commits");
  assert.equal(originHas(dir, "refs/heads/spec/idea-x"), "");
  assert.equal(originHas(dir, "refs/heads/wip"), "");
  // An epic origin deleted: the base is not there for the write to go into.
  const second = bare(ownTree(t, "push"));
  openEpic(t, second.dir);
  dropOnOrigin(second.dir, "epic/idea-x");
  r = await add(second, "New");
  assert.equal(r.code, 1);
  assert.equal(codeOf(r), "base-not-on-origin");
  assert.ok(r.out.includes("epic/idea-x is not on origin"), r.out);
  assert.equal(originHas(second.dir, "refs/heads/spec/idea-x"), "");
  assert.deepEqual(treeGone(second.dir), GONE);
});

test("a write refuses to carry out a base origin does not have, and writes nothing", async (t) => {
  const rig = bare(ownTree(t, "push"));
  const { dir } = rig;
  localEpic(dir);
  const r = await add(rig, "New");
  assert.equal(r.code, 1);
  assert.equal(codeOf(r), "base-not-on-origin");
  assert.ok(r.out.includes("epic/idea-x is not on origin"), r.out);
  assert.equal(localHas(dir, "refs/heads/spec/idea-x"), "");
  assert.equal(originHas(dir, "refs/heads/spec/idea-x"), "");
  assert.equal(fs.existsSync(path.join(dir, ".ai/runtime/writes/spec-idea-x")), false, "a refused write left a record");
  assert.deepEqual(treeGone(dir), GONE);
});

test("at commit a write commits on a base origin does not have, and ship refuses to send it", async (t) => {
  const rig = bare(ownTree(t, "commit"));
  const { dir } = rig;
  localEpic(dir);
  let r = await add(rig, "New");
  assert.equal(r.code, 0, r.err + r.out);
  const w = writeOf(r);
  assert.equal(w.base, "epic/idea-x");
  assert.equal(w.pushed, false);
  setLevel(dir, "push");
  r = await run(rig, ["writes", "ship", "spec:idea-x", "--json"]);
  assert.equal(r.code, 1);
  assert.equal(codeOf(r), "base-not-on-origin");
  assert.equal(originHas(dir, "refs/heads/spec/idea-x"), "");
});

test("a write refuses to strand edits that never reached origin above a branch origin dropped, and goes on from a branch moved aside", async (t) => {
  const rig = bare(ownTree(t, "push"));
  const { dir } = rig;
  await add(rig, "First");
  breakPush(dir);
  await add(rig, "Second");
  mendPush(dir);
  dropOnOrigin(dir, "spec/idea-x");
  const second = rev(dir, "spec/idea-x");
  let r = await add(rig, "Third");
  assert.equal(r.code, 1);
  assert.equal(codeOf(r), "write-still-waits");
  assert.ok(r.out.includes("spec/idea-x has 1 edit(s) that never reached origin, above edits origin no longer has"), r.out);
  assert.equal(rev(dir, "spec/idea-x"), second);
  assert.equal(localHas(dir, "refs/heads/spec/idea-x-2"), "");
  assert.ok((await run(rig, ["writes"])).out.includes("spec:idea-x  spec/idea-x -> main"));
  assert.deepEqual(treeGone(dir), GONE);
  // Moved to a branch of the person's own, the next edit goes on.
  git(dir, "branch", "-m", "spec/idea-x", "kept");
  r = await add(rig, "Third");
  assert.equal(r.code, 0, r.err + r.out);
  assert.equal(writeOf(r).commits, 1);
  assert.equal(rev(dir, "kept"), second);
});

test("the record says origin held a branch it dropped, after a prune and a failed push", async (t) => {
  // The last push failed, so the record says pushed: 0, and `fetch --prune` took the tracking ref: only the record's `sent`
  // says origin ever held the branch.
  const rig = bare(ownTree(t, "push"));
  const { dir } = rig;
  await add(rig, "First");
  breakPush(dir);
  let r = await add(rig, "Second");
  assert.equal(writeOf(r).pushed, false);
  mendPush(dir);
  dropOnOrigin(dir, "spec/idea-x");
  git(dir, "fetch", "-q", "--prune", "origin");
  assert.equal(localHas(dir, "refs/remotes/origin/spec/idea-x"), "");
  const second = rev(dir, "spec/idea-x");
  r = await add(rig, "Third");
  assert.equal(r.code, 1);
  assert.equal(codeOf(r), "write-still-waits");
  assert.ok(r.out.includes("spec/idea-x has 1 edit(s) that never reached origin, above edits origin no longer has"), r.out);
  assert.equal(rev(dir, "spec/idea-x"), second);
  assert.equal(originHas(dir, "refs/heads/spec/idea-x"), "");
  r = await run(rig, ["writes", "ship", "spec:idea-x", "--json"]);
  assert.equal(r.code, 1);
  assert.equal(codeOf(r), "write-still-waits");
  assert.equal(originHas(dir, "refs/heads/spec/idea-x"), "");
  assert.deepEqual(treeGone(dir), GONE);
});

test("after a merge and a prune a write goes on top of an edit whose push failed, and pushes both", async (t) => {
  // What the record says origin held is in the base: the branch was merged and deleted, not dropped, and the edit above it
  // still waits to go out.
  const rig = bare(ownTree(t, "push"));
  const { dir } = rig;
  await mergedAndMovedOn(rig);
  dropOnOrigin(dir, "spec/idea-x");
  git(dir, "fetch", "-q", "--prune", "origin");
  breakPush(dir);
  let r = await add(rig, "Second");
  assert.equal(r.code, 0, r.err + r.out);
  assert.equal(writeOf(r).pushed, false);
  mendPush(dir);
  r = await add(rig, "Third");
  assert.equal(r.code, 0, r.err + r.out);
  const w = writeOf(r);
  assert.equal(w.branch, "spec/idea-x");
  assert.equal(w.commits, 2);
  assert.equal(w.pushed, true);
});

test("a write whose first push failed goes on top of it and pushes both", async (t) => {
  const rig = bare(ownTree(t, "push"));
  const { dir } = rig;
  breakPush(dir);
  let r = await add(rig, "First");
  assert.equal(r.code, 0, r.err + r.out);
  assert.equal(writeOf(r).pushed, false);
  mendPush(dir);
  r = await add(rig, "Second");
  assert.equal(r.code, 0, r.err + r.out);
  const w = writeOf(r);
  assert.equal(w.branch, "spec/idea-x");
  assert.equal(w.commits, 2);
  assert.equal(w.pushed, true);
  assert.equal(originRev(dir, "spec/idea-x"), rev(dir, "spec/idea-x"));
});

test("a branch a session pushed, squash-merged and pruned from origin is no person's commit: a new name is cut", async (t) => {
  const rig = withGh(ownTree(t, "push"));
  const { dir } = rig;
  git(dir, "switch", "-q", "-c", "spec/idea-x");
  fs.appendFileSync(path.join(dir, ".ai/specs/idea-x/roadmap.md"), "- [ ] From a session\n");
  git(dir, "commit", "-q", "-am", "from a session");
  git(dir, "push", "-q", "origin", "spec/idea-x");
  git(dir, "switch", "-q", "main");
  const old = rev(dir, "spec/idea-x");
  squashedAndDeleted(t, dir, "spec/idea-x");
  git(dir, "fetch", "-q", "--prune", "origin");
  const r = await add(rig, "New");
  assert.equal(r.code, 0, r.err + r.out);
  assert.equal(writeOf(r).branch, "spec/idea-x-2");
  assert.equal(rev(dir, "spec/idea-x"), old);
  assert.equal(originHas(dir, "refs/heads/spec/idea-x"), "");
});

test("a person's commit is refused whatever the number of branches origin has", async (t) => {
  const rig = bare(ownTree(t, "push"));
  const { dir } = rig;
  const main = rev(dir, "main");
  // More branch names than a Windows command line holds as arguments.
  let refs = "";
  for (let i = 0; i < 2000; i++) refs += `create refs/heads/many/branch-${String(i).padStart(4, "0")} ${main}\n`;
  const u = proc("git", ["update-ref", "--stdin"], { cwd: path.join(dir, "origin.git"), env: cleanEnv(gitEnv(dir)), input: refs });
  assert.equal(u.code, 0, u.stderr);
  git(dir, "switch", "-q", "-c", "spec/idea-x");
  fs.writeFileSync(path.join(dir, "wip.txt"), "wip\n");
  git(dir, "add", "wip.txt");
  git(dir, "commit", "-q", "-m", "my unfinished wip");
  git(dir, "switch", "-q", "main");
  const r = await add(rig, "New");
  assert.equal(r.code, 1);
  assert.equal(codeOf(r), "branch-has-other-commits");
  assert.equal(originHas(dir, "refs/heads/spec/idea-x"), "");
  assert.equal(recordExists(dir), false);
});

function recordExists(dir: string): boolean {
  return fs.existsSync(path.join(dir, ".ai/runtime/writes/spec-idea-x"));
}
