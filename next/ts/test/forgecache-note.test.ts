// `forgeCacheNote` (core/staging/forgecache.ts): the line a Jig command puts at the top of the forge cache after its own forge
// action — upsert in place of the same head and base, what is carried from the line it replaces and when, the columns a merged or
// closed line clears, the lookup by address, nothing written for a pull request with no head and base, the owner's cache from a
// worktree that borrows its tasks directory, and the header kept.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fixedClock } from "../src/core/clock.ts";
import { forgeCacheNote } from "../src/core/staging/forgecache.ts";
import type { ForgeNote } from "../src/core/staging/forgecache.ts";
import { hkPlainProject } from "./hk-policy-helpers.ts";
import { rawCacheRows, tabs } from "./hk-tree-helpers.ts";
import { execWith, git, ok } from "./task-helpers.ts";
import { startFiled } from "./task-worktree-helpers.ts";
import { setConfig } from "./config-helpers.ts";

const U = "https://github.com/example/example/pull";
const NOW = "2026-12-16T10:00:00Z";
const HEADER = "# jig forge cache: <head> <base> <state> <ci> <fetched_at> <head-commit> <url> <mergeable> <review> <waiting_for> [<reviewed_at>], written by jig housekeeping, jig refresh --forge and Jig's own forge actions\n";
const cacheFile = (dir: string): string => path.join(dir, ".ai", "runtime", "forge-cache");

const note = (dir: string, n: ForgeNote): Promise<void> => forgeCacheNote({ root: fs.realpathSync.native(dir), exec: execWith(dir, undefined), clock: fixedClock(Date.parse(NOW) / 1000) }, n);

function seed(dir: string, ...rows: string[]): void {
  fs.mkdirSync(path.dirname(cacheFile(dir)), { recursive: true });
  fs.writeFileSync(cacheFile(dir), `${HEADER}${rows.map((r) => `${r}\n`).join("")}`);
}

const OLD = "2026-10-01T00:00:00Z";
const a1 = tabs("task/a", "main", "open", "green", OLD, "aaa", `${U}/1`, "mergeable", "approved", "-");
const b1 = tabs("task/b", "main", "open", "red", OLD, "bbb", `${U}/2`, "conflicting", "waiting", "ann,bo", "2026-10-01T00:00:00Z");

test("a note puts the line at the top in place of the same head and base, and keeps the others and the header", async (t) => {
  const dir = hkPlainProject(t);
  seed(dir, b1, a1);
  await note(dir, { state: "open", head: "task/a", base: "main", url: `${U}/1`, commit: "aaa" });
  const text = fs.readFileSync(cacheFile(dir), "utf8");
  assert.ok(text.startsWith(HEADER), text);
  assert.deepEqual(rawCacheRows(dir).map((c) => c.slice(0, 3)), [["task/a", "main", "open"], ["task/b", "main", "open"]]);
  assert.equal(rawCacheRows(dir).length, 2);
  assert.equal(rawCacheRows(dir)[0]?.[4], NOW);
  assert.deepEqual(rawCacheRows(dir)[1], b1.split("\t"));
});

test("with no cache yet a note makes one", async (t) => {
  const dir = hkPlainProject(t);
  await note(dir, { state: "open", head: "task/n", base: "main", url: `${U}/9`, commit: "0abc" });
  assert.deepEqual(rawCacheRows(dir), [tabs("task/n", "main", "open", "-", NOW, "0abc", `${U}/9`, "-", "-", "-")].map((l) => l.split("\t")));
});

test("an open line keeps its checks and review at the same commit, and loses them at a new one", async (t) => {
  const dir = hkPlainProject(t);
  seed(dir, a1);
  await note(dir, { state: "open", head: "task/a", base: "main", commit: "aaa" });
  assert.deepEqual(rawCacheRows(dir)[0], tabs("task/a", "main", "open", "green", NOW, "aaa", `${U}/1`, "mergeable", "approved", "-").split("\t"));
  // No commit given: the old one stays, so the facts do.
  await note(dir, { state: "open", head: "task/a", base: "main" });
  assert.deepEqual(rawCacheRows(dir)[0], tabs("task/a", "main", "open", "green", NOW, "aaa", `${U}/1`, "mergeable", "approved", "-").split("\t"));
  // A new commit means new checks: nothing is carried, the address is.
  await note(dir, { state: "open", head: "task/a", base: "main", commit: "bbb" });
  assert.deepEqual(rawCacheRows(dir)[0], tabs("task/a", "main", "open", "-", NOW, "bbb", `${U}/1`, "-", "-", "-").split("\t"));
});

