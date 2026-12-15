// A person's landing, `jig task land --by human`: it answers to nothing of the agent's git level, lands an approved pull
// request into staging, and refuses with a code for each thing that is not so; the rows of the actions table that offer
// it and `promote`; and what a ship says of a run that is still on after it did not merge
// (adr-20261114-a-persons-pull-request-action-does-not-read-agent-git). Moved from tests/task.t.sh (task
// bash-tests-to-ts-2); the forge is the fake of task-prdo-helpers.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { shipSetup } from "./task-prdo-helpers.ts";
import type { Ship } from "./task-prdo-helpers.ts";
import { PR, SHIP, STAGING, codeOf, cutFromEpic, deadPid, envelope, humanLand, humanSetup, rewriteState, shippingRecord, stateFile } from "./task-staging-helpers.ts";
import { taskDir } from "./task-helpers.ts";

const taskFile = (s: Ship, name: string): string => path.join(taskDir(s.dir, "T-1"), name);
const LANDED = `landed ${PR} on staging (merged on the forge)`;

/** `srow_ship`: T-1 shipped at `pr` on the direct flow, its pull request open, and the clone at agent.git none. */
async function directShip(t: { after(fn: () => void): void }): Promise<Ship> {
  const s = await shipSetup(t, "pr", "git.flow: direct");
  const r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  s.local("agent.git", "none");
  return s;
}

test("a person's landing lands an approved pull request at agent.git none, in the JSON form and the text form", async (t) => {
  const s = await humanSetup(t);
  s.stub.review = "APPROVED|APPROVED";

  const r = await humanLand(s);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes(`"land":{"outcome":"landed","pull_request":"${PR}","staging":"staging","without_review":null}}`), r.out);
  assert.ok(r.out.includes('"task":{"id":"T-1"'), r.out);
  assert.ok(r.err.includes(LANDED), r.err);
  assert.ok((s.stub.mergeArgv ?? "").includes("--merge"), s.stub.mergeArgv);
  assert.equal(s.stub.commentBody, undefined, "an approved landing needs no comment");

  const text = await s.run("task", "land", "T-1", "--by", "human");
  assert.equal(text.code, 0, text.all);
  assert.ok(text.all.includes(LANDED), text.all);
});

test("a person's landing of a pull request nobody approved is refused under ask, a changes request included", async (t) => {
  const s = await humanSetup(t);

  let r = await humanLand(s);
  assert.equal(r.code, 1, r.err);
  assert.equal(r.code_, "not-approved");
  assert.ok(r.message.includes("is not approved (no review)"), r.out);
  assert.equal(s.stub.mergeArgv, undefined);

  s.stub.review = "CHANGES_REQUESTED|CHANGES_REQUESTED";
  r = await humanLand(s);
  assert.equal(r.code, 1, r.err);
  assert.equal(r.code_, "not-approved");
  assert.ok(r.message.includes("changes requested"), r.out);
  assert.equal(s.stub.mergeArgv, undefined);
});

test("a person's word lands without review and says so on the pull request, where nobody answers too, and git.staging_review require never lands without one", async (t) => {
  let s = await humanSetup(t);
  let r = await humanLand(s, "--without-review");
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes('"without_review":"person"'), r.out);
  assert.ok(r.out.includes('"outcome":"landed"'), r.out);
  assert.ok(s.stub.commentBody?.includes("Landed without an approval, at the person's word."), s.stub.commentBody);
  assert.ok(!fs.existsSync(taskFile(s, "land-without-review")), "a person's word is not kept");

  // Where nobody answers, a person's word is somebody's.
  s = await humanSetup(t);
  s.local("autopilot.unattended", "true");
  r = await humanLand(s, "--without-review");
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes('"without_review":"person"'), r.out);

  s = await humanSetup(t, `${STAGING}\ngit.staging_review: require`);
  r = await humanLand(s, "--without-review");
  assert.equal(r.code, 1, r.err);
  assert.equal(r.code_, "review-required");
  assert.equal(s.stub.mergeArgv, undefined);
  r = await humanLand(s);
  assert.equal(r.code, 1, r.err);
  assert.equal(r.code_, "not-approved");
  assert.equal(s.stub.mergeArgv, undefined);
  s.stub.review = "APPROVED|APPROVED";
  r = await humanLand(s);
  assert.equal(r.code, 0, r.err);
});

