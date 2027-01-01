// What `jig task start --on-branch` says of uncommitted changes and of a held checkout: never to commit a round's fixes, and no
// road that drops `--on-branch` (task JIG-69-on-branch-dirty-advice; layer 2).

import assert from "node:assert/strict";
import { test } from "node:test";
import { stateGet } from "../src/core/task/read.ts";
import { taskStart } from "../src/core/task/start.ts";
import { coreCtx, git, writeFile } from "./kit.ts";
import { addState, file, quiet, roundRepo } from "./adopted-kit.ts";

const repo = roundRepo("on-branch-dirty");
const FLAGS = "--on-branch finish/x --base main";

const refusal = async (dir: string, id: string): Promise<string> => {
  const e = await taskStart(coreCtx(dir), [id, ...FLAGS.split(" ")], quiet).then(() => undefined, (x: unknown) => x as Error);
  assert.ok(e !== undefined, "the take was not refused");
  return e.message;
};

test("fixes on the branch itself: set aside under the task's name, not committed, and popped they are the round's change", async (t) => {
  const dir = repo(t);
  git(dir, "switch", "-q", "finish/x");
  await file(dir, "R-1");
  writeFile(dir, "epic.txt", "fixed\n");
  const said = await refusal(dir, "R-1");
  assert.match(said, /do not commit them.*`git stash push -m R-1`.*run this command again.*`git stash pop stash@\{n\}`.*named R-1/);
  assert.doesNotMatch(said, /commit them, or|--worktree|--stash/);
  git(dir, "stash", "push", "-q", "-m", "R-1");
  await taskStart(coreCtx(dir), ["R-1", ...FLAGS.split(" ")], quiet);
  git(dir, "stash", "pop", "-q", "stash@{0}");
  assert.equal(git(dir, "diff", "--name-only", stateGet(coreCtx(dir), "R-1", "base_commit")).trim(), "epic.txt");
});

test("from another branch, the roads for a spec, an owner and nobody keep --on-branch in the worktree they offer", async (t) => {
  const dir = repo(t);
  writeFile(dir, ".ai/specs/x/spec.md", "# X\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "spec");
  await file(dir, "R-2");
  const road = `, or start it in its own worktree: \`jig task start R-2 ${FLAGS} --worktree\``;

  writeFile(dir, "README.md", "# changed\n");
  const nobody = await refusal(dir, "R-2");
  assert.match(nobody, /if they are this round's fixes, do not commit them.*`git stash push -m R-2`.*if they are other work, pause/);
  assert.ok(nobody.endsWith(road), nobody);

  await file(dir, "T-9");
  addState(dir, "T-9", "branch: main");
  const owned = await refusal(dir, "R-2");
  assert.ok(owned.includes(`likely from task T-9; run \`jig task pause T-9 --stash\` first${road}`), owned);

  git(dir, "checkout", "-q", "README.md");
  writeFile(dir, ".ai/specs/x/spec.md", "# X changed\n");
  const spec = await refusal(dir, "R-2");
  assert.ok(spec.includes(`ship it first: \`jig spec ship x\`${road}`), spec);
});

test("a checkout another task holds offers the worktree with --on-branch", async (t) => {
  const dir = repo(t);
  await file(dir, "T-9");
  await taskStart(coreCtx(dir), ["T-9"], quiet);
  writeFile(dir, ".ai/runtime/working/T-9", "command: verify\n");
  await file(dir, "R-3");
  const said = await refusal(dir, "R-3");
  assert.ok(said.includes(`start R-3 in its own worktree: \`jig task start R-3 ${FLAGS} --worktree\`, or wait`), said);
});

test("a running verify offers the worktree with --base too", async (t) => {
  const dir = repo(t);
  writeFile(dir, ".ai/runtime/verify/busy/run", `checkout: ${dir}\npid: ${process.ppid}\nttl: 1800\n`);
  await file(dir, "R-4");
  const said = await refusal(dir, "R-4");
  assert.ok(said.includes(`\`jig task start R-4 ${FLAGS} --worktree\`, or wait until it ends`), said);
});
