// `jig task ship` through the whole CLI (convention-test-layers, layer 3): a real run of the command on a repository with real git
// and the fake forge, to show that the command line reaches the core's answer — the exit code 3 of a ship at `agent.git: none`
// with its refusal on stderr, the commit of a ship at `commit` and its exit 0, and the usage of a call with no task. What the ship
// decides is test/ship-*.test.ts; the staging flow's exit 3 is scenario/task-land.test.ts. Moved from task-ship-git.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { Stub } from "../forge-stub.ts";
import { forge } from "../kit.ts";
import { landBase, localSet, programsEnv, stubRules } from "../land-kit.ts";
import { has } from "../promote-kit.ts";
import { jig } from "../task-helpers.ts";

/** `jig <argv>` in `dir`, the fake forge answering for `stub`. */
const run = (dir: string, ...argv: string[]): ReturnType<typeof jig> => jig(dir, argv, { env: programsEnv(), forge: forge(stubRules(new Stub(dir))) });

const SHIP = ["task", "ship", "T-1", "--message-file", "msg.txt"];

test("jig task ship at agent.git none exits 3 with the refusal on stderr, and at commit commits and exits 0", async (t) => {
  const dir = await landBase("direct")(t);
  localSet(dir, "agent.git", "none");
  let r = await run(dir, ...SHIP);
  assert.equal(r.code, 3, r.err);
  has(r.err, "task ship: agent.git is none in this clone; the human commits");

  localSet(dir, "agent.git", "commit");
  r = await run(dir, ...SHIP);
  assert.equal(r.code, 0, r.err);
  has(r.out, "committed ");
  has(r.out, "stopped at commit: push is the human's");
});

test("a ship with no task prints the usage and fails", async (t) => {
  const r = await run(await landBase("direct")(t), "task", "ship");
  assert.equal(r.code, 1);
  has(r.err, "usage: jig task ship");
});
