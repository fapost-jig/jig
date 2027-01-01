// A pull request an older Jig opened, with no `pr_into` recorded (convention-test-layers, layer 2;
// adr-20261114-landing-on-staging-has-its-own-git-level): until the forge says where it goes, the lower of agent.git and
// agent.git_staging answers; an agent's landing of one that goes into main records that, and a forge that cannot say lands
// and records nothing. The recording of one into staging is land-gates.test.ts and land-forge.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { shipLevelRefusal } from "../src/core/task/actions.ts";
import { autopilotGitLines } from "../src/core/task/route.ts";
import { Stub } from "./forge-stub.ts";
import { landBase, landCall, localSet, rewriteState, stateOf } from "./land-kit.ts";
import { has, lacks } from "./promote-kit.ts";
import { coreCtx, writeFile } from "./kit.ts";

const base = landBase("shipped");

/** The shipped project as an older Jig left it, at the two levels. */
async function older(t: Parameters<typeof base>[0], git: string, staging: string): Promise<string> {
  const dir = await base(t);
  rewriteState(dir, (x) => x.replace("pr_into: staging\n", ""));
  localSet(dir, "agent.git", git);
  localSet(dir, "agent.git_staging", staging);
  return dir;
}

const approved = (dir: string): Stub => {
  const stub = new Stub(dir);
  stub.review = "APPROVED|APPROVED";
  return stub;
};

test("the lower level answers: a landing stops before the forge is asked, a ship and the route name its key", async (t) => {
  const dir = await older(t, "pr", "merge");
  const stub = approved(dir);
  const r = await landCall(dir, ["T-1"], { stub });
  assert.equal(r.answer?.rc, 3, r.out + r.err);
  has(r.err, "needs agent.git: merge (git level pr (agent.git))");
  assert.equal(stub.mergeArgv, undefined);
  assert.deepEqual(r.run.ctx.forge.calls, []);

  const levels = (git: string, staging: string): void => writeFile(dir, ".ai/config.local.yaml", `agent.git: ${git}\nagent.git_staging: ${staging}\n`);
  levels("none", "merge");
  assert.equal(await shipLevelRefusal(coreCtx(dir), "T-1"), "task ship: agent.git is none in this clone; the human commits");
  levels("merge", "none");
  assert.equal(await shipLevelRefusal(coreCtx(dir), "T-1"), "task ship: agent.git_staging is none in this clone; the human commits");
  levels("none", "none");
  assert.equal(await shipLevelRefusal(coreCtx(dir), "T-1"), "task ship: agent.git_staging is none in this clone; the human commits");
  levels("pr", "yolo");
  assert.equal(await shipLevelRefusal(coreCtx(dir), "T-1"), "task ship: invalid agent.git_staging: yolo (expected none|commit|push|pr|merge)");

  levels("merge", "pr");
  has(await autopilotGitLines(coreCtx(dir), "T-1"), "autopilot git on staging: pr (agent.git_staging)");
  levels("pr", "merge");
  lacks(await autopilotGitLines(coreCtx(dir), "T-1"), "autopilot git on staging");
});

test("an agent's landing of one that goes into main is refused and records the base", async (t) => {
  const dir = await older(t, "merge", "merge");
  const stub = approved(dir);
  stub.base = "main";
  const r = await landCall(dir, ["T-1"], { stub });
  assert.notEqual(r.refused, undefined, r.out + r.err);
  has(r.refused?.message ?? "", "goes into main, not staging; landing is for a pull request into the staging branch; merge it: jig task merge-pr T-1 --by human");
  assert.equal(stub.mergeArgv, undefined);
  has(stateOf(dir), "pr_into: main\n");
});

test("a forge that cannot say where it goes lands and records nothing, for the agent and for a person", async (t) => {
  const dir = await older(t, "merge", "merge");
  const stub = approved(dir);
  stub.viewFails = true;
  const agent = await landCall(dir, ["T-1"], { stub });
  has(agent.refused?.message ?? "", "could not say which branch");
  const person = await landCall(dir, ["T-1", "--by", "human"], { stub, json: true });
  assert.equal(person.refused?.code, "forge-unavailable", JSON.stringify(person.refused));
  assert.equal(stub.mergeArgv, undefined);
  lacks(stateOf(dir), "pr_into:");
});
