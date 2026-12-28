// Whether a branch's work is in its base when a squash brought it there (`branchInBase` of core/housekeeping/remote.ts): the
// squash is told by its patch-id among the base's own commits. The histories are written by one `git fast-import`.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import type { ExecFn } from "../src/core/exec.ts";
import { branchInBase } from "../src/core/housekeeping/remote.ts";
import { tmpDir } from "./helpers.ts";
import { coreCtx, git, gitEnv, repoOnce } from "./kit.ts";

/** More than two batches of base commits, so that the squash, the oldest of them, is in the last one. */
const LATER = 230;

interface Change {
  readonly path: string;
  readonly body: string;
}

const data = (s: string): string => `data ${Buffer.byteLength(s)}\n${s}\n`;

/**
 * `work`: two commits on the root, a text file and a binary one. `main`: the root, their squash, then LATER commits, each to a
 * file of its own. `open`: a branch of the root that landed nowhere.
 */
const repo = repoOnce("branch-in-base", (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  let at = 1700000000;
  const commit = (ref: string, from: string, changes: readonly Change[]): string =>
    `commit refs/heads/${ref}\ncommitter t <t@jig.invalid> ${++at} +0000\n${data(`change on ${ref}`)}${from === "" ? "" : `from ${from}\n`}${changes.map((c) => `M 100644 inline ${c.path}\n${data(c.body)}`).join("")}\n`;
  const text: Change = { path: "text.txt", body: "one\ntwo\n" };
  const binary: Change = { path: "image.bin", body: "\0new\0" };
  const stream = [
    commit("main", "", [{ path: "image.bin", body: "\0old\0" }]),
    commit("work", "refs/heads/main", [text]),
    commit("open", "refs/heads/main", [{ path: "open.txt", body: "open\n" }]),
    commit("work", "", [binary]),
    commit("main", "", [text, binary]),
    ...Array.from({ length: LATER }, (_, i) => commit("main", "", [{ path: `later/${i}.txt`, body: `${i}\n` }])),
  ].join("");
  const r = spawnSync("git", ["-C", dir, "fast-import", "--quiet"], { input: stream, env: gitEnv(dir), encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return dir;
});

test("a squash is found under any number of later base commits, by a number of git processes that does not grow with them", async (t) => {
  const ctx = coreCtx(repo(t));
  assert.equal(await branchInBase(ctx, "refs/heads/work", "refs/heads/main"), true);
  assert.equal(await branchInBase(ctx, "refs/heads/open", "refs/heads/main"), false);
  assert.ok(ctx.gitCalls.length < 30, `${ctx.gitCalls.length} git processes for ${LATER} commits`);
});

test("a squash of a binary file is found when git abbreviates its hashes differently from one process to the next", async (t) => {
  // git picks the length of an abbreviated hash by what the process has read, and patch-id takes in a binary file's `index` line.
  const wrapExec = (inner: ExecFn): ExecFn => (cmd, args, o) => {
    const branchSide = args.includes("diff");
    return inner(cmd, cmd === "git" ? ["-c", `core.abbrev=${branchSide ? 7 : 12}`, ...args] : args, o);
  };
  const ctx = coreCtx(repo(t), { wrapExec });
  assert.equal(await branchInBase(ctx, "refs/heads/work", "refs/heads/main"), true);
});
