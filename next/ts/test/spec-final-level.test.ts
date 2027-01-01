// The git level an unattended ship of an epic's final pull request runs at (convention-test-layers, layer 2), whole:
// `autopilot.git` over `agent.git`, read once, when the ship starts. How the level decides is spec-final-decide.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { PR } from "./land-kit.ts";
import { has } from "./promote-kit.ts";
import { finalEpic, forgeOf, shipWith } from "./spec-final-kit.ts";
import { writeFile } from "./kit.ts";

const epic = finalEpic();

test("at autopilot.git pr the pull request is opened and not merged, over agent.git merge and whatever the settings say later", async (t) => {
  const dir = await epic(t);
  const { stub } = forgeOf(dir);
  const level = (autopilot: string): void => writeFile(dir, ".ai/config.local.yaml", `agent.git: merge\nagent.ci_timeout: 0\nautopilot.unattended: true\nautopilot.git: ${autopilot}\n`);
  level("pr");
  const r = await shipWith(dir, stub, { beforeAudit: () => level("merge") });
  assert.equal(r.rc, 0, r.out + r.err);
  has(r.out, "spec ship: git level pr (autopilot.git)");
  has(r.out, `pr ${PR}`);
  assert.equal(stub.mergeArgv, undefined);
});
