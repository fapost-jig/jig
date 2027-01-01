// `--files a b` is read as `--files a,b` (core/filewords.ts), layer 1: words in, words out. The dangerous mistake is a
// check that passes without checking, so most cases are the ones that must stay a refusal.

import assert from "node:assert/strict";
import { test } from "node:test";
import { fileWords } from "../src/core/filewords.ts";

const none = (): boolean => false;
const src = (w: string): boolean => w === "src";
const read = (cmd: string, words: string, isDir: (w: string) => boolean = none): string[] => fileWords(cmd, words.split(" "), isDir);

test("the words after --files up to the next flag are one list, for verify, context, knowledge paths and task changes", () => {
  assert.deepEqual(read("verify", "--files a b"), ["--files", "a,b"]);
  assert.deepEqual(read("verify", "--files a b,c d --profile x"), ["--files", "a,b,c,d", "--profile", "x"]);
  assert.deepEqual(read("context", "--files a b"), ["--files", "a,b"]);
  assert.deepEqual(read("context", "guard --files a b --stage implement"), ["guard", "--files", "a,b", "--stage", "implement"]);
  assert.deepEqual(read("context", "resolve --task T --files a b c"), ["resolve", "--task", "T", "--files", "a,b,c"]);
  assert.deepEqual(read("context", "guard --files a acknowledge"), ["guard", "--files", "a,acknowledge"]);
  assert.deepEqual(read("knowledge", "paths --files a b"), ["paths", "--files", "a,b"]);
  assert.deepEqual(read("task", "changes T --base main --files a b"), ["changes", "T", "--base", "main", "--files", "a,b"]);
});

test("a flag, '-', an empty word and a word that is not after --files are left for the parser", () => {
  for (const words of ["--files --stage implement", "--files -x b", "--files - b", "--files a", "--files", "--changed a", "--files a,b"]) {
    assert.deepEqual(read("verify", words), words.split(" "), words);
  }
  assert.deepEqual(fileWords("verify", ["--files", "a", "", "b"], none), ["--files", "a", "", "b"]);
  assert.deepEqual(fileWords("context", ["guard", "--files", "", "a"], none), ["guard", "--files", "", "a"]);
  assert.deepEqual(read("context", "--files guard"), ["--files", "guard"]);
});

test("another command keeps its words", () => {
  for (const [cmd, words] of [
    ["status", "--files a b"],
    ["knowledge", "paths add id --files a b"],
    ["knowledge", "summary id --files a b"],
    ["task", "finding add T --summary --files a b"],
    ["gh", "pr --files a b"],
  ] as const) {
    assert.deepEqual(read(cmd, words), words.split(" "), `${cmd} ${words}`);
  }
});

test("a context subcommand named after --files is not read as a file: guard would answer 0 having checked nothing", () => {
  for (const sub of ["resolve", "pending", "guard", "acknowledge"]) {
    const message = new RegExp(`put ${sub} before --files`);
    assert.throws(() => read("context", `--files a ${sub}`), message);
    assert.throws(() => read("context", `--files ${sub} a`), message);
    assert.throws(() => read("context", `--task T --files a,b c,${sub}`), message);
  }
});

test("context acknowledge takes no spaced list: a shell pattern would record documents nobody opened", () => {
  assert.throws(() => read("context", "acknowledge --task T --files a b"), /unknown argument: b.*comma-separated/);
  assert.throws(() => read("context", "acknowledge --files a b --stage implement"), /comma-separated/);
  assert.deepEqual(read("context", "acknowledge --task T --files a,b --stage implement"), ["acknowledge", "--task", "T", "--files", "a,b", "--stage", "implement"]);
});

test("a folder in a spaced list is refused: it would not bring its files' documents or tests; one --files value is as before", () => {
  for (const [cmd, words] of [
    ["context", "guard --files a src"],
    ["context", "--files src a"],
    ["context", "guard --files a,src b"],
    ["verify", "--files a src"],
    ["task", "changes T --files src a"],
  ] as const) {
    assert.throws(() => read(cmd, words, src), /src is a folder/, `${cmd} ${words}`);
  }
  assert.deepEqual(read("context", "guard --files src", src), ["guard", "--files", "src"]);
  assert.deepEqual(read("context", "guard --files a,src", src), ["guard", "--files", "a,src"]);
});

test("a word that is a file from the working directory and not from the root is refused: no document would be found for it", () => {
  const below = (w: string): boolean => w === "core/a.ts";
  assert.throws(() => fileWords("context", ["guard", "--files", "core/a.ts", "b"], none, below), /core\/a\.ts is relative to the current directory/);
  assert.throws(() => fileWords("verify", ["--files", "b", "core/a.ts"], none, below), /from the repository's root/);
  assert.throws(() => fileWords("context", ["guard", "--files", "core/a.ts"], none, below), /core\/a\.ts is relative to the current directory/);
  assert.throws(() => fileWords("verify", ["--files", "b,core/a.ts"], none, below), /core\/a\.ts is relative/);
  assert.throws(() => fileWords("task", ["changes", "T", "--files", "b\n core/a.ts "], none, below), /: core\/a\.ts is relative/);
  assert.throws(() => fileWords("knowledge", ["paths", "--files", "b core/a.ts"], none, below), /: core\/a\.ts is relative/);
  // One value keeps what else it had: no folder refusal, nothing told to the note; acknowledge checks its own paths.
  const spaced: string[] = [];
  assert.deepEqual(fileWords("context", ["guard", "--files", "a,src"], src, none, (w) => spaced.push(w)), ["guard", "--files", "a,src"]);
  assert.deepEqual(spaced, []);
  assert.deepEqual(fileWords("context", ["acknowledge", "--files", "core/a.ts"], none, below), ["acknowledge", "--files", "core/a.ts"]);
});
