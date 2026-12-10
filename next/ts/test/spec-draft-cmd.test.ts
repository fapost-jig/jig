// `jig spec draft write|rename|list|drop` (moved from v0.51.2 tests/spec.t.sh, task bash-tests-to-ts-4): a `jig-idea`
// conversation kept before there is a spec, in `.ai/workspace/ideas/<id>/draft.md` of the clone's main checkout, or under
// the git common directory where a clone has no main checkout to find.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { PINNED_DAY, exists } from "./fixture-helpers.ts";
import { portPath, tmpDir } from "./helpers.ts";
import { specProject } from "./spec-cmd-helpers.ts";
import { git, jig, readFile, writeFile } from "./task-helpers.ts";
import type { TestCtx } from "./task-helpers.ts";

const draftPath = (id: string): string => `.ai/workspace/ideas/${id}/draft.md`;

/** `sdraft <id> [text]`: a draft written through the command. */
async function sdraft(dir: string, id: string, text = `# Draft of ${id}`): Promise<void> {
  const r = await jig(dir, ["spec", "draft", "write", id, "--from", "-"], { stdin: `${text}\n` });
  assert.equal(r.code, 0, r.err);
}

const write = (dir: string, id: string, from: string): ReturnType<typeof jig> => jig(dir, ["spec", "draft", "write", id, "--from", from]);

test("write creates the draft and prints its path, outside git and outside .ai/specs", async (t) => {
  const dir = specProject(t);
  writeFile(dir, "in.md", "# Idea\n\nDecided: one thing.\n");
  const r = await write(dir, "idea-x", "in.md");
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, ".ai/workspace/ideas/idea-x/draft.md\n");
  assert.equal(readFile(dir, draftPath("idea-x")), readFile(dir, "in.md"));
  // Outside git and outside .ai/specs: the tree stays clean.
  assert.equal(exists(dir, ".ai/specs/idea-x"), false);
  assert.equal(git(dir, "status", "--porcelain", "--", ".ai/workspace"), "");
});

test("write replaces the draft whole, leaves no temporary file, and reads standard input for -", async (t) => {
  const dir = specProject(t);
  await sdraft(dir, "idea-x", "round one");
  writeFile(dir, "in.md", "round two\n");
  const r = await write(dir, "idea-x", "in.md");
  assert.equal(r.code, 0, r.err);
  assert.equal(readFile(dir, draftPath("idea-x")), "round two\n");
  assert.deepEqual(fs.readdirSync(path.join(dir, ".ai/workspace/ideas/idea-x")), ["draft.md"], "no temporary file may be left");

  const stdin = await jig(dir, ["spec", "draft", "write", "idea-y", "--from", "-"], { stdin: "from stdin\n" });
  assert.equal(stdin.code, 0, stdin.err);
  assert.equal(readFile(dir, draftPath("idea-y")), "from stdin\n");
});

test("write refuses an invalid id, an empty input (keeping the old draft), a missing source and a stray argument", async (t) => {
  const dir = specProject(t);
  writeFile(dir, "in.md", "x\n");
  let r = await write(dir, "../escape", "in.md");
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("spec draft write: invalid draft id: ../escape (letters, digits, '.', '_', '-'; no leading dot or dash)"), r.err);
  r = await write(dir, ".hidden", "in.md");
  assert.equal(r.code, 1);
  assert.equal(exists(dir, ".ai/workspace/ideas"), false);

  writeFile(dir, "empty.md", "");
  r = await write(dir, "idea-new", "empty.md");
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("spec draft write: refusing to write an empty draft"), r.err);
  assert.equal(exists(dir, ".ai/workspace/ideas/idea-new"), false, "an empty directory is no draft");
  await sdraft(dir, "idea-x", "kept");
  r = await write(dir, "idea-x", "empty.md");
  assert.equal(r.code, 1);
  assert.equal(readFile(dir, draftPath("idea-x")), "kept\n");
  assert.deepEqual(fs.readdirSync(path.join(dir, ".ai/workspace/ideas/idea-x")), ["draft.md"]);

  const clean = specProject(t);
  r = await write(clean, "idea-x", "nope.md");
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("spec draft write: --from: no such file: nope.md"), r.err);
  r = await jig(clean, ["spec", "draft", "write", "idea-x", "--frm", "nope.md"]);
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("spec draft write: unexpected argument: --frm"), r.err);
  r = await jig(clean, ["spec", "draft", "write"]);
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("spec draft write: missing draft id"), r.err);
  assert.equal(exists(clean, ".ai/workspace/ideas"), false);
});

