// The pull request rows of the actions table (`jig task list --json`: request-review, merge, pr-status, land) and the
// commands they offer (`jig task request-review`, `merge-pr`, `pr-status`), and a pull request an older Jig opened, which has
// no `pr_into` recorded (adr-20261114-landing-on-staging-has-its-own-git-level). Moved from tests/task.t.sh (task
// bash-tests-to-ts); the forge is the fake of task-prdo-helpers.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { shipSetup } from "./task-prdo-helpers.ts";
import type { Ship } from "./task-prdo-helpers.ts";
import { state, taskDir, writeFile } from "./task-helpers.ts";

const SHIP = ["task", "ship", "T-1", "--message-file", "msg.txt"];
const PR = "https://github.com/example/example/pull/99";

const stateFile = (s: Ship): string => path.join(taskDir(s.dir, "T-1"), "state");
const rewriteState = (s: Ship, fn: (text: string) => string): void => fs.writeFileSync(stateFile(s), fn(fs.readFileSync(stateFile(s), "utf8")));
const dropPrInto = (s: Ship): void => rewriteState(s, (x) => x.replace(/^pr_into:.*\n/m, ""));

/** `srow_ship`: T-1 shipped at `pr`, its pull request open, and the clone at agent.git none: the rows are a person's. */
async function rowShip(t: { after(fn: () => void): void }, flow: string): Promise<Ship> {
  const s = await shipSetup(t, "pr", flow);
  const r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  s.local("agent.git", "none");
  return s;
}

/** `srow_cache`: the forge cache's line for T-1's pull request into main. */
function rowCache(s: Ship, ci: string, mergeable: string, st = "open"): void {
  writeFile(s.dir, ".ai/runtime/forge-cache", `task/T-1\tmain\t${st}\t${ci}\t2026-11-13T10:00:00Z\t-\t-\t${mergeable}\n`);
}

const list = async (s: Ship): Promise<string> => (await s.run("task", "list", "--json")).out;

const REQUEST = (offered: string): string => `{"id":"request-review","command":"jig task request-review T-1 --reviewer <login> --by human","offered":${offered}`;
const MERGE = (offered: string): string => `{"id":"merge","command":"jig task merge-pr T-1 --by human","offered":${offered}`;
const STATUS = (offered: string): string => `{"id":"pr-status","command":"jig task pr-status T-1 --json","offered":${offered}`;
const LAND = '{"id":"land","command":"jig task land T-1 --by human","offered":true,"reason":null}';

test("the request-review, merge and pr-status rows need a pull request", async (t) => {
  const s = await shipSetup(t, "pr", "git.flow: direct");
  const out = await list(s);
  assert.ok(out.includes(`${REQUEST("false")},"reason":"task request-review: T-1 has no pull request; run jig task ship T-1 first"}`), out);
  assert.ok(out.includes(`${MERGE("false")},"reason":"task merge-pr: T-1 has no pull request; run jig task ship T-1 first"}`), out);
  assert.ok(out.includes(`${STATUS("false")},"reason":"task pr-status: T-1 has no pull request; run jig task ship T-1 first"}`), out);
});

test("the pull request rows are a person's, read no git level, and come in their order", async (t) => {
  const s = await rowShip(t, "git.flow: direct");
  const out = await list(s);
  assert.ok(out.includes(`${REQUEST("true")},"reason":null}`), out);
  assert.ok(out.includes(`${MERGE("true")},"reason":null}`), out);
  assert.ok(out.includes(`${STATUS("true")},"reason":null}`), out);
  assert.ok(out.includes('"id":"land","command":"jig task land T-1 --by human"'), out);
  // The final order: ... ship land request-review merge promote pr-status close ...
  const ids = [...out.matchAll(/"id":"([a-z-]*)","command"/g)].map((m) => m[1] as string);
  const from = ids.indexOf("land");
  assert.equal(ids.slice(from, ids.indexOf("close") + 1).join(" "), "land request-review merge promote pr-status close");
});

test("a pull request an older Jig opened is placed by the base column of the forge cache's line, or offered both rows", async (t) => {
  const s = await rowShip(t, "git.flow: staging\ngit.staging_branch: staging");
  dropPrInto(s);
  await s.ok("task", "set", "T-1", "knowledge_consolidated", "true");
  const url = PR;

  // No line: both rows, as before.
  writeFile(s.dir, ".ai/runtime/forge-cache", "");
  let out = await list(s);
  assert.ok(out.includes(LAND), out);
  assert.ok(out.includes(`${MERGE("true")},"reason":null}`), out);

  // The cache says it goes into staging: land is offered, merge is not.
  writeFile(s.dir, ".ai/runtime/forge-cache", `task/T-1\tstaging\topen\tgreen\t2026-11-13T10:00:00Z\t-\t${url}\tmergeable\n`);
  out = await list(s);
  assert.ok(out.includes(LAND), out);
  assert.ok(out.includes(`${MERGE("false")},"reason":"task merge-pr: the pull request of T-1 goes into staging, which is landed, not merged`), out);

  // The cache says it goes into main: merge is offered, land is not.
  writeFile(s.dir, ".ai/runtime/forge-cache", `task/T-1\tmain\topen\tgreen\t2026-11-13T10:00:00Z\t-\t${url}\tmergeable\n`);
  out = await list(s);
  assert.ok(out.includes(`${MERGE("true")},"reason":null}`), out);
  assert.ok(
    out.includes(
      `"id":"land","command":"jig task land T-1 --by human","offered":false,"reason":"task land: ${url} goes into main, not staging; landing is for a pull request into the staging branch; merge it: jig task merge-pr T-1 --by human`,
    ),
    out,
  );
});

