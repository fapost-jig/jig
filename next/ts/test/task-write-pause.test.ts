// A pause asked for through the queue is not lost once the request has left it: a busy lock does not stop the pause, a write
// that fails puts the request back, and a pause made meanwhile is left as it is (adr-20261019-a-pause-request-is-honoured-at-the-stage-boundary).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { resolveContext } from "../src/core/context/resolve.ts";
import type { Selectors } from "../src/core/context/selectors.ts";
import type { JigCtx } from "../src/core/context.ts";
import { stateValue } from "../src/core/storage/flat.ts";
import { taskAutopilot } from "../src/core/task/autopilot.ts";
import { taskPause } from "../src/core/task/pause.ts";
import { writeFile } from "./kit.ts";
import { DIR, QUEUE, REQUEST, STATE, addLine, hold, impatient, project, quiet, text, unlocked } from "./task-write-kit.ts";

const SELECTORS: Selectors = { task: "T-1", taskNamed: true, noTask: false, stage: "plan", files: "sample", domains: "", topics: "", ids: "", catalog: false, all: false };
const OTHER = "2222222222222222222222222222222222222222";

const ways: [string, (ctx: JigCtx, err: (t: string) => void) => Promise<unknown>][] = [
  ["context resolve --stage", (ctx, err) => resolveContext(ctx, SELECTORS, { out: quiet, err })],
  ["pause --if-requested", (ctx, err) => taskPause(ctx, ["T-1", "--if-requested", "--stage", "plan"], err)],
  ["autopilot stage", (ctx, err) => taskAutopilot(async () => ctx, ["T-1", "stage", "plan"], { out: quiet, err })],
];

/** T-1 with an autopilot run on and a pause asked for. */
function asked(dir: string): void {
  addLine(dir, STATE, "autopilot: on\n");
  writeFile(dir, QUEUE, REQUEST);
}

const key = (dir: string, k: string): string | undefined => stateValue(text(dir, STATE), k);

test("a busy lock does not lose the request: the pause is written, with the warning, whichever command takes it", async (t) => {
  for (const [name, way] of ways) {
    const dir = project(t);
    asked(dir);
    const release = hold(t, dir);
    let err = "";
    await way(impatient(dir), (s) => (err += s));
    release();
    assert.equal(key(dir, "paused"), "true", name);
    assert.equal(key(dir, "paused_reason"), "pause requested at 2026-11-27T14:00:00Z: why", name);
    assert.ok(err.includes(unlocked(dir)), `${name}: ${err}`);
  }
});

test("a pause that cannot be written puts the request back, whichever command took it", async (t) => {
  for (const [name, way] of ways) {
    const dir = project(t);
    asked(dir);
    fs.mkdirSync(path.join(dir, DIR, `state.tmp.${process.pid}`));
    const before = text(dir, STATE);
    await way(impatient(dir), quiet).catch(() => undefined);
    assert.equal(text(dir, STATE), before, name);
    assert.match(text(dir, QUEUE), /^request\ttask:T-1\tpause\t\S+\twhy$/m, name);
  }
});

test("a pause made between the request leaving the queue and the write keeps its keys and its stash", async (t) => {
  for (const [name, way] of ways) {
    const dir = project(t);
    asked(dir);
    const ctx = { ...impatient(dir), beforeQueueClaim: () => addLine(dir, STATE, `paused: true\npaused_reason: by hand\npaused_stash: ${OTHER}\n`) };
    await way(ctx, quiet);
    assert.equal(key(dir, "paused_stash"), OTHER, name);
    assert.equal(key(dir, "paused_reason"), "by hand", name);
    assert.doesNotMatch(text(dir, QUEUE), /^request/m, name);
  }
});
