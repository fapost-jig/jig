// An epic with no gap goes to its final pull request, also when the first run stopped after its commit (convention-test-layers,
// layer 2; `jig spec ship` whole, adr-20261216-an-epic-is-finished-only-over-reviewed-work): the push fails on `finish/<spec>`,
// and the command run again there goes on. What is refused is epic-gaps-ship.test.ts. Moved from epic-review-gaps.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { cutEpics, DIRECT, pushFails, removalStaged, specShipRun } from "./epic-kit.ts";
import { Stub } from "./forge-stub.ts";
import { git } from "./kit.ts";
import { has, head, promoteScene } from "./promote-kit.ts";

const scene = promoteScene("epic-ship-again", () => cutEpics(["y"], DIRECT));

test("with no gap the final ship goes on, and after a push that failed from finish/<id>", async (t) => {
  const dir = await scene(t);
  git(dir, "checkout", "-q", "epic/y");
  removalStaged(dir, "y");
  const mend = pushFails(dir);
  const stub = new Stub(dir);
  const first = await specShipRun(dir, stub, "y");
  assert.equal(first.rc, 1, first.all);
  assert.equal(head(dir), "finish/y", first.all);
  assert.equal(stub.createArgv, undefined);
  mend();
  const again = await specShipRun(dir, stub, "y");
  assert.equal(again.rc, 0, again.all);
  has(again.out, "mode: final");
  has(again.out, "pushed finish/y");
  has(stub.createArgv ?? "", "--base\nmain\n--head\nfinish/y\n");
});
