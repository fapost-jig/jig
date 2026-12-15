// The staging flow and its drift report in `jig status` (task bash-tests-to-ts-5, block ST4). Moved from v0.51.2 tests/status.t.sh: the
// staging flow section (names_the_staging_flow_and_where_each_task_stands, reads_what_ci_landed_on_staging,
// says_when_the_staging_flow_cannot_be_read, a_terminal_shows_the_staging_flow_with_the_tasks) and the staging drift report
// (adr-20261112-the-staging-drift-report-is-read-from-git-by-branch-name): names_a_task_waiting_on_staging_with_no_promotion,
// a_merged_promotion_is_not_waiting_on_staging, names_a_colleagues_task_waiting_on_staging, counts_staging_work_no_live_task_owns,
// names_no_one_elses_staging_work, names_a_promotion_that_conflicts_with_the_base, json_carries_the_staging_drift.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fixtureTask } from "./status-head-helpers.ts";
import { terminal } from "./status-out-helpers.ts";
import { PAGE, draw } from "./status-page-helpers.ts";
import {
  atNow, backdateStaging, ciLands, commitToStaging, dropConfig, forgeCache, stagingRepo, statusText, txt,
} from "./status-flow-helpers.ts";
import { git, jig, readFile } from "./task-helpers.ts";
import { setConfig } from "./config-helpers.ts";

const has = (out: string, part: string): void => assert.ok(out.includes(part), `no ${JSON.stringify(part)} in:\n${out}`);
const lacks = (out: string, part: string): void => assert.ok(!out.includes(part), `unexpected ${JSON.stringify(part)} in:\n${out}`);

const FLOW = "flow: staging via staging; on staging: 2, behind staging: 1";

test("a project on the staging flow says so with its tasks on and behind staging, and a project on direct prints neither", async (t) => {
  const dir = await stagingRepo(t);
  const out = await statusText(dir);
  has(out, FLOW);
  has(out, "task on class=T2 status=active staging=on");
  has(out, "task behind class=T2 status=active staging=behind");
  has(out, "task promoted class=T2 status=active staging=on");
  has(out, "task never class=T2 status=active\n");
  has(out, "task fresh class=T2 status=active\n");
  // At a terminal: the tasks carry the words, the flow its own line.
  const term = await terminal(dir);
  has(term, "  T2  behind              behind staging");
  has(term, "  T2  on                  on staging");
  has(term, `  .   ${FLOW}`);
  setConfig(dir, "git.flow", "direct");
  const direct = await statusText(dir);
  lacks(direct, "flow:");
  lacks(direct, "staging=");
});

test("status reads what CI landed on staging from git alone", async (t) => {
  const dir = await stagingRepo(t);
  fs.appendFileSync(path.join(dir, ".ai", "config.yaml"), "git.staging_land: external\n");
  let out = await statusText(dir);
  has(out, FLOW);
  has(out, "task never class=T2 status=active\n");
  ciLands(dir, "never");
  out = await statusText(dir);
  has(out, "flow: staging via staging; on staging: 3, behind staging: 1");
  has(out, "task never class=T2 status=active staging=on");
  has(out, "task behind class=T2 status=active staging=behind");
});

test("status says when the staging flow cannot be read", async (t) => {
  const dir = await stagingRepo(t);
  dropConfig(dir, "git.staging_branch");
  let out = await statusText(dir);
  has(out, "flow: staging, not usable: git.staging_branch: the staging flow needs the name of the staging branch (jig doctor)");
  lacks(out, "staging=");
  fs.appendFileSync(path.join(dir, ".ai", "config.yaml"), "git.staging_branch: qa\n");
  out = await statusText(dir);
  has(out, "flow: staging via qa, which origin does not have (git fetch, or push it)");
  has(await terminal(dir), "warn  flow: staging via qa, which origin does not have");
});

test("a task whose work waited on staging past git.staging_stale_after with no promotion is named, a fresh one and a promoted one are not", async (t) => {
  const dir = await stagingRepo(t);
  lacks(await statusText(dir, [], atNow()), "with no promotion");
  backdateStaging(dir, 20);
  let out = await statusText(dir, [], atNow());
  has(out, "staging: on has waited on staging 20 day(s) with no promotion (jig task promote on)");
  has(out, "staging: behind has waited on staging 20 day(s) with no promotion (jig task promote behind)");
  lacks(out, "staging: never ");
  // A promotion this checkout opened, which no forge cache contradicts.
  fs.appendFileSync(path.join(dir, ".ai", "workspace", "tasks", "on", "state"), "promote_url: https://example.test/pull/9\n");
  lacks(await statusText(dir, [], atNow()), "staging: on has waited");
  // The threshold is the project's; a number with a leading zero is still decimal.
  fs.appendFileSync(path.join(dir, ".ai", "config.yaml"), "git.staging_stale_after: 30d\n");
  lacks(await statusText(dir, [], atNow()), "with no promotion");
  setConfig(dir, "git.staging_stale_after", "08d");
  has(await statusText(dir, [], atNow()), "staging: behind has waited on staging 20 day(s) with no promotion");
  setConfig(dir, "git.staging_stale_after", "soon");
  out = await statusText(dir, [], atNow());
  has(out, "staging: git.staging_stale_after: 'soon' is not a duration (e.g. 14d); tasks waiting on staging are not named");
});

