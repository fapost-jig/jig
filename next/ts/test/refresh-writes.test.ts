// `jig refresh` and the writes in Jig's own tree: it closes the writes that are over — a pull request squash-merged with the
// base moved past it, one closed unmerged — each under the lock and judged from the record, says in words which it closed, and
// leaves a write whose pull request is still open, one it could not judge for want of a fetch, one another write holds the lock
// of, and a closed write with edits that never reached origin. It is no write of Jig's, so it closes one at agent.git none too.
// Moved from tests/writes.t.sh as of v0.51.2 and its live test (task bash-tests-to-ts-7); rests on
// adr-20261112-refresh-brings-the-clone-up-to-origin and adr-20261104-a-write-goes-in-jigs-own-tree.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { git } from "./task-helpers.ts";
import { ownTree, setLevel } from "./spec-json-helpers.ts";
import { add, holdLock, lockRun, recordOf, run, withGh } from "./writes-tree-helpers.ts";
import { pullRequestIs, squashThenMoved } from "./writes-history-helpers.ts";

const nowhere = (dir: string): string => path.join(dir, "nowhere.git");

test("refresh closes a write a squash merged and the base moved past, in JSON, once", async (t) => {
  const rig = withGh(ownTree(t, "pr"));
  const { dir } = rig;
  await add(rig, "First");
  squashThenMoved(t, rig);
  rig.gh!.state = "MERGED";
  assert.ok((await run(rig, ["writes"])).out.includes("spec:idea-x"));
  let r = await run(rig, ["refresh", "--json"]);
  assert.equal(r.code, 0, r.err + r.out);
  assert.ok(r.out.includes('"writes":[{"target":"spec:idea-x","branch":"spec/idea-x","reason":"merged"}]'), r.out);
  assert.ok(recordOf(dir).includes("merged: 1"));
  assert.ok((await run(rig, ["writes", "--json"])).out.includes('"writes":[]'));
  // Closed once: the next refresh has nothing to close.
  r = await run(rig, ["refresh"]);
  assert.equal(r.code, 0, r.err + r.out);
  assert.ok(!r.out.includes("writes:"), r.out);
});

test("refresh says in words which write it closed", async (t) => {
  const rig = withGh(ownTree(t, "pr"));
  await add(rig, "First");
  squashThenMoved(t, rig);
  rig.gh!.state = "MERGED";
  const r = await run(rig, ["refresh"]);
  assert.equal(r.code, 0, r.err + r.out);
  assert.ok(r.out.includes("writes: closed spec:idea-x on spec/idea-x (merged)"), r.out);
});

test("refresh leaves a write whose pull request is still open", async (t) => {
  const rig = withGh(ownTree(t, "pr"));
  const { dir } = rig;
  await add(rig, "First");
  rig.gh!.state = "OPEN";
  const before = recordOf(dir);
  const r = await run(rig, ["refresh", "--json"]);
  assert.equal(r.code, 0, r.err + r.out);
  assert.ok(r.out.includes('"writes":[]'), r.out);
  assert.equal(recordOf(dir), before);
  assert.ok((await run(rig, ["writes"])).out.includes("spec:idea-x"));
});

test("refresh closes a write whose pull request was closed unmerged", async (t) => {
  const rig = withGh(ownTree(t, "pr"));
  const { dir } = rig;
  await add(rig, "Turned down");
  pullRequestIs(rig, "CLOSED");
  const r = await run(rig, ["refresh", "--json"]);
  assert.equal(r.code, 0, r.err + r.out);
  assert.ok(r.out.includes('"reason":"closed"'), r.out);
  assert.ok(recordOf(dir).includes("ended: closed"));
  assert.ok((await run(rig, ["writes", "--json"])).out.includes('"writes":[]'));
});

test("after a failed fetch refresh asks the forge nothing and leaves the writes alone", async (t) => {
  // Judged on an old view, a write still open could read as over: without a fetch that reached origin, refresh asks nobody.
  const rig = withGh(ownTree(t, "pr"));
  const { dir, gh } = rig;
  await add(rig, "First");
  squashThenMoved(t, rig);
  gh!.state = "MERGED";
  git(dir, "fetch", "-q", "origin");
  git(dir, "remote", "set-url", "origin", nowhere(dir));
  const before = recordOf(dir);
  const asked = gh!.calls.length;
  const r = await run(rig, ["refresh", "--json"]);
  assert.equal(r.code, 0, r.err + r.out);
  assert.ok(r.out.includes('"fetch":{"outcome":"failed"'), r.out);
  assert.ok(r.out.includes('"writes":[]'), r.out);
  assert.equal(recordOf(dir), before);
  assert.equal(gh!.calls.length, asked, "refresh asked the forge after a failed fetch");
});

test("refresh closes a write at agent.git none too: all it changes is the record", async (t) => {
  const rig = withGh(ownTree(t, "pr"));
  const { dir } = rig;
  await add(rig, "First");
  squashThenMoved(t, rig);
  rig.gh!.state = "MERGED";
  setLevel(dir, "none");
  const r = await run(rig, ["refresh", "--json"]);
  assert.equal(r.code, 0, r.err + r.out);
  assert.ok(r.out.includes('"reason":"merged"'), r.out);
});

test("refresh leaves a write while another write holds the lock, for the next refresh", async (t) => {
  const rig = withGh(ownTree(t, "pr"));
  const { dir } = rig;
  await add(rig, "First");
  squashThenMoved(t, rig);
  rig.gh!.state = "MERGED";
  // A process that lives, and is not the jig below.
  holdLock(dir);
  const before = recordOf(dir);
  const r = await run(rig, ["refresh", "--json"]);
  assert.equal(r.code, 0, r.err + r.out);
  assert.ok(r.out.includes('"writes":[]'), r.out);
  assert.equal(recordOf(dir), before);
  assert.ok(fs.readFileSync(lockRun(dir), "utf8").includes(`pid: ${process.ppid}`));
});

test("refresh leaves a closed write with edits that never reached origin, which still waits", async (t) => {
  const rig = withGh(ownTree(t, "pr"));
  const { dir } = rig;
  await add(rig, "Turned down");
  setLevel(dir, "commit");
  const r0 = await add(rig, "Kept here");
  assert.equal(r0.code, 0, r0.err + r0.out);
  pullRequestIs(rig, "CLOSED");
  const before = recordOf(dir);
  let r = await run(rig, ["refresh", "--json"]);
  assert.equal(r.code, 0, r.err + r.out);
  assert.ok(r.out.includes('"writes":[]'), r.out);
  assert.equal(recordOf(dir), before);
  r = await run(rig, ["writes", "ship", "spec:idea-x", "--json"]);
  assert.ok(r.out.includes('"code":"write-still-waits"'), r.out);
});
