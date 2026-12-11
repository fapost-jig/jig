// `jig task changes <id> --base <ref>`: the read-only inventory of what changed since a base, by layer (committed, staged,
// unstaged, untracked), narrowed by an explicit scope (`--files`), as a report or as paths. The task id gives context, not
// ownership of a hunk; nothing is written.
// Moved from tests/task.t.sh (task bash-tests-to-ts-3). The behaviour rests on the SDD task contract (a task's change
// scope is evidence for review, never a claim of ownership).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { git, jigTask, ok } from "./task-helpers.ts";
import type { Result } from "./task-helpers.ts";
import { both, commitAll, nestedProject } from "./task-worktree-helpers.ts";

/** `sdd_task_setup`: a clean project with the T3 task `scoped` filed. */
async function setup(t: { after(fn: () => void): void }): Promise<string> {
  const dir = nestedProject(t);
  await ok(dir, ["task", "new", "scoped", "--class", "T3"]);
  return dir;
}

const changes = (dir: string, ...args: string[]): Promise<Result> => jigTask(dir, ["changes", "scoped", ...args]);
const write = (dir: string, rel: string, text: string): void => fs.writeFileSync(path.join(dir, rel), text);

test("committed work shows by layer, an explicit scope narrows it and counts what it left out, and paths print one a line", async (t) => {
  const dir = await setup(t);
  const base = git(dir, "rev-parse", "HEAD").trim();
  write(dir, "owned.txt", "owned\n");
  write(dir, "other.txt", "unrelated\n");
  commitAll(dir, "committed work");

  let r = await changes(dir, "--base", base, "--files", "owned.txt");
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes("committed  owned.txt"), r.out);
  assert.ok(r.out.includes("excluded: 1 candidate paths"), r.out);
  assert.ok(!r.out.includes("other.txt"), r.out);
  r = await changes(dir, "--base", base, "--files", "owned.txt", "--format", "paths");
  assert.equal(r.out, "owned.txt\n");
});

test("a change staged and then cancelled in the tree keeps both layers, and an untracked file is listed", async (t) => {
  const dir = await setup(t);
  write(dir, "README.md", "changed\n");
  git(dir, "add", "README.md");
  write(dir, "README.md", "# fixture\n");
  write(dir, "new.txt", "new\n");

  const r = await changes(dir, "--base", "HEAD");
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes("staged     README.md"), r.out);
  assert.ok(r.out.includes("unstaged   README.md"), r.out);
  assert.ok(r.out.includes("untracked  new.txt"), r.out);
});

test("a rename and a deletion are both listed, and a scope is a literal path: brackets and spaces match nothing else", async (t) => {
  const dir = await setup(t);
  write(dir, "space [x].txt", "file\n");
  write(dir, "space x.txt", "other\n");
  commitAll(dir, "files");
  git(dir, "mv", "README.md", "moved.md");
  fs.rmSync(path.join(dir, "space [x].txt"));
  fs.appendFileSync(path.join(dir, "space x.txt"), "changed\n");

  let r = await changes(dir, "--base", "HEAD", "--format", "paths");
  assert.ok(r.out.split("\n").includes("README.md"), r.out);
  assert.ok(r.out.split("\n").includes("moved.md"), r.out);
  r = await changes(dir, "--base", "HEAD", "--files", "space [x].txt", "--format", "paths");
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, "space [x].txt\n");
});

test("an empty scope on stdin or an empty --files is a scope of nothing, not the default scope", async (t) => {
  const dir = await setup(t);
  fs.appendFileSync(path.join(dir, "README.md"), "dirty\n");

  let r = await jigTask(dir, ["changes", "scoped", "--base", "HEAD", "--files", "-", "--format", "paths"], { stdin: "" });
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, "");
  r = await changes(dir, "--base", "HEAD", "--files", "");
  assert.ok(r.out.includes("selected: 0 paths; excluded: 1 candidate paths"), r.out);
});

test("a missing or unresolvable base, a path that leaves the repository and a bad task id are refused", async (t) => {
  const dir = await setup(t);

  let r = await changes(dir);
  assert.equal(r.code, 1);
  assert.ok(both(r).includes("--base is required"), both(r));
  r = await changes(dir, "--base", "no-such-ref");
  assert.equal(r.code, 1);
  assert.ok(both(r).includes("cannot resolve commit"), both(r));
  for (const scope of ["../outside", "/etc/passwd", "a/../b", "a/./b", "a//b"]) {
    r = await changes(dir, "--base", "HEAD", "--files", scope);
    assert.equal(r.code, 1, scope);
    assert.ok(both(r).includes("path"), both(r));
  }
  r = await jigTask(dir, ["changes", "../outside", "--base", "HEAD"]);
  assert.equal(r.code, 1);
  assert.ok(both(r).includes("invalid task id"), both(r));
});

test(
  "a file name with a tab or a newline is refused, and a failing git inventory names its layer",
  { skip: process.platform === "win32" ? "a file name cannot hold a tab or a newline on Windows" : false },
  async (t) => {
    const dir = await setup(t);
    for (const [name, args] of [
      ["bad\tname", ["--format", "paths"]],
      ["bad\nname", []],
    ] as const) {
      write(dir, name, "unsafe\n");
      const r = await changes(dir, "--base", "HEAD", ...args);
      assert.equal(r.code, 1);
      assert.ok(both(r).includes("unsupported path"), both(r));
      fs.rmSync(path.join(dir, name));
    }

    // git failing on the staged layer: the command names the layer and prints nothing of a partial report.
    const r = await jigTask(dir, ["changes", "scoped", "--base", "HEAD"], {
      wrapExec: (inner) => (cmd, args, opts) =>
        cmd === "git" && args.includes("--cached") ? Promise.resolve({ code: 128, stdout: Buffer.from(""), stderr: Buffer.from("fatal: boom\n") }) : inner(cmd, args, opts),
    });
    assert.equal(r.code, 1);
    assert.ok(both(r).includes("Git inventory failed for staged"), both(r));
    assert.equal(r.out, "");
  },
);

test("from a subdirectory the paths are the repository's, and every flag needs a value, a format and an argument it knows", async (t) => {
  const dir = await setup(t);
  fs.mkdirSync(path.join(dir, "sub"));
  write(dir, "sub/new file", "new\n");
  const sub = path.join(dir, "sub");

  let r = await jigTask(sub, ["changes", "scoped", "--base", "HEAD", "--format", "paths"]);
  assert.equal(r.out, "sub/new file\n");
  for (const flag of ["--base", "--files", "--format"]) {
    r = await jigTask(sub, ["changes", "scoped", flag]);
    assert.equal(r.code, 1, flag);
    assert.ok(both(r).includes("requires a value"), both(r));
  }
  r = await jigTask(sub, ["changes", "scoped", "--base", "HEAD", "--format", "bogus"]);
  assert.equal(r.code, 1);
  assert.ok(both(r).includes("invalid format"), both(r));
  r = await jigTask(sub, ["changes", "scoped", "--base", "HEAD", "--bogus"]);
  assert.equal(r.code, 1);
  assert.ok(both(r).includes("unknown argument"), both(r));
});
