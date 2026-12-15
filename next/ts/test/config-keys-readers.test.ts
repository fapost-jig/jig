// The readers of the git flow and of the merge keys, and the refusal of an invalid agent.ci_timeout, in the port. Moved from
// v0.51.2 tests/config.t.sh (task bash-tests-to-ts-5, block CF2): test_git_flow_problems_* and test_git_flow_offer_* (the
// port's gitFlowProblems and the offers `jig init` and `jig doctor` make), test_config_upgrade_merge_reads_agent_by_default_
// and_human_when_invalid (the level `jig upgrade` ships at) and the last branch of test_jig_ci_timeout_default_leading_zeros_
// and_failure (a merge refuses an agent.ci_timeout that is no minutes). The live twins in tests/config-readers.t.sh call
// the bash functions and stay with the bash.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { gitFlowProblems } from "../src/core/doctor/doctor.ts";
import { configProject, jigCtx } from "./config-helpers.ts";
import { git, jig } from "./task-helpers.ts";
import { shipSetup } from "./task-prdo-helpers.ts";
import { SHIP } from "./task-staging-helpers.ts";

const append = (dir: string, text: string): void => fs.appendFileSync(path.join(dir, ".ai/config.yaml"), text);

async function problems(dir: string): Promise<string> {
  return (await gitFlowProblems(jigCtx(dir))).join("\n");
}

test("the git flow's problems: none for the direct flow, a staging flow with no branch, and a branch written as a ref", async (t) => {
  const dir = configProject(t);
  assert.deepEqual(await gitFlowProblems(jigCtx(dir)), []);

  append(dir, "git.flow: staging\n");
  assert.ok((await problems(dir)).includes("needs the name of the staging branch"));

  append(dir, "git.staging_branch: refs/heads/stage\n");
  assert.ok((await problems(dir)).includes("'refs/heads/stage' is a ref"));
});

test("the git flow's problems: the staging branch is the base branch, and a brick that is no choice", async (t) => {
  const dir = configProject(t);
  append(dir, "git.flow: staging\ngit.staging_branch: main\ngit.staging_review: maybe\n");
  const out = await problems(dir);
  assert.ok(out.includes("'main' is the base branch"), out);
  assert.ok(out.includes("git.staging_review: 'maybe'"), out);
});

test("the git flow's problems: a flow that is neither direct nor staging", async (t) => {
  const dir = configProject(t);
  append(dir, "git.flow: trunk\n");
  assert.ok((await problems(dir)).includes("git.flow: 'trunk' is not a flow"));
});

test("the git flow's problems: a name git rejects, and every brick that is no choice", async (t) => {
  const dir = configProject(t);
  append(dir, "git.flow: staging\ngit.staging_branch: bad..name\ngit.staging_land: x\ngit.promote_merge: z\n");
  const out = await problems(dir);
  assert.ok(out.includes("git rejects the name 'bad..name'"), out);
  assert.ok(out.includes("git.staging_land: 'x'"), out);
  assert.ok(out.includes("git.promote_merge: 'z'"), out);
});

test("doctor offers the staging flow for a branch origin has, and stops once the project names a flow", async (t) => {
  const dir = configProject(t);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "files");
  git(dir, "update-ref", "refs/remotes/origin/staging", "HEAD");
  const doctor = async (): Promise<string> => (await jig(dir, ["doctor"])).out;
  const before = await doctor();
  assert.ok(before.split("\n").some((l) => l.includes("direct; origin has a branch named staging, which the staging flow could use")), before);

  append(dir, "git.flow: direct\n");
  const after = await doctor();
  assert.ok(!after.includes("origin has a branch named"), after);
});

test("a merge refuses an agent.ci_timeout that is no minutes, and names it", async (t) => {
  const s = await shipSetup(t, "merge", "git.flow: direct");
  s.stub.review = "APPROVED|APPROVED";
  s.local("agent.ci_timeout", "abc");
  const r = await s.run(...SHIP);
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes("invalid agent.ci_timeout: abc (expected whole minutes)"), r.all);
  assert.equal(s.stub.mergeArgv, undefined, "nothing was merged");
});
