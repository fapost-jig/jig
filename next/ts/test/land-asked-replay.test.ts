// A resolution already known, at git level `pr` (convention-test-layers, layer 2;
// adr-20261225-the-agent-lands-below-merge-at-the-persons-word): it goes to staging again without a question only while the
// change it makes there is the one the person agreed to. One they never saw stops for them, however git came to know it:
// committed by hand in the temporary tree, or kept from another merge. One sent at `merge` is land-asked-known.test.ts,
// staging moving with no new conflict land-asked-moved.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { conflicting, landBase, landTree, localSet, remoteRef, resolve, resolvedRun, sendRun, shippedHead } from "./land-kit.ts";
import { Hist, has } from "./promote-kit.ts";
import { git, writeFile } from "./kit.ts";

const base = landBase("conflict");
const STAGING = "refs/heads/staging";
const RERERE = ["-c", "rerere.enabled=true", "-c", "rerere.autoUpdate=true"];
const AGAIN = "ship change\nstaging changed again\n";

/** Origin's staging branch moves on: another task writes `files`. */
function moves(dir: string, files: Record<string, string>): string {
  new Hist("fixture").commit("staging", "staging: another task's work", files).apply(dir);
  return remoteRef(dir, STAGING);
}

test("a resolution the agent committed in the tree after the word was given is not sent: the word was for another", async (t) => {
  const dir = await base(t);
  localSet(dir, "agent.git_staging", "pr");
  const stub = conflicting(dir);
  await sendRun(dir, "task land", { stub, asked: "land it" });
  const note = resolve(dir);
  const moved = moves(dir, { "ship.txt": "staging changed again\n" });
  assert.equal((await resolvedRun(dir, stub, note, {}, "yes")).rc, 5);
  const tree = landTree(dir);
  writeFile(tree, "ship.txt", AGAIN);
  git(tree, "add", "ship.txt");
  git(tree, ...RERERE, "commit", "-q", "-m", "by hand");
  const again = await sendRun(dir, "task land", { stub, asked: "land it" });
  assert.equal(again.l.rc, 5, again.r.out());
  assert.equal(remoteRef(dir, STAGING), moved);
});

test("staging moves into a conflict git resolves from another merge: the push waits for the person all the same", async (t) => {
  const dir = await base(t);
  localSet(dir, "agent.git_staging", "pr");
  const stub = conflicting(dir);
  await sendRun(dir, "task land", { stub, asked: "land it" });
  const note = resolve(dir);
  const moved = moves(dir, { "ship.txt": "staging changed again\n" });
  // The same conflict, met and resolved before in a tree of the agent's own.
  const other = `${dir}.worktrees/other`;
  git(dir, "fetch", "-q", "origin");
  git(dir, "worktree", "add", "-q", "--detach", other, "origin/staging");
  assert.throws(() => git(other, ...RERERE, "merge", "--no-ff", "--no-commit", shippedHead(dir)));
  writeFile(other, "ship.txt", AGAIN);
  git(other, "add", "ship.txt");
  git(other, ...RERERE, "commit", "-q", "-m", "another merge");
  const r = await resolvedRun(dir, stub, note, {}, "yes");
  assert.equal(r.rc, 5, r.r.out());
  has(r.r.out(), "staging moved while landing; what git made of the earlier resolution there is not what the person agreed to:\n");
  has(r.r.out(), "--resolved --note-file <file> --asked");
  assert.equal(remoteRef(dir, STAGING), moved);
});
