// The landing of a task's pull request on the staging branch (adr-20261111-a-task-lands-on-staging-through-its-pull-request): below
// agent.git merge the person lands it, and GitHub is asked as the account the clone names (adr-20261110-a-clone-names-its-github-account).
// What lands and what leaves the pull request open are land-forge, land-word and ship-merge-staging (.test.ts). Moved from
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
