// `jig task ship` and `jig task land` through the whole CLI (convention-test-layers, layer 3): a real run of each command on a
// repository with real git and the fake forge, to show that the command line reaches the core's answer — the exit code 3 of a
// ship at `merge` that waits for a person, a person's landing and its `--json` envelope — and what the dispatcher itself says
// (the usage, a refusal's code in the envelope). What a landing decides is test/land-*.test.ts. Moved from task-land.test.ts and
// task-land-human.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { Stub } from "../forge-stub.ts";
import { forge } from "../kit.ts";
import { PR, landBase, localSet, programsEnv, stubRules } from "../land-kit.ts";
import { has } from "../promote-kit.ts";
import { jig } from "../task-helpers.ts";

/** `jig <argv>` in `dir`, the fake forge answering for `stub`. */
const run = (dir: string, stub: Stub, ...argv: string[]): ReturnType<typeof jig> => jig(dir, argv, { env: programsEnv(), forge: forge(stubRules(stub)) });

test("jig task ship at agent.git merge on the staging flow waits for a person: exit 3, and the way to land without review", async (t) => {
  const dir = await landBase("unshipped")(t);
  const stub = new Stub(dir);
  const r = await run(dir, stub, "task", "ship", "T-1", "--message-file", "msg.txt");
  assert.equal(r.code, 3, r.err);
  has(r.out, `task ship: ${PR} is not approved (no review). Ask the person: land without review — jig task land T-1 --without-review — or wait for review (the pull request stays open)`);
  assert.equal(stub.mergeArgv, undefined);
});

test("jig task land --by human lands an approved pull request at agent.git none, in the JSON form", async (t) => {
  const dir = await landBase("shipped")(t);
  localSet(dir, "agent.git", "none");
  const stub = new Stub(dir);
  stub.review = "APPROVED|APPROVED";
  const r = await run(dir, stub, "task", "land", "T-1", "--by", "human", "--json");
  assert.equal(r.code, 0, r.err);
  has(r.out, `"land":{"outcome":"landed","pull_request":"${PR}","staging":"staging","without_review":null}}`);
  has(r.out, '"task":{"id":"T-1"');
  has(r.err, `landed ${PR} on staging (merged on the forge)`);
  has(stub.mergeArgv ?? "", "--merge");
});

test("a call with no task prints the usage and fails, and a word the command does not know is a coded refusal in the envelope", async (t) => {
  const dir = await landBase("shipped")(t);
  const stub = new Stub(dir);
  const none = await run(dir, stub, "task", "land");
  assert.equal(none.code, 1);
  has(none.err, "usage: jig task land");
  const bob = await run(dir, stub, "task", "land", "T-1", "--by", "bob", "--json");
  assert.equal(bob.code, 1);
  assert.equal(/"error":\{"code":"([^"]*)"/.exec(bob.out)?.[1], "usage", bob.out);
});
