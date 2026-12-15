// `jig spec list` in its text form and the dispatcher's own words (`jig spec`, `help`, an unknown subcommand), and the
// check that a spec is not knowledge. Moved from v0.51.2 tests/spec.t.sh (task bash-tests-to-ts-4); `test_spec_is_not_knowledge`
// moved from the live tests/spec.t.sh.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { before, describe, test } from "node:test";
import { SPEC_USAGE } from "../src/cli/spec.ts";
import { knowledgeProject } from "./context-helpers.ts";
import { plainRepo, suiteCtx } from "./fixture-helpers.ts";
import { spec } from "./spec-cmd-helpers.ts";
import { jig, writeFile } from "./task-helpers.ts";

describe("spec list: the one-line state of every spec", () => {
  let dir: string;
  const sc = suiteCtx();
  before(() => {
    dir = plainRepo(sc);
  });
  const reset = (): void => fs.rmSync(path.join(dir, ".ai"), { recursive: true, force: true });
  const list = async (): Promise<string> => {
    const r = await spec(dir, ["list"]);
    assert.equal(r.code, 0, r.err);
    return r.out;
  };

  test("a project with no .ai/specs lists nothing and succeeds", async () => {
    reset();
    assert.equal(await list(), "");
  });

  test("a complete spec reports the title of its first heading and the counts of its roadmap", async () => {
    reset();
    writeFile(dir, ".ai/specs/idea-flow/spec.md", "# Flow Idea\n\nSome body text.\n\n# Ignored Second Heading\n");
    writeFile(
      dir,
      ".ai/specs/idea-flow/roadmap.md",
      ["1. Wave one", "2. Wave two", "- [x] `T-1` shipped task", "- [X] `T-2` shipped task, capital X", "- [ ] `T-3` - filed task", "- [ ] fog: uncertain direction", "- [ ] plain unchecked item", ""].join("\n"),
    );
    // Numbered "Wave" lines are not checkboxes; done = 2 (lower-case x and capital X), filed = 1, fog = 1, and the plain
    // unchecked item counts toward the total only.
    assert.equal(await list(), "idea-flow   Flow Idea   roadmap 2/5 done, 1 filed, fog 1\n");
  });

  test("an unchecked item is filed only when a backticked valid task id is followed by a dash separator", async () => {
    reset();
    writeFile(dir, ".ai/specs/idea-a/spec.md", "# Idea A\n");
    writeFile(
      dir,
      ".ai/specs/idea-a/roadmap.md",
      ["- [ ] `t2` — goal one", "- [ ] `t3` - goal two", "- [ ] `jig-consolidate` checks the item", "- [ ] `jig spec remove` with flags", ""].join("\n"),
    );
    // t2 (em dash) and t3 (hyphen) are filed; jig-consolidate has no dash separator and `jig spec remove` is no valid id.
    assert.equal(await list(), "idea-a   Idea A   roadmap 0/4 done, 2 filed, fog 0\n");
  });

  test("the id and title columns are padded to the widest, three spaces apart", async () => {
    reset();
    writeFile(dir, ".ai/specs/id1/spec.md", "# AAAA\n");
    writeFile(dir, ".ai/specs/id1/roadmap.md", "- [x] `T-1` done\n");
    writeFile(dir, ".ai/specs/i/spec.md", "# BB\n");
    writeFile(dir, ".ai/specs/i/roadmap.md", "- [x] one\n- [X] two\n");
    const out = await list();
    assert.ok(out.includes("id1   AAAA   roadmap 1/1 done, 0 filed, fog 0\n"), out);
    assert.ok(out.includes("i     BB     roadmap 2/2 done, 0 filed, fog 0\n"), out);
  });

  test("a spec without a roadmap, without a spec.md, or without either is incomplete and names what is missing", async () => {
    reset();
    writeFile(dir, ".ai/specs/idea-a/spec.md", "# Idea A\n");
    assert.equal(await list(), "idea-a   Idea A   incomplete (no roadmap.md)\n");
    reset();
    writeFile(dir, ".ai/specs/idea-a/roadmap.md", "- [ ] item\n");
    assert.equal(await list(), "idea-a   -   incomplete (no spec.md)\n");
    reset();
    fs.mkdirSync(path.join(dir, ".ai", "specs", "idea-a"), { recursive: true });
    assert.equal(await list(), "idea-a   -   incomplete (no spec.md, roadmap.md)\n");
  });

  test("a directory with an invalid id and a plain file are skipped", async () => {
    reset();
    writeFile(dir, ".ai/specs/idea-a/spec.md", "# Idea A\n");
    writeFile(dir, ".ai/specs/idea-a/roadmap.md", "- [x] done\n");
    fs.mkdirSync(path.join(dir, ".ai", "specs", ".hidden"), { recursive: true });
    fs.mkdirSync(path.join(dir, ".ai", "specs", "-x"), { recursive: true });
    writeFile(dir, ".ai/specs/readme.txt", "not a spec dir\n");
    assert.equal(await list(), "idea-a   Idea A   roadmap 1/1 done, 0 filed, fog 0\n");
  });

  test("list takes no argument", async () => {
    reset();
    const r = await spec(dir, ["list", "extra"]);
    assert.equal(r.code, 1);
    assert.equal(r.err, "jig: error: spec list: unexpected argument: extra\n");
  });
});

describe("spec: the dispatcher's own words", () => {
  let dir: string;
  const sc = suiteCtx();
  before(() => {
    dir = plainRepo(sc);
  });

  test("no subcommand prints the usage and fails", async () => {
    const r = await spec(dir, []);
    assert.equal(r.code, 1);
    assert.equal(r.err, `${SPEC_USAGE}\n`);
    assert.ok(r.err.startsWith("usage: jig spec new <id> | jig spec resume <id> | jig spec list [--json] | "));
    assert.ok(r.err.endsWith("jig spec ship <id> [--message-file <file>] [--title <t>] [--body-file <file>]\n"));
  });

  test("an unknown subcommand fails naming it", async () => {
    const r = await spec(dir, ["frobnicate"]);
    assert.equal(r.code, 1);
    assert.ok(r.err.includes("spec: unknown subcommand: frobnicate (usage: jig spec new <id>"), r.err);
  });

  test("help, --help and -h print the usage and succeed", async () => {
    for (const word of ["--help", "help", "-h"]) {
      const r = await spec(dir, [word]);
      assert.equal(r.code, 0, word);
      assert.equal(r.err, `${SPEC_USAGE}\n`, word);
    }
  });
});

describe("a spec is not knowledge", () => {
  test("knowledge check passes and the context catalog never names .ai/specs", async (t) => {
    const dir = knowledgeProject(t, "git.base_branch: main\n", true);
    writeFile(dir, ".ai/specs/idea-a/spec.md", "# Idea A\n");
    writeFile(dir, ".ai/specs/idea-a/roadmap.md", "- [ ] item\n");
    const check = await jig(dir, ["knowledge", "check"]);
    assert.equal(check.code, 0, check.err + check.out);
    const r = await jig(dir, ["context", "resolve", "--no-task", "--catalog", "--files", "-"], { stdin: "" });
    assert.equal(r.code, 0, r.err);
    assert.ok(!(r.out + r.err).includes(".ai/specs"), r.out);
  });
});
