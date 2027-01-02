// The git level of a ship on the direct flow when a run of autopilot is on it (autopilot.git over agent.git, and when it does
// not reach), what `task route` and `task autopilot start` say of it, and the merge level on GitLab: merged on a green
// pipeline of the shipped commit, squashed where the project squashes, and every reason not to merge.
// Moved from v0.51.2:tests/task.t.sh (task bash-tests-to-ts-3). The behaviour rests on
// adr-20260921-agent-git-rights-are-a-local-setting (amended 2026-10-08), adr-20260922-unattended-runs-ask-nothing-and-
// merge-on-green-ci; the forge is the fake of task-prdo-helpers.ts. The same keys on the staging flow are in
// staging-level*.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { jig, localConfig, started, taskProject } from "./task-helpers.ts";
import { shipSetup } from "./task-prdo-helpers.ts";
import type { Ship } from "./task-prdo-helpers.ts";
import { SHIP, head } from "./task-staging-helpers.ts";

const PR = "https://github.com/example/example/pull/99";
const MR = "https://gitlab.example/example/example/-/merge_requests/99";

type T = { after(fn: () => void): void };

/** `mship_setup github`: the base flow on GitHub, the route done, a change staged, shipping at agent.git merge. */
const github = (t: T): Promise<Ship> => shipSetup(t, "merge", "");

/** `mship_setup gitlab`: the same on GitLab. */
async function gitlab(t: T): Promise<Ship> {
  const s = await github(t);
  s.cfg("forge", "gitlab");
  s.git("add", ".ai/config.yaml");
  return s;
}

const start = (s: Ship): Promise<string> => s.ok("task", "autopilot", "T-1", "start");

test("task route and autopilot start name the git level a run ships at, and the key it comes from", async (t) => {
  const dir = taskProject(t);
  await started(dir, "T-1");
  const j = (...argv: string[]) => jig(dir, argv);
  await j("task", "set", "T-1", "class", "T1");
  let r = await j("task", "route", "T-1");
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes("autopilot git: none (agent.git)"), r.out);

  localConfig(dir, "agent.git: pr");
  localConfig(dir, "autopilot.git: merge");
  r = await j("task", "route", "T-1");
  assert.ok(r.out.includes("autopilot git: merge (autopilot.git)"), r.out);
  r = await j("task", "autopilot", "T-1", "start");
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes("autopilot git: merge (autopilot.git)"), r.out);
});

test("a run ships at agent.git when autopilot.git is not set, and at autopilot.git over a lower or higher agent.git", async (t) => {
  // Without autopilot.git a run is no different from a person's ship.
  let s = await github(t);
  await start(s);
  let r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("task ship: git level merge (agent.git)"), r.out);
  assert.ok(r.out.includes(`merged ${PR}`), r.out);

  // autopilot.git merge raises a run over an agent.git of pr.
  s = await github(t);
  s.local("agent.git", "pr");
  s.local("autopilot.git", "merge");
  await start(s);
  r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("task ship: git level merge (autopilot.git)"), r.out);
  assert.ok(r.out.includes(`merged ${PR}`), r.out);

  // autopilot.git pr stops a run at the pull request over an agent.git of merge.
  s = await github(t);
  s.local("autopilot.git", "pr");
  await start(s);
  r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("task ship: git level pr (autopilot.git)"), r.out);
  assert.ok(r.out.includes(`pr ${PR}`), r.out);
  assert.ok(!r.out.includes("merged "), r.out);
  assert.equal(s.stub.mergeArgv, undefined);
});

test("autopilot.git does not reach a ship outside a run, after the run ended or after an attended stop", async (t) => {
  const s = await github(t);
  s.local("agent.git", "pr");
  s.local("autopilot.git", "merge");

  // No run at all.
  let r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("task ship: git level pr (agent.git)"), r.out);
  assert.ok(r.out.includes(`pr ${PR}`), r.out);
  assert.ok(!r.out.includes("merged "), r.out);
  s.stub.existing = PR;

  // A run that ended.
  await start(s);
  await s.ok("task", "autopilot", "T-1", "end");
  r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("task ship: git level pr (agent.git)"), r.out);

  // A run stopped at a gate while somebody is there to answer.
  await start(s);
  await s.ok("task", "autopilot", "T-1", "stop", "--reason", "the gate");
  r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("task ship: git level pr (agent.git)"), r.out);
  assert.ok(!r.out.includes("merged "), r.out);
  assert.equal(s.stub.mergeArgv, undefined);
});