test("the merge row is withheld on a pull request into staging, which is landed", async (t) => {
  const s = await rowShip(t, "git.flow: staging\ngit.staging_branch: staging");
  const out = await list(s);
  assert.ok(
    out.includes(
      `${MERGE("false")},"reason":"task merge-pr: the pull request of T-1 goes into staging, which is landed, not merged; land it: jig task land T-1 --by human"`,
    ),
    out,
  );
  assert.ok(out.includes(`${REQUEST("true")},"reason":null}`), out);
});

test("the merge row follows the forge cache and says so", async (t) => {
  const s = await rowShip(t, "git.flow: direct");
  rowCache(s, "red", "mergeable");
  let out = await list(s);
  assert.ok(out.includes(`${MERGE("false")},"reason":"task merge-pr: the forge cache says the checks of T-1's pull request are red;`), out);
  rowCache(s, "pending", "mergeable");
  out = await list(s);
  assert.ok(out.includes("the checks of T-1's pull request are pending;"), out);
  rowCache(s, "green", "conflicting");
  out = await list(s);
  assert.ok(out.includes(`${MERGE("false")},"reason":"task merge-pr: the forge cache says T-1's pull request conflicts with its base;`), out);
  rowCache(s, "green", "mergeable");
  out = await list(s);
  assert.ok(out.includes(`${MERGE("true")},"reason":null}`), out);
});

test("the review and merge rows are withheld for a merged or a closed pull request, pr-status stays", async (t) => {
  const s = await rowShip(t, "git.flow: direct");
  rowCache(s, "-", "-", "merged");
  let out = await list(s);
  assert.ok(out.includes(`${REQUEST("false")},"reason":"task request-review: the pull request of T-1 is merged (`), out);
  assert.ok(out.includes(`${MERGE("false")},"reason":"task merge-pr: the pull request of T-1 is merged (`), out);
  rowCache(s, "-", "-", "closed");
  out = await list(s);
  assert.ok(out.includes(`${MERGE("false")},"reason":"task merge-pr: the pull request of T-1 is closed (`), out);
  assert.ok(out.includes(`${STATUS("true")},"reason":null}`), out);
});

test("the review and merge rows are withheld while the agent is on the task, or a ship waits for CI to merge", async (t) => {
  const s = await rowShip(t, "git.flow: direct");
  fs.appendFileSync(stateFile(s), "autopilot: on\n");
  let out = await list(s);
  assert.ok(out.includes(`${REQUEST("false")},"reason":"task request-review: T-1 runs on autopilot; the agent is on it, wait for it to stop; if no agent`), out);
  assert.ok(out.includes(`${MERGE("false")},"reason":"task merge-pr: T-1 runs on autopilot; the agent is on it, wait for it to stop; if no agent`), out);

  rewriteState(s, (x) => x.replace(/^autopilot:.*\n/m, ""));
  writeFile(
    s.dir,
    ".ai/runtime/shipping/T-1",
    `pid: ${process.pid}\nsince: 2026-11-13T10:00:00Z\ndeadline: ${Math.floor(Date.now() / 1000) + 3600}\n`,
  );
  out = await list(s);
  assert.ok(
    out.includes(
      `${MERGE("false")},"reason":"task merge-pr: a jig task ship of T-1 has been waiting for CI since 2026-11-13T10:00:00Z and merges the pull request itself"`,
    ),
    out,
  );
  assert.ok(out.includes(`${REQUEST("true")},"reason":null}`), out);
});

test("the pull request rows offered are accepted by their commands on the forge's answer", async (t) => {
  const s = await rowShip(t, "git.flow: direct");
  s.stub.state = "OPEN";
  const out = await list(s);
  assert.ok(out.includes(`${REQUEST("true")}`), out);
  assert.ok(out.includes(`${MERGE("true")}`), out);
  assert.ok(out.includes(`${STATUS("true")}`), out);
  let r = await s.run("task", "request-review", "T-1", "--reviewer", "alice", "--by", "human", "--json");
  assert.equal(r.code, 0, r.all);
  r = await s.run("task", "pr-status", "T-1", "--json");
  assert.equal(r.code, 0, r.all);
  r = await s.run("task", "merge-pr", "T-1", "--by", "human", "--json");
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes('"outcome":"merged","closed":true'), r.out);
});

