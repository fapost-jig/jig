// What `jig task list --json` says of one task, whole: every fact a task has, null for every one it has not, and, on the staging
// flow, whether the task's work is on the staging branch (from git alone). Moved from tests/task.t.sh (task
// bash-tests-to-ts-3). The behaviour rests on adr-20261015-a-read-is-one-json-envelope (the shape is compared whole, so a
// field renamed or retyped here is a broken consumer elsewhere), adr-20261015-one-table-of-what-a-person-may-do (the
// actions) and, for the staging field, adr-0039 as amended 2026-11-11.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Park, fixtureTask } from "./park-helpers.ts";
import { git, jig, state, taskDir, taskProject, writeFile } from "./task-helpers.ts";
import { portPath, tmpDir } from "./helpers.ts";

/** The listing with the revision and time pinned (`R`, `T`), as `_tl_json` left it. */
const pinned = (out: string): string => out.replace(/"generated_at":"[^"]*"/, '"generated_at":"T"').replace(/^\{"schema":1,"revision":[0-9]+,/, '{"schema":1,"revision":"R",');

/** The listing's own head, and the listing with every task's `actions` array cut out into `actions` (`_tl_cut_actions`). */
function cutActions(out: string): { rest: string; actions: string[] } {
  const actions: string[] = [];
  const rest = out.replace(/,"actions":\[[^\]]*\]/g, (m) => {
    actions.push(m.slice(",\"actions\":".length));
    return "";
  });
  return { rest, actions };
}

const ACTIONS_OF_THE_FULL_TASK =
  '[{"id":"start","command":"jig task start SRD-9-full","offered":true,"reason":null},{"id":"pause","command":"jig task pause SRD-9-full","offered":false,"reason":"task pause: already paused: SRD-9-full"},{"id":"resume","command":"jig task resume SRD-9-full","offered":true,"reason":null},{"id":"request-pause","command":"jig queue request task:SRD-9-full pause","offered":false,"reason":"queue request: task SRD-9-full is already paused"},{"id":"cancel-pause-request","command":"jig queue cancel task:SRD-9-full pause","offered":false,"reason":"queue cancel: no pause of task:SRD-9-full is requested"},{"id":"approve-gate","command":"jig task gate SRD-9-full approved","offered":false,"reason":"task gate: SRD-9-full is stopped; if a human answered, run: jig task autopilot SRD-9-full resume --answer <text> --by human; then approve with --by agent; or, if a person takes the task on: jig task autopilot SRD-9-full handover --by human --answer <text>"},{"id":"answer-gate","command":"jig task gate SRD-9-full answered --answer <text>","offered":false,"reason":"task gate: SRD-9-full is stopped; if a human answered, run: jig task autopilot SRD-9-full resume --answer <text> --by human; then approve with --by agent; or, if a person takes the task on: jig task autopilot SRD-9-full handover --by human --answer <text>"},{"id":"answer-stop","command":"jig task autopilot SRD-9-full answer --answer <text> --by human","offered":true,"reason":null},{"id":"handover","command":"jig task autopilot SRD-9-full handover --by human --answer <text>","offered":true,"reason":null},{"id":"set-class","command":"jig task set SRD-9-full class <Tn>","offered":true,"reason":null},{"id":"ship","command":"jig task ship SRD-9-full --message-file <file>","offered":false,"reason":"task ship: agent.git is none in this clone; the human commits"},{"id":"land","command":"jig task land SRD-9-full --by human","offered":false,"reason":"task land: SRD-9-full is not on the staging flow; a task in this project lands with jig task ship"},{"id":"request-review","command":"jig task request-review SRD-9-full --reviewer <login> --by human","offered":true,"reason":null},{"id":"merge","command":"jig task merge-pr SRD-9-full --by human","offered":false,"reason":"task merge-pr: the forge cache says the checks of SRD-9-full\'s pull request are red; the table withholds the merge until they are green (the command itself looks at the forge now)"},{"id":"promote","command":"jig task promote SRD-9-full --by human","offered":false,"reason":"task promote: SRD-9-full is not on the staging flow; a task in this project reaches main with jig task ship"},{"id":"pr-status","command":"jig task pr-status SRD-9-full --json","offered":true,"reason":null},{"id":"close","command":"jig task set SRD-9-full status consolidated","offered":false,"reason":"task set: status consolidated requires knowledge_consolidated true; record the knowledge decision first: jig task set SRD-9-full knowledge_consolidated true"},{"id":"abandon","command":"jig task abandon SRD-9-full","offered":true,"reason":null},{"id":"archive","command":"jig task archive SRD-9-full","offered":true,"reason":null},{"id":"unarchive","command":"jig task unarchive SRD-9-full","offered":false,"reason":"task unarchive: task SRD-9-full is not archived"},{"id":"reopen","command":"jig task set SRD-9-full status active","offered":false,"reason":"task SRD-9-full is active, not abandoned"},{"id":"drop-item","command":"jig spec drop SRD-9-full --json","offered":false,"reason":"spec drop: SRD-9-full is active; abandon it first: jig task abandon SRD-9-full --reason <text>"},{"id":"switch-to-base","command":"jig checkout base --from task/SRD-9-full","offered":false,"reason":"checkout base: this checkout is on main, not task/SRD-9-full"}]';