test("a person's landing of a conflict is refused for the agent to resolve, and makes no temporary tree and starts no direct merge", async (t) => {
  const s = await humanSetup(t);
  s.stub.review = "APPROVED|APPROVED";
  s.stub.mergeable = "CONFLICTING";
  s.stagingCommit("ship.txt", "staging change");

  const r = await humanLand(s);
  assert.equal(r.code, 1, r.err);
  assert.equal(r.code_, "conflict");
  assert.ok(r.out.includes("the agent lands it: jig task land T-1"), r.out);
  assert.ok(!fs.existsSync(s.landTree()), "a person's landing must not make the temporary tree");
  assert.equal(s.stub.mergeArgv, undefined);
  assert.ok(!fs.existsSync(taskFile(s, "land-conflicts")));
});

test("a person's landing looks at CI once, and says what the forge said: red, pending, none, a refusal, a draft, an unknown mergeability", async (t) => {
  const s = await humanSetup(t);
  s.stub.review = "APPROVED|APPROVED";
  s.local("agent.ci_timeout", "2");

  s.stub.checks = "pending";
  let r = await humanLand(s);
  assert.equal(r.code, 1, r.err);
  assert.equal(r.code_, "ci-pending");
  assert.equal(s.stub.mergeArgv, undefined);

  s.stub.checks = "fail";
  assert.equal((await humanLand(s)).code_, "ci-red");

  s.stub.checks = "";
  assert.equal((await humanLand(s)).code_, "ci-none");
  assert.equal(s.stub.mergeArgv, undefined);

  s.stub.checks = "pass";
  s.stub.draft = "true";
  assert.equal((await humanLand(s)).code_, "draft");
  s.stub.draft = "false";
  s.stub.mergeable = "UNKNOWN";
  assert.equal((await humanLand(s)).code_, "mergeable-unknown");
  assert.equal(s.stub.mergeArgv, undefined);

  s.stub.mergeable = "MERGEABLE";
  s.stub.mergeRc = 1;
  r = await humanLand(s);
  assert.equal(r.code, 1, r.err);
  assert.equal(r.code_, "forge-refused");
  assert.ok(r.out.includes("the forge refused: GraphQL: Base branch policy prohibits the merge"), r.out);
});

test("a person's landing of what is no landing has its code: a merged pull request, a closed one, none, another branch, an external land, a flow that is not staging", async (t) => {
  let s = await humanSetup(t);
  s.stub.review = "APPROVED|APPROVED";

  // A merged pull request is already landed.
  s.stub.state = "MERGED";
  let r = await humanLand(s);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes('"outcome":"already-landed"'), r.out);
  assert.equal(s.stub.mergeArgv, undefined);

  s.stub.state = "CLOSED";
  assert.equal((await humanLand(s)).code_, "pull-request-closed");
  s.stub.state = undefined;

  // The arguments the command refuses.
  assert.equal(await codeOf(s, "task", "land", "nosuch", "--by", "human"), "not-found");
  assert.equal(await codeOf(s, "task", "land", "T-1", "--by", "bob"), "usage");
  assert.equal(await codeOf(s, "task", "land", "T-1", "--by", "human", "--resolved", "--note-file", "msg.txt"), "usage");
  assert.equal(await codeOf(s, "task", "land", "T-1"), "usage");
  assert.equal(await codeOf(s, "task", "land", "T-1", "--by", "human", "--revision", "x"), "usage");

  // Not on the staging flow.
  fs.writeFileSync(
    path.join(s.dir, ".ai", "config.yaml"),
    fs.readFileSync(path.join(s.dir, ".ai", "config.yaml"), "utf8").replace(/^git\.flow:.*$/m, "git.flow: direct"),
  );
  assert.equal((await humanLand(s)).code_, "wrong-flow");

  // Each refusal is coded by its words; a reworded guard fails one of these.
  s = await humanSetup(t);
  rewriteState(s, (x) => x.replace(/^pr_url:.*\n/m, "").replace(/^pr_into:.*\n/m, ""));
  r = await humanLand(s);
  assert.equal(r.code, 1, r.out);
  assert.equal(r.code_, "no-pull-request");
  assert.equal(s.stub.mergeArgv, undefined);

  s = await humanSetup(t);
  cutFromEpic(s, false);
  r = await humanLand(s);
  assert.equal(r.code, 1, r.out);
  assert.equal(r.code_, "wrong-flow");
  assert.ok(r.message.includes("is cut from epic/x"), r.out);
  assert.equal(s.stub.mergeArgv, undefined);

  s = await humanSetup(t);
  fs.appendFileSync(path.join(s.dir, ".ai", "config.yaml"), "git.staging_land: external\n");
  r = await humanLand(s);
  assert.equal(r.code, 1, r.out);
  assert.equal(r.code_, "wrong-flow");
  assert.ok(r.message.includes("git.staging_land is external"), r.out);
  assert.equal(s.stub.mergeArgv, undefined);
});

