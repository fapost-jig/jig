// `jig spec epic <id> --finish` over a spec that marks decisions as differing from the request (core/spec/differs.ts,
// convention-test-layers, layer 2): it prints them, refuses marks the ship would not read, says nothing without any; and
// the removed spec is found in git also past a merge of the default branch and a deletion made inside a merge.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { removedDiffering } from "../src/core/spec/differs.ts";
import { BLOCK, FIRST, HEADING, SECOND, SPEC, specPath } from "./epic-differs-kit.ts";
import { cutEpics, DIRECT, roadmapPath, specEpicRun } from "./epic-kit.ts";
import { coreCtx, git, writeFile } from "./kit.ts";
import { has, lacks, promoteScene } from "./promote-kit.ts";

/** epic/x with the marked spec, epic/y with no spec.md. */
const scene = promoteScene("differs-finish", () => cutEpics(["x", "y"], DIRECT).commit("epic/x", "Spec of x", { [specPath()]: SPEC }));

const LINES = [FIRST, SECOND].map((l) => l.slice(2));

test("finish prints the marked decisions after the removal, and nothing of them without a mark", async (t) => {
  const dir = await scene(t);
  git(dir, "checkout", "-q", "epic/x");
  const r = await specEpicRun(dir, "x", "--finish");
  assert.equal(r.rc, 0, r.all);
  // What a spec command prints is the file's bytes.
  const out = Buffer.from(r.out, "latin1").toString("utf8");
  has(out, `removed: .ai/specs/x`);
  has(out, `\n${BLOCK}release: none`);

  git(dir, "reset", "-q", "--hard");
  git(dir, "checkout", "-q", "epic/y");
  const plain = await specEpicRun(dir, "y", "--finish");
  assert.equal(plain.rc, 0, plain.all);
  lacks(plain.all, HEADING);
});

test("marks that are not the committed ones refuse the finish before the spec goes; committed, it goes", async (t) => {
  const dir = await scene(t);
  git(dir, "checkout", "-q", "epic/x");
  writeFile(dir, specPath(), `${SPEC}- Differs from the request: said at the last moment.\n`);
  const r = await specEpicRun(dir, "x", "--finish");
  assert.equal(r.rc, 1, r.all);
  has(r.err, "spec epic: the decisions .ai/specs/x/spec.md marks as differing from the request are not the committed ones; commit spec.md first");
  assert.ok(fs.existsSync(path.join(dir, roadmapPath())), "the spec stays");

  git(dir, "commit", "-q", "-am", "The last decision");
  const again = await specEpicRun(dir, "x", "--finish");
  assert.equal(again.rc, 0, again.all);
  has(again.out, "- said at the last moment.\n");
});

test("the removed spec is read past a merged default branch and from a removal inside a merge", async (t) => {
  const dir = await scene(t);
  git(dir, "checkout", "-q", "-B", "main", "origin/main");
  writeFile(dir, "other.txt", "another change on main\n");
  git(dir, "add", "other.txt");
  git(dir, "commit", "-q", "-m", "main moved");

  // main still has the spec: the merge of it is not where the spec was removed.
  git(dir, "checkout", "-q", "-B", "moved", "origin/epic/x");
  git(dir, "rm", "-rq", ".ai/specs/x");
  git(dir, "commit", "-q", "-m", "Finish x");
  git(dir, "merge", "-q", "--no-ff", "-m", "Merge main", "main");
  assert.deepEqual(await removedDiffering(coreCtx(dir), "x", "HEAD"), LINES);

  git(dir, "checkout", "-q", "-B", "inmerge", "origin/epic/x");
  git(dir, "merge", "-q", "--no-ff", "--no-commit", "main");
  git(dir, "rm", "-rqf", ".ai/specs/x");
  git(dir, "commit", "-q", "-m", "Merge main and finish x");
  assert.deepEqual(await removedDiffering(coreCtx(dir), "x", "HEAD"), LINES);

  assert.equal(await removedDiffering(coreCtx(dir), "nowhere", "HEAD"), undefined);
});
