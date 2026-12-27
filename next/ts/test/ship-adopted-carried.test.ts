// A round on a closed finishing task's branch, which carries the epic, never merges its pull request either: the human does, with
// a merge commit (task review-round-on-open-pr; layer 2).

import assert from "node:assert/strict";
import { test } from "node:test";
import { git, writeFile } from "./kit.ts";
import { landBase, localSet } from "./land-kit.ts";
import { has } from "./promote-kit.ts";
import { openInto, round } from "./ship-adopted-kit.ts";
import { headOf, shipRun } from "./ship-kit.ts";

const project = landBase("unshipped");

async function held(t: Parameters<typeof shipRun>[0], dir: string): Promise<void> {
  localSet(dir, "agent.git", "merge");
  const run = shipRun(t, dir);
  openInto(run.stub, "main");
  const r = await run.ship();
  assert.equal(r.rc, 0, r.all);
  has(r.out, "not merged: this is an epic's final pull request; a human merges it, with a merge commit");
  assert.equal(run.stub.mergeArgv, undefined);
  assert.equal(git(dir, "rev-parse", `origin/${git(dir, "branch", "--show-current").trim()}`).trim(), headOf(dir));
}

test("a round on a branch that carries an open epic is held the same", async (t) => {
  const dir = await project(t);
  // The spec is on main; epic/x has a commit of its own; the task's branch merged it and removed the spec, as a finishing task does.
  git(dir, "stash", "-q");
  git(dir, "switch", "-q", "main");
  writeFile(dir, ".ai/specs/x/roadmap.md", "# Roadmap\n\nEpic: epic/x\n");
  git(dir, "add", ".ai/specs");
  git(dir, "commit", "-q", "-m", "spec");
  git(dir, "push", "-q", "origin", "main");
  git(dir, "switch", "-q", "-c", "epic/x");
  writeFile(dir, "epic.txt", "epic\n");
  git(dir, "add", "epic.txt");
  git(dir, "commit", "-q", "-m", "epic work");
  git(dir, "push", "-q", "origin", "epic/x");
  git(dir, "switch", "-q", "task/T-1");
  git(dir, "merge", "-q", "--no-ff", "-m", "take the epic", "epic/x");
  git(dir, "rm", "-q", "-r", ".ai/specs/x");
  git(dir, "commit", "-q", "-m", "finish");
  git(dir, "stash", "pop", "-q", "--index");
  round(dir, "main");
  await held(t, dir);
});