test("a person's landing with a stale revision sends nothing, and with the revision it read lands", async (t) => {
  const s = await humanSetup(t);
  s.stub.review = "APPROVED|APPROVED";
  const rev = (JSON.parse((await s.run("task", "list", "--json")).out) as { revision: number }).revision;

  let r = await humanLand(s, "--revision", String(rev + 7));
  assert.equal(r.code, 1, r.err);
  assert.equal(r.code_, "stale-revision");
  assert.equal(s.stub.mergeArgv, undefined);
  assert.equal(s.stub.commentBody, undefined);

  r = await humanLand(s, "--revision", String(rev));
  assert.equal(r.code, 0, r.err);
  assert.notEqual(s.stub.mergeArgv, undefined);
});

test("a person's landing is refused while the agent is on the task or a ship waits for CI, and a record of a ship that is gone is no ship", async (t) => {
  let s = await humanSetup(t);
  s.stub.review = "APPROVED|APPROVED";
  fs.appendFileSync(stateFile(s), "autopilot: on\n");
  let r = await humanLand(s);
  assert.equal(r.code, 1, r.err);
  assert.equal(r.code_, "autopilot-running");
  assert.equal(s.stub.mergeArgv, undefined);

  s = await humanSetup(t);
  s.stub.review = "APPROVED|APPROVED";
  shippingRecord(s, process.pid);
  r = await humanLand(s);
  assert.equal(r.code, 1, r.err);
  assert.equal(r.code_, "ship-running");
  assert.ok(r.out.includes("since 2026-11-13T10:00:00Z"), r.out);
  assert.equal(s.stub.mergeArgv, undefined);

  shippingRecord(s, await deadPid());
  r = await humanLand(s);
  assert.equal(r.code, 0, r.err);
});

test("merge-pr is refused while autopilot runs, naming the run's last event and the road out; the JSON refusal is autopilot-running", async (t) => {
  const s = await directShip(t);
  fs.appendFileSync(stateFile(s), "autopilot: on\n");
  fs.writeFileSync(taskFile(s, "autopilot"), "2026-11-20T10:00:00Z\tstage\tanalyze\n2026-11-20T11:30:00Z\trepair\tcheck failed\n");

  let r = await s.run("task", "merge-pr", "T-1", "--by", "human");
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes("T-1 runs on autopilot; the agent is on it, wait for it to stop"), r.all);
  assert.ok(r.all.includes("its last event: repair at 2026-11-20T11:30:00Z"), r.all);
  assert.ok(r.all.includes("if no agent is on it any more: jig task autopilot T-1 stop --reason <why>"), r.all);
  assert.ok(!r.all.includes("analyze"), r.all);

  const json = envelope(await s.jig("task", "merge-pr", "T-1", "--by", "human", "--json"));
  assert.equal(json.code, 1, json.err);
  assert.equal(json.code_, "autopilot-running");

  // No journal: only the road is named.
  fs.rmSync(taskFile(s, "autopilot"), { force: true });
  r = await s.run("task", "merge-pr", "T-1", "--by", "human");
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes("T-1 runs on autopilot; the agent is on it, wait for it to stop"), r.all);
  assert.ok(!r.all.includes("its last event"), r.all);
  assert.ok(r.all.includes("if no agent is on it any more: jig task autopilot T-1 stop --reason <why>"), r.all);
});

