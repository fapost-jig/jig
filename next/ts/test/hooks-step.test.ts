// The step every message names for a hook in a file git hides (core/install/hooks.ts `stepFor` and `hooksStep`,
// adr-20261221-jig-connects-its-hooks-into-the-runtime-config): chosen by the code the printed command will run, which is what
// `.ai/scripts` declares, never by what the manifest says. Layer 1: the whole matrix, as data.

import assert from "node:assert/strict";
import { test } from "node:test";
import { hooksStep, stepFor } from "../src/core/install/hooks.ts";

const PROJECT = "`.ai/scripts/jig init --hooks`";
const UPGRADE = "`jig upgrade`, then `.ai/scripts/jig init --hooks`";
const RUNNING = "`jig init --hooks`";

test("the step follows the code the command will run: the project's own, through an upgrade, or the running jig's", () => {
  const rows: readonly [linked: boolean, code: string, step: string][] = [
    [false, "1.8.0", PROJECT],
    [false, "1.8.0+abc1234", PROJECT],
    [false, "1.9.0", PROJECT],
    [false, "1.7.0", UPGRADE],
    [false, "0.51.2", UPGRADE],
    [false, "", UPGRADE],
    // A link, or a directory kept where the link belongs: an upgrade moves neither, so the running jig does it itself.
    [true, "1.8.0", PROJECT],
    [true, "1.9.0", PROJECT],
    [true, "1.7.0", RUNNING],
    [true, "0.51.2", RUNNING],
    [true, "", RUNNING],
  ];
  assert.deepEqual(rows.map(([linked, code]) => [linked, code, hooksStep(stepFor(linked, code, "1.8.0"))]), rows);
  assert.equal(hooksStep(stepFor(false, "1.7.0", "1.8.0"), ""), "jig upgrade, then .ai/scripts/jig init --hooks");
  // A jig that cannot tell its own version claims nothing about the project's.
  assert.equal(hooksStep(stepFor(true, "1.7.0", "")), PROJECT);
});
