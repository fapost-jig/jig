// How a listed path is read (core/context/files.ts), layer 2: a document's `paths:` globs are matched against
// repository-relative paths, so every spelling of a file must read as that path. That the command line hands its words
// here is test/scenario/context-files.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { rootedList } from "../src/core/context/files.ts";
import { paths } from "../src/core/os/paths.ts";
import { tmpDir } from "./helpers.ts";
import { commitAll, coreCtx, git, repoOnce, writeFile } from "./kit.ts";

const repo = repoOnce("rooted-list", (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  writeFile(dir, "src/a.ts", "a\n");
  writeFile(dir, "src/b.ts", "b\n");
  commitAll(dir, "init");
  return dir;
});

// The root as `projectRoot` answers it, on Windows too.
const read = (dir: string, filesArg: string): string => rootedList(coreCtx(paths.fromOs(dir)), { filesArg, filesStdin: false }, () => Promise.resolve(""))[0].filesArg;

test("an absolute path, ./ and // read as the repository's path; a file's trailing slash goes and a folder's stays", (t) => {
  const dir = repo(t);
  assert.equal(read(dir, `${dir}/src/a.ts`), "src/a.ts");
  assert.equal(read(dir, ".//src/./a.ts"), "src/a.ts");
  assert.equal(read(dir, "./src/a.ts,./src/b.ts"), "src/a.ts,src/b.ts");
  // The glob `src/**` matches `src/` and not `src`; no glob expects a file with a slash.
  assert.equal(read(dir, "src/"), "src/");
  for (const word of ["src/a.ts/", "./src/a.ts/", `${dir}/src/a.ts/`]) assert.equal(read(dir, word), "src/a.ts", word);
});

test("a path outside the project is refused by name", (t) => {
  const dir = repo(t);
  for (const word of ["../elsewhere.ts", "/elsewhere/x.ts"]) {
    assert.throws(() => read(dir, word), /context: --files path is outside the project.*elsewhere/, word);
  }
});
