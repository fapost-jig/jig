// The run's memory of git's answers to reads (core/exec.ts runExec, gitRead, gitLooks, runFact, waitSeconds;
// adr-20261212-a-run-remembers-gits-answers-to-reads) and the in-process blob hash of the instructions section
// (core/install/section.ts blobHash). A stale answer is silently wrong, so what counts as a read and what makes an answer
// stale are pinned here, not only by the suites that pass with the memory on.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { test } from "node:test";
import { exec as realExec, gitLooks, gitRead, runExec, runFact, waitSeconds } from "../src/core/exec.ts";
import type { ExecFn, ExecResult } from "../src/core/exec.ts";
import { blobHash } from "../src/core/install/section.ts";
import { generation, moved } from "../src/core/os/generation.ts";
import { tmpDir } from "./helpers.ts";

const C = ["-c", "core.fsmonitor=false", "-C", "/r"];

test("only commands that read refs, layout or configuration count as reads", () => {
  const reads = [
    ["rev-parse", "--show-toplevel"],
    ["show-ref", "--verify", "refs/heads/main"],
    ["check-ref-format", "--branch", "x"],
    ["merge-base", "a", "b"],
    ["for-each-ref", "--format=%(refname)"],
    ["symbolic-ref", "HEAD"],
    ["symbolic-ref", "--short", "HEAD"],
    ["tag", "--points-at", "HEAD"],
    ["tag", "--list", "v*"],
    ["remote", "get-url", "origin"],
    ["config", "--get", "user.name"],
    ["config", "--get-all", "remote.origin.fetch"],
    ["config", "--get-regexp", "^branch\\."],
  ];
  const writes = [
    ["symbolic-ref", "HEAD", "refs/heads/x"],
    ["symbolic-ref", "-d", "HEAD"],
    ["tag", "v1"],
    ["tag", "-d", "v1"],
    ["config", "k", "v"],
    ["config", "--unset", "k"],
    ["config", "--add", "k", "v"],
    ["remote", "add", "origin", "u"],
    ["remote", "set-url", "origin", "u"],
    ["update-ref", "refs/heads/x", "HEAD"],
    ["commit", "-m", "x"],
    ["worktree", "add", "../w"],
    ["--git-dir=/x", "rev-parse", "HEAD"],
  ];
  for (const a of reads) assert.equal(gitRead([...C, ...a]), true, a.join(" "));
  for (const a of writes) assert.equal(gitRead([...C, ...a]), false, a.join(" "));
});

test("looks at the tree are told apart from commands that may write", () => {
  for (const a of [["status", "--porcelain"], ["diff", "--quiet"], ["diff-tree", "--stdin", "-r"], ["ls-files", "-z"], ["hash-object", "--stdin"], ["worktree", "list", "--porcelain"], ["log", "-1"]]) {
    assert.equal(gitLooks([...C, ...a]), true, a.join(" "));
  }
  for (const a of [["hash-object", "-w", "--stdin"], ["diff", "--output=x"], ["log", "--output", "x"], ["worktree", "remove", "w"], ["add", "."], ["checkout", "x"]]) {
    assert.equal(gitLooks([...C, ...a]), false, a.join(" "));
  }
});

/** A fake git that counts the calls and answers with the number of the call. */
function counting(): { exec: ExecFn; calls: () => number } {
  let n = 0;
  const exec: ExecFn = async () => {
    n++;
    return { code: 0, stdout: Buffer.from(String(n)), stderr: Buffer.alloc(0) } satisfies ExecResult;
  };
  return { exec, calls: () => n };
}

test("a read is answered once until something that may write runs, and then asked again", async () => {
  const f = counting();
  const run = runExec(f.exec);
  const read = ["rev-parse", "HEAD"];
  const a = await run("git", read);
  assert.equal(String((await run("git", read)).stdout), String(a.stdout));
  await run("git", ["status"]);
  assert.equal(String((await run("git", read)).stdout), String(a.stdout), "a look leaves the answer good");
  await run("git", ["update-ref", "refs/heads/x", "HEAD"]);
  assert.notEqual(String((await run("git", read)).stdout), String(a.stdout), "a write makes it stale");
  const before = f.calls();
  await run("gh", ["api", "x"]);
  await run("git", read);
  assert.equal(f.calls(), before + 2, "any other program makes it stale too");
});

test("calls with input, a terminal or a time limit are never remembered, nor are different environments confused", async () => {
  const f = counting();
  const run = runExec(f.exec);
  const read = ["config", "--get", "user.name"];
  await run("git", read, { timeoutMs: 1000 });
  await run("git", read, { timeoutMs: 1000 });
  assert.equal(f.calls(), 2);
  await run("git", read);
  await run("git", read, { env: { HOME: undefined } });
  await run("git", read, { env: {} });
  assert.equal(f.calls(), 5, "removing HOME, inheriting it and the plain call are three questions");
});

test("a failure to start is not remembered", async () => {
  let n = 0;
  const run = runExec(async () => {
    n++;
    if (n === 1) throw new Error("ENOENT");
    return { code: 0, stdout: Buffer.from("ok"), stderr: Buffer.alloc(0) };
  });
  await assert.rejects(run("git", ["rev-parse", "HEAD"]));
  assert.equal(String((await run("git", ["rev-parse", "HEAD"])).stdout), "ok");
});

test("a run's facts are kept while nothing moved, and a fact worked out while something moved is not kept", async () => {
  const run = runExec(counting().exec);
  let n = 0;
  const v1 = await runFact(run, "k", async () => ++n);
  assert.equal(await runFact(run, "k", async () => ++n), v1);
  moved();
  assert.equal(await runFact(run, "k", async () => ++n), 2);
  const during = await runFact(run, "j", async () => {
    moved();
    return ++n;
  });
  assert.equal(await runFact(run, "j", async () => ++n), during + 1);
  // An executor not made by runExec remembers nothing.
  assert.equal(await runFact(realExec, "k", async () => 42), 42);
  assert.equal(await runFact(realExec, "k", async () => 43), 43);
});

test("a wait moves the generation: another process may have written meanwhile", async () => {
  const g = generation();
  await waitSeconds(0);
  assert.ok(generation() > g);
});

test("a real repository: a branch made between two reads is seen by the second", async (t) => {
  const dir = tmpDir(t);
  const git = (...a: string[]): string => execFileSync("git", ["-C", dir, ...a], { encoding: "utf8" });
  git("init", "-q", "-b", "main");
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "x");
  const run = runExec(realExec);
  const ask = async (): Promise<number> => (await run("git", ["-C", dir, "show-ref", "--verify", "--quiet", "refs/heads/b"])).code;
  assert.notEqual(await ask(), 0);
  await run("git", ["-C", dir, "branch", "b"]);
  assert.equal(await ask(), 0);
});

test("the blob hash is git's, for SHA-1 and SHA-256 repositories", (t) => {
  const bytes = Buffer.from("## Jig\r\nsection ü\n", "utf8");
  for (const format of ["sha1", "sha256"] as const) {
    const dir = tmpDir(t);
    execFileSync("git", ["init", "-q", `--object-format=${format}`, dir]);
    const file = `${dir}/f`;
    fs.writeFileSync(file, bytes);
    const want = execFileSync("git", ["-C", dir, "hash-object", "f"], { encoding: "utf8" }).trim();
    assert.equal(blobHash(format, bytes), want, format);
  }
});
