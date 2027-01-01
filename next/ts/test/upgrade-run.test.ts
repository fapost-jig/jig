// What the whole command refuses before it touches anything (core/install/upgrade.ts `run`): a level that is not valid, and a
// checkout with uncommitted changes, whose refusal comes before any branch is cut. The source is a stub of the running
// version, so nothing is installed.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { paths } from "../src/core/os/paths.ts";
import { has } from "./promote-kit.ts";
import { RUNNING, branchOf, listed, newerJig, tiny, wholeRun } from "./upgrade-kit.ts";
import { git, writeFile } from "./kit.ts";
import { tmpDir } from "./helpers.ts";

const github = tiny("github");

test("an invalid agent.git is refused before anything is touched, naming it", async (t) => {
  const dir = github(t);
  writeFile(dir, ".ai/config.local.yaml", "agent.git: sometimes\n");
  const r = await wholeRun(paths.fromOs(dir), ["--from", paths.fromOs(newerJig(tmpDir(t), RUNNING)), "--unreleased"]);
  assert.equal(r.refused?.code, "failed", r.out + r.err);
  has(r.refused?.message ?? "", "invalid agent.git: sometimes");
  has(r.refused?.message ?? "", "nothing was changed");
  assert.equal(branchOf(dir), "main");
});

test("a checkout with uncommitted changes is refused before a branch is cut", async (t) => {
  const dir = github(t);
  git(dir, "remote", "remove", "origin");
  fs.appendFileSync(path.join(dir, "README.md"), "\n# local edit\n");
  const head = git(dir, "rev-parse", "HEAD");

  const r = await wholeRun(paths.fromOs(dir), ["--from", paths.fromOs(newerJig(tmpDir(t), RUNNING)), "--unreleased"]);

  assert.equal(r.refused?.code, "upgrade-blocked", r.out + r.err);
  assert.equal(listed(dir, "jig/*"), "", "a refused upgrade cut a branch");
  assert.equal(branchOf(dir), "main");
  assert.equal(git(dir, "rev-parse", "HEAD"), head);
});
