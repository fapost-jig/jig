// `jig task merge-pr`: the pull request merged on the forge as a person, the task closed when its knowledge decision is
// recorded, and each refusal with its code. Moved from tests/prdo.t.sh (task bash-tests-to-ts-3); the forge is the fake of
// prdo-world.ts. Rests on adr-20261114-a-persons-pull-request-action-does-not-read-agent-git and
// adr-20261114-landing-on-staging-has-its-own-git-level.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { errorCodeIn, GH_PR, PrdoWorld } from "./prdo-world.ts";
import { rawCacheRows } from "./hk-tree-helpers.ts";
import { contains, lacks } from "./pr-world.ts";
import { localConfig, stateValue } from "./task-helpers.ts";

const STAGING = "git.flow: staging\ngit.staging_branch: staging\n";

/** `pd_refused <code>`: the merge was refused with `code`, nothing merged, the task as it was. */
function refused(w: PrdoWorld, r: { code: number; all: string; out: string }, code: string): void {
  assert.equal(r.code, 1, r.all);
  assert.equal(errorCodeIn(r.out), code, r.out);
  assert.equal(w.mergeArgv, undefined);
  assert.equal(w.glabMergeArgv, undefined);
  assert.equal(stateValue(w.dir, "T-1", "status"), "active");
}

const merge = (w: PrdoWorld, ...more: string[]): Promise<{ code: number; all: string; out: string; err: string }> => w.jig("task", "merge-pr", "T-1", "--by", "human", ...more, "--json");

test("merge-pr merges at the head it read, closes the task whose knowledge is recorded, and leaves the checkout alone", async (t) => {
  const w = PrdoWorld.open(t, "github");
  const before = w.snapshot();
  const head = w.head();
  const r = await merge(w);
  assert.equal(r.code, 0, r.all);
  contains(r.out, `"merge":{"pull_request":"${GH_PR}","outcome":"merged","closed":true,"close_blocked":null}`);
  contains(r.out, '"task":{"id":"T-1"');
  contains(w.mergeArgv ?? "", "--match-head-commit");
  contains(w.mergeArgv ?? "", head);
  assert.equal(stateValue(w.dir, "T-1", "status"), "consolidated");
  assert.equal(w.snapshot(), before);
  lacks(w.calls.join("\n"), "--admin");
  lacks(w.calls.join("\n"), "--auto");
  // The forge cache says merged at once, from what the command held: no list call was made for it.
  const row = rawCacheRows(w.dir)[0] ?? [];
  assert.deepEqual([row[0], row[1], row[2], row[3], row[6]], ["task/T-1", "main", "merged", "-", GH_PR]);
  lacks(w.calls.join("\n"), "pr list");
});

test("merge-pr says what happened in text, and merges on GitLab at the head it read", async (t) => {
  let w = PrdoWorld.open(t, "github");
  let r = await w.jig("task", "merge-pr", "T-1", "--by", "human");
  assert.equal(r.code, 0, r.all);
  contains(r.out, `merged ${GH_PR}`);
  contains(r.out, "closed T-1");

  w = PrdoWorld.open(t, "gitlab");
  r = await merge(w);
  assert.equal(r.code, 0, r.all);
  contains(r.out, '"outcome":"merged","closed":true');
  contains(w.glabMergeArgv ?? "", "--sha");
  contains(w.glabMergeArgv ?? "", w.head());
  contains(w.glabMergeArgv ?? "", "--auto-merge=false");
});

test("merge-pr leaves the task open when knowledge is not recorded, and closes one whose pull request is already merged", async (t) => {
  let w = PrdoWorld.open(t, "github", "knowledge_consolidated:false");
  let r = await merge(w);
  assert.equal(r.code, 0, r.all);
  contains(r.out, '"outcome":"merged","closed":false,"close_blocked":"knowledge-not-recorded"');
  assert.notEqual(w.mergeArgv, undefined);
  assert.equal(stateValue(w.dir, "T-1", "status"), "active");

  w = PrdoWorld.open(t, "github");
  w.view = "MERGED|false|main|abc|UNKNOWN|UNKNOWN";
  r = await merge(w);
  assert.equal(r.code, 0, r.all);
  contains(r.out, '"outcome":"already-merged","closed":true,"close_blocked":null');
  assert.equal(w.mergeArgv, undefined);
  assert.equal(stateValue(w.dir, "T-1", "status"), "consolidated");
});

/** The staging flow: origin's staging branch holds main, and the task branch carries work that is in neither. */
function stagingTask(w: PrdoWorld): void {
  w.config(STAGING);
  w.g("checkout", "-q", "task/T-1");
  fs.writeFileSync(path.join(w.dir, "work.txt"), "work\n");
  w.g("add", "work.txt");
  w.g("commit", "-q", "-m", "work");
  w.g("checkout", "-q", "main");
  w.g("push", "-q", "origin", "main:staging");
  w.g("fetch", "-q", "origin");
}