test("the review of a request replaces the old one and keeps the checks", async (t) => {
  const dir = hkPlainProject(t);
  seed(dir, a1);
  await note(dir, { state: "open", url: `${U}/1`, review: "waiting", waiting: "ann,bo" });
  assert.deepEqual(rawCacheRows(dir)[0], tabs("task/a", "main", "open", "green", NOW, "aaa", `${U}/1`, "mergeable", "waiting", "ann,bo").split("\t"));
});

test("a given fact beats the carried one; a word the cache does not know is `-`", async (t) => {
  const dir = hkPlainProject(t);
  seed(dir, a1);
  await note(dir, { state: "open", head: "task/a", base: "main", ci: "pending", mergeable: "weird" });
  assert.deepEqual(rawCacheRows(dir)[0]?.slice(3, 4).concat(rawCacheRows(dir)[0]?.slice(7, 8) ?? []), ["pending", "-"]);
});

test("a merged or closed line clears checks, mergeability and review, and has no eleventh column", async (t) => {
  const dir = hkPlainProject(t);
  seed(dir, b1);
  await note(dir, { state: "merged", url: `${U}/2` });
  assert.deepEqual(rawCacheRows(dir)[0], tabs("task/b", "main", "merged", "-", NOW, "bbb", `${U}/2`, "-", "-", "-").split("\t"));
  await note(dir, { state: "closed", head: "task/b", base: "main" });
  assert.deepEqual(rawCacheRows(dir)[0], tabs("task/b", "main", "closed", "-", NOW, "bbb", `${U}/2`, "-", "-", "-").split("\t"));
});

test("an old line that was not open carries nothing into an open one", async (t) => {
  const dir = hkPlainProject(t);
  seed(dir, tabs("task/a", "main", "closed", "-", OLD, "aaa", `${U}/1`, "-", "-", "-"));
  await note(dir, { state: "open", head: "task/a", base: "main", commit: "aaa", ci: "green" });
  assert.deepEqual(rawCacheRows(dir)[0]?.slice(2, 4), ["open", "green"]);
});

test("the address finds the line: its head and base are used, and a line of another pair stays", async (t) => {
  const dir = hkPlainProject(t);
  seed(dir, a1, b1);
  await note(dir, { state: "merged", url: `${U}/2` });
  assert.deepEqual(rawCacheRows(dir).map((c) => c.slice(0, 3)), [["task/b", "main", "merged"], ["task/a", "main", "open"]]);
});

test("a note with no head and base to go by writes nothing", async (t) => {
  const dir = hkPlainProject(t);
  await note(dir, { state: "merged", url: `${U}/404` });
  assert.ok(!fs.existsSync(cacheFile(dir)));
  seed(dir, a1);
  const before = fs.readFileSync(cacheFile(dir), "utf8");
  await note(dir, { state: "merged", url: `${U}/404` });
  await note(dir, { state: "merged" });
  assert.equal(fs.readFileSync(cacheFile(dir), "utf8"), before);
});

test("a note leaves no temporary file and never throws", async (t) => {
  const dir = hkPlainProject(t);
  seed(dir, a1);
  await note(dir, { state: "merged", head: "task/a", base: "main" });
  assert.deepEqual(fs.readdirSync(path.dirname(cacheFile(dir))).filter((n) => n.includes(".tmp.")), []);
  // A cache directory that cannot be made is nothing, not a failure.
  const blocked = hkPlainProject(t);
  fs.writeFileSync(path.join(blocked, ".ai", "runtime"), "a file where the directory goes");
  await assert.doesNotReject(note(blocked, { state: "open", head: "task/z", base: "main" }));
});

test("from a worktree that borrows the tasks directory the owner's cache is written", async (t) => {
  const dir = hkPlainProject(t);
  setConfig(dir, "forge", "github");
  git(dir, "commit", "-q", "-am", "forge");
  await ok(dir, ["task", "new", "x1"]);
  const { wt } = await startFiled(dir, "x1");
  assert.ok(fs.lstatSync(path.join(wt, ".ai", "workspace", "tasks")).isSymbolicLink());
  await note(wt, { state: "open", head: "task/x1", base: "main", url: `${U}/7`, commit: "abc" });
  assert.deepEqual(rawCacheRows(dir).map((c) => c.slice(0, 3)), [["task/x1", "main", "open"]]);
  assert.ok(!fs.existsSync(cacheFile(wt)));
});
