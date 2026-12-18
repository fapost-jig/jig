// The layers of the suite as a check (tools/test-layers.ts, convention-test-layers): the scanner on synthetic texts, each
// rule on a synthetic tree, the comparison with the base's list, the list's own syntax, and the real tree against the
// committed list test/ratchet.tsv. A test of the new kind (layer 1: data in, answer out) with no process.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { before, describe, test } from "node:test";
import { currentRows, formatRows, growth, importsOf, layerProblems, lex, parseRatchet, reachingDispatcher, scanTree, startsProcesses, testCount, toPosix, violations } from "../tools/test-layers.ts";
import type { Row } from "../tools/test-layers.ts";
import { packageRoot } from "./helpers.ts";

const tree = (files: Record<string, string>): Map<string, string> => new Map(Object.entries(files));
const files = (rows: readonly Row[]): string[] => rows.map((r) => `${r.file} ${r.reason}`);

// A tree the rules are tried on: a dispatcher, a helper that reaches it, a helper that does not, and the tests that import them.
const BASE = {
  "src/cli/run.ts": "export function run() {}\n",
  "src/cli/main.ts": 'import { run } from "./run.ts";\nrun();\n',
  "src/cli/spec.ts": 'import type { Io } from "./run.ts";\nexport const SPEC_USAGE = "usage";\n',
  "test/heavy-helpers.ts": 'import { run } from "../src/cli/run.ts";\nexport { run };\nexport const writeFile = 1;\n',
  "test/kit.ts": 'import { x } from "../src/core/x.ts";\nexport const writeFile = x;\n',
};

describe("test-layers: the scanner", () => {
  test("a call of test() is counted, in code only", () => {
    const text = [
      'import { test, it } from "node:test";',
      'test("a", () => {});',
      'it("b", () => {});',
      'test.skip("c", () => {});',
      'it.only("d", () => {});',
      'test.todo("e");',
      'test("f", async (t) => { await t.test("subtest", () => {}); });',
      '// test("in a comment", () => {});',
      '/* it("in a block comment") */',
      'const s = \'test("in a string")\';',
      "const q = `it(\"in a template\")`;",
      "const fn = (x: number) => x.test(1) + attest(2) + contest(3);",
      "",
    ].join("\n");
    assert.equal(testCount(text), 6);
  });

  test("a regular expression's .test( is not a test, however the line is written", () => {
    assert.equal(testCount('test("a", () => { assert.ok(/re"x/.test(out)); assert.ok(/[/]x/.test(out)); });\n'), 1);
    assert.equal(testCount("const ok = /^a$/.test(out);\nconst b = x / 2;\ntest(\"c\", () => {});\n"), 1);
  });

  test("a file written with CRLF line ends is counted and read the same", () => {
    const text = 'import { run } from "../src/cli/run.ts";\r\ntest("a", () => {});\r\n// test("in a comment");\r\ntest("b", () => {});\r\n';
    assert.equal(testCount(text), 2);
    assert.deepEqual(importsOf(text).map((i) => i.spec), ["../src/cli/run.ts"]);
  });

  test("a template's expression is code and its text is not", () => {
    assert.equal(testCount("const a = `x ${[1].map(() => { test(\"in expr\", () => {}); })} test(\"in text\")`;\n"), 1);
  });

  test("lex keeps the length, the lines and the quotes of what it blanks", () => {
    const text = 'const a = "x//y"; // c\n/* d\ne */ const b = /q\\/"/g;\n';
    const out = lex(text);
    assert.equal(out.length, text.length);
    assert.equal(out.split("\n").length, text.split("\n").length);
    // Line 1: `// c` after the semicolon is blank; line 2 and the start of line 3 are the block comment; the regex body is blank.
    assert.equal(out, 'const a = "    ";     \n    \n     const b = /    /g;\n');
  });

  test("imports: values, types, side effects, re-exports, dynamic and required", () => {
    const text = [
      'import a from "./a.ts";',
      'import { b } from "./b.ts";',
      'import type { C } from "./c.ts";',
      'import { type D } from "./d.ts";',
      'import * as e from "./e.ts";',
      'import "./f.ts";',
      'export { g } from "./g.ts";',
      'export type { H } from "./h.ts";',
      'export * from "./i.ts";',
      'const j = await import("./j.ts");',
      'const k = require("./k.ts");',
      "import {",
      "  l,",
      '} from "./l.ts";',
      '// import m from "./m.ts";',
      'const text = \'import n from "./n.ts"\';',
      "const url = import.meta.url;",
      "",
    ].join("\n");
    const got = importsOf(text).map((i) => `${i.typeOnly ? "type " : ""}${i.spec}`);
    assert.deepEqual(got, ["./a.ts", "./b.ts", "type ./c.ts", "./d.ts", "./e.ts", "./f.ts", "./g.ts", "type ./h.ts", "./i.ts", "./j.ts", "./k.ts", "./l.ts"]);
  });

  test("a path of Windows is the list's path", () => {
    assert.equal(toPosix("test\\os\\process.test.ts"), "test/os/process.test.ts");
  });
});

