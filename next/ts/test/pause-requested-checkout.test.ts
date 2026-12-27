// What a pause made for a request says of the checkout it leaves, whichever command honours the request, through the core
// (convention-test-layers, layer 2): the words of a pause made by hand (adr-20261227-a-pause-frees-the-checkout), whose own test is
// checkout-return.test.ts. A look at the checkout that fails takes no pause back.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestContext } from "node:test";
import type { JigCtx } from "../src/core/context.ts";
import { resolveContext } from "../src/core/context/resolve.ts";
import type { Selectors } from "../src/core/context/selectors.ts";
import { stateValue } from "../src/core/storage/flat.ts";
import { taskAutopilot } from "../src/core/task/autopilot.ts";
import { taskPause } from "../src/core/task/pause.ts";
import { commitAll, coreCtx, git, readFile, repoOnce, writeFile } from "./kit.ts";
import { tmpDir } from "./helpers.ts";
import { has, lacks } from "./promote-kit.ts";

const STATE = ".ai/workspace/tasks/T-1/state";
const QUEUE = "# jig queue 1 — x\nitem\ttask:T-1\t-\t100\t-\nrequest\ttask:T-1\tpause\t2026-11-27T14:00:00Z\twhy\n";
const PAUSED = "paused: T-1 (pause requested at 2026-11-27T14:00:00Z: why); stage plan not entered\n";

/** T-1 on `T-1`, on autopilot, asked to pause; a clean tree. */
const requested = repoOnce("pause-requested", (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "T-1", ".");
  writeFile(dir, ".gitignore", ".ai/workspace/\n.ai/runtime/\n");
  writeFile(dir, ".ai/config.yaml", "forge: none\n");
  writeFile(dir, "sample", "base\n");
  commitAll(dir, "base");
  writeFile(dir, STATE, "task_id: T-1\nclass: T1\nstatus: active\nbranch: T-1\nautopilot: on\ncreated_at: 2026-11-27\n");
  writeFile(dir, ".ai/runtime/queue", QUEUE);
  return dir;
});

interface Said { readonly out: string; readonly err: string; readonly rc: number }
type Way = (ctx: JigCtx) => Promise<Said>;

const selectors: Selectors = { task: "T-1", taskNamed: true, noTask: false, stage: "plan", files: "x", domains: "", topics: "", ids: "", catalog: false, all: false };
async function saying(run: (io: { out: (s: string) => void; err: (s: string) => void }) => Promise<number>): Promise<Said> {
  let out = "";
  let err = "";
  const rc = await run({ out: (s) => void (out += s), err: (s) => void (err += s) });
  return { out, err, rc };
}
const WAYS: readonly [string, Way][] = [
  ["pause --if-requested", (ctx) => saying(async (io) => {
    const r = await taskPause(ctx, ["T-1", "--if-requested", "--stage", "plan"], io.err);
    io.out(r.out);
    return r.rc;
  })],
  ["autopilot stage", (ctx) => saying((io) => taskAutopilot(async () => ctx, ["T-1", "stage", "plan"], io))],
  ["context resolve --stage", (ctx) => saying((io) => resolveContext(ctx, selectors, io))],
];

function each(name: string, body: (t: TestContext, way: Way, dir: string) => Promise<void>): void {
  for (const [command, way] of WAYS) test(`${command}: ${name}`, (t) => body(t, way, requested(t)));
}

each("the pause says what is in the way of another task here, and warns of another live session", async (_t, way, dir) => {
  writeFile(dir, "sample", "two\n");
  writeFile(dir, ".ai/runtime/taken/T-1/theirs", `checkout: ${dir}\nsince: 2026-11-27T10:00:00Z\ncommand: verify\n`);
  const r = await way(coreCtx(dir));
  assert.equal(r.rc, 4, r.err);
  has(r.out, `${PAUSED}checkout: not free for another task: 1 file(s) here have uncommitted changes`);
  has(r.err, "another session works on T-1 too (`jig verify`");
});

each("a look at the checkout that fails is a warning, and the pause stands", async (_t, way, dir) => {
  const ctx = coreCtx(dir);
  const broken: JigCtx = { ...ctx, exec: (cmd, args, opts) => {
    if (args.includes("status")) throw new Error("no process to be had");
    return ctx.exec(cmd, args, opts);
  } };
  const r = await way(broken);
  assert.equal(r.rc, 4, r.err);
  assert.ok(r.out.startsWith(PAUSED), r.out);
  lacks(r.out, "checkout:");
  has(r.err, "T-1 is paused, but what that leaves of this checkout cannot be told: no process to be had");
  assert.equal(stateValue(readFile(dir, STATE), "paused"), "true");
});

test("where a start moves no branch, untracked files go nowhere: the pause does not speak of them", async (t) => {
  const dir = requested(t);
  writeFile(dir, ".ai/config.yaml", "forge: none\ngit.branch_per_task: false\n");
  commitAll(dir, "one branch for all");
  writeFile(dir, "a.txt", "a\n");
  const { out } = await taskPause(coreCtx(dir), ["T-1"], () => undefined);
  lacks(out, "would go along");
  has(out, "checkout: another task may start here; this checkout stays on T-1\n");
});
