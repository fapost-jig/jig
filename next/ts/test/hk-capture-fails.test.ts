// A measurement that fails does not fail housekeeping (core/housekeeping/housekeeping.ts, external-review.ts, core/metrics/spend.ts;
// convention-test-layers, layer 2): the forge that does not answer the list of pull requests, and a day's spend capture whose git
// cannot be started. The closed task's workspace goes to the trash all the same, and its row says why a field is missing.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { housekeeping } from "../src/core/housekeeping/housekeeping.ts";
import { captureSpend } from "../src/core/metrics/spend.ts";
import { tmpDir } from "./helpers.ts";
import { exists, hk, ID, landed, metricsOf, missingOf, WS } from "./hk-capture-kit.ts";
import { coreCtx, forge, git } from "./kit.ts";
import type { CoreCtxOpts } from "./kit.ts";

/** A GitHub origin whose `gh` is signed in and fails every list of pull requests. */
function silentForge(dir: string): ReturnType<typeof forge> {
  git(dir, "remote", "add", "origin", "https://github.com/example/example.git");
  return forge([
    { cmd: "gh", match: /^auth status/, answer: { code: 0 } },
    { cmd: "gh", match: /^pr list/, answer: { code: 1 } },
  ]);
}

const trashed = (dir: string): boolean => {
  const trash = path.join(dir, ".ai/runtime/trash");
  return !exists(dir, `${WS}/state`) && fs.existsSync(trash) && fs.readdirSync(trash).some((day) => fs.existsSync(path.join(trash, day, ID, "state")));
};

test("a forge that does not answer housekeeping's list leaves the reason in the row, and the task is still purged", async (t: TestContext) => {
  const dir = landed(t);
  const run = await hk(dir, silentForge(dir));

  assert.equal(run.code, 0, run.text);
  assert.ok(trashed(dir), run.text);
  const missing = missingOf((await metricsOf(dir)).task);
  const why = "the forge did not answer housekeeping's list of pull requests";
  assert.deepEqual([missing["external_review"], missing["ci"]], [why, why]);
});

test("a spend capture whose git cannot be started throws nothing, and does not fail housekeeping", async (t: TestContext) => {
  const config = tmpDir(t);
  fs.mkdirSync(path.join(config, "projects"));
  let refused = 0;
  const opts: CoreCtxOpts = {
    env: { CLAUDE_CONFIG_DIR: config },
    wrapExec: (inner) => (cmd, args, o) => {
      if (cmd !== "git" || !args.includes("ls-tree") || !args.includes("-d")) return inner(cmd, args, o);
      refused += 1;
      return Promise.reject(new Error("git: cannot start"));
    },
  };

  await captureSpend(coreCtx(landed(t), opts));
  assert.equal(refused, 1, "the capture asked for the tracked directories");

  const dir = landed(t);
  const ctx = coreCtx(dir, { ...opts, forge: silentForge(dir) });
  let text = "";
  const code = await housekeeping(ctx, [], { out: (s) => (text += s), err: (s) => (text += s) });
  assert.equal(code, 0, text);
  assert.equal(refused, 2, "housekeeping ran the capture");
  assert.ok(trashed(dir), text);
});
