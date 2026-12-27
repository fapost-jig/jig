// `branchIds`, the ids of `jig task promote --all`, where one change is in the history more than once, and where the branch of a
// task squash-landed on staging is not in this clone (convention-test-layers, layer 2;
// adr-20261214-work-on-staging-is-told-by-content-where-ancestry-is-silent). The plain squash is promote-squash-staging.test.ts.

import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { git } from "./kit.ts";
import type { CoreCtxOpts, TestCtx } from "./kit.ts";
import { tmpDir } from "./helpers.ts";
import { allIds, has, Hist, judged, promoteBase, PromoForge, rev, twoCommits } from "./promote-kit.ts";

const base = promoteBase("git");

// Both of its promotions are merged, and their content is what main shows again and again: neither says the last change is there.
test("a change made on, off and on again on one branch is taken", async (t) => {
  const dir = await base(t);
  new Hist()
    .mergeIn("main", "task/T-1", "Merge T-1")
    .colleague("main", "flag.txt", "off")
    .mergeIn("staging", "main", "Merge main")
    .task("T-2", "flag.txt", "on")
    .land("T-2", "task/T-2", "Land T-2", { "flag.txt": "on\n" })
    .commit("main", "T-2 on (#5)", { "flag.txt": "on\n" })
    .commit("task/T-2", "Off", { "flag.txt": "off\n" })
    .land("T-2", "task/T-2", "Land T-2 off", { "flag.txt": "off\n" })
    .commit("main", "T-2 off (#6)", { "flag.txt": "off\n" })
    .commit("task/T-2", "On again", { "flag.txt": "on\n" })
    .land("T-2", "task/T-2", "Land T-2 on again", { "flag.txt": "on\n" })
    .apply(dir);
  const forge = new PromoForge();
  forge.mergedPr("T-2", rev(dir, "origin/task/T-2~2"));
  forge.mergedPr("T-2", rev(dir, "origin/task/T-2~1"));
  assert.deepEqual((await allIds(dir, "", { forge })).ids, ["T-2"]);
  assert.equal((await judged(dir, { id: "T-2", forge })).j.kind, "ok");
});

test("a change made again after its revert in main is taken, whatever older tasks are open", async (t) => {
  const dir = await base(t);
  new Hist()
    .colleague("main", "flag.txt", "off")
    .colleague("main", "flag.txt", "on", "On")
    .colleague("main", "flag.txt", "off", "Revert on")
    .mergeIn("staging", "main", "Merge main")
    .task("T-9", "flag.txt", "on")
    .land("T-9", "task/T-9", "Land T-9", { "flag.txt": "on\n" })
    .apply(dir);
  assert.deepEqual((await allIds(dir)).ids, ["T-1", "T-9"]);
});

/** A clone with staging and main and no task branch, as a pipeline may have one: T-2 is squashed into staging. */
async function narrow(t: TestCtx): Promise<string> {
  const dir = await base(t);
  twoCommits().commit("staging", "T-2 (#2)", { "two.txt": "first\nsecond\n" }).apply(dir);
  const parent = tmpDir(t);
  git(parent, "clone", "-q", "--no-local", "--single-branch", "--branch", "staging", path.join(dir, "origin.git"), "narrow");
  const clone = path.join(parent, "narrow");
  git(clone, "fetch", "-q", "origin", "+refs/heads/main:refs/remotes/origin/main");
  return clone;
}

test("a squash-landed task whose branch this clone never fetched is fetched and taken", async (t) => {
  const { ids } = await allIds(await narrow(t), "", { env: { CI: "true" } });
  assert.deepEqual(ids, ["T-2"]);
});

test("a task whose branch cannot be fetched is named as not judged", async (t) => {
  const noTask: NonNullable<CoreCtxOpts["wrapExec"]> = (inner) => (cmd, args, opts) =>
    cmd === "git" && args.includes("fetch") && args.some((a) => a.includes("refs/heads/task/"))
      ? Promise.resolve({ code: 128, stdout: Buffer.alloc(0), stderr: Buffer.from("fatal: could not read from remote repository\n") })
      : inner(cmd, args, opts);
  const { ids, p } = await allIds(await narrow(t), "", { env: { CI: "true" }, wrapExec: noTask });
  assert.deepEqual(ids, []);
  has(p.out(), "task promote: not judged, their branches could not be fetched: T-2 (fatal: could not read from remote repository)");
});