/** A run of an unattended clone stopped by three repairs. */
async function stoppedUnattended(s: Ship): Promise<void> {
  s.local("autopilot.unattended", "true");
  await start(s);
  await s.ok("task", "autopilot", "T-1", "repair", "--reason", "r1");
  await s.ok("task", "autopilot", "T-1", "repair", "--reason", "r2");
  await s.run("task", "autopilot", "T-1", "repair", "--reason", "r3");
}

test("an unattended run stopped by its repairs ships its draft at autopilot.git; once a person takes it over it goes by agent.git", async (t) => {
  let s = await github(t);
  s.local("agent.git", "none");
  s.local("autopilot.git", "pr");
  await stoppedUnattended(s);
  assert.equal((await s.ok("task", "show", "T-1")).match(/^autopilot: (.*)$/m)?.[1], "stopped");
  let r = await s.run(...SHIP, "--draft");
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("task ship: git level pr (autopilot.git)"), r.out);
  assert.ok(r.out.includes(`pr ${PR}`), r.out);

  s = await github(t);
  s.local("agent.git", "merge");
  s.local("autopilot.git", "pr");
  await stoppedUnattended(s);
  await s.ok("task", "autopilot", "T-1", "handover", "--by", "human", "--answer", "I finish it");
  r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("task ship: git level merge (agent.git)"), r.out);
  assert.ok(r.out.includes(`merged ${PR}`), r.out);
});

test("autopilot.git none hands a run to the human, and an invalid autopilot.git refuses it without falling back", async (t) => {
  const s = await github(t);
  s.local("autopilot.git", "none");
  await start(s);
  let r = await s.run(...SHIP);
  assert.equal(r.code, 3, r.all);
  assert.ok(r.all.includes("task ship: autopilot.git is none in this clone; the human commits"), r.all);

  s.local("autopilot.git", "yolo");
  const before = head(s);
  r = await s.run(...SHIP);
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes("task ship: invalid autopilot.git: yolo (expected none|commit|push|pr|merge)"), r.all);
  assert.equal(head(s), before);
});

test("on GitLab the merge level merges on a green pipeline of the shipped commit, by the project's method, and by no override", async (t) => {
  let s = await gitlab(t);
  let r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes(`merged ${MR}`), r.out);
  let argv = s.stub.glabMergeArgv ?? "";
  const shipped = s.git("log", "-1", "--format=%H", "--grep=^Ship T-1", "HEAD").trim();
  assert.ok(argv.includes(`99\n--sha\n${shipped}`), argv);
  assert.ok(argv.includes("--yes") && argv.includes("--auto-merge=false"), argv);
  assert.ok(!argv.includes("--squash"), argv);
  const calls = s.calls();
  assert.ok(!calls.includes("--admin") && !calls.includes("--auto ") && !calls.includes("--auto-merge=true"), calls);

  // Where the project squashes, the merge squashes.
  s = await gitlab(t);
  s.stub.project = "merge always";
  r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  argv = s.stub.glabMergeArgv ?? "";
  assert.ok(argv.includes("--squash"), argv);
});

/** Each way the GitLab merge level declines to merge: the forge's answers, and the reason printed. */
const NOT_MERGED: ReadonlyArray<[string, (s: Ship) => void, string]> = [
  ["a failed pipeline", (s) => (s.stub.pipeline = "failed"), "not merged: a check failed"],
  ["no pipeline at all", (s) => (s.stub.pipeline = "null"), "not merged: CI checked nothing"],
  [
    "a pipeline for an older commit",
    (s) => (s.stub.pipelineSha = "0123456789abcdef0123456789abcdef01234567"),
    "not merged: the checks did not finish within 0 minutes",
  ],
  ["a draft merge request", (s) => (s.stub.glabDraft = "true"), "not merged: the merge request is a draft"],
  ["a forge that refuses the merge", (s) => (s.stub.glabMergeRc = 1), "not merged: the forge refused: All attempts fail: #1: PUT https://gitlab.example/api/v4/projects/example%2Fexample/merge_requests/99/merge: 405 {message: 405 Method Not Allowed}."],
];

