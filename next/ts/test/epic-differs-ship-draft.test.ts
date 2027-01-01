// A draft that was open already gets the new text from `jig spec ship`, so nothing is said of an old one
// (core/spec/differs.ts; convention-test-layers, layer 2). Beside epic-differs-ship-open.

import assert from "node:assert/strict";
import { test } from "node:test";
import { SPEC, specPath } from "./epic-differs-kit.ts";
import { cutEpics, DIRECT, removalStaged, specShipRun } from "./epic-kit.ts";
import { Stub } from "./forge-stub.ts";
import { git } from "./kit.ts";
import { has, lacks, promoteScene } from "./promote-kit.ts";

/** epic/x with the marked spec. */
const scene = promoteScene("differs-ship-draft", () => cutEpics(["x"], DIRECT).commit("epic/x", "Spec of x", { [specPath()]: SPEC }));

test("a draft already open is given the new text and not said to keep the old", async (t) => {
  const dir = await scene(t);
  git(dir, "checkout", "-q", "epic/x");
  removalStaged(dir);
  const stub = new Stub(dir);
  stub.existing = "https://github.com/example/example/pull/99";
  stub.draft = "true";
  const r = await specShipRun(dir, stub);
  assert.equal(r.rc, 0, r.all);
  has(r.out, "decisions that differ from the request named: 2\n");
  lacks(r.out, "may keep its old text");
});