test("merge-pr says not-in-base when the close waits for the base, and closes a staging task whose pull request went into its base", async (t) => {
  let w = PrdoWorld.open(t, "github");
  stagingTask(w);
  w.view = "OPEN|false|release|abc|MERGEABLE|APPROVED";
  let r = await merge(w);
  assert.equal(r.code, 0, r.all);
  contains(r.out, '"outcome":"merged","closed":false,"close_blocked":"not-in-base"');
  assert.equal(stateValue(w.dir, "T-1", "status"), "active");

  // A pull request into the task's own base puts its work there as it merges, though this checkout has not fetched it.
  w = PrdoWorld.open(t, "github");
  stagingTask(w);
  r = await merge(w);
  assert.equal(r.code, 0, r.all);
  contains(r.out, '"outcome":"merged","closed":true,"close_blocked":null');
  assert.equal(stateValue(w.dir, "T-1", "status"), "consolidated");
});

test("merge-pr refuses a draft, a conflict, an unknown mergeability, and a closed pull request", async (t) => {
  const w = PrdoWorld.open(t, "github");
  const head = w.head();
  const attempt = async (view: string, code: string): Promise<void> => {
    w.view = view;
    refused(w, await merge(w), code);
  };
  await attempt(`OPEN|true|main|${head}|MERGEABLE|DRAFT`, "draft");
  await attempt(`OPEN|false|main|${head}|CONFLICTING|DIRTY`, "conflict");
  await attempt(`OPEN|false|main|${head}|UNKNOWN|UNKNOWN`, "mergeable-unknown");
  await attempt("CLOSED|false|main|abc|UNKNOWN|UNKNOWN", "pull-request-closed");
});

test("merge-pr refuses an unapproved pull request naming whom, and a review the forge cannot read", async (t) => {
  let w = PrdoWorld.open(t, "github");
  w.review = "CHANGES_REQUESTED|CHANGES_REQUESTED|";
  let r = await merge(w);
  refused(w, r, "not-approved");
  contains(r.out, "changes requested");
  w.review = "|COMMENTED|alice,bob";
  r = await merge(w);
  refused(w, r, "not-approved");
  contains(r.out, "waiting for alice, bob");

  w = PrdoWorld.open(t, "gitlab");
  w.approvals = "not json";
  refused(w, await merge(w), "forge-unavailable");
});

test("merge-pr refuses red, pending and missing checks, and reports a refusal of the forge", async (t) => {
  const w = PrdoWorld.open(t, "github");
  w.checks = "test\tfail\thttps://ci.example/1\t-\t-";
  refused(w, await merge(w), "ci-red");
  w.checks = "test\tpending\thttps://ci.example/1\t-\t-";
  refused(w, await merge(w), "ci-pending");
  w.checks = "";
  refused(w, await merge(w), "ci-none");

  w.checks = undefined;
  w.mergeRc = 1;
  const r = await merge(w);
  assert.equal(r.code, 1);
  assert.equal(errorCodeIn(r.out), "forge-refused");
  contains(r.out, "Base branch policy prohibits the merge");
  assert.equal(stateValue(w.dir, "T-1", "status"), "active");
});

test("merge-pr sends a staging pull request to land, and merges one into the base the forge says, whatever pr_into says", async (t) => {
  // Recorded as going into staging: landed, not merged.
  let w = PrdoWorld.open(t, "github", "pr_into:staging");
  w.config(STAGING);
  w.g("branch", "-q", "staging", "main");
  let r = await merge(w);
  refused(w, r, "wrong-flow");
  contains(r.out, "jig task land T-1 --by human");

  // A pull request an older Jig opened, with no pr_into: the forge says where it goes, and one into the base is merged.
  w = PrdoWorld.open(t, "github");
  w.config(STAGING);
  w.g("branch", "-q", "staging", "main");
  r = await merge(w);
  assert.equal(r.code, 0, r.all);
  contains(r.out, '"outcome":"merged"');
  assert.notEqual(w.mergeArgv, undefined);

  // A staging-flow task whose pull request went into the base (it changes the flow itself) is merged, not landed.
  w = PrdoWorld.open(t, "github", "pr_into:main");
  w.config(STAGING);
  w.g("branch", "-q", "staging", "main");
  r = await merge(w);
  assert.equal(r.code, 0, r.all);
  contains(r.out, '"outcome":"merged"');
  assert.notEqual(w.mergeArgv, undefined);

  // The forge is the last word: a pull request into the staging branch is landed whatever the recorded pr_into says.
  w = PrdoWorld.open(t, "github", "pr_into:main");
  w.config(STAGING);
  w.g("branch", "-q", "staging", "main");
  w.view = `OPEN|false|staging|${w.head()}|MERGEABLE|CLEAN`;
  r = await merge(w);
  refused(w, r, "wrong-flow");
  contains(r.all, "jig task land T-1 --by human");
});