describe("test-layers: the rules on a tree", () => {
  test("a file that imports a value of the dispatcher, directly or through helpers, is a dispatcher", () => {
    const t = tree({
      ...BASE,
      "test/direct.test.ts": 'import { run } from "../src/cli/run.ts";\ntest("a", () => {});\n',
      "test/through.test.ts": 'import { writeFile } from "./heavy-helpers.ts";\ntest("a", () => {});\ntest("b", () => {});\n',
      "test/clean.test.ts": 'import { writeFile } from "./kit.ts";\ntest("a", () => {});\n',
    });
    assert.deepEqual(violations(t), [
      { file: "test/direct.test.ts", tests: 1, reason: "dispatcher" },
      { file: "test/through.test.ts", tests: 2, reason: "dispatcher" },
    ]);
  });

  test("an import type from the dispatcher loads nothing and is no violation", () => {
    const t = tree({
      ...BASE,
      "test/types.test.ts": 'import type { Io } from "../src/cli/run.ts";\nimport { SPEC_USAGE } from "../src/cli/spec.ts";\ntest("a", () => {});\n',
    });
    assert.equal(reachingDispatcher(t).has("src/cli/spec.ts"), false);
    assert.deepEqual(violations(t), []);
  });

  test("a file of src/cli/ that loads the dispatcher by value carries its importers with it", () => {
    const t = tree({ ...BASE, "src/cli/loud.ts": 'import { run } from "./run.ts";\n', "test/loud.test.ts": 'import { x } from "../src/cli/loud.ts";\ntest("a", () => {});\n' });
    assert.deepEqual(files(violations(t)), ["test/loud.test.ts dispatcher"]);
  });

  test("a cycle between helpers ends", () => {
    const t = tree({ ...BASE, "test/a.ts": 'import "./b.ts";\n', "test/b.ts": 'import "./a.ts";\n', "test/c.test.ts": 'import "./a.ts";\n' });
    assert.deepEqual(violations(t), []);
  });

  test("the scenario folder may drive the CLI", () => {
    const t = tree({ ...BASE, "test/scenario/spec.test.ts": 'import { run } from "../../src/cli/run.ts";\ntest("a", () => {});\n' });
    assert.deepEqual(violations(t), []);
  });

  test("a file that imports the executor's exec or the process module is an executor, and one that imports its type is not", () => {
    const t = tree({
      ...BASE,
      "test/a.test.ts": 'import { exec } from "../src/core/exec.ts";\ntest("a", () => {});\n',
      "test/b.test.ts": 'import { exec as realExec, type ExecFn } from "../src/core/exec.ts";\ntest("a", () => {});\n',
      "test/c.test.ts": 'import * as ex from "../src/core/exec.ts";\ntest("a", () => {});\n',
      "test/d.test.ts": 'import { runProgram } from "../src/core/os/process.ts";\ntest("a", () => {});\n',
      "test/e.test.ts": 'import type { ExecFn } from "../src/core/exec.ts";\nimport { forgeRead } from "../src/core/exec.ts";\ntest("a", () => {});\n',
      "test/f.test.ts": 'import { type ExecFn } from "../src/core/exec.ts";\ntest("a", () => {});\n',
      "test/g.test.ts": 'import { exec } from "./kit.ts";\ntest("a", () => {});\n',
    });
    assert.deepEqual(files(violations(t)), ["test/a.test.ts executor", "test/b.test.ts executor", "test/c.test.ts executor", "test/d.test.ts executor"]);
    assert.equal(startsProcesses(t, "test/e.test.ts"), false);
  });

  test("the tests of the executor itself are exempt by name, and no other file of the same kind", () => {
    const src = 'import { exec } from "../src/core/exec.ts";\ntest("a", () => {});\n';
    const t = tree({ ...BASE, "test/exec.test.ts": src, "test/exec-memo.test.ts": src, "test/os/process.test.ts": 'import { runProgram } from "../../src/core/os/process.ts";\ntest("a", () => {});\n', "test/execish.test.ts": src });
    assert.deepEqual(files(violations(t)), ["test/execish.test.ts executor"]);
  });

  test("a file that is a dispatcher and an executor is listed under both", () => {
    const t = tree({ ...BASE, "test/both.test.ts": 'import { run } from "../src/cli/run.ts";\nimport { exec } from "../src/core/exec.ts";\ntest("a", () => {});\n' });
    assert.deepEqual(files(violations(t)), ["test/both.test.ts dispatcher", "test/both.test.ts executor"]);
  });
});