test("a promotion the forge merged is not one the task waits for, and one closed unmerged is no promotion", async (t) => {
  const dir = await stagingRepo(t);
  backdateStaging(dir, 20);
  forgeCache(
    dir,
    ["task/on", "main", "merged", "-", "2026-11-12T09:00:00Z", "-", "-", "-"],
    ["task/behind", "main", "closed", "-", "2026-11-12T09:00:00Z", "-", "-", "-"],
  );
  const out = await statusText(dir, [], atNow());
  lacks(out, "staging: on has waited");
  has(out, "staging: behind has waited on staging 20 day(s) with no promotion (jig task promote behind)");
});

test("a colleague's task branch on origin that no workspace here knows is named as waiting on staging", async (t) => {
  const dir = await stagingRepo(t);
  git(dir, "checkout", "-q", "-b", "task/theirs", "main");
  fs.writeFileSync(path.join(dir, "theirs.txt"), "theirs\n");
  git(dir, "add", "theirs.txt");
  git(dir, "commit", "-q", "-m", "theirs");
  git(dir, "push", "-q", "origin", "task/theirs");
  git(dir, "checkout", "-q", "-B", "staging", "origin/staging");
  git(dir, "merge", "-q", "--no-ff", "-m", "ship theirs", "task/theirs");
  git(dir, "push", "-q", "origin", "staging");
  git(dir, "checkout", "-q", "main");
  git(dir, "branch", "-D", "-q", "staging", "task/theirs");
  git(dir, "fetch", "-q", "origin");
  fs.appendFileSync(path.join(dir, ".ai", "config.yaml"), "git.staging_stale_after: 0d\n");
  // Known here only by its branch: promoted by id from any checkout, or by its owner.
  has(await statusText(dir, [], atNow()), "staging: theirs has waited on staging 0 day(s) with no promotion (jig task promote theirs, from any checkout, or ask its owner)");
  has(await statusText(dir, ["--json"], atNow()), "run jig task promote theirs from any checkout, or ask its owner");
});

test("a colleague's task of an epic, on staging with it, is not offered for a promotion of its own", async (t) => {
  const dir = await stagingRepo(t);
  const commit = (file: string): void => {
    fs.writeFileSync(path.join(dir, file), `${file}\n`);
    git(dir, "add", file);
    git(dir, "commit", "-q", "-m", file);
  };
  fs.mkdirSync(path.join(dir, ".ai", "specs", "x"), { recursive: true });
  git(dir, "checkout", "-q", "main");
  commit(".ai/specs/x/roadmap.md");
  git(dir, "push", "-q", "origin", "main");
  git(dir, "checkout", "-q", "-b", "epic/x");
  commit("epic.txt");
  git(dir, "checkout", "-q", "-b", "task/part");
  commit("part.txt");
  git(dir, "checkout", "-q", "-b", "task/theirs", "main");
  commit("theirs.txt");
  git(dir, "checkout", "-q", "-B", "staging", "origin/staging");
  git(dir, "merge", "-q", "--no-ff", "-m", "ship both", "task/part");
  git(dir, "merge", "-q", "--no-ff", "-m", "ship theirs", "task/theirs");
  git(dir, "push", "-q", "origin", "staging", "epic/x", "task/part", "task/theirs");
  git(dir, "checkout", "-q", "main");
  git(dir, "branch", "-D", "-q", "staging", "task/part", "task/theirs", "epic/x");
  git(dir, "fetch", "-q", "origin");
  fs.appendFileSync(path.join(dir, ".ai", "config.yaml"), "git.staging_stale_after: 0d\n");
  const out = await statusText(dir, [], atNow());
  has(out, "jig task promote theirs, from any checkout");
  lacks(out, "jig task promote part");
});

const OF_YOURS = "staging: 2 commit(s) of yours on staging that the base does not have and no live task branch holds (list them: jig staging ack --dry-run; mark them as known: jig staging ack)";

