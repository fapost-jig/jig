// While the forge's auto-merge is on for a pull request of the branch into main, a round on the staging flow is not even pushed (task
// review-round-on-open-pr; layer 2).

import assert from "node:assert/strict";
import { test } from "node:test";
import { PR, landBase, localSet } from "./land-kit.ts";
import { has } from "./promote-kit.ts";
import { openInto, round } from "./ship-adopted-kit.ts";
import { headOf, shipRun } from "./ship-kit.ts";

const staging = landBase("unshipped");

test("while the forge's auto-merge is on for a pull request into main from the branch, or cannot be read, nothing is committed", async (t) => {
  // The third has two pull requests open from the branch: the round is on the one into staging, the promotion has auto-merge on.
  for (const [into, heads, auto, words] of [
    ["main", `main\t${PR}\t`, "on", "auto-merge is on"],
    ["main", `main\t${PR}\t`, "", "did not say whether auto-merge is on"],
    ["staging", `staging\t${PR}1\t\nmain\t${PR}\t`, "on", "auto-merge is on"],
  ] as const) {
    const dir = await staging(t);
    round(dir, into);
    localSet(dir, "agent.git", "pr");
    const before = headOf(dir);
    const run = shipRun(t, dir);
    openInto(run.stub, into);
    run.stub.heads = heads;
    run.stub.auto = auto;
    const r = await run.ship();
    assert.equal(r.rc, 1, r.all);
    has(r.all, words);
    assert.equal(headOf(dir), before);
  }
});