/** `slegacy_setup`: a task shipped to staging, whose state then loses `pr_into` as if an older Jig had shipped it. */
async function legacy(t: { after(fn: () => void): void }, git: string, staging: string): Promise<Ship> {
  const s = await shipSetup(t, "pr");
  s.stub.review = "APPROVED|APPROVED";
  const r = await s.run(...SHIP);
  assert.equal(r.code, 0, r.all);
  assert.match(state(s.dir, "T-1"), /pr_into: staging/);
  dropPrInto(s);
  s.local("agent.git", git);
  s.local("agent.git_staging", staging);
  s.stub.mergeArgv = undefined;
  return s;
}

test("landing a pull request an older Jig opened answers to the lower level, before the forge is asked", async (t) => {
  const s = await legacy(t, "pr", "merge");
  const r = await s.run("task", "land", "T-1");
  assert.equal(r.code, 3, r.all);
  assert.ok(r.all.includes("needs agent.git: merge (git level pr (agent.git))"), r.all);
  assert.equal(s.stub.mergeArgv, undefined);
});

test("an older pull request into main is not landed, and the base is recorded; a person's land is refused the same way", async (t) => {
  const s = await legacy(t, "merge", "merge");
  s.stub.base = "main";
  let r = await s.run("task", "land", "T-1");
  assert.notEqual(r.code, 0, r.all);
  assert.ok(r.all.includes("goes into main, not staging; landing is for a pull request into the staging branch; merge it: jig task merge-pr T-1 --by human"), r.all);
  assert.equal(s.stub.mergeArgv, undefined);
  assert.match(state(s.dir, "T-1"), /pr_into: main/);

  dropPrInto(s);
  r = await s.run("task", "land", "T-1", "--by", "human", "--json");
  assert.ok(r.out.includes('"code":"wrong-flow"'), r.all);
  assert.equal(s.stub.mergeArgv, undefined);
  // It writes nothing: a person's landing writes only once its claim stands.
  assert.ok(!state(s.dir, "T-1").includes("pr_into:"));
});

test("an older pull request the forge puts into staging is landed, by the person or the agent, and the base is recorded", async (t) => {
  let s = await legacy(t, "merge", "merge");
  s.stub.base = "staging";
  let r = await s.run("task", "land", "T-1", "--by", "human", "--json");
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes('"outcome":"landed"'), r.out);
  assert.notEqual(s.stub.mergeArgv, undefined);
  assert.match(state(s.dir, "T-1"), /pr_into: staging/);

  s = await legacy(t, "merge", "merge");
  s.stub.base = "staging";
  r = await s.run("task", "land", "T-1");
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes(`landed ${PR} on staging`), r.out);
  assert.notEqual(s.stub.mergeArgv, undefined);
  assert.match(state(s.dir, "T-1"), /pr_into: staging/);
});

test("a forge that cannot say where an older pull request goes lands nothing: the agent fails closed, a person gets forge-unavailable", async (t) => {
  const s = await legacy(t, "merge", "merge");
  s.stub.viewFails = true;
  let r = await s.run("task", "land", "T-1");
  assert.notEqual(r.code, 0, r.all);
  assert.match(r.all, /could not say which branch/);
  assert.equal(s.stub.mergeArgv, undefined);
  assert.ok(!state(s.dir, "T-1").includes("pr_into:"));

  r = await s.run("task", "land", "T-1", "--by", "human", "--json");
  assert.notEqual(r.code, 0, r.all);
  assert.ok(r.out.includes('"code":"forge-unavailable"'), r.all);
  assert.equal(s.stub.mergeArgv, undefined);
  assert.ok(!state(s.dir, "T-1").includes("pr_into:"));
});

test("a ship of an older pull request answers to the lower of the two levels, names its key, and refuses an invalid one", async (t) => {
  const s = await legacy(t, "pr", "merge");
  s.local("agent.git", "none");
  s.local("agent.git_staging", "merge");
  let r = await s.run(...SHIP);
  assert.equal(r.code, 3, r.all);
  assert.ok(r.all.includes("task ship: agent.git is none in this clone; the human commits"), r.all);

  s.local("agent.git", "merge");
  s.local("agent.git_staging", "none");
  r = await s.run(...SHIP);
  assert.equal(r.code, 3, r.all);
  assert.ok(r.all.includes("task ship: agent.git_staging is none in this clone; the human commits"), r.all);

  s.local("agent.git", "none");
  r = await s.run(...SHIP);
  assert.ok(r.all.includes("task ship: agent.git_staging is none in this clone"), r.all);

  // The route names the level the resolver answers with.
  s.local("agent.git", "merge");
  s.local("agent.git_staging", "pr");
  r = await s.run("task", "route", "T-1");
  assert.ok(r.out.includes("autopilot git on staging: pr (agent.git_staging)"), r.out);
  s.local("agent.git", "pr");
  s.local("agent.git_staging", "merge");
  r = await s.run("task", "route", "T-1");
  assert.ok(!r.out.includes("autopilot git on staging"), r.out);

  s.local("agent.git_staging", "yolo");
  r = await s.run(...SHIP);
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes("invalid agent.git_staging: yolo"), r.all);
});
