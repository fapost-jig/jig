// The paths `jig context` is given, through the whole CLI (convention-test-layers, layer 3): every spelling of a file
// binds the documents of that file, so that `guard` cannot pass over a document by how a path was typed. The words are
// read by the command line, which is why this is here; which words join a list is test/file-words.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { tmpDir } from "../helpers.ts";
import { commitAll, git, readFile, repoOnce, writeFile } from "../kit.ts";
import { jig } from "../task-helpers.ts";
import type { Result } from "../task-helpers.ts";

const RULE = ".ai/knowledge/conventions/src.md";
const BY_NAME = ".ai/knowledge/conventions/by-name.md";
const GLOBALS = [".ai/knowledge/GLOSSARY.md", ".ai/knowledge/ARCHITECTURE.md", ".ai/knowledge/RULES.md"];

const project = repoOnce("scenario-context-files", (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  writeFile(dir, ".ai/config.yaml", "forge: none\ngit.base_branch: main\n");
  writeFile(dir, ".gitignore", ".ai/workspace/\n.ai/runtime/\n");
  for (const g of GLOBALS) writeFile(dir, g, "# doc\n");
  writeFile(dir, RULE, "---\nid: convention-src\ntype: convention\nstatus: active\npaths:\n  - src/**\n---\n# Src\n");
  writeFile(dir, BY_NAME, "---\nid: convention-by-name\ntype: convention\nstatus: active\npaths:\n  - src/*.ts\n---\n# By name\n");
  writeFile(dir, "src/a.ts", "a\n");
  writeFile(dir, "src/b.ts", "b\n");
  commitAll(dir, "init");
  writeFile(dir, ".ai/workspace/tasks/T-1/state", "task_id: T-1\nclass: T2\nstatus: active\nbranch: main\n");
  writeFile(dir, ".ai/workspace/tasks/T-1/task.md", "# T-1\n");
  return dir;
});

const context = (dir: string, words: readonly string[], stdin?: string): Promise<Result> =>
  jig(dir, ["context", ...words], stdin === undefined ? {} : { stdin });

test("guard owes a file's document however the file is spelled: ./, absolute, //, in a list, alone or on stdin", async (t) => {
  const dir = project(t);
  const ack = await context(dir, ["acknowledge", "--task", "T-1", "--files", GLOBALS.join(",")]);
  assert.equal(ack.code, 0, ack.err);
  const owed = async (words: readonly string[], stdin?: string): Promise<void> => {
    const r = await context(dir, ["guard", "--task", "T-1", "--files", ...words], stdin);
    assert.equal(r.code, 1, `${words.join(" ")}: ${r.out}${r.err}`);
    assert.match(r.err, /conventions\/src\.md/, words.join(" "));
  };
  await owed(["./src/a.ts"]);
  await owed([`${dir}/src/a.ts`]);
  await owed([".//src/./a.ts"]);
  await owed(["./src/a.ts,./src/b.ts"]);
  await owed(["./src/a.ts", `${dir}/src/b.ts`]);
  await owed(["src/"]);
  // A file's trailing slash is dropped, or `src/*.ts` would not bind it; a folder's stays, or `src/**` would not.
  for (const word of ["src/a.ts/", "./src/a.ts/", `${dir}/src/a.ts/`]) {
    const r = await context(dir, ["guard", "--task", "T-1", "--files", word]);
    assert.match(r.err, /conventions\/by-name\.md/, word);
  }
  await owed(["-"], `./src/a.ts\n${dir}/src/b.ts\n`);
  for (const words of [["resolve", "--task", "T-1"], ["--task", "T-1"]]) {
    const r = await context(dir, [...words, "--files", `${dir}/src/a.ts`]);
    assert.match(r.out, /conventions\/src\.md/, words.join(" "));
  }
});

test("a path outside the project is refused by name; a word that is no file is named; acknowledge records the same path", async (t) => {
  const dir = project(t);
  for (const word of ["../elsewhere.ts", "/elsewhere/x.ts"]) {
    const r = await context(dir, ["guard", "--task", "T-1", "--files", word]);
    assert.equal(r.code, 1, r.out);
    assert.match(r.err, /context: --files path is outside the project.*elsewhere/, word);
  }
  git(dir, "mv", "src/b.ts", "src/c.ts");
  git(dir, "reset", "-q");
  const typo = await context(dir, ["--task", "T-1", "--files", "./src/a.ts", "gaurd", "src/b.ts"]);
  assert.equal(typo.code, 0, typo.err);
  assert.match(typo.err, /^jig: note: --files: no file here and not in git's index, read as a path: gaurd\n/);
  const ack = await context(dir, ["acknowledge", "--task", "T-1", "--files", `./${RULE},${dir}/${GLOBALS[0] as string}`]);
  assert.equal(ack.code, 0, ack.err);
  assert.deepEqual(readFile(dir, ".ai/workspace/tasks/T-1/context").split("\n").filter((l) => l !== "").map((l) => l.split("\t")[1]).sort(), [RULE, GLOBALS[0] as string].sort());
});
