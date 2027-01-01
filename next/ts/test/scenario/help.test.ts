// `--help` through the whole CLI (convention-test-layers, layer 3): the answer goes to stdout with status 0, needs no
// repository, and runs and writes nothing. Which words are a request for help is test/command-help.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { tmpDir } from "../helpers.ts";
import { commitAll, git, writeFile } from "../kit.ts";
import { jig } from "../task-helpers.ts";

const listing = (dir: string): string[] => (fs.readdirSync(dir, { recursive: true }) as string[]).filter((f) => !f.split(path.sep).includes(".git")).sort();

test("outside a repository every command that needs one still says its usage", async (t) => {
  const dir = tmpDir(t);
  for (const words of ["init", "upgrade", "self-update", "version", "doctor", "measure", "metrics", "status", "housekeeping", "monitor", "verify", "context guard", "knowledge summary", "pr", "pr comments check", "queue next", "spec list", "checkout task", "writes ship", "notify test"]) {
    const r = await jig(dir, [...words.split(" "), "--help"]);
    assert.equal(r.code, 0, `${words}: ${r.err}`);
    assert.equal(r.err, "", words);
    assert.match(r.out, /^usage:/, words);
  }
  assert.deepEqual(listing(dir), [], "asking for help wrote a file");
});

test("in a project nothing is run or recorded, and --json changes nothing about the answer", async (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  writeFile(dir, ".ai/config.yaml", "forge: none\ngit.base_branch: main\n");
  writeFile(dir, ".gitignore", ".ai/workspace/\n.ai/runtime/\n");
  commitAll(dir, "init");
  const before = listing(dir);
  for (const words of ["housekeeping --help", "self-update --help", "notify test --help", "verify -h", "queue next --help --json"]) {
    const r = await jig(dir, words.split(" "));
    assert.equal(r.code, 0, `${words}: ${r.err}`);
    assert.equal(r.err, "", words);
    assert.match(r.out, /^usage:/, words);
  }
  assert.deepEqual(listing(dir), before, "asking for help wrote a file");
});
