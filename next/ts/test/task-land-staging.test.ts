// The landing of a task's pull request on the staging branch by `jig task ship` at agent.git merge, and by `jig task land`
// below it (adr-20261111-a-task-lands-on-staging-through-its-pull-request): what lands on the forge and how, what leaves the
// pull request open, and the account GitHub is asked as (adr-20261110-a-clone-names-its-github-account). Moved from
// tests/task.t.sh (task bash-tests-to-ts-2); the forge is the fake of task-prdo-helpers.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { shipSetup } from "./task-prdo-helpers.ts";
import { PR, SHIP, asBob, head } from "./task-staging-helpers.ts";

const HANDED = (level: string): string =>
  `task land: landing T-1 on staging needs agent.git: merge (git level ${level}); ${PR} stays open. When the person asks you to land it, add --asked "<their words>"`;

test("below merge the ship stops at the open pull request, a ship of review fixes into the approved one too, and an agent's land waits for the person's word", async (t) => {
  // AC-01
  const s = await shipSetup(t, "pr");
  s.stub.review = "APPROVED|APPROVED";
  let r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  const WAITS = 'task/T-1 is not on staging yet: the pull request waits for the person; when they ask you to land it: jig task land T-1 --asked "<their words>"';
  assert.ok(r.out.includes(WAITS), r.out);
  const first = head(s);
  fs.writeFileSync(path.join(s.dir, "fix.txt"), "a review fix\n");
  s.git("add", "fix.txt");
  s.stub.existing = PR;
  r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.notEqual(head(s), first);
  assert.equal(s.remoteRef("refs/heads/task/T-1"), head(s));
  assert.ok(r.out.includes(WAITS), r.out);

  r = await s.run("task", "land", "T-1");
  assert.equal(r.code, 3, r.all);
  assert.ok(r.all.includes(HANDED("pr (agent.git)")), r.all);
  assert.equal(s.stub.mergeArgv, undefined);
});

test("an approved pull request that merges cleanly is merged on the forge with a merge commit at the shipped head, never squashed", async (t) => {
  // AC-02
  let s = await shipSetup(t, "merge");
  s.stub.review = "APPROVED|APPROVED";
  let r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes(`landed ${PR} on staging (merged on the forge)`), r.out);
  const argv = s.stub.mergeArgv ?? "";
  assert.ok(argv.includes("--merge"), argv);
  assert.ok(argv.includes(`--match-head-commit\n${head(s)}`), argv);
  assert.equal(s.git("symbolic-ref", "--short", "HEAD").trim(), "task/T-1");
  s.git("show-ref", "--verify", "--quiet", "refs/heads/task/T-1"); // the task's branch stays until promotion
  assert.equal(s.stub.commentBody, undefined, "an approved landing needs no comment");

  // A repository that allows no merge commit is not landed: a squash would lose the ancestry the merge keeps.
  s = await shipSetup(t, "merge");
  s.stub.review = "APPROVED|APPROVED";
  s.stub.repo = "false true true";
  r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("not landed: the repository does not allow merge commits, and this merge keeps its ancestry only with one"), r.out);
  assert.equal(s.stub.mergeArgv, undefined);
});

test("red CI or a forge refusal on a clean pull request leaves it open, and the direct merge is never the way around them", async (t) => {
  // AC-03
  let s = await shipSetup(t, "merge");
  s.stub.review = "APPROVED|APPROVED";
  s.stub.checks = "fail";
  let staging = s.remoteRef("refs/heads/staging");
  let r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("not landed: a check failed"), r.out);
  assert.equal(s.stub.mergeArgv, undefined);
  assert.equal(s.remoteRef("refs/heads/staging"), staging);
  assert.ok(!fs.existsSync(s.landTree()), "no temporary tree for a clean pull request");

  s = await shipSetup(t, "merge");
  s.stub.review = "APPROVED|APPROVED";
  s.stub.mergeRc = 1;
  staging = s.remoteRef("refs/heads/staging");
  r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("not landed: the forge refused: GraphQL: Base branch policy prohibits the merge"), r.out);
  assert.equal(s.remoteRef("refs/heads/staging"), staging);
  assert.ok(!fs.existsSync(s.landTree()), "no temporary tree for a clean pull request");
});

test("landing asks GitHub as the account the clone names, never as the active one: the approval, whether it merges, the merge and the comment", async (t) => {
  const s = await shipSetup(t, "merge");
  const as = asBob(s);

  let r = await as.jig(...SHIP);
  assert.equal(r.code, 3, r.all);
  r = await as.jig("task", "land", "T-1", "--without-review");
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes(`landed ${PR} on staging (merged on the forge)`), r.out);
  const log = as.tokenLog;
  const of = (needle: RegExp): string => log.filter((l) => needle.test(l)).join("\n");
  for (const what of [/reviewDecision/, /isDraft,mergeable/, /^pr merge/, /^pr comment/, /^pr list/]) {
    assert.ok(of(what).includes("GH_TOKEN=tok-bob"), `${what}: ${log.join("\n")}`);
  }
  assert.ok(!log.join("\n").includes("GH_TOKEN=tok-alice"), log.join("\n"));
  assert.ok(!log.join("\n").includes("GH_TOKEN= "), log.join("\n"));
  assert.ok(!log.join("\n").endsWith("GH_TOKEN="), log.join("\n"));
});
