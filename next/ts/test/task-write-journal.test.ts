// The journals of a task (`autopilot`, `gate-answers` and the like) are appended to, never replaced: a line another process adds
// meanwhile cannot be lost, and no line runs into a broken one. A journal waits for no lock.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { appendTaskFile } from "../src/core/storage/tasks.ts";
import { taskGate } from "../src/core/task/gate.ts";
import { taskSet } from "../src/core/task/set.ts";
import { DIR, STATE, addLine, hold, impatient, project, quiet, text } from "./task-write-kit.ts";

/** A second name of the file: it sees what is appended to the file, and nothing of a file put in its place. */
function secondName(dir: string, name: string, first: string): () => string {
  const file = path.join(dir, DIR, name);
  fs.writeFileSync(file, first);
  fs.linkSync(file, `${file}.seen`);
  return () => text(dir, `${DIR}/${name}.seen`);
}

test("a journal line is appended to the file itself, on a line of its own, while another command holds the task", (t) => {
  const dir = project(t);
  const seen = secondName(dir, "autopilot", "one\ntorn");
  const release = hold(t, dir);
  appendTaskFile(impatient(dir), "T-1", "autopilot", "two\n");
  appendTaskFile(impatient(dir), "T-1", "autopilot", "three\n");
  assert.equal(seen(), "one\ntorn\ntwo\nthree\n");
  appendTaskFile(impatient(dir), "T-1", "loops", "first\n");
  assert.equal(text(dir, `${DIR}/loops`), "first\n");
  release();
});

test("task set's line about a lowered class and the gate's answer are appended the same way", async (t) => {
  const dir = project(t);
  addLine(dir, STATE, "autopilot: on\n");
  const run = secondName(dir, "autopilot", "kept\n");
  await taskSet(impatient(dir), ["T-1", "class", "T1", "--reason", "small"], quiet);
  assert.match(run(), /^kept\n\S+\tlower\tT2 to T1: small\n$/);

  fs.writeFileSync(path.join(dir, STATE), text(dir, STATE).replace("class: T1", "class: T3"));
  fs.writeFileSync(path.join(dir, DIR, "design.md"), "# D\n\n## Gate questions\n\nNone.\n");
  const answers = secondName(dir, "gate-answers", "kept\n");
  await taskGate(impatient(dir), ["T-1", "answered", "--answer", "do it"], quiet);
  assert.match(answers(), /^kept\n\S+\t\S+\thuman\tdo it\n$/);
});
