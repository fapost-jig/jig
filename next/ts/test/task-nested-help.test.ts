// `--help` after a subcommand of `jig task`, or after an action of one (`jig task finding add --help`), decided on the words alone
// (convention-test-layers, layer 1). That the command line then runs nothing is test/scenario/task.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { taskHelp, taskUsage } from "../src/core/task/usage.ts";

const FINDING_ADD =
  "usage: jig task finding add <id> --severity P0|P1|P2|P3 --where <path[:line]|-> --summary <text> [--found-by review|verify|ci|pull-request|after-merge]\n";
const KINDS = (taskUsage("artifact") as string).split("\n").find((l) => l.trimStart().startsWith("<kind>:")) as string;

test("an action's -h and --help answer with that action's own lines of the usage", () => {
  for (const flag of ["-h", "--help"]) {
    assert.equal(taskHelp(["finding", "add", flag]), FINDING_ADD);
    assert.equal(taskHelp(["finding", "set", flag]), "usage: jig task finding set <id> <F-id> open|fixed|closed|dismissed|deferred [--reason <text>]\n");
    for (const verb of ["write", "append"]) assert.equal(taskHelp(["artifact", verb, flag]), `usage: jig task artifact ${verb} <id> <kind> [--from <file>|-]\n${KINDS}\n`);
    assert.equal(taskHelp(["artifact", "read", flag]), `usage: jig task artifact read <id> <kind> [--json]\n${KINDS}\n`);
  }
});

test("an action named after the id answers too, with every form it has", () => {
  assert.equal(taskHelp(["autopilot", "T-1", "stop", "--help"]), "usage: jig task autopilot <id> stop --reason <text>\n");
  assert.equal(
    taskHelp(["autopilot", "T-1", "resume", "-h"]),
    "usage: jig task autopilot <id> resume --answer <the human's answer>\n       jig task autopilot <id> resume   (after an answer was recorded)\n",
  );
  assert.equal(taskHelp(["gate", "T-1", "approved", "--help"]), "usage: jig task gate <id> approved [--by human|agent] [--revision <n>] [--json]\n");
});

test("a subcommand's own help is its whole usage, as before", () => {
  assert.equal(taskHelp(["finding", "--help"]), taskUsage("finding"));
  assert.equal(taskHelp(["show", "-h"]), taskUsage("show"));
});

test("help elsewhere among the words, or after an unknown action, is not asked for", () => {
  assert.equal(taskHelp(["finding", "add", "T-1", "--severity", "P2", "--where", "-", "--summary", "--help"]), undefined);
  assert.equal(taskHelp(["autopilot", "T-1", "stop", "--reason", "--help"]), undefined);
  assert.equal(taskHelp(["finding", "bogus", "--help"]), undefined);
  assert.equal(taskHelp(["artifact", "<id>", "--help"]), undefined);
  assert.equal(taskHelp(["bogus", "--help"]), undefined);
  assert.equal(taskHelp(["finding", "add", "T-1"]), undefined);
});
