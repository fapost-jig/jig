// `jig task merge-pr` by the agent does not merge what a ship leaves to the human on the staging flow: a pull request into
// the base branch. A person's `--by human`, a change of the flow and a pull request into an epic merge as before
// (core/task/basebranch.ts; layer 2).

import assert from "node:assert/strict";
import { test } from "node:test";
import { JigError } from "../src/core/errors.ts";
import { taskMergePr } from "../src/core/task/prdo.ts";
import { git } from "./kit.ts";
import { PR, configSet, landBase, localSet, rewriteState } from "./land-kit.ts";
import { has } from "./promote-kit.ts";
import { mergePr as agent, shipped } from "./merge-pr-kit.ts";
import { headOf, shipRun } from "./ship-kit.ts";

const staging = landBase("unshipped");

/** T-1's work and <config> committed and pushed, its pull request open into <into>; what `merge-pr <args>` refused with. */
async function mergePr(t: { after(fn: () => void): void }, into: string, config: Record<string, string>, ...args: string[]): Promise<{ refused: string; merged: string | undefined }> {
  const dir = await staging(t);
  for (const [key, value] of Object.entries(config)) configSet(dir, key, value);
  git(dir, "add", ".ai/config.yaml");
  git(dir, "commit", "-q", "--allow-empty", "-m", "the task's work");
  git(dir, "push", "-q", "origin", "task/T-1", `main:epic/x`);
  git(dir, "fetch", "-q", "origin");
  localSet(dir, "agent.git", "merge");
  rewriteState(dir, (x) => x.replace(/^(created_at:)/m, `pr_url: ${PR}\npr_into: ${into}\n$1`).replace(/^base_branch:.*$/m, `base_branch: ${into}`));
  const run = shipRun(t, dir);
  run.stub.base = into;
  run.stub.head = headOf(dir);
  let refused = "";
  try {
    await taskMergePr(run.ctx, ["T-1", ...args], false, () => undefined, () => undefined);
  } catch (e) {
    if (!(e instanceof JigError)) throw e;
    refused = `${e.code}: ${e.message}`;
  }
  return { refused, merged: run.stub.mergeArgv };
}

test("the agent's merge-pr does not merge the pull request of a renaming task into the base branch", async (t) => {
  const r = await mergePr(t, "main", { "git.base_branch": "develop" });
  has(r.refused, "wrong-flow: task merge-pr: on the staging flow a pull request into main is a promotion, and what this ship adds was not on the staging branch; merging it is the human's: jig task merge-pr T-1 --by human");
  assert.equal(r.merged, undefined);
});

test("the person's merge-pr, a change of the flow and a pull request into an epic merge", async (t) => {
  for (const [into, config, args] of [
    ["main", { "git.base_branch": "develop" }, ["--by", "human"]],
    ["main", { "git.flow": "direct" }, []],
    ["epic/x", {}, []],
  ] as const) {
    const r = await mergePr(t, into, config, ...args);
    assert.equal(r.refused, "", `${into} ${args.join(" ")}`);
    assert.notEqual(r.merged, undefined);
  }
});

const release = landBase("release");

test("the agent's merge-pr merges a pull request that raises the version into an epic", async (t) => {
  const dir = await release(t);
  git(dir, "push", "-q", "origin", "main:epic/x");
  git(dir, "fetch", "-q", "origin");
  shipped(dir);
  rewriteState(dir, (x) => x.replace(/^pr_into: .*$/m, "pr_into: epic/x").replace(/^base_branch:.*$/m, "base_branch: epic/x"));
  localSet(dir, "autopilot.unattended", "false");
  localSet(dir, "release.merge", "human");
  const r = await agent(t, dir, { base: "epic/x" });
  assert.equal(r.refused, "");
  assert.notEqual(r.merged, undefined);
});