describe("test-layers: the list", () => {
  test("rows are read, comments and blank lines skipped, CRLF tolerated", () => {
    const text = "# a comment\r\n\r\ntest/a.test.ts\t3\tdispatcher\r\n  # indented comment\r\ntest/b.test.ts\t12\tslow\r\n";
    assert.deepEqual(parseRatchet(text), [
      { file: "test/a.test.ts", tests: 3, reason: "dispatcher" },
      { file: "test/b.test.ts", tests: 12, reason: "slow" },
    ]);
    assert.deepEqual(parseRatchet(text.replaceAll("\r\n", "\n")), parseRatchet(text));
  });

  test("a line that is not a row is refused with its number", () => {
    for (const bad of ["test/a.test.ts\t3\n", "test/a.test.ts\tmany\tslow\n", "test/a.test.ts\t3\tother\n", "test/a.test.ts\t3\tslow\textra\n", "\t3\tslow\n", "test/a.test.ts 3 slow\n"]) {
      assert.throws(() => parseRatchet(`# h\n${bad}`), /ratchet\.tsv:2:/, bad);
    }
    assert.throws(() => parseRatchet("a.test.ts\t1\tslow\na.test.ts\t1\tslow\n"), /listed twice/);
  });

  test("rows are written sorted by file and reason", () => {
    const rows: Row[] = [
      { file: "test/b.test.ts", tests: 1, reason: "slow" },
      { file: "test/a.test.ts", tests: 2, reason: "executor" },
      { file: "test/a.test.ts", tests: 2, reason: "dispatcher" },
    ];
    assert.equal(formatRows(rows), "test/a.test.ts\t2\tdispatcher\ntest/a.test.ts\t2\texecutor\ntest/b.test.ts\t1\tslow\n");
  });
});

describe("test-layers: regenerating the list", () => {
  const row = (file: string, tests: number, reason: Row["reason"]): Row => ({ file, tests, reason });
  const t = tree({
    ...BASE,
    "test/old.test.ts": 'import { run } from "../src/cli/run.ts";\ntest("a", () => {});\n',
    "test/slow.test.ts": 'test("a", () => {});\ntest("b", () => {});\n',
    "test/gone-from-slow.test.ts": 'import { run } from "../src/cli/run.ts";\ntest("a", () => {});\n',
    "test/fresh.test.ts": 'test("a", () => {});\n',
  });

  test("the violators of the tree are listed, the slow lines carry over with their counts as they stand", () => {
    const rows = currentRows(t, [row("test/slow.test.ts", 9, "slow"), row("test/missing.test.ts", 1, "slow")]);
    assert.deepEqual(files(rows), ["test/gone-from-slow.test.ts dispatcher", "test/old.test.ts dispatcher", "test/slow.test.ts slow"]);
    assert.equal(rows.find((r) => r.reason === "slow")?.tests, 2);
  });

  test("a slow line of a file that is now a violator gives way to the violator's own reason; no file joins as slow", () => {
    const rows = currentRows(t, [row("test/gone-from-slow.test.ts", 1, "slow"), row("test/old.test.ts", 1, "dispatcher")]);
    assert.deepEqual(files(rows), ["test/gone-from-slow.test.ts dispatcher", "test/old.test.ts dispatcher"]);
    assert.equal(files(rows).some((r) => r.startsWith("test/fresh.test.ts")), false);
  });
});

