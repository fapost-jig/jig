// `jig spec` through the whole CLI (convention-test-layers, layer 3): what the dispatcher itself says — no subcommand, an
// unknown one, `help`, a refused argument — and one real run of `jig spec list` on a repository with real git, to show that
// the command line reaches the core's answer (test/spec-list.test.ts holds the answer itself). Moved from
// spec-list-text.test.ts, which drove every case of the list through here.

import assert from "node:assert/strict";
import { before, describe, test } from "node:test";
import { SPEC_USAGE } from "../../src/cli/spec.ts";
import { plainRepo, suiteCtx } from "../fixture-helpers.ts";
import { jig, writeFile } from "../task-helpers.ts";

describe("jig spec: the dispatcher's own words", () => {
  // None of these changes the repository, so one serves them all.
  let dir: string;
  before(() => {
    dir = plainRepo(suiteCtx());
  });

  test("no subcommand prints the usage and fails", async () => {
    const r = await jig(dir, ["spec"]);
    assert.equal(r.code, 1);
    assert.equal(r.err, `${SPEC_USAGE}\n`);
    assert.ok(r.err.startsWith("usage: jig spec new <id> | jig spec resume <id> | jig spec list [--json] | "));
    assert.ok(r.err.endsWith("jig spec ship <id> [--message-file <file>] [--title <t>] [--body-file <file>]\n"));
  });

  test("an unknown subcommand fails naming it", async () => {
    const r = await jig(dir, ["spec", "frobnicate"]);
    assert.equal(r.code, 1);
    assert.ok(r.err.includes("spec: unknown subcommand: frobnicate (usage: jig spec new <id>"), r.err);
  });

  test("help, --help and -h print the usage and succeed", async () => {
    for (const word of ["--help", "help", "-h"]) {
      const r = await jig(dir, ["spec", word]);
      assert.equal(r.code, 0, word);
      assert.equal(r.err, `${SPEC_USAGE}\n`, word);
    }
  });

  test("list takes no argument", async () => {
    const r = await jig(dir, ["spec", "list", "extra"]);
    assert.equal(r.code, 1);
    assert.equal(r.err, "jig: error: spec list: unexpected argument: extra\n");
  });
});

describe("jig spec list: one real run", () => {
  test("lists nothing and succeeds in a project with no specs, then a line per spec once there are some", async (t) => {
    const dir = plainRepo(t);
    const none = await jig(dir, ["spec", "list"]);
    assert.equal(none.code, 0, none.err);
    assert.equal(none.out, "");
    assert.equal(none.err, "");
    writeFile(dir, ".ai/specs/idea-flow/spec.md", "# Flow Idea\n");
    writeFile(dir, ".ai/specs/idea-flow/roadmap.md", "- [x] `T-1` — shipped\n- [ ] `T-2` - filed\n- [ ] fog: later\n");
    writeFile(dir, ".ai/specs/half/spec.md", "# Half\n");
    const r = await jig(dir, ["spec", "list"]);
    assert.equal(r.code, 0, r.err);
    assert.equal(r.err, "");
    assert.equal(r.out, "half        Half        incomplete (no roadmap.md)\nidea-flow   Flow Idea   roadmap 1/3 done, 1 filed, fog 1\n");
  });
});