test("a task with every fact is listed whole: its worktree, gate, run, pull request, housekeeping flags and the table of what may be done next", async (t) => {
  const dir = taskProject(t);
  git(dir, "branch", "task/SRD-9-full");
  const wt = path.join(tmpDir(t, "jig-wt-"), "wt");
  git(dir, "worktree", "add", "-q", wt, "task/SRD-9-full");
  fs.writeFileSync(path.join(wt, "new.txt"), "new\n");
  const ws = taskDir(dir, "SRD-9-full");
  fixtureTask(dir, "SRD-9-full", "task/SRD-9-full", "active", {
    class: "T3",
    issue: "SRD-9",
    created_at: "2026-10-01",
    paused: "true",
    pr_url: "https://github.com/example/example/pull/7",
  });
  fs.writeFileSync(path.join(ws, "task.md"), '# SRD-9-full\n\n## Goal\n\nShip the list\nas "data".\n\n## Scope\n\nx\n');
  fs.writeFileSync(path.join(ws, "design.md"), "design\n");
  let r = await jig(dir, ["task", "gate", "SRD-9-full", "approved"]);
  assert.equal(r.code, 0, r.err);
  fs.appendFileSync(path.join(ws, "state"), "autopilot: stopped\nautopilot_mode: unattended\nautopilot_repairs: 1\nautopilot_phase: spec-x/1\n");
  fs.writeFileSync(
    path.join(ws, "autopilot"),
    '2026-10-02T09:00:00Z\tstart\t-\n2026-10-02T10:00:00Z\tstage\timplement\n2026-10-02T11:00:00Z\tstop\tWhich "name"?\n',
  );
  writeFile(
    dir,
    ".ai/runtime/housekeeping.log",
    "--- run 2026-10-02T12:00:00Z forge=github\n2026-10-02T12:00:00Z task=SRD-9-full status=active remote=unknown via=forge action=preserve flags=wrong-base,STALE_CANDIDATE\n",
  );
  writeFile(dir, ".ai/runtime/forge-cache", "task/SRD-9-full\tmain\topen\tred\t2026-10-02T12:00:00Z\n");
  const upd = /^updated_at: (.*)$/m.exec(state(dir, "SRD-9-full"))?.[1];

  r = await jig(dir, ["task", "list", "--json"]);
  assert.equal(r.code, 0, r.err);
  const { rest, actions } = cutActions(r.out.trimEnd());
  assert.equal(actions.length, 1);
  assert.equal(actions[0], ACTIONS_OF_THE_FULL_TASK);
  const wtPath = JSON.stringify(portPath(fs.realpathSync.native(wt))).slice(1, -1);
  assert.equal(
    pinned(rest),
    `{"schema":1,"revision":"R","generated_at":"T","data":{"tasks":[{"id":"SRD-9-full","class":"T3","status":"active","issue":"SRD-9","goal":"Ship the list as \\"data\\".","knowledge_consolidated":false,"paused":true,"pause_request":null,"created_at":"2026-10-01","updated_at":"${upd}","archived_at":null,"archived_reason":null,"archived_from":null,"absorbed_into":null,"absorbs":[],"absorbs_partly":[],"partly_in":[],"branch":"task/SRD-9-full","base_branch":"main","spec":null,"worktree":{"path":"${wtPath}","uncommitted":1},"gate":{"state":"approved","by":"human","questions":null,"answer":null},"autopilot":{"state":"stopped","mode":"unattended","repairs":1,"stage":"implement","stage_at":"2026-10-02T10:00:00Z","stop_reason":"Which \\"name\\"?","stop_at":"2026-10-02T11:00:00Z","phase":"spec-x/1","handover_at":null,"answered_at":null},"route":{"stages":[{"name":"discover","state":"unknown"},{"name":"design","state":"unknown"},{"name":"human gate","state":"passed"},{"name":"implement","state":"current"},{"name":"architecture review","state":"ahead"},{"name":"verify","state":"ahead"},{"name":"consolidate","state":"ahead"}],"current":"implement"},"pull_request":{"url":"https://github.com/example/example/pull/7","state":"open","ci":"red","fetched_at":"2026-10-02T12:00:00Z","base":"main","mergeable":null,"review":null},"shipping":null,"housekeeping_flags":["wrong-base","STALE_CANDIDATE"],"waivers":[]}],"hidden":0,"archived":0,"housekeeping":{"ran_at":"2026-10-02T12:00:00Z","forge":"github"}}}`,
  );
});

