// The `Linked:` lines of a task: what a link that reaches nothing says, that a taskless call reads no link, that a
// worktree reads them from the main checkout, the ledger that tracks the linked documents by absolute path, the absolute
// paths an acknowledgement takes, and a link back to the task itself. The neighbour is a plain directory with a task
// workspace (it need not be a git repository); the project is a real repository.
//
// Moved from tests/context.t.sh (task bash-tests-to-ts-7): resolve_says_plainly_when_a_link_reaches_nothing,
// links_are_read_only_for_a_task, a_worktree_resolves_links_from_the_main_checkout, ledger_tracks_linked_documents_and_their_changes,
// acknowledge_takes_only_the_absolute_paths_a_link_reaches, a_link_back_to_the_task_itself_gives_nothing. Rests on
// adr-20261029-a-task-reads-a-neighbouring-repository-through-a-link. The listing of a neighbour's task and spec documents
// is held by context-resolve.test.ts ("linked documents: ...").

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { context, git, jigRepo, labelled, put } from "./context-project-helpers.ts";
import { blobHash } from "./context-stub-helpers.ts";
import { jig, ok } from "./task-helpers.ts";
import type { TestCtx } from "./task-helpers.ts";

const link = (dir: string, id: string, ref: string): void => fs.appendFileSync(path.join(dir, `.ai/workspace/tasks/${id}/task.md`), `Linked: ${ref}\n`);

/** `ctx_neighbour`: a task workspace with a task.md and a design.md under `repo`; returns its physical directory. */
function neighbour(dir: string, repo: string, id: string): string {
  put(dir, `${repo}/.ai/workspace/tasks/${id}/task.md`, `# ${id}\n`);
  put(dir, `${repo}/.ai/workspace/tasks/${id}/design.md`, `# design of ${id}\n`);
  return `${fs.realpathSync.native(path.join(dir, repo)).split(path.sep).join("/")}/.ai/workspace/tasks/${id}`;
}

async function linked(t: TestCtx): Promise<{ dir: string; d: string }> {
  const dir = jigRepo(t);
  await ok(dir, ["task", "new", "T-1"]);
  const d = neighbour(dir, "packages/saas", "up");
  link(dir, "T-1", "packages/saas#up");
  return { dir, d };
}

