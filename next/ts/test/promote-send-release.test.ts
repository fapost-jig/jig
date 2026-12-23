// `sendPromotion` and the release (convention-test-layers, layer 2): a version raise named in the line and in the body, a major
// release opened as a draft where auto-merge could have been switched on and as it is where a person merges, the work a task
// carries listed in the body, and a runner that opens the pull request from git and the forge alone. The plain pull request is
// promote-send.test.ts. Moved from task-promote.test.ts and task-promote-several.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { configSet, Hist, has, lacks, PR7, promoteBase, promoteRun, send, sendInput } from "./promote-kit.ts";

const base = promoteBase("git");

test("what the task carries and what it waits for go into the body", async (t) => {
  const dir = await base(t);
  const p = promoteRun(dir);
  const warnings = "T-1 carries task/T-2 (merged at abc1234); it reaches main with this task\nT-1 depends on T-3 (queue: needs one.txt), which is on staging but not in main; promote T-3 with this task or before it\n";
  await send(p, sendInput(dir, { warnings }));
  const body = p.forge.createBody as string;
  has(body, "Depends on");
  has(body, "- T-1 carries task/T-2 (merged at abc1234); it reaches main with this task");
  has(body, "- T-1 depends on T-3 (queue: needs one.txt)");
});

test("a version raise is named in the line and in the body, and the pull request is no draft", async (t) => {
  const dir = await base(t);
  new Hist().task("T-2", "VERSION", "1.1.0").land("T-2").apply(dir);
  const p = promoteRun(dir);
  const sent = await send(p, sendInput(dir, { id: "T-2" }));
  has(p.out(), "task promote: this promotion raises the version in VERSION: 1.0.0 -> 1.1.0; it is a release, and its merge is a person's");
  has(p.forge.createBody as string, "Release: this promotion raises the version in VERSION: 1.0.0 -> 1.1.0");
  lacks(p.forge.createArgv as string, "--draft");
  assert.deepEqual(sent.release, { file: "VERSION", old: "1.0.0", now: "1.1.0" });
});

test("a major release is a draft that says a human is needed, where auto-merge could have been switched on", async (t) => {
  const dir = await base(t);
  new Hist().task("T-2", "VERSION", "2.0.0").land("T-2").apply(dir);
  configSet(dir, "git.promote_merge", "auto");
  const p = promoteRun(dir);
  const sent = await send(p, sendInput(dir, { id: "T-2", runner: true, level: "" }));
  has(p.out(), "task promote: a major release needs a human; the pull request is a draft");
  has(p.forge.createArgv as string, "--draft");
  assert.equal((p.forge.createBody as string).split("\n")[0], "Needs a human: major release?");
  assert.deepEqual([sent.draft, sent.may, sent.pm], [true, true, "auto"]);
});

test("a person's merge opens a major release as it is", async (t) => {
  const dir = await base(t);
  new Hist().task("T-2", "VERSION", "2.0.0").land("T-2").apply(dir);
  const p = promoteRun(dir);
  const sent = await send(p, sendInput(dir, { id: "T-2" }));
  lacks(p.forge.createArgv as string, "--draft");
  lacks(p.forge.createBody as string, "Needs a human");
  assert.equal(sent.draft, false);
});

test("a runner opens the pull request from git and the forge alone: no workspace is made", async (t) => {
  const dir = await base(t);
  const p = promoteRun(dir, { env: { CI: "true" } });
  await send(p, sendInput(dir, { runner: true, level: "" }));
  has(p.out(), `pr ${PR7}`);
  has(p.forge.createArgv as string, "--head\ntask/T-1");
  assert.ok(!fs.existsSync(path.join(dir, ".ai", "workspace", "tasks", "T-1")), "a runner must not get a workspace");
});