test("a task with no facts says null for each, and still carries the whole table of actions", async (t) => {
  const dir = taskProject(t);
  fixtureTask(dir, "bare", "", "active", { created_at: "2026-10-01", updated_at: "2026-10-01" });
  const r = await jig(dir, ["task", "list", "--json"]);
  assert.equal(r.code, 0, r.err);
  const { rest, actions } = cutActions(r.out.trimEnd());
  assert.equal((actions[0]?.match(/\{"id":/g) ?? []).length, 23);
  assert.equal(
    pinned(rest),
    '{"schema":1,"revision":"R","generated_at":"T","data":{"tasks":[{"id":"bare","class":null,"status":"active","issue":null,"goal":null,"knowledge_consolidated":false,"paused":false,"pause_request":null,"created_at":"2026-10-01","updated_at":"2026-10-01","archived_at":null,"archived_reason":null,"archived_from":null,"absorbed_into":null,"absorbs":[],"absorbs_partly":[],"partly_in":[],"branch":null,"base_branch":"main","spec":null,"worktree":null,"gate":null,"autopilot":null,"route":null,"pull_request":null,"shipping":null,"housekeeping_flags":[],"waivers":[]}],"hidden":0,"archived":0,"housekeeping":null}}',
  );
});

/** The `staging` value the listing gives task `id`: on, behind, null, or undefined when its object has no such field. */
function stagingOf(out: string, id: string): string | undefined {
  const row = (JSON.parse(out) as { data: { tasks: Array<Record<string, unknown> & { id: string }> } }).data.tasks.find((x) => x.id === id);
  if (row === undefined) throw new Error(`no row for ${id}`);
  return "staging" in row ? String(row["staging"]) : undefined;
}

test("on the staging flow every task says whether its work is on the staging branch: its tip there, or own commits after; a merge of staging into it is not its own work", async (t) => {
  const p = new Park(t);
  fixtureTask(p.dir, "unstarted", "", "active");
  const list = async (): Promise<string> => {
    const r = await p.jig("task", "list", "--json");
    assert.equal(r.code, 0, r.err);
    return r.out;
  };
  let out = await list();
  assert.equal(stagingOf(out, "on"), "on");
  assert.equal(stagingOf(out, "behind"), "behind");
  assert.equal(stagingOf(out, "promoted"), "on");
  for (const id of ["never", "fresh", "unstarted"]) assert.equal(stagingOf(out, id), "null", id);
  // Right after the base, as schemas/json.md places it.
  assert.ok(out.includes('"branch":"task/on","base_branch":"main","staging":"on","parked":{"reason":"signal","hint":null,"review":null},"spec":null,"worktree":null'));

  // The fix pushed and merged into staging: on staging again.
  p.git("checkout", "-q", "-b", "staging", "origin/staging");
  p.git("merge", "-q", "--no-ff", "-m", "ship the fix", "task/behind");
  p.git("push", "-q", "origin", "staging");
  p.git("checkout", "-q", "main");
  out = await list();
  assert.equal(stagingOf(out, "behind"), "on");

  // Staging merged into a task branch ("Update branch" on its pull request into staging) is not the task's own work: one
  // never shipped stays off staging, one already there stays on it.
  p.git("checkout", "-q", "-b", "task/upd", "main");
  fs.writeFileSync(p.file("upd.txt"), "upd\n");
  p.git("add", "upd.txt");
  p.git("commit", "-q", "-m", "upd");
  p.git("merge", "-q", "--no-ff", "-m", "update branch", "origin/staging");
  p.git("checkout", "-q", "task/on");
  p.git("merge", "-q", "--no-ff", "-m", "update branch", "origin/staging");
  p.git("checkout", "-q", "main");
  fixtureTask(p.dir, "upd", "task/upd", "active", { class: "T2" });
  out = await list();
  assert.equal(stagingOf(out, "upd"), "null");
  assert.equal(stagingOf(out, "on"), "on");

  // One task as a write answers with it carries the field too.
  assert.equal((await p.jig("task", "pause", "behind")).code, 0);
  const resumed = await p.jig("task", "resume", "behind", "--json");
  assert.ok(resumed.out.includes('"staging":'), resumed.out.slice(0, 300));
});

test("under git.staging_land external a task CI merged into the staging branch, with no pull request, reads as on staging", async (t) => {
  const p = new Park(t);
  p.appendConfig("git.staging_land: external");
  const list = async (): Promise<string> => (await p.jig("task", "list", "--json")).out;
  assert.equal(stagingOf(await list(), "never"), "null");
  p.ciLands("never");
  const out = await list();
  assert.equal(stagingOf(out, "never"), "on");
  assert.equal(stagingOf(out, "behind"), "behind");
});

test("the field is the staging flow's: a project on direct, or one whose staging flow names no branch, lists the shape it always did", async (t) => {
  const p = new Park(t);
  p.cfg("git.flow", "direct");
  let r = await p.jig("task", "list", "--json");
  assert.equal(r.code, 0, r.err);
  assert.ok(!r.out.includes('"staging"'), r.out);
  p.cfg("git.flow", "staging");
  fs.writeFileSync(p.file(".ai/config.yaml"), fs.readFileSync(p.file(".ai/config.yaml"), "utf8").split("\n").filter((l) => !l.startsWith("git.staging_branch:")).join("\n"));
  r = await p.jig("task", "list", "--json");
  assert.equal(r.code, 0, r.err);
  assert.ok(!r.out.includes('"staging"'), r.out);
});
