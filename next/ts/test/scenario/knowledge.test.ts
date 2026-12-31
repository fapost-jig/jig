// `jig knowledge` through the whole CLI (convention-test-layers, layer 3): the `exemplars` subcommand is wired to the command
// line and named by the usage and by `jig help` (test/knowledge-exemplars.test.ts holds what it does).

import assert from "node:assert/strict";
import { test } from "node:test";
import { plainRepo } from "../fixture-helpers.ts";
import { jig, writeFile } from "../task-helpers.ts";

test("knowledge exemplars reaches the core, and the usage and help name it", async (t) => {
  const dir = plainRepo(t);
  writeFile(dir, ".ai/config.yaml", "git.base_branch: main\n");
  writeFile(dir, ".ai/knowledge/conventions/a.md", "---\nid: convention-a\ntype: convention\nstatus: active\ndomains: []\npaths: []\nsummary: a.\n---\n# a\n");
  const r = await jig(dir, ["knowledge", "exemplars", "add", "convention-a", "README.md"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, "added      .ai/knowledge/conventions/a.md  README.md\n");
  const usage = await jig(dir, ["knowledge", "frobnicate"]);
  assert.match(usage.err, /jig knowledge exemplars add\|remove <id> <path>\n/);
  const help = await jig(dir, ["help"]);
  assert.match(`${help.out}${help.err}`, /knowledge exemplars add\|remove <id> <path>/);
});
