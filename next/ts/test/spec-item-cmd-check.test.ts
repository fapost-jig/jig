// `jig spec item check` (moved from v0.51.2 tests/spec.t.sh, task bash-tests-to-ts-4): one item checked by its handle, or
// every item whose task merged with `--merged`, written in Jig's own tree on `spec/<id>`; the refusals that say what to
// change; the write that already holds the checks; and `agent.git: none`.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { treeGone } from "./owntree-fixture-helpers.ts";
import { aheadOfMain, checkTree, handleOf, itemLines, setLevel, writtenRoadmap } from "./spec-json-helpers.ts";
import { git, jig } from "./task-helpers.ts";

const check = (dir: string, ...args: string[]): ReturnType<typeof jig> => jig(dir, ["spec", "item", "check", "idea-x", ...args]);
const clean = { tree: false, lock: false, worktrees: 1 };

test("one item is checked by its handle, and the handle finds it again", async (t) => {
  const dir = checkTree(t);
  const h = await handleOf(dir, "`t-2` — Active item");
  const r = await check(dir, h);
  assert.equal(r.code, 0, r.out + r.err);
  assert.ok(r.out.includes(`spec item: check ${h} in idea-x`), r.out);
  assert.ok(r.out.includes("branch: spec/idea-x (into main)"), r.out);
  assert.ok(r.out.includes(`commit: ${git(dir, "rev-parse", "spec/idea-x").trim()}`), r.out);
  assert.ok(r.out.includes("merged: no"), r.out);
  assert.equal(
    itemLines(writtenRoadmap(dir)),
    "- [ ] `t-1` — Closed item\n  continued here\n- [x] `t-2` — Active item\n- [ ] `t-3` — Purged item\n- [ ] Plain item\n- [x] `t-4` — Checked item",
  );
  assert.equal(git(dir, "log", "-1", "--format=%B", "spec/idea-x").trim(), "Check a roadmap item of idea-x\n\n`t-2` — Active item");
  // The handle survives the check: the item can be found by it again.
  const again = await jig(dir, ["spec", "item", "check", "idea-x", h, "--json"]);
  assert.ok(again.out.includes('"code":"already-closed"'), again.out);
  assert.deepEqual(treeGone(dir), clean);
});

test("--merged checks only the items whose task merged, then finds nothing left", async (t) => {
  const dir = checkTree(t);
  const r = await check(dir, "--merged", "--json");
  assert.equal(r.code, 0, r.out + r.err);
  assert.ok(r.out.includes('"data":{"spec":"idea-x","items":[{"id":"i-'), r.out);
  assert.ok(r.out.includes('"text":"`t-1` — Closed item continued here","checked":true,"task":"t-1","fog":false,"phase":1},{"id":"i-'), r.out);
  assert.ok(
    r.out.includes('"text":"`t-3` — Purged item","checked":true,"task":"t-3","fog":false,"phase":1}],"write":{"target":"spec:idea-x","branch":"spec/idea-x","base":"main"'),
    r.out,
  );
  assert.equal(
    itemLines(writtenRoadmap(dir)),
    "- [x] `t-1` — Closed item\n  continued here\n- [ ] `t-2` — Active item\n- [x] `t-3` — Purged item\n- [ ] Plain item\n- [x] `t-4` — Checked item",
  );
  assert.equal(git(dir, "log", "-1", "--format=%s", "spec/idea-x").trim(), "Check roadmap items of idea-x");
  assert.ok(git(dir, "log", "-1", "--format=%B", "spec/idea-x").includes("`t-1` — Closed item continued here\n`t-3` — Purged item"));
  // Nothing is left to check now.
  const none = await check(dir, "--merged", "--json");
  assert.ok(none.out.includes('"code":"not-found"'), none.out);
  assert.ok(none.out.includes("no unchecked item of the roadmap of idea-x names a task known to have merged"), none.out);
  assert.deepEqual(treeGone(dir), clean);
});

test("the text answer names every item checked", async (t) => {
  const dir = checkTree(t);
  const r = await check(dir, "--merged");
  assert.equal(r.code, 0, r.out + r.err);
  assert.ok(r.out.includes(`spec item: check ${await handleOf(dir, "`t-1` — Closed item continued here")} in idea-x`), r.out);
  assert.ok(r.out.includes(`spec item: check ${await handleOf(dir, "`t-3` — Purged item")} in idea-x`), r.out);
  assert.ok(r.out.includes("branch: spec/idea-x (into main)"), r.out);
});

