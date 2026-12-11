// Tasks parked at the staging branch in `jig status` and the pull request items of what needs the reader (task bash-tests-to-ts-5, block ST4).
// Moved from v0.51.2 tests/status.t.sh, section "parked at the staging branch"
// (adr-20261112-a-task-waiting-at-staging-is-parked-and-resuming-it-is-its-status): lists_parked_tasks_on_their_own_line,
// with_only_parked_tasks_does_not_say_there_are_none, json_asks_nothing_of_a_task_parked_for_the_signal,
// json_pull_request_items_carry_the_cache_and_the_actions (adr-20261114-a-persons-pull-request-action-does-not-read-agent-git),
// json_names_the_review_a_parked_pull_request_waits_for; and the todos that name no `--by human` command while the agent is on the task:
// todo_names_no_by_human_command_for_a_hidden_row, was_open_todo_names_no_by_human_command_while_the_agent_is_on_it and (a live test)
// land_todo_names_no_by_human_command_while_the_agent_is_on_it.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { installed } from "./status-head-helpers.ts";
import { terminal } from "./status-out-helpers.ts";
import { draw, hkLog, runLine } from "./status-page-helpers.ts";
import { dropConfig, forgeCache, parkedRepo, setState, statusText } from "./status-flow-helpers.ts";
import { ok, writeFile } from "./task-helpers.ts";

const has = (out: string, part: string): void => assert.ok(out.includes(part), `no ${JSON.stringify(part)} in:\n${out}`);
const lacks = (out: string, part: string): void => assert.ok(!out.includes(part), `unexpected ${JSON.stringify(part)} in:\n${out}`);

const stateOf = (dir: string, id: string): string => path.join(dir, ".ai", "workspace", "tasks", id, "state");
const addState = (dir: string, id: string, line: string): void => fs.appendFileSync(stateOf(dir, id), `${line}\n`);
const dropState = (dir: string, id: string, key: string): void =>
  fs.writeFileSync(stateOf(dir, id), fs.readFileSync(stateOf(dir, id), "utf8").split("\n").filter((l) => !l.startsWith(`${key}:`)).join("\n"));

/** One row of the forge cache of a pull request into staging (`task/<id>`, ten columns: ... review, waiting for). */
const stagingRow = (id: string, ci: string, at: string, url: string, mergeable: string, review: string, waiting: string): string[] =>
  [`task/${id}`, "staging", "open", ci, at, "-", url, mergeable, review, waiting];

test("parked tasks leave the lines of the work going on and are named with their reason on a line of their own, a resumed one is back", async (t) => {
  const dir = await parkedRepo(t, "on", "promoted", "never");
  addState(dir, "never", "pr_url: https://forge.test/pr/3");
  // Landing waits for the approval the cache holds.
  forgeCache(dir, stagingRow("never", "-", "2026-11-14T09:00:00Z", "https://forge.test/pr/3", "mergeable", "approved", "-"));
  const out = await statusText(dir);
  has(out, "parked: never (review, landing), on (signal), promoted (signal)");
  lacks(out, "task on class");
  lacks(out, "task promoted class");
  has(out, "task behind class=T2 status=active staging=behind");
  has(out, "flow: staging via staging; on staging: 2, behind staging: 1");
  has(await terminal(dir), "  .   parked: never (review, landing), on (signal), promoted (signal)");
  const page = await draw(dir);
  has(page, '<details id="parked"><summary>Parked at the staging branch</summary>');
  has(page, '<span class="badge">parked: signal</span>');
  await ok(dir, ["task", "resume", "on"]);
  const after = await statusText(dir);
  has(after, "parked: never (review, landing), promoted (signal)");
  has(after, "task on class=T2 status=active staging=on");
});

test("with every live task parked, the report does not also say there is none", async (t) => {
  const dir = await parkedRepo(t, "on", "promoted");
  for (const id of ["behind", "never", "fresh"]) fs.rmSync(path.join(dir, ".ai", "workspace", "tasks", id), { recursive: true, force: true });
  const out = await statusText(dir);
  lacks(out, "no active tasks");
  has(out, "parked: on (signal), promoted (signal)");
});

