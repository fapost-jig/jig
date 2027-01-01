// A git flow that cannot be shipped through (convention-test-layers, layer 2): `Shipment.level` and `gates`, both before the
// commit, refuse it with nothing committed, pushed or asked of the forge.

import assert from "node:assert/strict";
import { test } from "node:test";
import { configSet, landBase, localSet, refusal } from "./land-kit.ts";
import { has } from "./promote-kit.ts";
import { headOf, originHas, shipRun } from "./ship-kit.ts";
import { git, readFile, writeFile } from "./kit.ts";

const base = landBase("unshipped");

test("no staging branch named, a flow nobody knows (a draft too) and a staging branch that is nowhere are refused before the commit", async (t) => {
  const refused = async (change: (dir: string) => void, args: readonly string[], ...said: string[]): Promise<void> => {
    const dir = await base(t);
    change(dir);
    const before = headOf(dir);
    const run = shipRun(t, dir);
    const sh = run.shipment(...args);
    const lv = await sh.level();
    assert.ok(!("rc" in lv), run.err());
    const { message } = await refusal(sh.gates(lv));
    for (const part of said) has(message, part);
    assert.equal(headOf(dir), before);
    assert.ok(!originHas(dir, "task/T-1"), "the branch must not be pushed");
    assert.deepEqual(run.ctx.forge.calls, []);
  };

  await refused(
    (dir) => writeFile(dir, ".ai/config.yaml", readFile(dir, ".ai/config.yaml").replace(/^git\.staging_branch:.*\n/m, "")),
    [],
    "task ship: the project's git flow cannot be shipped through:",
    "git.staging_branch: the staging flow needs the name of the staging branch",
    "Nothing was committed.",
  );
  // Not read as `direct`: it would ship into the base branch what the team meant to send elsewhere.
  await refused((dir) => configSet(dir, "git.flow", "stagin"), ["--draft"], "git.flow: 'stagin' is not a flow: direct or staging");
  await refused(
    (dir) => {
      // At pr, where the refusal is the only thing between the ship and a pull request into nowhere.
      localSet(dir, "agent.git", "pr");
      git(dir, "branch", "-q", "-D", "staging");
      git(dir, "push", "-q", "origin", "--delete", "staging");
    },
    [],
    "task ship: the staging branch staging is neither here nor on origin",
    "Nothing was committed.",
  );
});
