// What `jig task ship` stages for itself (convention-test-layers, layer 2): with nothing staged the earlier commit ships and the tracked
// changes are staged, but never a new file or a path of the workspace; inputs in a subdirectory, outside the tree or through a link to
// it are not new files; a new file refuses naming it. Moved from task-ship-git.test.ts.
// The behaviour rests on adr-20261029-task-ship-stages-tracked-changes-and-refuses-new-files.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { git, writeFile } from "./kit.ts";
import { landBase, localSet } from "./land-kit.ts";
import { has, lacks } from "./promote-kit.ts";
import { headOf, commitPhase, refusedCommit, sentNothing } from "./ship-kit.ts";

const direct = landBase("direct");

test("with nothing staged the ship goes on from the earlier commit and stages what is tracked, but never a new file or a workspace path, and a new file refuses naming it", async (t) => {
  const dir = await direct(t);
  localSet(dir, "agent.git", "push");
  git(dir, "commit", "-q", "-m", "committed by an earlier run");
  const earlier = headOf(dir);

  // An empty index with a clean tree: the earlier commit is what ships.
  let run = await commitPhase(t, dir);
  has(run.out(), "nothing staged; no commit");
  assert.equal(headOf(dir), earlier);

  // A tracked change nobody staged is staged by the ship; the message file stays untracked.
  fs.appendFileSync(path.join(dir, "ship.txt"), "the line the agent forgot to stage\n");
  run = await commitPhase(t, dir);
  has(run.out(), "nothing was staged; staged the tracked changes:");
  has(run.out(), "ship.txt");
  has(run.out(), "committed ");
  assert.equal(git(dir, "status", "--porcelain", "--", "ship.txt"), "");
  has(git(dir, "show", "HEAD:ship.txt"), "the line the agent forgot to stage");
  has(git(dir, "status", "--porcelain", "--", "msg.txt"), "?? msg.txt");

  // Inputs in a subdirectory, outside the tree and through a link to the tree are not new files; a tracked file under the
  // workspace is never staged.
  fs.rmSync(path.join(dir, "msg.txt"));
  writeFile(dir, "notes/body.txt", "Body of the pull request.\n");
  const outside = `${dir}.empty`;
  writeFile(outside, "msg.txt", "Ship T-1\n\nMessage kept outside the tree.\n");
  writeFile(dir, ".ai/workspace/kept.md", "workspace note\n");
  git(dir, "add", "-f", ".ai/workspace/kept.md");
  git(dir, "commit", "-q", "-m", "a tracked file under the workspace");
  fs.appendFileSync(path.join(dir, ".ai", "workspace", "kept.md"), "edited later\n");
  fs.appendFileSync(path.join(dir, "ship.txt"), "another forgotten line\n");
  run = await commitPhase(t, dir, "--message-file", path.join(outside, "msg.txt"), "--body-file", "notes/body.txt");
  lacks(run.err(), "are not tracked by git");
  has(run.out(), "nothing was staged; staged the tracked changes:");
  assert.equal(git(dir, "status", "--porcelain", "--", "ship.txt"), "");
  lacks(git(dir, "show", "--name-only", "--format=", "HEAD"), ".ai/workspace");
  has(git(dir, "status", "--porcelain", "--", ".ai/workspace/kept.md"), " M .ai/workspace/kept.md");
  has(git(dir, "status", "--porcelain", "--", "notes/body.txt"), "?? notes/");

  // The message file given by a path that reaches the tree through a link (macOS's /var is one) is the same file.
  writeFile(dir, "msg.txt", "Ship T-1\n\nBody.\n");
  fs.rmSync(path.join(dir, "notes"), { recursive: true });
  const alias = `${dir}.link`;
  fs.symlinkSync(dir, alias, "junction");
  t.after(() => fs.rmSync(alias, { recursive: true, force: true }));
  fs.appendFileSync(path.join(dir, "ship.txt"), "a third forgotten line\n");
  run = await commitPhase(t, dir, "--message-file", path.join(alias, "msg.txt"));
  lacks(run.err(), "are not tracked by git");
  has(run.out(), "committed ");

  // A new file with nothing staged: refused, naming it and not the message, with nothing staged, pushed or asked of the forge.
  fs.appendFileSync(path.join(dir, "ship.txt"), "tracked edit\n");
  writeFile(dir, "new.txt", "new\n");
  const tip = headOf(dir);
  const { run: refusedRun, message } = await refusedCommit(t, dir);
  has(message, "nothing is staged, and these files are not tracked by git:");
  has(message, "new.txt");
  lacks(message, "msg.txt");
  has(message, "git add -u");
  assert.equal(headOf(dir), tip);
  assert.equal(git(dir, "diff", "--cached", "--name-only"), "");
  sentNothing(dir, refusedRun);
});