test("an unknown or missing subcommand dies naming it", async (t) => {
  const dir = specProject(t);
  let r = await jig(dir, ["spec", "draft", "show", "idea-x"]);
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("spec draft: unknown subcommand: show"), r.err);
  r = await jig(dir, ["spec", "draft"]);
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("spec draft: missing subcommand"), r.err);
});

test("rename moves the draft", async (t) => {
  const dir = specProject(t);
  await sdraft(dir, "idea-x", "the conversation");
  const r = await jig(dir, ["spec", "draft", "rename", "idea-x", "idea-y"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes("renamed: idea-x -> idea-y"), r.out);
  assert.ok(r.out.includes(".ai/workspace/ideas/idea-y/draft.md"), r.out);
  assert.equal(exists(dir, ".ai/workspace/ideas/idea-x"), false);
  assert.equal(readFile(dir, draftPath("idea-y")), "the conversation\n");
});

test("rename refuses a missing source, an invalid new id, and a taken id, touching nothing", async (t) => {
  const dir = specProject(t);
  let r = await jig(dir, ["spec", "draft", "rename", "idea-x", "idea-y"]);
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("spec draft rename: no such draft: idea-x"), r.err);
  assert.equal(exists(dir, ".ai/workspace/ideas/idea-y"), false);

  await sdraft(dir, "idea-x", "mine");
  r = await jig(dir, ["spec", "draft", "rename", "idea-x", "bad id"]);
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("spec draft rename: invalid draft id: bad id"), r.err);
  r = await jig(dir, ["spec", "draft", "rename", "idea-x", "../up"]);
  assert.equal(r.code, 1);
  assert.ok(exists(dir, draftPath("idea-x")));

  await sdraft(dir, "idea-y", "theirs");
  r = await jig(dir, ["spec", "draft", "rename", "idea-x", "idea-y"]);
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("spec draft rename: a draft idea-y already exists"), r.err);
  assert.equal(readFile(dir, draftPath("idea-x")), "mine\n");
  assert.equal(readFile(dir, draftPath("idea-y")), "theirs\n");
  assert.deepEqual(fs.readdirSync(path.join(dir, ".ai/workspace/ideas/idea-y")), ["draft.md"], "nothing may be moved into the taken draft");
});

