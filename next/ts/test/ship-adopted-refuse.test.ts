// A round with no open pull request ships nothing and creates none: merged (a squash too), closed, or the forge not saying (task
// review-round-on-open-pr; layer 2).

import assert from "node:assert/strict";
import { test } from "node:test";
import { PR, landBase, localSet } from "./land-kit.ts";
import { has } from "./promote-kit.ts";
import { round } from "./ship-adopted-kit.ts";
import { headOf, shipRun } from "./ship-kit.ts";

const staging = landBase("unshipped");

test("no open pull request refuses before the commit, and says whether one was merged; a forge that fails refuses at pr and merge only", async (t) => {
  const dir = await staging(t);
  round(dir, "");
  localSet(dir, "agent.git", "merge");
  const before = headOf(dir);
  const refused = async (set: (run: ReturnType<typeof shipRun>) => void, words: string): Promise<void> => {
    const run = shipRun(t, dir);
    set(run);
    const r = await run.ship();
    assert.equal(r.rc, 1, r.all);
    has(r.all, words);
    has(r.all, "nothing was committed");
    assert.equal(headOf(dir), before);
    assert.equal(run.stub.createArgv, undefined);
    assert.equal(run.stub.mergeArgv, undefined);
  };
  await refused(() => undefined, "a round goes into a pull request that is open");
  await refused((run) => (run.stub.history = `main\t${PR}\t2026-12-26T00:00:00Z`), "its pull request is merged");
  const broken = (run: ReturnType<typeof shipRun>): void => void run.ctx.forge.rules.unshift({ cmd: "gh", match: /^pr list/, answer: { code: 1, stderr: "HTTP 502\n" } });
  await refused(broken, "could not say which pull request");

  localSet(dir, "agent.git", "push");
  const run = shipRun(t, dir);
  broken(run);
  const lv = await run.shipment().level();
  assert.ok(!("rc" in lv), run.err());
});

test("a forge the project has but nobody is signed in to is one that does not say, not a project without a forge", async (t) => {
  const why = "(gh is not signed in: gh auth status failed)";
  for (const [level, words] of [
    ["merge", `could not say which pull request task/T-1 is on ${why}, so nothing was committed`],
    ["push", `did not say whether auto-merge is on for a pull request of task/T-1 into main ${why}, and a push`],
  ] as const) {
    const dir = await staging(t);
    round(dir, "main");
    localSet(dir, "agent.git", level);
    const before = headOf(dir);
    const run = shipRun(t, dir);
    run.stub.signedOut = true;
    const r = await run.ship();
    assert.equal(r.rc, 1, r.all);
    has(r.all, words);
    assert.equal(headOf(dir), before);
  }
});
