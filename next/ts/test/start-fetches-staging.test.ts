// `jig task start` on the staging flow also refreshes origin/staging, for the `staging:` lines of `jig context` to compare
// with, and never waits long for it (convention-test-layers, layer 2; core/task/start.ts).

import assert from "node:assert/strict";
import { test } from "node:test";
import { taskNew } from "../src/core/task/new.ts";
import { taskStart } from "../src/core/task/start.ts";
import { coreCtx, git } from "./kit.ts";
import type { CoreCtxOpts } from "./kit.ts";
import { has, Hist, promoteBase, rev } from "./promote-kit.ts";

const base = promoteBase("git");
const quiet = (): void => undefined;

/** A project whose origin/staging is behind origin's branch, and T-2 filed. */
async function behind(t: Parameters<typeof base>[0]): Promise<{ dir: string; newest: string }> {
  const dir = await base(t);
  new Hist().commit("staging", "Newer on staging", { "newer.txt": "n\n" }).apply(dir);
  const newest = rev(dir, "refs/remotes/origin/staging");
  git(dir, "update-ref", "refs/remotes/origin/staging", `${newest}~1`);
  await taskNew(coreCtx(dir), ["T-2"], async () => "", quiet);
  return { dir, newest };
}

async function start(dir: string, wrapExec?: CoreCtxOpts["wrapExec"]): Promise<string> {
  let said = "";
  await taskStart(coreCtx(dir, wrapExec === undefined ? {} : { wrapExec }), ["T-2"], (s) => (said += s));
  return said;
}

test("start brings origin/staging up to date", async (t) => {
  const { dir, newest } = await behind(t);
  await start(dir);
  assert.equal(rev(dir, "refs/remotes/origin/staging"), newest);
});

test("a fetch of staging that does not answer is cut off within 15 seconds: a warning, and the task is started", async (t) => {
  const { dir, newest } = await behind(t);
  const asked: (number | undefined)[] = [];
  const said = await start(dir, (inner) => async (cmd, args, o) => {
    if (cmd !== "git" || !args.includes("+refs/heads/staging:refs/remotes/origin/staging")) return inner(cmd, args, o);
    asked.push(o?.timeoutMs);
    return { code: 1, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), timedOut: true };
  });
  assert.deepEqual(asked.length, 1);
  assert.ok(asked[0] !== undefined && asked[0] > 0 && asked[0] <= 15000, String(asked[0]));
  has(said, "could not fetch staging from origin");
  assert.notEqual(rev(dir, "refs/remotes/origin/staging"), newest);
  assert.equal(git(dir, "symbolic-ref", "--short", "HEAD").trim(), "task/T-2");
});
