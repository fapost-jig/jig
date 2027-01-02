// What `jig task ship` sends to GitLab (convention-test-layers, layer 2): a merge request opened into the base, one already open reported
// with its own url and left alone, a refusal of the create. Moved from task-ship-git.test.ts.
// The behaviour rests on adr-20260925-a-ship-refuses-before-it-sends.

import assert from "node:assert/strict";
import { test } from "node:test";
import { git } from "./kit.ts";
import { configSet, landBase, localSet, refusal } from "./land-kit.ts";
import { has, lacks } from "./promote-kit.ts";
import { openPr, shipRun } from "./ship-kit.ts";

const direct = landBase("direct");
const staged = landBase("unshipped");

test("on GitLab a merge request is opened into the base, one already open is reported with its own url, and a refusal of the create dies", async (t) => {
  const dir = await direct(t);
  localSet(dir, "agent.git", "pr");
  configSet(dir, "forge", "gitlab");
  git(dir, "add", ".ai/config.yaml");
  let run = shipRun(t, dir);
  const r = await run.ship();
  assert.equal(r.rc, 0, r.all);
  has(r.out, "pr https://gitlab.example/example/example/-/merge_requests/99");
  const glab = run.stub.glabCreateArgv ?? "";
  has(glab, "--target-branch\nmain\n");
  has(glab, "--source-branch\ntask/T-1\n");
  has(glab, "--title\nShip T-1\n");

  // One already open is reported with its own url, not the author's, and left alone.
  run = shipRun(t, dir);
  run.stub.glabExisting = '[{"web_url":"https://gitlab.example/x/-/merge_requests/7","author":{"web_url":"https://gitlab.example/joe"}}]';
  let said = "";
  assert.equal(await openPr(run, dir, { say: (x) => (said += x) }), "https://gitlab.example/x/-/merge_requests/7");
  has(said, "pr https://gitlab.example/x/-/merge_requests/7 (already open)");
  lacks(said, "gitlab.example/joe");
  assert.equal(run.stub.glabCreateArgv, undefined);
  assert.equal(run.stub.glabUpdateArgv, undefined, "a ship that is not a draft does not touch the open merge request");

  // A refusal of the create dies.
  run = shipRun(t, dir);
  run.ctx.forge.rules.unshift({ cmd: "glab", match: /^mr create/, answer: { code: 1, stderr: "error: not authorized\n" } });
  has((await refusal(openPr(run, dir))).message, "glab mr create failed");
});

test("only a merge request into the staging branch is opened to keep the task's branch after its merge", async (t) => {
  const dir = await staged(t);
  localSet(dir, "agent.git", "pr");
  configSet(dir, "forge", "gitlab");
  git(dir, "add", ".ai/config.yaml");
  const run = shipRun(t, dir);
  run.stub.glabProjectRemoves = true;
  const r = await run.ship();
  assert.equal(r.rc, 0, r.all);
  has(run.stub.glabCreateArgv ?? "", "--target-branch\nstaging\n");
  assert.equal(run.stub.glabRemoveBranch, false, "jig task promote needs the branch");

  const other = await direct(t);
  localSet(other, "agent.git", "pr");
  configSet(other, "forge", "gitlab");
  git(other, "add", ".ai/config.yaml");
  const into = shipRun(t, other);
  into.stub.glabProjectRemoves = true;
  await into.ship();
  assert.equal(into.stub.glabRemoveBranch, true, "into main the project's own setting decides");
});