test("status --json asks nothing of a task parked for the signal, and names the staging pull request its reader lands", async (t) => {
  const dir = await parkedRepo(t, "on", "never");
  setState(dir, "on", "knowledge_consolidated: false", "knowledge_consolidated: true");
  // `external`: CI landed it, so it has no pull request, and agent.git below `pr` would otherwise make "open a pull request" the reader's step.
  writeFile(dir, ".ai/config.local.yaml", "agent.git: push\n");
  fs.appendFileSync(path.join(dir, ".ai", "config.yaml"), "git.staging_land: external\n");
  lacks(await statusText(dir, ["--json"]), '"kind":"git-step","subject":{"type":"task","id":"on"}');
  fs.rmSync(path.join(dir, ".ai", "config.local.yaml"));
  dropConfig(dir, "git.staging_land");
  addState(dir, "on", "pr_url: https://forge.test/pr/4");
  addState(dir, "never", "pr_url: https://forge.test/pr/5");
  forgeCache(dir, stagingRow("never", "-", "2026-11-14T09:00:00Z", "https://forge.test/pr/5", "mergeable", "approved", "-"));
  const out = await statusText(dir, ["--json"]);
  lacks(out, '"subject":{"type":"task","id":"on"},"tasks":["on"],"title":"A pull request');
  has(out, '"kind":"pull-request-waiting","subject":{"type":"task","id":"never"},"tasks":["never"],"title":"A pull request is waiting for review and for you to land it"');
});

test("a pull request item says what the forge cache last said and carries the task's own action rows", async (t) => {
  const dir = await parkedRepo(t, "never");
  addState(dir, "never", "pr_url: https://forge.test/pr/5");
  addState(dir, "behind", "pr_url: https://forge.test/pr/6");
  forgeCache(
    dir,
    stagingRow("never", "green", "2026-11-14T09:00:00Z", "https://forge.test/pr/5", "mergeable", "approved", "-"),
    ["task/behind", "main", "open", "red", "2026-11-14T09:05:00Z", "-", "https://forge.test/pr/6", "-"],
  );
  let out = await statusText(dir, ["--json"]);
  // Parked for review and landing: the person's land, and the cache's words.
  has(
    out,
    '"title":"A pull request is waiting for review and for you to land it","detail":"CI is green and it merges cleanly, as of 2026-11-14T09:00:00Z","todo":"Land it: jig task land never --by human; see why it waits: jig task pr-status never --json","url":"https://forge.test/pr/5","pull_request":{"branch":"task/never","base":"staging","state":"open","fetched_at":"2026-11-14T09:00:00Z","url":"https://forge.test/pr/5","ci":"green","mergeable":"mergeable","review":{"state":"approved","waiting_for":[]}},"actions":[{"id":"land","command":"jig task land never --by human","offered":',
  );
  has(out, '{"id":"pr-status","command":"jig task pr-status never --json","offered":true,"reason":null}]');
  lacks(out, '"id":"merge","command":"jig task merge-pr never');
  // The plain one: the direct flow's merge. Its row is withheld on red checks, so the words are the person's, with no command for an agent to take.
  has(out, '"detail":"CI is red, as of 2026-11-14T09:05:00Z","todo":"Not yet: its checks are not green. A person merges it once that is settled; see why it waits: jig task pr-status behind --json"');
  has(out, '"mergeable":null,"review":null},"actions":[{"id":"merge","command":"jig task merge-pr behind --by human","offered":');
  lacks(out, "jig merges one itself");
  lacks(out, "jig lands it itself");
  // The page renders the same words.
  const page = await draw(dir);
  has(page, "CI is green and it merges cleanly, as of 2026-11-14T09:00:00Z");
  has(page, "Land it: jig task land never --by human");
  // No entry in the cache: the words fall back, and the object is null, never one whose `state` is null (Jig UI 0.7.0 would refuse the whole
  // read). The url and actions stay.
  writeFile(dir, ".ai/runtime/forge-cache", "");
  out = await statusText(dir, ["--json"]);
  has(out, '"detail":"parked at the staging branch"');
  has(out, '"url":"https://forge.test/pr/5","pull_request":null,"actions":[{"id":"land",');
  lacks(out, '"state":null');
  // A conflict, and a running check, in their own words.
  forgeCache(
    dir,
    ["task/never", "staging", "open", "pending", "2026-11-14T09:00:00Z", "-", "https://forge.test/pr/5", "-"],
    ["task/behind", "main", "open", "green", "2026-11-14T09:05:00Z", "-", "https://forge.test/pr/6", "conflicting"],
  );
  out = await statusText(dir, ["--json"]);
  has(out, '"detail":"CI is running, as of 2026-11-14T09:00:00Z"');
  has(out, '"detail":"it conflicts with main, as of 2026-11-14T09:05:00Z"');
});