test("on GitLab the merge level merges nothing it should not: each reason is printed, the ship exits 0", async (t) => {
  for (const [name, arrange, message] of NOT_MERGED) {
    const s = await gitlab(t);
    arrange(s);
    const r = await s.run(...SHIP);
    assert.equal(r.code, 0, `${name}: ${r.all}`);
    assert.ok(r.out.includes(message), `${name}: ${r.out}`);
    if (name === "a forge that refuses the merge") assert.notEqual(s.stub.glabMergeArgv, undefined, name);
    else assert.equal(s.stub.glabMergeArgv, undefined, name);
  }
});

test("on GitLab a draft ship opens a draft merge request and merges nothing", async (t) => {
  const s = await gitlab(t);
  const r = await s.run(...SHIP, "--draft");
  assert.equal(r.code, 0, r.all);
  assert.ok((s.stub.glabCreateArgv ?? "").includes("--draft"), s.stub.glabCreateArgv);
  assert.equal(s.stub.glabMergeArgv, undefined);
});

test("on GitLab a draft ship of a merge request already open makes it a draft with the new description and merges nothing", async (t) => {
  const s = await gitlab(t);
  s.stub.glabExisting = '[{"web_url":"https://gitlab.example/example/example/-/merge_requests/7"}]';
  const r = await s.run(...SHIP, "--draft");
  assert.equal(r.code, 0, r.all);
  assert.equal(s.stub.glabCreateArgv, undefined);
  const argv = s.stub.glabUpdateArgv ?? "";
  assert.ok(argv.startsWith("7\n--draft\n--description\n"), argv);
  assert.ok(argv.includes("Body line one.\nBody line two."), argv);
  assert.ok(r.out.includes("merge_requests/7 is now a draft"), r.out);
  assert.equal(s.stub.glabMergeArgv, undefined);
});

const MR7 = "https://gitlab.example/example/example/-/merge_requests/7";

test("on GitLab a ship of a merge request open as a draft makes it ready with the new description, and merges", async (t) => {
  let s = await gitlab(t);
  s.stub.glabExisting = `[{"web_url":"${MR7}","draft":true}]`;
  let r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.equal(s.stub.glabCreateArgv, undefined);
  const argv = s.stub.glabUpdateArgv ?? "";
  assert.ok(argv.startsWith("7\n--ready\n--description\n"), argv);
  assert.ok(argv.includes("Body line one.\nBody line two."), argv);
  assert.ok(r.out.includes("merge_requests/7 is ready for review now"), r.out);
  assert.notEqual(s.stub.glabMergeArgv, undefined);

  // A blank body leaves the description as it stands.
  s = await gitlab(t);
  s.stub.glabExisting = `[{"web_url":"${MR7}","draft":true}]`;
  fs.writeFileSync(path.join(s.dir, "blank.txt"), "  \n\n");
  r = await s.run(...SHIP, "--body-file", "blank.txt");
  assert.equal(r.code, 0, r.all);
  assert.equal(s.stub.glabUpdateArgv, "7\n--ready\n");
  assert.notEqual(s.stub.glabMergeArgv, undefined);

  // A merge request that is not a draft is left alone.
  s = await gitlab(t);
  s.stub.glabExisting = `[{"web_url":"${MR7}","draft":false}]`;
  r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.equal(s.stub.glabUpdateArgv, undefined);
});

test("on GitLab a ship that cannot make a draft merge request ready dies and merges nothing", async (t) => {
  const s = await gitlab(t);
  s.stub.glabExisting = `[{"web_url":"${MR7}","draft":true}]`;
  s.stub.glabUpdateRc = 1;
  const r = await s.run(...SHIP);
  assert.notEqual(r.code, 0, r.all);
  assert.ok(r.all.includes("glab mr update failed"), r.all);
  assert.equal(s.stub.glabMergeArgv, undefined);
});

test("on GitLab a draft ship with a blank body leaves the open merge request's description alone", async (t) => {
  const s = await gitlab(t);
  s.stub.glabExisting = `[{"web_url":"${MR7}"}]`;
  fs.writeFileSync(path.join(s.dir, "blank.txt"), "  \n\n");
  const r = await s.run(...SHIP, "--draft", "--body-file", "blank.txt");
  assert.equal(r.code, 0, r.all);
  assert.equal(s.stub.glabUpdateArgv, "7\n--draft\n");
});