describe("test-layers: the list against the tree", () => {
  const withOld = tree({ ...BASE, "test/old.test.ts": 'import { run } from "../src/cli/run.ts";\ntest("a", () => {});\ntest("b", () => {});\n' });
  const row = (file: string, tests: number, reason: Row["reason"]): Row => ({ file, tests, reason });

  test("a listed violator with its count passes", () => {
    assert.deepEqual(layerProblems(withOld, [row("test/old.test.ts", 2, "dispatcher")]), []);
  });

  test("a violator that is not listed is refused with what to do", () => {
    const p = layerProblems(withOld, []);
    assert.equal(p.length, 1);
    assert.match(p[0] as string, /^test\/old\.test\.ts: .*test\/kit\.ts.*test\/scenario\//);
  });

  test("a listed file that stopped being a violator is refused: the list only shrinks", () => {
    const t = tree({ ...BASE, "test/old.test.ts": 'import { x } from "./kit.ts";\ntest("a", () => {});\ntest("b", () => {});\n' });
    assert.match(layerProblems(t, [row("test/old.test.ts", 2, "dispatcher")])[0] as string, /not any more\. Remove the line/);
  });

  test("a listed file that is gone is refused", () => {
    assert.match(layerProblems(withOld, [row("test/old.test.ts", 2, "dispatcher"), row("test/gone.test.ts", 1, "slow")])[0] as string, /no such file/);
  });

  test("a listed file with more tests than the list says is refused, with fewer too", () => {
    assert.match(layerProblems(withOld, [row("test/old.test.ts", 1, "dispatcher")])[0] as string, /2 tests, the list says 1\. New tests are of the new kind/);
    assert.match(layerProblems(withOld, [row("test/old.test.ts", 3, "dispatcher")])[0] as string, /Lower the count to 2/);
  });

  test("an edited assertion with a regular expression's .test( does not change a file's count", () => {
    const t = tree({ ...BASE, "test/old.test.ts": 'import { run } from "../src/cli/run.ts";\ntest("a", () => { assert.ok(/x/.test(out)); });\ntest("b", () => {});\n' });
    assert.deepEqual(layerProblems(t, [row("test/old.test.ts", 2, "dispatcher")]), []);
  });

  test("a slow row is not judged by what the file reaches, only by its count and its being there", () => {
    const t = tree({ ...BASE, "test/slow.test.ts": 'test("a", () => {});\n' });
    assert.deepEqual(layerProblems(t, [row("test/slow.test.ts", 1, "slow")]), []);
    assert.match(layerProblems(t, [row("test/slow.test.ts", 4, "slow")])[0] as string, /Lower the count to 1/);
  });

  test("a scenario in the list is refused", () => {
    const t = tree({ ...BASE, "test/scenario/s.test.ts": 'test("a", () => {});\n' });
    assert.match(layerProblems(t, [row("test/scenario/s.test.ts", 1, "slow")])[0] as string, /judged by the time budget/);
  });
});

describe("test-layers: the list against the base's", () => {
  const row = (file: string, tests: number, reason: Row["reason"] = "dispatcher"): Row => ({ file, tests, reason });
  const base = [row("test/a.test.ts", 5), row("test/b.test.ts", 3, "slow")];

  test("the same list, a smaller count and a removed line pass", () => {
    assert.deepEqual(growth(base, base), []);
    assert.deepEqual(growth([row("test/a.test.ts", 4), row("test/b.test.ts", 3, "slow")], base), []);
    assert.deepEqual(growth([row("test/b.test.ts", 3, "slow")], base), []);
    assert.deepEqual(growth([], base), []);
  });

  test("a new line is refused: no file joins the list", () => {
    assert.match(growth([...base, row("test/new.test.ts", 1)], base)[0] as string, /^test\/new\.test\.ts: a new line/);
  });

  test("a raised count is refused", () => {
    assert.match(growth([row("test/a.test.ts", 6), row("test/b.test.ts", 3, "slow")], base)[0] as string, /6 tests, the base's list says 5/);
  });

  test("a listed file renamed or moved reads as a new line", () => {
    const got = growth([row("test/a2.test.ts", 5), row("test/b.test.ts", 3, "slow")], base);
    assert.equal(got.length, 1);
    assert.match(got[0] as string, /^test\/a2\.test\.ts: a new line.*not renamed or moved/);
  });

  test("a listed file under another reason is a new line", () => {
    assert.match(growth([row("test/a.test.ts", 5), row("test/a.test.ts", 5, "executor"), row("test/b.test.ts", 3, "slow")], base)[0] as string, /^test\/a\.test\.ts: a new line \(executor\)/);
  });
});

describe("test-layers: the real tree", () => {
  // The walk of the whole tree is most of what these cost: once, in a hook of the suite, where the time budget counts it
  // (work in the body of a describe is not counted, convention-test-layers).
  let real: Map<string, string>;
  let reaching: Set<string>;
  let rows: Row[];
  before(() => {
    real = scanTree(packageRoot);
    reaching = reachingDispatcher(real);
    rows = parseRatchet(fs.readFileSync(path.join(packageRoot, "test", "ratchet.tsv"), "utf8"));
  });

  test("every violator is listed, every listed violator is one, every count is right", () => {
    assert.deepEqual(layerProblems(real, rows, reaching), []);
  });

  test("the helpers of the new kind and the files written with them are no violators", () => {
    const bad = new Set(violations(real, reaching).map((v) => v.file));
    for (const f of ["test/kit.test.ts", "test/test-layers.test.ts", "test/budget.test.ts", "test/spec-list.test.ts"]) {
      assert.ok(real.has(f), `${f} is not in the tree`);
      assert.equal(bad.has(f), false, `${f} reaches the dispatcher or the executor`);
    }
    assert.equal(reaching.has("test/kit.ts"), false, "test/kit.ts reaches src/cli/run.ts");
  });

  test("the old helpers do reach the dispatcher, so the scan sees through them", () => {
    for (const f of ["test/task-helpers.ts", "test/fixture-helpers.ts", "test/config-helpers.ts"]) assert.ok(reaching.has(f), `${f} should reach src/cli/run.ts`);
  });
});