test("a task parked for review names the review its pull request waits for, or the changes asked", async (t) => {
  const dir = await parkedRepo(t, "never");
  addState(dir, "never", "pr_url: https://forge.test/pr/5");
  const row = (review: string, waiting: string, mergeable = "mergeable"): string[] =>
    stagingRow("never", "green", "2026-11-14T09:00:00Z", "https://forge.test/pr/5", mergeable, review, waiting);
  forgeCache(dir, row("waiting", "ann,bo"));
  let out = await statusText(dir, ["--json"]);
  has(out, '"title":"A pull request is waiting for review","detail":"waiting for review from ann, bo; CI is green and it merges cleanly, as of 2026-11-14T09:00:00Z"');
  has(out, '"review":{"state":"waiting","waiting_for":["ann","bo"]}},"actions":[{"id":"land",');
  lacks(out, "waiting for review and for you to land it");
  // The text report names it on the parked line, without the landing hint.
  const text = await statusText(dir);
  has(text, "parked: never (review)");
  lacks(text, "(review, landing)");

  forgeCache(dir, row("changes", "-"));
  out = await statusText(dir, ["--json"]);
  has(out, '"title":"Changes were requested on a pull request"');
  has(out, '"todo":"Take it back for a fix: jig task resume never; see the review: jig task pr-status never --json"');
  has(out, '"review":{"state":"changes","waiting_for":[]}},"actions":[{"id":"resume","command":"jig task resume never","offered":true,"reason":null},{"id":"pr-status",');
  lacks(out, '{"id":"land","command":"jig task land never --by human"');
  // A promotion opened by hand and closed is not the pull request the review was read from: the item names the one into staging.
  forgeCache(dir, ["task/never", "main", "closed", "-", "2026-11-14T09:10:00Z", "-", "https://forge.test/pr/9", "-"], row("changes", "-"));
  out = await statusText(dir, ["--json"]);
  has(
    out,
    '"pull_request":{"branch":"task/never","base":"staging","state":"open","fetched_at":"2026-11-14T09:00:00Z","url":"https://forge.test/pr/5","ci":"green","mergeable":"mergeable","review":{"state":"changes","waiting_for":[]}}',
  );

  // Nobody has looked yet, or the cache cannot say: it still waits for review.
  forgeCache(dir, row("none", "-"));
  out = await statusText(dir, ["--json"]);
  has(out, '"title":"A pull request is waiting for review"');
  has(out, '"review":{"state":"none","waiting_for":[]}}');
  writeFile(dir, ".ai/runtime/forge-cache", "");
  out = await statusText(dir, ["--json"]);
  has(out, '"title":"A pull request is waiting for review"');
  has(out, '"pull_request":null,"actions"');

  // Approved is the landing, and when the project asks for no review, so is every other state.
  forgeCache(dir, row("approved", "-"));
  has(await statusText(dir, ["--json"]), '"title":"A pull request is waiting for review and for you to land it"');
  fs.appendFileSync(path.join(dir, ".ai", "config.yaml"), "git.staging_review: none\n");
  writeFile(dir, ".ai/runtime/forge-cache", "");
  has(await statusText(dir, ["--json"]), '"title":"A pull request is waiting for review and for you to land it"');
});

