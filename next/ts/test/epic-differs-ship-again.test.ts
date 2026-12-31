// `jig spec ship` of a removal committed already, and of an epic whose spec marks nothing (core/spec/differs.ts;
// convention-test-layers, layer 2): the decisions that differ from the request go into the body alone, and without a mark
// the text stays as it was given. The ship that commits the removal is epic-differs-ship.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { FIRST, HEADING, SPEC, specPath } from "./epic-differs-kit.ts";
import { cutEpics, DIRECT, message, removalStaged, specShipRun } from "./epic-kit.ts";
import { Stub } from "./forge-stub.ts";
import { git, writeFile } from "./kit.ts";
import { has, lacks, promoteScene } from "./promote-kit.ts";

/** epic/x with the marked spec, epic/y with none. */
const scene = promoteScene("differs-ship-again", () => cutEpics(["x", "y"], DIRECT).commit("epic/x", "Spec of x", { [specPath()]: SPEC }));

const committed = (dir: string): string => git(dir, "log", "-1", "--format=%B");

test("with the removal committed already the block goes into the body alone, a line the person wrote not twice", async (t) => {
  const dir = await scene(t);
  git(dir, "checkout", "-q", "-b", "finish/x", "origin/epic/x");
  git(dir, "rm", "-rq", ".ai/specs/x");
  git(dir, "commit", "-q", "-m", "Remove the spec");
  message(dir);
  writeFile(dir, "body.md", `Mine.\n\n${HEADING}\n${FIRST}\n`);
  const stub = new Stub(dir);
  const r = await specShipRun(dir, stub, "x", "--body-file", "body.md");
  assert.equal(r.rc, 0, r.all);
  has(r.out, "decisions that differ from the request named: 1\n");
  assert.equal(committed(dir).trimEnd(), "Remove the spec");
  assert.equal((stub.createBody ?? "").split(FIRST).length, 2, stub.createBody);
  has(stub.createBody ?? "", "- jobs run in the sandbox too");
});

test("an epic without a mark ships the text it was given", async (t) => {
  const dir = await scene(t);
  git(dir, "checkout", "-q", "epic/y");
  removalStaged(dir, "y");
  const stub = new Stub(dir);
  const r = await specShipRun(dir, stub, "y");
  assert.equal(r.rc, 0, r.all);
  lacks(r.all, "differ");
  assert.equal(committed(dir).trimEnd(), "Finish epic x\n\nAll of it.");
  assert.equal(stub.createBody, "\nAll of it.\n");
});
