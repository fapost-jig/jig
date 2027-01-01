// `jig task ship` on the staging flow (convention-test-layers, layer 2;
// adr-20261111-in-the-staging-flow-a-task-ships-into-the-staging-branch): the pull request goes into the staging branch, what
// the ship then says about landing it, that a raised version is no release there, and that a task cut from an epic ships into
// its epic. The refusals before the commit are staging-flow-refused.test.ts, `git.staging_land: external` is
// staging-flow-external.test.ts, the landing itself task-land-staging.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { ShipFacts, ShipMessage, ShipSent } from "../src/core/task/ship.ts";
import { Stub } from "./forge-stub.ts";
import { PR, landBase, localSet, rewriteState, stateOf } from "./land-kit.ts";
import { has, lacks } from "./promote-kit.ts";
import { prepared, shipRun } from "./ship-kit.ts";
import { git } from "./kit.ts";

const base = landBase("unshipped");

const facts = (level: string): ShipFacts => ({ id: "T-1", level, key: "agent.git", branch: "task/T-1", base: "main", staging: "staging", land: "pr", epics: [] });
const message = (dir: string): ShipMessage => ({ messageFile: path.join(dir, "msg.txt"), bodyFile: "", title: "Ship T-1", through: "" });
const sent: ShipSent = { url: PR, prBase: "staging", raise: undefined, hold: "" };

const WAITS = 'task/T-1 is not on staging yet: the pull request waits for the person; when they ask you to land it: jig task land T-1 --asked "<their words>"';
const HUMANS = "task/T-1 is not on staging yet: landing the pull request is the human's";

/** A commit of the task ahead of the base, as the commit phase leaves it. */
function committed(dir: string): void {
  git(dir, "commit", "-q", "-m", "Ship T-1");
}

test("the pull request goes into staging, is recorded so, and the ship says whose the landing is", async (t) => {
  const dir = await base(t);
  committed(dir);
  const stub = new Stub(dir);
  const run = shipRun(t, dir, { stub });
  run.forge.shipSends = "1 commit(s) on task/T-1";
  const s = await run.shipment().send(facts("pr"), message(dir));
  assert.ok(!("rc" in s), run.out());
  has(run.out(), "pushed task/T-1");
  has(run.out(), "task ship: git flow staging: the pull request goes into staging, not main");
  has(run.out(), `pr ${PR}`);
  has(stub.createArgv ?? "", "--base\nstaging\n");
  has(stateOf(dir), `pr_url: ${PR}\n`);
  has(stateOf(dir), "pr_into: staging\n");

  // The person's word is offered at pr only, for a ship that is no draft and in a run where somebody can give it.
  const merged = async (level: string, ...extra: string[]): Promise<string> => {
    const r = shipRun(t, dir, { stub });
    assert.equal(await r.shipment(...extra).merge(facts(level), sent), 0);
    return r.out();
  };
  has(await merged("pr"), WAITS);
  const draft = await merged("pr", "--draft");
  has(draft, HUMANS);
  lacks(draft, "--asked");
  has(await merged("merge", "--draft"), "not merged: a draft pull request is never merged");
  rewriteState(dir, (x) => x.replace(/^(created_at:)/m, "autopilot: on\nautopilot_mode: unattended\n$1"));
  const alone = await merged("pr");
  has(alone, HUMANS);
  lacks(alone, "--asked");
  assert.equal(stub.mergeArgv, undefined);
});

test("a draft is opened as one, and a raised version is no release when the pull request goes into staging", async (t) => {
  const dir = await base(t);
  fs.writeFileSync(path.join(dir, "VERSION"), "2.0.0\n");
  git(dir, "add", "VERSION");
  committed(dir);
  localSet(dir, "release.merge", "human");
  const send = async (...extra: string[]): Promise<{ argv: string; out: string; s: unknown }> => {
    const stub = new Stub(dir);
    const run = shipRun(t, dir, { stub });
    run.forge.shipSends = "1 commit(s) on task/T-1";
    const s = await run.shipment(...extra).send(facts("merge"), message(dir));
    return { argv: stub.createArgv ?? "", out: run.out(), s };
  };
  const plain = await send();
  lacks(plain.out, "raises the version");
  lacks(plain.argv, "--draft");
  has(plain.argv, "--base\nstaging\n");
  assert.deepEqual(plain.s, { url: PR, prBase: "staging", raise: undefined, hold: "", unasked: [] });
  has((await send("--draft")).argv, "--draft");
});

test("a task cut from an epic ships into its epic, not through staging", async (t) => {
  const dir = await base(t);
  git(dir, "branch", "epic/x", "main");
  git(dir, "push", "-q", "origin", "epic/x");
  rewriteState(dir, (x) => x.replace(/^base_branch: .*$/m, "base_branch: epic/x"));
  localSet(dir, "agent.git", "pr");
  const stub = new Stub(dir);
  const run = shipRun(t, dir, { stub });
  const { sh, f, m } = await prepared(run);
  await sh.commit(f, m);
  const s = await sh.send(f, m);
  assert.ok(!("rc" in s), run.out());
  assert.equal(await sh.merge(f, s), 0);
  has(run.out(), "task ship: T-1 is cut from epic/x, not the base branch; the staging flow does not apply to it, so it ships into epic/x");
  has(stub.createArgv ?? "", "--base\nepic/x\n");
  lacks(run.out(), "is not on staging");
});
