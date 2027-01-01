// A pause by hand takes a pending request with it: when its write then fails, the request goes back to the queue. And a
// pause `context resolve --stage` has written stops the stage even when what follows the write fails.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { resolveContext } from "../src/core/context/resolve.ts";
import { taskPause } from "../src/core/task/pause.ts";
import { writeFile } from "./kit.ts";
import { DIR, QUEUE, REQUEST, STATE, addLine, impatient, project, quiet, text } from "./task-write-kit.ts";

test("a pause by hand whose write fails after the request left the queue puts the request back", async (t) => {
  const dir = project(t);
  writeFile(dir, QUEUE, REQUEST);
  const before = text(dir, STATE);
  const ctx = { ...impatient(dir), beforeQueueClaim: () => void fs.mkdirSync(path.join(dir, DIR, `state.tmp.${process.pid}`), { recursive: true }) };
  await assert.rejects(taskPause(ctx, ["T-1", "--reason", "mine"], quiet));
  assert.equal(text(dir, STATE), before);
  assert.match(text(dir, QUEUE), /^request\ttask:T-1\tpause\t\S+\twhy$/m);
});

test("context resolve --stage: the journal failing after the pause was written still keeps the stage closed", async (t) => {
  const dir = project(t);
  writeFile(dir, QUEUE, REQUEST);
  addLine(dir, STATE, "autopilot: on\n");
  fs.mkdirSync(path.join(dir, DIR, "autopilot"));
  let err = "";
  const selectors = { task: "T-1", taskNamed: true, noTask: false, stage: "plan", files: "sample", domains: "", topics: "", ids: "", catalog: false, all: false };
  assert.equal(await resolveContext(impatient(dir), selectors, { out: quiet, err: (s) => (err += s) }), 4);
  assert.match(err, /^jig: warning: context: T-1 is paused, and what followed the pause failed: /m);
  assert.match(text(dir, STATE), /^paused: true$/m);
  assert.doesNotMatch(text(dir, QUEUE), /^request/m);
});