test("every refusal says its code and writes nothing", async (t) => {
  const dir = checkTree(t);
  const h = await handleOf(dir, "`t-2` — Active item");
  const code = async (args: readonly string[], want: string): Promise<void> => {
    const r = await check(dir, ...args, "--json");
    assert.ok(r.out.includes(`"code":"${want}"`), `${args.join(" ")}: ${r.out}`);
  };
  await code([], "usage");
  await code([h, "--merged"], "usage");
  await code([h, "--phase", "1"], "usage");
  await code(["--merged", "--text", "x"], "usage");
  await code([h, "--revision", "abc"], "usage");
  await code(["i-000000000000"], "not-found");
  await code([await handleOf(dir, "`t-4` — Checked item")], "already-closed");
  assert.equal(aheadOfMain(dir), 0);
  assert.deepEqual(treeGone(dir), clean);
});

test("the usage refusals say what to change, not only that something is wrong", async (t) => {
  const dir = checkTree(t);
  const h = await handleOf(dir, "`t-2` — Active item");
  const say = async (args: readonly string[], words: string): Promise<void> => {
    const r = await check(dir, ...args);
    assert.equal(r.code, 1, r.out + r.err);
    assert.ok((r.out + r.err).includes(words), r.out + r.err);
  };
  await say([], "spec item check: give an item or --merged");
  await say([h, "--merged"], "spec item check: give one of an item and --merged");
  await say([h, "--phase", "1"], "spec item check: unexpected argument: --phase");
  await say([h, "--text", "x"], "spec item check: unexpected argument: --text");
  assert.deepEqual(treeGone(dir), clean);
});

test("--merged belongs to check alone", async (t) => {
  const dir = checkTree(t);
  const h = await handleOf(dir, "`t-2` — Active item");
  const say = async (args: readonly string[], words: string): Promise<void> => {
    const r = await jig(dir, ["spec", "item", ...args]);
    assert.equal(r.code, 1, r.out + r.err);
    assert.ok((r.out + r.err).includes(words), r.out + r.err);
  };
  await say(["add", "idea-x", "--phase", "1", "--text", "x", "--merged"], "spec item add: unexpected argument: --merged");
  await say(["move", "idea-x", h, "--top", "--merged"], "spec item move: unexpected argument: --merged");
  await say(["file", "idea-x", h, "--task", "t-2", "--merged"], "spec item file: unexpected argument: --merged");
  assert.equal(aheadOfMain(dir), 0);
  assert.deepEqual(treeGone(dir), clean);
});

// After `--merged` wrote its checks, they wait on spec/<id>: a second run finds nothing to check and says where the checks
// are. Status stays quiet about the roadmap, for the command it would advise has nothing left to do.
test("--merged names the write that already holds the checks, and status and list go quiet", async (t) => {
  const dir = checkTree(t);
  let r = await jig(dir, ["status"]);
  assert.ok(r.out.includes("roadmap behind: idea-x — 2 merged but unchecked (jig spec item check idea-x --merged)"), r.out);
  r = await check(dir, "--merged");
  assert.equal(r.code, 0, r.out + r.err);
  r = await check(dir, "--merged");
  assert.equal(r.code, 1);
  assert.ok(
    (r.out + r.err).includes("names a task known to have merged; spec/idea-x still waits to reach main: checks made there land with it"),
    r.out + r.err,
  );
  r = await jig(dir, ["status"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(!r.out.includes("roadmap behind"), r.out);
  r = await jig(dir, ["spec", "list"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(!r.out.includes("merged but unchecked"), r.out);
  assert.deepEqual(treeGone(dir), clean);
});

test("at agent.git none a check is refused and writes nothing", async (t) => {
  const dir = checkTree(t);
  setLevel(dir, "none");
  const r = await check(dir, "--merged", "--json");
  assert.ok(r.out.includes('"code":"git-not-allowed"'), r.out);
  assert.equal(aheadOfMain(dir), 0);
});

// The workspace of a merged task is gone (housekeeping purged it): `spec done` cannot read its task.md, and says which pull
// request-bound command checks the item instead. It never writes the working tree.
test("spec done for a task with no workspace names the item check and writes nothing", async (t) => {
  const dir = checkTree(t);
  const h = await handleOf(dir, "`t-3` — Purged item");
  const roadmap = (): string => fs.readFileSync(path.join(dir, ".ai/specs/idea-x/roadmap.md"), "utf8");
  const before = roadmap();
  let r = await jig(dir, ["spec", "done", "t-3"]);
  assert.equal(r.code, 1);
  assert.ok((r.out + r.err).includes("t-3 has no workspace here"), r.out + r.err);
  assert.ok((r.out + r.err).includes(`jig spec item check idea-x ${h}`), r.out + r.err);
  assert.equal(roadmap(), before);
  r = await jig(dir, ["spec", "done", "nobody"]);
  assert.equal(r.code, 1);
  assert.ok((r.out + r.err).includes("unknown task: nobody"), r.out + r.err);
});