test("the land row of the actions table is withheld while the agent is on the task or a ship waits for CI, with the reason", async (t) => {
  const s = await shipSetup(t, "pr");
  let r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  s.local("agent.git", "none");
  r = await s.run("task", "list", "--json");
  assert.ok(r.out.includes('{"id":"land","command":"jig task land T-1 --by human","offered":true,"reason":null}'), r.out);

  fs.appendFileSync(stateFile(s), "autopilot: on\n");
  r = await s.run("task", "list", "--json");
  assert.ok(
    r.out.includes(
      '{"id":"land","command":"jig task land T-1 --by human","offered":false,"reason":"task land: T-1 runs on autopilot; the agent is on it, wait for it to stop; if no agent',
    ),
    r.out,
  );

  rewriteState(s, (x) => x.replace(/^autopilot:.*\n/m, ""));
  shippingRecord(s, process.pid);
  r = await s.run("task", "list", "--json");
  assert.ok(
    r.out.includes(
      '"id":"land","command":"jig task land T-1 --by human","offered":false,"reason":"task land: a jig task ship of T-1 has been waiting for CI since 2026-11-13T10:00:00Z and lands the pull request itself"',
    ),
    r.out,
  );
});

test("the promote row waits for the test signal, is withheld while autopilot runs and in the direct flow", async (t) => {
  const promote = (offered: string, reason: string): string =>
    `"id":"promote","command":"jig task promote T-1 --by human","offered":${offered},"reason":${reason}`;
  let s = await shipSetup(t, "pr");
  let r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  r = await s.run("task", "list", "--json");
  assert.ok(r.out.includes(`{${promote("false", '"task promote: T-1 is not waiting at the staging branch for a test signal"')}}`), r.out);

  // Its own work is on the staging branch, the task is ready: parked `signal`.
  s.git("push", "-q", "origin", "task/T-1:refs/heads/staging");
  s.git("fetch", "-q", "origin");
  rewriteState(s, (x) => x.replace(/^status: .*$/m, "status: ready"));
  r = await s.run("task", "list", "--json");
  assert.ok(r.out.includes(`{${promote("true", "null")}}`), r.out);

  fs.appendFileSync(stateFile(s), "autopilot: on\n");
  r = await s.run("task", "list", "--json");
  assert.ok(r.out.includes(promote("false", '"task promote: T-1 runs on autopilot, which never promotes; stop it first"')), r.out);

  s = await shipSetup(t, "pr", "git.flow: direct");
  r = await s.run("task", "list", "--json");
  assert.ok(
    r.out.includes(
      promote("false", '"task promote: T-1 is not on the staging flow; a task in this project reaches main with jig task ship"'),
    ),
    r.out,
  );
});

test("a ship that did not merge says its run is still on and how to end it; one that merged, or no run, says nothing of a run", async (t) => {
  const direct = async (): Promise<Ship> => shipSetup(t, "merge", "git.flow: direct");

  let s = await direct();
  s.stub.checks = "fail";
  await s.ok("task", "autopilot", "T-1", "start");
  let r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("not merged: a check failed"), r.out);
  assert.ok(
    r.out.includes('autopilot: the run of T-1 is still on: ship again once it can merge, or end it: jig task autopilot T-1 end --reason "not merged: <why>"'),
    r.out,
  );

  s = await direct();
  s.stub.checks = "fail";
  r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("not merged: a check failed"), r.out);
  assert.ok(!r.out.includes("is still on"), r.out);

  s = await direct();
  await s.ok("task", "autopilot", "T-1", "start");
  r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes("merged https://"), r.out);
  assert.ok(!r.out.includes("is still on"), r.out);
});
