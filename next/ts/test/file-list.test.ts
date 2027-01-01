// `--files` against a checkout (core/filelist.ts), layer 2: which words name a folder, which are files of the working
// directory only, and which git knows. Which words join is test/file-words.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { joinedFiles } from "../src/core/filelist.ts";
import { symlinkSupported } from "../src/core/os/files.ts";
import { tmpDir } from "./helpers.ts";
import { commitAll, coreCtx, git, repoOnce, writeFile } from "./kit.ts";
import type { CoreCtx } from "./kit.ts";

// `gone.txt` is in the index and not on disk, `removed.txt` only in HEAD; `sub/` holds files of the same names.
const repo = repoOnce("file-list", (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  for (const file of ["src/a.ts", "src/b.ts", "src/c.ts", "lib/only.ts", "gone.txt", "removed.txt"]) writeFile(dir, file, "x\n");
  commitAll(dir, "init");
  for (const file of ["sub/gone.txt", "sub/removed.txt", "sub/new.txt"]) writeFile(dir, file, "x\n");
  git(dir, "rm", "-q", "removed.txt");
  for (const file of ["gone.txt", "src/b.ts", "src/c.ts", "lib/only.ts"]) fs.rmSync(path.join(dir, file));
  fs.rmdirSync(path.join(dir, "lib"));
  return dir;
});

async function join(ctx: CoreCtx, cwd: string, words: readonly string[]): Promise<{ words: string[]; said: string }> {
  let said = "";
  const out = await joinedFiles(ctx, cwd, "context", words, (text) => {
    said += text;
  });
  return { words: out, said };
}

test("a link to a folder in a spaced list is the file git names; a folder, and a link written with a trailing slash, are refused", async (t) => {
  const dir = repo(t);
  await assert.rejects(join(coreCtx(dir), dir, ["--files", "src/a.ts", "src"]), /src is a folder/);
  if (!symlinkSupported(tmpDir(t))) return t.skip("this machine makes no symlinks");
  fs.symlinkSync("src", path.join(dir, "link"), "dir");
  assert.deepEqual((await join(coreCtx(dir), dir, ["--files", "src/a.ts", "link"])).words, ["--files", "src/a.ts,link"]);
  await assert.rejects(join(coreCtx(dir), dir, ["--files", "src/a.ts", "link/"]), /link\/ is a folder/);
});

test("the note names ten unknown words and counts the rest after one question to git; what the index knows is not named", async (t) => {
  const dir = repo(t);
  const ctx = coreCtx(dir);
  const unknown = Array.from({ length: 12 }, (_, i) => `u${String(i + 1).padStart(2, "0")}`);
  const known = ["./src/b.ts", path.join(dir, "src", "c.ts"), "lib"];
  const r = await join(ctx, dir, ["--files", ...known, ...unknown]);
  assert.equal(r.said, `jig: note: --files: no file here and not in git's index, read as a path: ${unknown.slice(0, 10).join(", ")} and 2 more\n`);
  assert.equal(ctx.gitCalls.filter((call) => call.includes("ls-files")).length, 1, ctx.gitCalls.join("\n"));
  const ten = await join(coreCtx(dir), dir, ["--files", ...unknown.slice(0, 10)]);
  assert.ok(ten.said.endsWith(`u10\n`), ten.said);
});

test("from below the root a path git knows at the root is taken, in one word, a comma list and a spaced list alike", async (t) => {
  const dir = repo(t);
  const below = path.join(dir, "sub");
  const forms = (word: string): string[][] => [["--files", word], ["--files", `${word},src/a.ts`], ["--files", word, "src/a.ts"]];
  for (const word of ["gone.txt", "./gone.txt", "removed.txt"]) {
    for (const words of forms(word)) {
      assert.deepEqual((await join(coreCtx(dir), below, words)).words, ["--files", words.slice(1).join(",")], words.join(" "));
    }
  }
  // A file that is not there yet has a namesake here: refused, with the two ways out that work from here.
  const refusal = /^context: new\.txt is relative to the current directory: --files takes paths from the repository's root; for a file that is to be at the root, run from the root or pass the list on standard input \(--files -\)$/;
  for (const words of forms("new.txt")) {
    await assert.rejects(join(coreCtx(dir), below, words), (e: Error) => refusal.test(e.message), words.join(" "));
  }
});