test("list says when there are none, then names each draft's path, age and whether a spec exists", async (t) => {
  const dir = specProject(t);
  const none = await jig(dir, ["spec", "draft", "list"]);
  assert.equal(none.code, 0, none.err);
  assert.equal(none.out, "no drafts\n");

  await sdraft(dir, "idea-a");
  await sdraft(dir, "idea-b");
  writeFile(dir, ".ai/specs/idea-b/spec.md", "# Idea B\n");
  const r = await jig(dir, ["spec", "draft", "list"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(
    r.out,
    "idea-a   .ai/workspace/ideas/idea-a/draft.md   updated just now   no spec\nidea-b   .ai/workspace/ideas/idea-b/draft.md   updated just now   spec exists\n",
  );
});

test("the age of a draft comes from the file's mtime", async (t) => {
  const dir = specProject(t);
  await sdraft(dir, "idea-a");
  // The command's clock is pinned (JIG_NOW=1795788180): three days before it.
  const when = new Date((1795788180 - 3 * 86400) * 1000);
  fs.utimesSync(path.join(dir, draftPath("idea-a")), when, when);
  const r = await jig(dir, ["spec", "draft", "list"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes("updated 3 days ago"), r.out);
});

test("list skips a name that is not a valid id and a directory with no draft", async (t) => {
  const dir = specProject(t);
  await sdraft(dir, "idea-a");
  fs.mkdirSync(path.join(dir, ".ai/workspace/ideas/.hidden"), { recursive: true });
  fs.mkdirSync(path.join(dir, ".ai/workspace/ideas/empty"), { recursive: true });
  writeFile(dir, ".ai/workspace/ideas/.hidden/draft.md", "x\n");
  const r = await jig(dir, ["spec", "draft", "list"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes("idea-a "), r.out);
  assert.ok(!r.out.includes(".hidden"), r.out);
  assert.ok(!r.out.includes("empty"), r.out);
});

test("drop moves the draft to trash, never overwrites an earlier entry, and refuses what is not there", async (t) => {
  const dir = specProject(t);
  const trash = `.ai/runtime/trash/${PINNED_DAY}`;
  await sdraft(dir, "idea-x", "first");
  const r = await jig(dir, ["spec", "draft", "drop", "idea-x"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes(`dropped: idea-x -> ${trash}/idea-idea-x`), r.out);
  assert.equal(exists(dir, ".ai/workspace/ideas/idea-x"), false);
  assert.equal(readFile(dir, `${trash}/idea-idea-x/draft.md`), "first\n");

  await sdraft(dir, "idea-x", "second");
  const again = await jig(dir, ["spec", "draft", "drop", "idea-x"]);
  assert.equal(again.code, 0, again.err);
  assert.equal(readFile(dir, `${trash}/idea-idea-x/draft.md`), "first\n");
  assert.equal(readFile(dir, `${trash}/idea-idea-x-2/draft.md`), "second\n");

  let gone = await jig(dir, ["spec", "draft", "drop", "idea-x"]);
  assert.equal(gone.code, 1);
  assert.ok(gone.err.includes("spec draft drop: no such draft: idea-x"), gone.err);
  gone = await jig(dir, ["spec", "draft", "drop", "../x"]);
  assert.equal(gone.code, 1);
  assert.ok(gone.err.includes("spec draft drop: invalid draft id: ../x"), gone.err);
});

/** A worktree of the project in a directory of its own. */
function worktree(t: TestCtx, dir: string): string {
  const wt = tmpDir(t, "jig-ts-wt-");
  git(dir, "worktree", "add", "-q", "-b", "side", wt);
  return wt;
}

// A task worktree borrows `workspace/tasks` alone, so a draft is kept where every checkout of the clone finds it: the main
// checkout.
test("a draft in a worktree is the main checkout's", async (t) => {
  const main = specProject(t);
  await sdraft(main, "idea-main", "written in the main checkout");
  const wt = worktree(t, main);
  writeFile(wt, "in.md", "written in the worktree\n");

  const r = await write(wt, "idea-wt", "in.md");
  assert.equal(r.code, 0, r.err);
  assert.equal(portPath(r.out), `${portPath(main)}/.ai/workspace/ideas/idea-wt/draft.md\n`);
  assert.equal(exists(wt, ".ai/workspace/ideas"), false, "the worktree keeps no drafts of its own");
  const list = await jig(wt, ["spec", "draft", "list"]);
  assert.ok(portPath(list.out).includes(`${portPath(main)}/.ai/workspace/ideas/idea-main/draft.md`), list.out);
  assert.ok(portPath(list.out).includes(`${portPath(main)}/.ai/workspace/ideas/idea-wt/draft.md`), list.out);

  const drop = await jig(wt, ["spec", "draft", "drop", "idea-main"]);
  assert.equal(drop.code, 0, drop.err);
  assert.ok(portPath(drop.out).includes(`dropped: idea-main -> ${portPath(main)}/.ai/runtime/trash/`), drop.out);
  assert.equal(exists(wt, ".ai/runtime/trash"), false, "trash is the main checkout's, where housekeeping empties it");

  const after = await jig(main, ["spec", "draft", "list"]);
  assert.equal(after.out, "idea-wt   .ai/workspace/ideas/idea-wt/draft.md   updated just now   no spec\n");
});

// A clone with no main checkout to find (here `--separate-git-dir`): every checkout is its own clone root, so drafts live
// under the git common directory, where a task worktree and the first checkout find the same ones and removing the
// worktree takes none of them.
test("a clone with no main checkout keeps its drafts in the git common directory", async (t) => {
  const main = specProject(t);
  const gitdir = `${tmpDir(t, "jig-ts-gitdir-")}/git`;
  git(main, "init", "-q", "--separate-git-dir", gitdir);
  const wt = worktree(t, main);
  const common = fs.realpathSync.native(gitdir);
  writeFile(wt, "in.md", "written in the worktree\n");

  const r = await write(wt, "idea-odd", "in.md");
  assert.equal(r.code, 0, r.err);
  assert.equal(portPath(r.out), `${portPath(common)}/jig/ideas/idea-odd/draft.md\n`);
  assert.equal(exists(wt, ".ai/workspace/ideas"), false, "the worktree keeps no drafts of its own");
  assert.equal(exists(main, ".ai/workspace/ideas"), false, "nor does the first checkout");
  const list = await jig(main, ["spec", "draft", "list"]);
  assert.ok(portPath(list.out).includes(`${portPath(common)}/jig/ideas/idea-odd/draft.md`), list.out);
  const status = await jig(main, ["status"]);
  assert.ok(status.out.includes("drafts: 1 (jig spec draft list)"), status.out);
});
