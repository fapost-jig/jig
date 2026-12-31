// The content check of the `staging:` lines is bounded, and what could not be asked is said (convention-test-layers, layer 2;
// core/staging/files.ts): past a bound, or when the check fails, the names are printed unfiltered and marked so; a command of
// its own that does not answer is "cannot tell".

import assert from "node:assert/strict";
import { test } from "node:test";
import { stagingFileLines } from "../src/core/staging/files.ts";
import type { Bounds } from "../src/core/staging/files.ts";
import { coreCtx, git } from "./kit.ts";
import type { CoreCtxOpts } from "./kit.ts";
import { has, Hist, lacks, promoteScene } from "./promote-kit.ts";

// promoted.txt is in main by a squash that main has moved past; named.txt is not in main at all.
const scene = promoteScene("staging-files-bound", () =>
  new Hist()
    .commit("staging", "P work", { "promoted.txt": "one\n" })
    .commit("staging", "Named", { "named.txt": "n\n" })
    .commit("main", "P (#5)", { "promoted.txt": "one\n" })
    .commit("main", "P follow-up", { "promoted.txt": "two\n" }),
);

const ask = async (dir: string, bounds?: Bounds, wrapExec?: CoreCtxOpts["wrapExec"]): Promise<string> =>
  stagingFileLines(coreCtx(dir, wrapExec === undefined ? {} : { wrapExec }), "T-9", ["promoted.txt", "named.txt"], "analyze", bounds);

const UNCHECKED = "not checked by content";

// Four landings on staging's own line, all by merge: the line followed for the work is its branch's, however long that is.
// T-2's branch is three commits long, and only its first one touches two.txt.
const merged = promoteScene("staging-files-bound-merged", () => {
  const h = new Hist();
  for (const [id, file] of [["T-2", "two.txt"], ["T-3", "three.txt"], ["T-4", "promoted.txt"], ["T-5", "five.txt"]] as const) {
    h.commit(`task/${id}`, `Work of ${id}`, { [file]: "one\n" }, { from: "main" });
    if (id === "T-2") h.commit("task/T-2", "More of T-2", { "more.txt": "m\n" }).commit("task/T-2", "Last of T-2", { "last.txt": "l\n" });
    h.commit("staging", `Merge task/${id} into staging`, {}, { merge: [`task/${id}`] });
  }
  return h.commit("main", "T-4 (#5)", { "promoted.txt": "one\n" }).commit("main", "T-4 follow-up", { "promoted.txt": "two\n" });
});

test("many merge landings keep the content check, and a long branch that a landing merged switches it off", async (t) => {
  const dir = await merged(t);
  const asked = (files: string[]) => stagingFileLines(coreCtx(dir), "T-9", files, "analyze", { line: 2, judged: 50 });
  const out = await asked(["three.txt", "promoted.txt"]);
  has(out, "three.txt");
  lacks(out, "promoted.txt");
  lacks(out, UNCHECKED);
  has(await asked(["two.txt"]), UNCHECKED);
});

test("within the bounds the squashed work is not named; past either bound every name is printed and marked", async (t) => {
  const dir = await scene(t);
  const within = await ask(dir);
  has(within, "named.txt");
  lacks(within, "promoted.txt");
  lacks(within, UNCHECKED);
  for (const bounds of [{ line: 1, judged: 50 }, { line: 200, judged: 0 }]) {
    const past = await ask(dir, bounds);
    has(past, "promoted.txt");
    has(past, "named.txt");
    has(past, UNCHECKED);
  }
});

test("a content check that throws leaves the names, marked", async (t) => {
  const out = await ask(await scene(t), undefined, (inner) => (cmd, args, o) => (args.includes("--octopus") ? Promise.reject(new Error("boom")) : inner(cmd, args, o)));
  has(out, "promoted.txt");
  has(out, UNCHECKED);
});

test("a command that fails, and a walk of staging that answers nothing, are `cannot tell`", async (t) => {
  const dir = await scene(t);
  for (const broken of ["--no-merges", "--timestamp"]) {
    const out = await ask(dir, undefined, (inner) => async (cmd, args, o) => (args.includes(broken) ? { code: 128, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) } : inner(cmd, args, o)));
    assert.equal(out, "staging:   cannot tell whether staging changed these files: git did not answer\n", broken);
  }
});

test("in a partial clone, where reading contents would download them, the names are printed unchecked and no patch is asked for", async (t) => {
  const dir = await scene(t);
  git(dir, "config", "remote.origin.promisor", "true");
  let patches = 0;
  const out = await ask(dir, undefined, (inner) => (cmd, args, o) => {
    if (args.includes("-p")) patches++;
    return inner(cmd, args, o);
  });
  has(out, "promoted.txt");
  has(out, UNCHECKED);
  assert.equal(patches, 0);
});