test("the todo of a pull request names no --by human command while the agent is on it, and the was-open todo says it in its own words", async (t) => {
  const dir = await installed(t);
  await ok(dir, ["task", "new", "shipped", "--class", "T1"]);
  addState(dir, "shipped", "pr_url: https://forge.test/pr/7");
  forgeCache(dir, ["task/shipped", "main", "open", "green", "2026-11-14T09:00:00Z", "-", "https://forge.test/pr/7", "mergeable", "-", "-"]);
  let out = await statusText(dir, ["--json"]);
  has(out, '"todo":"Merge it: jig task merge-pr shipped --by human; see why it waits');
  // A run of autopilot is on it: the row is hidden, and so is the command.
  addState(dir, "shipped", "autopilot: on");
  out = await statusText(dir, ["--json"]);
  lacks(out, '"todo":"Merge it: jig task merge-pr shipped --by human');
  has(out, '"todo":"Not yet: the agent is on it. A person merges it once that is settled');
  lacks(await statusText(dir, [], { env: { JIG_TERMINAL: "0" } }), "merge-pr shipped --by human");

  // The was-open todo splices the move in its own words when the row is hidden, not the command and not a fragment.
  await ok(dir, ["task", "new", "reopened", "--class", "T1"]);
  addState(dir, "reopened", "pr_url: https://forge.test/pr/8");
  addState(dir, "reopened", "autopilot: on");
  hkLog(dir, [runLine(), "2026-11-10T19:53:53Z task=reopened status=ready remote=open via=forge action=preserve"]);
  out = await statusText(dir, ["--json"]);
  has(out, "then, if it is still open: not yet: the agent is on it; a person takes it once that is settled");
  lacks(out, "still open: jig task merge-pr");
  lacks(out, "leave it to the person");
});

test("the land todo of a parked task prints no --by human command while the agent is on the task, in both forms", async (t) => {
  const dir = await parkedRepo(t, "never");
  addState(dir, "never", "pr_url: https://forge.test/pr/5");
  const row = (review: string, waiting: string): string[] =>
    stagingRow("never", "green", "2026-11-14T09:00:00Z", "https://forge.test/pr/5", "mergeable", review, waiting);
  forgeCache(dir, row("approved", "-"));
  has(await statusText(dir, ["--json"]), '"todo":"Land it: jig task land never --by human');
  addState(dir, "never", "autopilot: on");
  let out = await statusText(dir, ["--json"]);
  lacks(out, 'jig task land never --by human","url"');
  has(out, '"todo":"Not yet: the agent is on it. A person lands it once that is settled');
  // A ship waiting for CI, on a pull request not yet approved.
  dropState(dir, "never", "autopilot");
  forgeCache(dir, row("waiting", "bob"));
  has(await statusText(dir, ["--json"]), '"todo":"Land it once it is approved: jig task land never --by human');
  const now = Math.floor(Date.now() / 1000);
  writeFile(
    dir,
    ".ai/runtime/shipping/never",
    `pid: ${process.pid}\nsince: ${new Date(now * 1000).toISOString().replace(/\.\d+Z$/, "Z")}\ndeadline: ${now + 3600}\n`,
  );
  out = await statusText(dir, ["--json"], { env: { JIG_NOW: String(now) } });
  lacks(out, '"todo":"Land it once it is approved: jig task land never --by human');
  has(out, '"todo":"Not yet: the agent is on it. A person lands it once it is approved and that is settled');
  lacks(await statusText(dir, [], { env: { JIG_TERMINAL: "0", JIG_NOW: String(now) } }), "land never --by human");
});
