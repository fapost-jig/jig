// An epic whose spec lives only on its own branch (convention-test-layers, layer 2): `epicsCarried` (core/staging/epics.ts)
// takes it for an open epic when the base's history never had the spec, so the branch that finishes it is told as such and
// the clean-branch rule (`branchCarriesStaging`, core/git/carries.ts) reads the epic's merged tasks as its own work. A user's
// epic cut by hand, its spec committed on the epic, was refused at ship as "nested too deep to judge".

import assert from "node:assert/strict";
import { test } from "node:test";
import { branchCarriesStaging } from "../src/core/git/carries.ts";
import { epicsCarried } from "../src/core/staging/epics.ts";
import { commitAll, coreCtx, git, repoOnce, writeFile } from "./kit.ts";
import { tmpDir } from "./helpers.ts";

/**
 * main and staging, neither with a spec; epic/x carrying its spec from its first commit and two task branches merged into it;
 * finish/x cut from the epic with the spec removed; task/next cut from the epic. epic/y: a spec main had and removed.
 */
const repo = repoOnce("spec-on-epic", (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main");
  writeFile(dir, "README", "base\n");
  commitAll(dir, "base");
  git(dir, "branch", "staging");
  git(dir, "switch", "-q", "-c", "epic/x");
  writeFile(dir, ".ai/specs/x/roadmap.md", "# x\n\nEpic: epic/x\n");
  commitAll(dir, "spec x, on the epic only");
  for (const name of ["a", "b"]) {
    git(dir, "switch", "-q", "-c", `task/${name}`, "epic/x");
    writeFile(dir, `${name}.txt`, `${name}\n`);
    commitAll(dir, `work on ${name}`);
    git(dir, "switch", "-q", "epic/x");
    git(dir, "merge", "-q", "--no-ff", "--no-edit", `task/${name}`);
  }
  git(dir, "switch", "-q", "-c", "task/next", "epic/x");
  writeFile(dir, "next.txt", "next\n");
  commitAll(dir, "work on next");
  git(dir, "switch", "-q", "-c", "finish/x", "epic/x");
  git(dir, "rm", "-q", "-r", ".ai/specs/x");
  commitAll(dir, "finish x");
  // y: main had its spec and removed it; its branch still holds it.
  git(dir, "switch", "-q", "main");
  writeFile(dir, ".ai/specs/y/roadmap.md", "# y\n\nEpic: epic/y\n");
  commitAll(dir, "spec y");
  git(dir, "switch", "-q", "-c", "epic/y");
  writeFile(dir, "y.txt", "y\n");
  commitAll(dir, "work on y");
  git(dir, "switch", "-q", "main");
  git(dir, "rm", "-q", "-r", ".ai/specs/y");
  commitAll(dir, "y finished");
  for (const e of ["x", "y"]) git(dir, "update-ref", `refs/remotes/origin/epic/${e}`, `epic/${e}`);
  return dir;
});

test("an epic whose spec only the epic has is finished by a branch that removes it, and its merged tasks are that branch's own", async (t) => {
  const ctx = coreCtx(repo(t));
  const epics = await epicsCarried(ctx, ["finish/x"], "main");
  assert.deepEqual(
    epics.map((e) => `${e.name} ${e.how}`),
    ["epic/x finishes"],
  );
  assert.deepEqual(await branchCarriesStaging(ctx, "finish/x", "main", "staging", [], undefined, epics.map((e) => e.tip)), []);
});

test("a task cut from such an epic carries it open; a spec the base had and removed is an epic finished", async (t) => {
  const ctx = coreCtx(repo(t));
  assert.deepEqual(
    (await epicsCarried(ctx, ["task/next"], "main")).map((e) => `${e.name} ${e.how}`),
    ["epic/x open"],
  );
  assert.deepEqual(await epicsCarried(ctx, ["epic/y"], "main"), []);
});
