// What `jig task ship` sends to GitHub (convention-test-layers, layer 2): the push, which never waits for a prompt; the pull request into
// the task's own base and its url recorded; one already open reported and not duplicated. Moved from task-ship-git.test.ts.
// The behaviour rests on adr-20260925-a-ship-refuses-before-it-sends.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExecCmd, ExecFn } from "../src/core/exec.ts";
import { PR, cacheRows, landBase, localSet, rev, stateOf } from "./land-kit.ts";
import { has, lacks } from "./promote-kit.ts";
import { originHas, shipRun } from "./ship-kit.ts";

const direct = landBase("direct");

test("the push never waits for a prompt; the pull request goes into the base and its url is recorded; one already open is reported, not duplicated", async (t) => {
  const dir = await direct(t);
  localSet(dir, "agent.git", "push");
  const pushes: { args: readonly string[]; env: Record<string, string | undefined> }[] = [];
  const wrapExec = (inner: ExecFn): ExecFn => (cmd: ExecCmd, args, opts = {}) => {
    if (cmd === "git" && args.includes("push")) pushes.push({ args, env: { ...opts.env } });
    return inner(cmd, args, opts);
  };
  let run = shipRun(t, dir, { wrapExec });
  let r = await run.ship();
  assert.equal(r.rc, 0, r.all);
  has(r.out, "committed ");
  has(r.out, "pushed task/T-1");
  has(r.out, "stopped at push: the pull request is the human's");
  assert.ok(originHas(dir, "task/T-1"), "the branch is on origin");
  assert.deepEqual(run.ctx.forge.calls, [], "the forge is asked nothing at push");
  const push = pushes.find((p) => p.args.join(" ").endsWith("push -u origin task/T-1"));
  assert.ok(push !== undefined, JSON.stringify(pushes));
  assert.equal(push.env["GIT_TERMINAL_PROMPT"], "0");
  has(push.env["GIT_SSH_COMMAND"] ?? "", "BatchMode=yes");

  // At pr the pull request goes into the task's own base; the earlier commit is what ships.
  localSet(dir, "agent.git", "pr");
  run = shipRun(t, dir);
  r = await run.ship();
  assert.equal(r.rc, 0, r.all);
  has(r.out, `pr ${PR}`);
  lacks(r.out, "not sent");
  const argv = run.stub.createArgv ?? "";
  has(argv, "--base\nmain\n");
  has(argv, "--head\ntask/T-1\n");
  has(argv, "--title\nShip T-1\n");
  lacks(argv, "--draft");
  lacks(r.out, "merged");
  has(stateOf(dir), `pr_url: ${PR}`);
  // The board hears of the open pull request at once: its branch, base, the pushed commit and its address.
  const row = cacheRows(dir)[0] ?? [];
  assert.deepEqual([row[0], row[1], row[2], row[5], row[6]], ["task/T-1", "main", "open", rev(dir, "task/T-1"), PR]);

  // A draft ship opens it as one.
  run = shipRun(t, dir);
  r = await run.ship("--draft");
  assert.equal(r.rc, 0, r.all);
  has(run.stub.createArgv ?? "", "--draft");

  // Shipped again with a pull request open: the forge's answer is reported, not a second one created, and recorded.
  const open = "https://github.com/example/example/pull/7";
  run = shipRun(t, dir);
  run.stub.existing = open;
  r = await run.ship();
  assert.equal(r.rc, 0, r.all);
  has(r.out, `pr ${open} (already open)`);
  assert.equal(run.stub.createArgv, undefined);
  assert.equal(run.stub.readyArgv, undefined, "a ship that is not a draft leaves the open pull request ready for review");
  assert.equal(run.stub.editArgv, undefined, "and does not replace its body");
  has(stateOf(dir), `pr_url: ${open}`);
});