test("a link that reaches nothing says why, in plain words, and the call still succeeds", async (t) => {
  const dir = jigRepo(t);
  await ok(dir, ["task", "new", "T-1"]);
  fs.mkdirSync(path.join(dir, "packages/empty"), { recursive: true });
  for (const ref of ["packages/gone#up", "packages/empty#up", "packages/empty#spec/big", "/abs/path#up", "packages/empty"]) link(dir, "T-1", ref);
  const r = await context(dir, ["resolve", "--task", "T-1"]);
  assert.equal(r.code, 0, r.err);
  const rows = labelled(r.out, "linked");
  assert.equal(rows.length, 5);
  assert.match(rows[0] as string, /^linked: {4}packages\/gone#up {2}unreachable: no repository at /);
  assert.match(rows[1] as string, /^linked: {4}packages\/empty#up {2}unreachable: no task up in /);
  assert.match(rows[2] as string, /^linked: {4}packages\/empty#spec\/big {2}unreachable: no spec big in /);
  assert.match(rows[3] as string, /^linked: {4}\/abs\/path#up {2}unreachable: malformed link: the repository path must be relative/);
  assert.match(rows[4] as string, /^linked: {4}packages\/empty {2}unreachable: malformed link: no # between/);
});

test("a taskless call reads no link; the ledger tracks the linked documents, and one that changed says so and is owed again", async (t) => {
  const { dir, d } = await linked(t);
  const taskless = await context(dir, ["resolve", "--no-task", "--files", "README.md"]);
  assert.equal(taskless.code, 0, taskless.err);
  assert.doesNotMatch(taskless.out, /linked:/);
  const owed = await context(dir, ["guard", "--task", "T-1"]);
  assert.equal(owed.code, 1);
  assert.match(owed.err, new RegExp(`^  ${d.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/design\\.md`, "m"));
  assert.ok(owed.err.includes(`  ${d}/task.md`), owed.err);
  const pending = await context(dir, ["pending", "--task", "T-1"]);
  const ack = await context(dir, ["acknowledge", "--task", "T-1", "--files", "-"], { stdin: pending.out });
  assert.equal(ack.code, 0, ack.err);
  assert.equal((await context(dir, ["guard", "--task", "T-1"])).code, 0);
  const ledger = fs.readFileSync(path.join(dir, ".ai/workspace/tasks/T-1/context"), "utf8");
  assert.ok(ledger.split("\n").includes(`${blobHash(dir, path.join(d, "design.md"))}\t${d}/design.md\t-`), ledger);
  assert.ok(labelled((await context(dir, ["resolve", "--task", "T-1"])).out, "linked").includes(`linked:    ${d}/design.md  (packages/saas#up)`));
  fs.appendFileSync(path.join(d, "design.md"), "a decision changed\n");
  const changed = await context(dir, ["resolve", "--task", "T-1"]);
  assert.deepEqual(labelled(changed.out, "linked"), [
    `linked:    ${d}/task.md  (packages/saas#up)`,
    `linked:    ${d}/design.md  (packages/saas#up; changed since acknowledged)`,
  ]);
  const again = await context(dir, ["guard", "--task", "T-1"]);
  assert.equal(again.code, 1);
  assert.match(again.err, /^context guard: 1 of \d+ document\(s\) not acknowledged:\n/);
  assert.ok(again.err.includes(`  ${d}/design.md`), again.err);
});

test("acknowledge takes an absolute path only for a document a link reaches; inside the project it is read as the relative path it names", async (t) => {
  const { dir, d } = await linked(t);
  put(dir, "packages/saas/notes.md", "secret\n");
  const root = fs.realpathSync.native(dir).split(path.sep).join("/");
  const notes = await context(dir, ["acknowledge", "--task", "T-1", "--files", `${root}/packages/saas/notes.md`]);
  assert.equal(notes.code, 1);
  assert.match(notes.err, /context acknowledge: not a knowledge document or a linked source: packages\/saas\/notes\.md/);
  const reached = await context(dir, ["acknowledge", "--task", "T-1", "--files", `${d}/task.md`]);
  assert.deepEqual([reached.code, reached.out], [0, "acknowledged 1 document(s) for T-1\n"]);
});

test("a link back to the task itself gives nothing, and no document of the task is pending", async (t) => {
  const dir = jigRepo(t);
  await ok(dir, ["task", "new", "T-1"]);
  put(dir, ".ai/workspace/tasks/T-1/design.md", "# design\n");
  link(dir, "T-1", ".#T-1");
  const r = await context(dir, ["resolve", "--task", "T-1"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(labelled(r.out, "linked").includes("linked:    .#T-1  unreachable: this is the task itself"), r.out);
  assert.doesNotMatch((await context(dir, ["pending", "--task", "T-1"])).out, /design\.md/);
});

test("a worktree of the task resolves its links from the main checkout, where the neighbour lives", async (t) => {
  const dir = jigRepo(t);
  fs.appendFileSync(path.join(dir, ".gitignore"), "packages/\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "ignore packages");
  await ok(dir, ["task", "new", "T-1"]);
  const d = neighbour(dir, "packages/saas", "up");
  link(dir, "T-1", "packages/saas#up");
  const started = await jig(dir, ["task", "start", "T-1", "--worktree"]);
  assert.equal(started.code, 0, started.err);
  const wt = started.out.trim().split("\n").pop() as string;
  t.after(() => fs.rmSync(wt, { recursive: true, force: true }));
  assert.equal(fs.existsSync(path.join(wt, "packages/saas/.ai/workspace/tasks/up/task.md")), false);
  const r = await context(wt, ["resolve", "--task", "T-1"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(labelled(r.out, "linked").includes(`linked:    ${d}/design.md  (packages/saas#up)`), r.out);
});