test("merge-pr refuses while the agent is on the task, or a ship waits for CI, and ignores a shipping record past its deadline", async (t) => {
  let w = PrdoWorld.open(t, "github", "autopilot:on");
  refused(w, await merge(w), "autopilot-running");

  w = PrdoWorld.open(t, "github");
  const shipping = path.join(w.dir, ".ai", "runtime", "shipping");
  fs.mkdirSync(shipping, { recursive: true });
  const record = (deadline: number): void =>
    fs.writeFileSync(path.join(shipping, "T-1"), `pid: ${process.pid}\nsince: 2026-11-13T10:00:00Z\ndeadline: ${deadline}\n`);
  record(Math.floor(Date.now() / 1000) + 3600);
  const r = await merge(w);
  refused(w, r, "ship-running");
  contains(r.out, "since 2026-11-13T10:00:00Z");
  record(Math.floor(Date.now() / 1000) - 60);
  const past = await merge(w);
  lacks(past.all, "ship-running");
});

test("merge-pr refuses a stale revision before merging", async (t) => {
  const w = PrdoWorld.open(t, "github");
  refused(w, await merge(w, "--revision", "999"), "stale-revision");
});

test("merge-pr without --by human reads the merge level of agent.git, and the staging level reads nothing for a pull request into the base", async (t) => {
  let w = PrdoWorld.open(t, "github");
  w.config(STAGING);
  w.g("add", ".ai/config.yaml");
  w.g("commit", "-q", "-m", "fixture: the staging flow");
  w.g("branch", "-q", "staging", "main");
  w.g("push", "-q", "origin", "main", "staging");
  localConfig(w.dir, "agent.git: pr");
  localConfig(w.dir, "agent.git_staging: merge");
  let r = await w.jig("task", "merge-pr", "T-1", "--json");
  refused(w, r, "git-level");
  contains(r.all, "this needs agent.git: merge (git level pr (agent.git))");

  w = PrdoWorld.open(t, "github");
  r = await w.jig("task", "merge-pr", "T-1", "--json");
  refused(w, r, "git-level");
  localConfig(w.dir, "agent.git: pr");
  r = await w.jig("task", "merge-pr", "T-1", "--json");
  refused(w, r, "git-level");
  // The key is already set: `config set` replaces it, an appended line would not win.
  assert.equal((await w.jig("config", "set", "--local", "agent.git", "merge")).code, 0);
  r = await w.jig("task", "merge-pr", "T-1", "--json");
  assert.equal(r.code, 0, r.all);
});

/** `pd_remote_release_head`: a release commit (VERSION 1.0.0 to 2.0.0) that only origin has, on origin's task/T-1; the pull request's head. */
function remoteReleaseHead(w: PrdoWorld): string {
  fs.writeFileSync(path.join(w.dir, "VERSION"), "1.0.0\n");
  w.g("add", "VERSION");
  w.g("commit", "-q", "-m", "declare the version");
  w.g("push", "-q", "origin", "main");
  const other = path.join(path.dirname(w.origin), "other");
  w.g("clone", "-q", w.origin, other);
  w.g("-C", other, "checkout", "-q", "-b", "task/T-1", "origin/main");
  fs.writeFileSync(path.join(other, "VERSION"), "2.0.0\n");
  w.g("-C", other, "commit", "-q", "-am", "raise the version");
  w.g("-C", other, "push", "-q", "origin", "task/T-1");
  const sha = w.g("-C", other, "rev-parse", "HEAD");
  w.view = `OPEN|false|main|${sha}|MERGEABLE|CLEAN`;
  assert.throws(() => w.g("cat-file", "-e", `${sha}^{commit}`), "the fixture's head is already in the clone");
  return sha;
}

test("merge-pr refuses a release whose notes are behind the base, fetching a head the clone lacks from the task's branch first", async (t) => {
  // The head is in the clone.
  let w = PrdoWorld.open(t, "github");
  fs.writeFileSync(path.join(w.dir, "VERSION"), "1.0.0\n");
  w.g("add", "VERSION");
  w.g("commit", "-q", "-m", "declare the version");
  w.g("push", "-q", "origin", "main");
  w.g("checkout", "-q", "-b", "rel");
  fs.writeFileSync(path.join(w.dir, "VERSION"), "2.0.0\n");
  w.g("commit", "-q", "-am", "raise the version");
  w.view = `OPEN|false|main|${w.head()}|MERGEABLE|CLEAN`;
  w.g("checkout", "-q", "main");
  let r = await merge(w);
  refused(w, r, "notes-stale");
  contains(r.out, "raises the version");

  // A head the clone lacks is fetched from the task's branch on origin, and the check of the notes then runs on it.
  w = PrdoWorld.open(t, "github");
  remoteReleaseHead(w);
  r = await merge(w);
  refused(w, r, "notes-stale");
  contains(r.out, "raises the version");

  // A head origin's task branch does not hold either: whether it raises the version cannot be told, so nothing is merged.
  w = PrdoWorld.open(t, "github");
  remoteReleaseHead(w);
  w.g("-C", w.origin, "branch", "-q", "-D", "task/T-1");
  r = await merge(w);
  refused(w, r, "forge-unavailable");
  contains(r.out, "nothing was merged");
});
