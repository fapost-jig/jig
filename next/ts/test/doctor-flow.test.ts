// The git flow check of `jig doctor` (core/doctor `gitFlowProblems`, `checkGitFlow`): the direct flow says nothing, the
// staging flow is reported with its choices or failed with what is wrong, a staging branch on origin is offered until a flow is
// named, and a setting the direct flow does not read is a warning.
//
// Moved from tests/doctor.t.sh (task bash-tests-to-ts-7). The project is the installed one of status-head-helpers.ts, its
// .ai/config.yaml written over for each case.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { doctorIn } from "./doctor-helpers.ts";
import { installed } from "./status-head-helpers.ts";
import { git } from "./task-helpers.ts";

/** The project's config with `extra` after it, doctor run, and the lines about the git flow with the exit status. */
async function flow(dir: string, original: string, extra = ""): Promise<{ code: number; lines: string }> {
  fs.writeFileSync(path.join(dir, ".ai", "config.yaml"), original + extra);
  const r = await doctorIn(dir);
  return { code: r.code, lines: r.out.split("\n").filter((l) => l.includes("git flow")).join("\n") };
}

const config = (dir: string): string => fs.readFileSync(path.join(dir, ".ai", "config.yaml"), "utf8");

test("the staging flow is failed with what is wrong in it, and each fault is named", async (t) => {
  const dir = await installed(t);
  const original = config(dir);

  const noBranch = await flow(dir, original, "git.flow: staging\n");
  assert.ok(noBranch.lines.includes("the staging flow needs the name of the staging branch"), noBranch.lines);
  assert.match(noBranch.lines, /^fail {2}git flow: /);
  assert.equal(noBranch.code, 1);

  assert.ok((await flow(dir, original, "git.flow: staging\ngit.staging_branch: main\n")).lines.includes("'main' is the base branch"));
  assert.ok((await flow(dir, original, "git.flow: staging\ngit.staging_branch: bad..name\n")).lines.includes("git rejects the name 'bad..name'"));
  for (const ref of ["refs/heads/main", "origin/staging"]) {
    assert.ok((await flow(dir, original, `git.flow: staging\ngit.staging_branch: ${ref}\n`)).lines.includes(`'${ref}' is a ref`), ref);
  }

  assert.ok((await flow(dir, original, "git.flow: trunk\n")).lines.includes("'trunk' is not a flow"));
  const bricks = await flow(dir, original, "git.flow: staging\ngit.staging_branch: stage\ngit.staging_land: x\ngit.staging_review: y\ngit.promote_merge: z\n");
  for (const fault of ["git.staging_land: 'x'", "git.staging_review: 'y'", "git.promote_merge: 'z'"]) assert.ok(bricks.lines.includes(fault), bricks.lines);
  assert.equal(bricks.code, 1);
});

test("the direct flow is the default and says nothing; the staging flow takes its defaults and its overrides", async (t) => {
  const dir = await installed(t);
  const original = config(dir);
  assert.equal((await flow(dir, original)).lines, "");

  const staging = await flow(dir, original, "git.flow: staging\ngit.staging_branch: stage\n");
  assert.equal(staging.code, 0);
  assert.ok(staging.lines.includes("staging, through stage (land: pr, review: ask, promote: human)"), staging.lines);

  const overridden = await flow(dir, original, "git.flow: staging\ngit.staging_branch: stage\ngit.staging_review: require\ngit.promote_merge: auto\n");
  assert.ok(overridden.lines.includes("(land: pr, review: require, promote: auto)"), overridden.lines);

  const unread = await flow(dir, original, "git.staging_branch: stage\n");
  assert.match(unread.lines, /^warn {2}git flow: git\.staging_branch is set, and the direct flow does not read it$/m);
});

test("a staging branch on origin is offered until a flow is named, and a local branch of the name is not", async (t) => {
  const dir = await installed(t);
  const original = config(dir);

  git(dir, "update-ref", "refs/heads/stage", "HEAD");
  assert.equal((await flow(dir, original)).lines, "", "a local branch is not offered");

  git(dir, "update-ref", "refs/remotes/origin/stage", "HEAD");
  git(dir, "update-ref", "refs/remotes/origin/staging", "HEAD");
  const offered = await flow(dir, original);
  assert.ok(offered.lines.includes("origin has a branch named stage staging"), offered.lines);
  assert.equal(offered.code, 0);

  assert.equal((await flow(dir, original, "git.flow: direct\n")).lines, "", "naming the flow ends the offer");
});