test("commits on staging that the base lacks and no live task branch holds are counted, a promoted task whose branch is gone is not", async (t) => {
  const dir = await stagingRepo(t);
  lacks(await statusText(dir), "no live task branch holds");
  commitToStaging(dir, "direct.txt", "straight onto staging");
  has(
    await statusText(dir),
    "staging: 1 commit(s) of yours on staging that the base does not have and no live task branch holds (list them: jig staging ack --dry-run; mark them as known: jig staging ack)",
  );
  // A task branch deleted while its work is not in the base: orphaned.
  git(dir, "branch", "-D", "-q", "task/on");
  has(await statusText(dir), "staging: 2 commit(s) of yours on staging that the base does not have");
  // A promoted task's branch deleted once its work reached the base: its commits are in the base, so they count for nobody.
  git(dir, "push", "-q", "origin", `${git(dir, "rev-parse", "task/promoted").trim()}:refs/heads/main`);
  git(dir, "branch", "-D", "-q", "task/promoted");
  git(dir, "fetch", "-q", "origin");
  has(await statusText(dir), "staging: 2 commit(s) of yours on staging");
  has(await terminal(dir), "staging: 2 commit(s) of yours on staging that the base does not have");
  // A task branch the template does not name holds its commits too, and the command named lists exactly what was counted.
  git(dir, "checkout", "-q", "-b", "feature/odd", "main");
  fs.writeFileSync(path.join(dir, "odd.txt"), "odd\n");
  git(dir, "add", "odd.txt");
  git(dir, "commit", "-q", "-m", "odd");
  git(dir, "checkout", "-q", "-B", "staging", "origin/staging");
  git(dir, "merge", "-q", "--no-ff", "-m", "ship odd", "feature/odd");
  git(dir, "push", "-q", "origin", "staging");
  git(dir, "checkout", "-q", "main");
  git(dir, "branch", "-D", "-q", "staging");
  git(dir, "fetch", "-q", "origin");
  fixtureTask(dir, "odd", "feature/odd", "active", "class:T2");
  has(await statusText(dir), OF_YOURS);
  const ack = await jig(dir, ["staging", "ack", "--dry-run"]);
  assert.equal(ack.code, 0, txt(ack));
  has(ack.out, "staging: 2 commit(s) of yours on staging would be acknowledged (jig staging ack)");
  lacks(ack.out, " odd");
});

test("somebody else's commits on staging are named nowhere, and the same person under another address is still the person", async (t) => {
  const dir = await stagingRepo(t);
  commitToStaging(dir, "theirs.txt", "a colleague's fix", { GIT_AUTHOR_NAME: "colleague", GIT_AUTHOR_EMAIL: "colleague@test" });
  lacks(await statusText(dir), "no live task branch holds");
  const json = await statusText(dir, ["--json"]);
  lacks(json, "staging-unowned");
  lacks(json, "a colleague's fix");
  lacks(await draw(dir), "no live task branch holds");
  const ack = await jig(dir, ["staging", "ack", "--dry-run"]);
  has(ack.out, "staging: nothing of yours on staging to acknowledge");
  // The same person under another address is still the person; the name is enough.
  commitToStaging(dir, "mine.txt", "mine, from the old address", { GIT_AUTHOR_EMAIL: "old-address@test" });
  has(await statusText(dir), "staging: 1 commit(s) of yours on staging");
});

test("an open promotion the forge cache calls conflicting with the base is named, with the command that refreshes it", async (t) => {
  const dir = await stagingRepo(t);
  fs.appendFileSync(path.join(dir, ".ai", "workspace", "tasks", "on", "state"), "promote_url: https://example.test/pull/7\n");
  forgeCache(dir, ["task/on", "main", "open", "-", "2026-11-12T09:00:00Z", "-", "https://example.test/pull/7", "conflicting"]);
  has(await statusText(dir), "staging: the promotion of on conflicts with main as of 2026-11-12T09:00:00Z (run jig task promote on again)");
  const json = await statusText(dir, ["--json"]);
  has(json, '"kind":"promotion-conflicting","subject":{"type":"task","id":"on"}');
  has(json, '"url":"https://example.test/pull/7"');
  // One the forge calls mergeable, or a cache that predates the column, says nothing.
  forgeCache(dir, ["task/on", "main", "open", "-", "2026-11-12T09:00:00Z", "-", "https://example.test/pull/7"]);
  lacks(await statusText(dir), "conflicts with");
  // Off the staging flow: nothing.
  forgeCache(dir, ["task/on", "main", "open", "-", "2026-11-12T09:00:00Z", "-", "-", "conflicting"]);
  setConfig(dir, "git.flow", "direct");
  lacks(await statusText(dir), "staging:");
});

test("status --json and the page carry the staging drift as items, and an acknowledgement removes the unowned one", async (t) => {
  const dir = await stagingRepo(t);
  fs.appendFileSync(path.join(dir, ".ai", "config.yaml"), "git.staging_stale_after: 0d\n");
  commitToStaging(dir, "direct.txt", "straight onto staging");
  const out = await statusText(dir, ["--json"], atNow());
  has(out, '"kind":"staging-unpromoted","subject":{"type":"task","id":"on"},"tasks":["on"]');
  has(out, '"staging":{"branch":"task/on","days":0}');
  has(out, '"kind":"staging-unowned","subject":{"type":"project","id":null},"tasks":[]');
  has(out, `"staging":{"commits":1,"list":[{"sha":"${git(dir, "rev-parse", "origin/staging").trim()}","subject":"straight onto staging","date":"`);
  has(out, '"ack":"jig staging ack --expect 1"}');
  await draw(dir, atNow());
  has(readFile(dir, PAGE), "Your work on staging that no live task branch holds");
  // Acknowledged, it leaves every form.
  const ack = await jig(dir, ["staging", "ack"]);
  assert.equal(ack.code, 0, txt(ack));
  lacks(await statusText(dir, ["--json"], atNow()), "staging-unowned");
});
