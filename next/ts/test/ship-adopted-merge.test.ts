// On the direct flow a round whose pull request goes into main is merged by a ship at merge as any task's is; on the staging flow
// it never is, and while the forge's auto-merge is on it is not even pushed (task review-round-on-open-pr; layer 2).

import assert from "node:assert/strict";
import { test } from "node:test";
import { git } from "./kit.ts";
import { PR, configSet, landBase, localSet } from "./land-kit.ts";
import { has, lacks } from "./promote-kit.ts";
import { openInto, round } from "./ship-adopted-kit.ts";
import { headOf, shipRun } from "./ship-kit.ts";

const direct = landBase("direct");
const staging = landBase("unshipped");

test("a ship at merge of a round into main merges as any task, and matches the open pull request by its base", async (t) => {
  const dir = await direct(t);
  round(dir, "main");
  localSet(dir, "agent.git", "merge");
  const run = shipRun(t, dir);
  openInto(run.stub, "main");
  const r = await run.ship();
  assert.equal(r.rc, 0, r.all);
  has(run.stub.mergeArgv ?? "", PR);
  assert.ok(run.ctx.forge.calls.some((c) => c.includes("pr list") && c.includes("--base main")), run.ctx.forge.calls.join("\n"));
});

test("on the staging flow a round into main is pushed and its merge left to the human, as a promotion's is", async (t) => {
  const dir = await staging(t);
  round(dir, "main");
  localSet(dir, "agent.git", "merge");
  const run = shipRun(t, dir);
  openInto(run.stub, "main");
  const r = await run.ship();
  assert.equal(r.rc, 0, r.all);
  has(r.out, "not merged: on the staging flow");
  lacks(r.out, `merged ${PR}\n`);
  assert.equal(run.stub.mergeArgv, undefined);
  assert.equal(git(dir, "rev-parse", "origin/task/T-1").trim(), headOf(dir));
});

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

test("git.promote_merge auto alone stops nothing: with auto-merge off the round is pushed and the merge left to the human", async (t) => {
  const dir = await staging(t);
  configSet(dir, "git.promote_merge", "auto");
  git(dir, "commit", "-q", "-m", "auto", "--", ".ai/config.yaml");
  round(dir, "main");
  localSet(dir, "agent.git", "merge");
  const run = shipRun(t, dir);
  openInto(run.stub, "main");
  const r = await run.ship();
  assert.equal(r.rc, 0, r.all);
  has(r.out, "not merged: on the staging flow");
  assert.equal(run.stub.mergeArgv, undefined);
});
