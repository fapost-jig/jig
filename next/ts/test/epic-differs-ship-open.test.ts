// What `jig spec ship` says about a pull request that was open already and kept its old text (core/spec/differs.ts;
// convention-test-layers, layer 2). A draft, which gets the new text, is
// epic-differs-ship-draft.test.ts; the other ships of the removal are epic-differs-ship-again.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { SPEC, specPath } from "./epic-differs-kit.ts";
import { cutEpics, DIRECT, removalStaged, specShipRun } from "./epic-kit.ts";
import { Stub } from "./forge-stub.ts";
import { git } from "./kit.ts";
import { has, lacks, promoteScene } from "./promote-kit.ts";

/** epic/x with the marked spec. */
const scene = promoteScene("differs-ship-open", () => cutEpics(["x"], DIRECT).commit("epic/x", "Spec of x", { [specPath()]: SPEC }));

const KEPT = "spec ship: a pull request already open may keep its old text: check that it names them, and add by hand what is missing\n";

test("a pull request already open that keeps its old text is said to, a new one is not", async (t) => {
  for (const [open, kept] of [
    ["null", false],
    ["https://github.com/example/example/pull/99", true],
  ] as const) {
    const dir = await scene(t);
    git(dir, "checkout", "-q", "epic/x");
    removalStaged(dir);
    const stub = new Stub(dir);
    stub.existing = open;
    stub.draft = "false";
    const r = await specShipRun(dir, stub);
    assert.equal(r.rc, 0, r.all);
    has(r.out, "decisions that differ from the request named: 2\n");
    (kept ? has : lacks)(r.out, KEPT);
    if (kept) assert.ok(r.out.indexOf("(already open)") < r.out.indexOf(KEPT), r.out);
  }
});
