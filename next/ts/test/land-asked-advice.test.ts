// What a person whose landing meets a conflict is told (convention-test-layers, layer 2;
// adr-20261225-the-agent-lands-below-merge-at-the-persons-word): what to ask their agent for, by the level the agent has, and
// first what stands in its way. The agent's road is land-asked-conflict.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { SENDS, conflicting, facts, landBase, landRun, landTree, localSet, refusal, rewriteState, sendRun, shippedHead } from "./land-kit.ts";
import { has } from "./promote-kit.ts";

const base = landBase("conflict");

/** What a person's landing of T-1 is refused with, the agent's git level being <level>. */
async function person(dir: string, level: string): Promise<string> {
  localSet(dir, "agent.git_staging", level);
  const r = landRun(dir, { stub: conflicting(dir) });
  r.forge.shipSends = SENDS;
  const said = await refusal(r.landing({ byHuman: true }).send("task land", "T-1", facts(), shippedHead(dir)));
  assert.equal(said.code, "conflict");
  return said.message;
}

test("a person whose landing meets a conflict is told to ask the agent, and first what stands in its way", async (t) => {
  const dir = await base(t);
  const asks = 'ask your agent to land it: jig task land T-1 --asked "<your words>" merges it in a temporary tree, where the agent resolves the conflict';
  assert.equal(await person(dir, "pr"), `task land: the pull request conflicts with staging; ${asks}`);
  assert.equal(
    await person(dir, "commit"),
    "task land: the pull request conflicts with staging; your agent may not land it (git level commit (agent.git_staging)): set agent.git_staging: pr and ask it, or resolve the conflict on staging yourself",
  );
  const state = (run: string): void => rewriteState(dir, (x) => x.replace(/^(created_at:)/m, `${run}$1`));
  state("autopilot: stopped\nautopilot_mode: unattended\n");
  const stopped = await person(dir, "pr");
  has(stopped, "jig task autopilot T-1 handover --by human --answer <text>");
  has(stopped, `then ${asks}`);
  // The run's own level ends with it: what counts is the level that answers after the handover.
  localSet(dir, "autopilot.git", "pr");
  assert.equal(
    await person(dir, "none"),
    "task land: the pull request conflicts with staging; your agent may not land it (git level none (agent.git_staging)): run jig task autopilot T-1 handover --by human --answer <text>, set agent.git_staging: pr and ask it, or resolve the conflict on staging yourself",
  );
  rewriteState(dir, (x) => x.replace("autopilot: stopped\nautopilot_mode: unattended\n", ""));

  // The agent is resolving it already.
  await sendRun(dir, "task land");
  const open = `task land: T-1 conflicts with staging and the agent is resolving it in ${landTree(dir)}; `;
  assert.equal(await person(dir, "pr"), `${open}the agent lands it: jig task land T-1 --asked "<your words>"`);
  has(await person(dir, "none"), `${open}your agent may not land it (git level none (agent.git_staging)): set agent.git_staging: pr`);
});
