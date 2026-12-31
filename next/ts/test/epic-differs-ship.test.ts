// The final pull request of an epic on the direct flow names the decisions that differ from the request (`jig spec ship`
// whole, core/spec/differs.ts; convention-test-layers, layer 2) in the commit that removes the spec and in the body. A
// removal committed already, and an epic without a mark, are epic-differs-ship-again.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { BLOCK, SPEC, specPath } from "./epic-differs-kit.ts";
import { cutEpics, DIRECT, removalStaged, specShipRun } from "./epic-kit.ts";
import { Stub } from "./forge-stub.ts";
import { git } from "./kit.ts";
import { has, promoteScene } from "./promote-kit.ts";

/** epic/x with the marked spec. */
const scene = promoteScene("differs-ship", () => cutEpics(["x"], DIRECT).commit("epic/x", "Spec of x", { [specPath()]: SPEC }));

const committed = (dir: string): string => git(dir, "log", "-1", "--format=%B");

test("the final ship names every marked decision in the commit and in the pull request, byte for byte", async (t) => {
  const dir = await scene(t);
  git(dir, "checkout", "-q", "epic/x");
  removalStaged(dir);
  const stub = new Stub(dir);
  const r = await specShipRun(dir, stub);
  assert.equal(r.rc, 0, r.all);
  has(r.out, "spec ship: decisions that differ from the request named: 2\n");
  assert.equal(committed(dir).trimEnd(), `Finish epic x\n\nAll of it.\n\n${BLOCK}`.trimEnd());
  assert.equal(stub.createBody, `\nAll of it.\n\n${BLOCK}`);
});
