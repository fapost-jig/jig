// The green run `jig verify` carries (core/verify/carry.ts, adr-20261208-verify-carries-a-green-run-over-docs-and-comments): the
// classifier that decides a change cannot break code, and the carry itself through cmdVerify with a fake profile runner.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { cmdVerify } from "../src/core/verify/verify.ts";
import { codeLines, commentsOnly, docReachesNoTest, nonCode, parseRawDiff, recordPath } from "../src/core/verify/carry.ts";
import type { TreeChange } from "../src/core/verify/carry.ts";
import { exec } from "../src/core/exec.ts";
import type { RunEnvIo } from "../src/core/verify/runenv.ts";
import type { Pending } from "../src/core/install/upgrade.ts";
import { systemClock } from "../src/core/clock.ts";
import { KEY_LISTS } from "../src/core/config/registry.ts";
import { cleanEnv, makeProject, proc, tmpDir } from "./helpers.ts";

// --- the classifier ------------------------------------------------------------------------------------------------------------

test("ts: a changed line comment, a JSDoc block and blank lines are comments only; a changed code line is not", () => {
  const before = "// one\nexport const a = 1;\n\n/**\n * Doc.\n */\nexport function f(): number {\n  return a; // tail\n}\n";
  assert.ok(commentsOnly(before, before.replace("// one", "// two"), "ts"));
  assert.ok(commentsOnly(before, before.replace(" * Doc.\n", " * Doc, longer.\n * And a second line.\n"), "ts"));
  assert.ok(commentsOnly(before, before.replace("\n\n/**", "\n\n\n// added\n/**"), "ts"));
  assert.ok(commentsOnly(before, before.replace("/**\n * Doc.\n */\n", ""), "ts"));
  assert.ok(!commentsOnly(before, before.replace("= 1", "= 2"), "ts"));
  // A comment at the end of a code line changes a code line: not a whole comment line.
  assert.ok(!commentsOnly(before, before.replace("// tail", "// other"), "ts"));
  // A block comment with code after it on its line is code.
  assert.ok(!commentsOnly("const a = 1;\n", "/* x */ const a = 1;\n", "ts"));
});

test("ts: text that looks like a comment inside a string, a template or a regex is code", () => {
  const tpl = "const t = `\n// not a comment\n${x}\n/* nor this */\n`;\n";
  assert.ok(!commentsOnly(tpl, tpl.replace("// not a comment", "// changed"), "ts"));
  assert.ok(!commentsOnly(tpl, tpl.replace("/* nor this */", "/* changed */"), "ts"));
  const nested = "const t = `a ${f(`\n// inner\n`)} b`;\n";
  assert.ok(!commentsOnly(nested, nested.replace("// inner", "// other"), "ts"));
  const str = 'const s = "// not a comment";\n// real\n';
  assert.deepEqual(codeLines(str, "ts"), ['const s = "// not a comment";']);
  const re = "const r = /[/*]+/g;\n// after\nconst b = 1;\n";
  assert.deepEqual(codeLines(re, "ts"), ["const r = /[/*]+/g;", "const b = 1;"]);
  // Division is not a regex: the line after is still read in code.
  assert.deepEqual(codeLines("const d = a / b / c;\n// c\n", "ts"), ["const d = a / b / c;"]);
});

test("ts: a directive a tool reads is code, and so is a legal comment", () => {
  const src = "// @ts-expect-error\nconst a: number = 'x';\n";
  assert.ok(!commentsOnly(src, src.replace("// @ts-expect-error\n", ""), "ts"));
  assert.ok(!commentsOnly("const a = 1;\n", "// eslint-disable-next-line\nconst a = 1;\n", "ts"));
  assert.ok(!commentsOnly("const a = 1;\n", "/// <reference types=\"node\" />\nconst a = 1;\n", "ts"));
  const legal = "/*!\n * Licence text\n */\nconst a = 1;\n";
  assert.ok(!commentsOnly(legal, legal.replace("Licence text", "Other text"), "ts"));
});

test("ts: a file the scan cannot close is never comments only", () => {
  assert.equal(codeLines("const t = `open\n", "ts"), undefined);
  assert.equal(codeLines("/* open\n", "ts"), undefined);
  assert.equal(codeLines("function f() {\n", "ts"), undefined);
  assert.equal(codeLines("const s = 'open\n", "ts"), undefined);
  assert.ok(!commentsOnly("/* open\n", "/* open\n// x\n", "ts"));
  assert.ok(!commentsOnly("a\0b", "a\0b\n// x\n", "ts"));
});

test("sh: whole comment lines are comments only; the shebang, a shellcheck directive and a trailing comment are code", () => {
  const before = "#!/usr/bin/env bash\n# about\nset -eu\n\necho hi # tail\n";
  assert.ok(commentsOnly(before, before.replace("# about", "# about, longer\n# and more"), "sh"));
  assert.ok(commentsOnly(before, before.replace("\n\necho", "\n\n  # indented\n\necho"), "sh"));
  assert.ok(!commentsOnly(before, before.replace("#!/usr/bin/env bash", "#!/bin/sh"), "sh"));
  assert.ok(!commentsOnly(before, before.replace("# about", "# shellcheck disable=SC2034"), "sh"));
  assert.ok(!commentsOnly(before, before.replace("# tail", "# other"), "sh"));
  assert.ok(!commentsOnly(before, before.replace("echo hi", "echo ho"), "sh"));
});

test("sh: a # line inside a here document or a quoted string is code", () => {
  const doc = "cat <<EOF\n# shown\nEOF\n# real\n";
  assert.deepEqual(codeLines(doc, "sh"), ["cat <<EOF", "# shown", "EOF"]);
  assert.ok(!commentsOnly(doc, doc.replace("# shown", "# changed"), "sh"));
  assert.ok(commentsOnly(doc, doc.replace("# real", "# changed"), "sh"));
  const tabbed = "f() {\n\tcat <<-'END'\n\t# shown\n\tEND\n}\n";
  assert.ok(!commentsOnly(tabbed, tabbed.replace("# shown", "# x"), "sh"));
  const quoted = "jq '\n# a jq comment\n.x\n' file\n";
  assert.ok(!commentsOnly(quoted, quoted.replace("# a jq", "# the jq"), "sh"));
  const dq = 'printf "%s\n# heading\n" x\n';
  assert.ok(!commentsOnly(dq, dq.replace("# heading", "# title"), "sh"));
  // A # that does not start a word is no comment: ${#x}, $#, a#b.
  assert.deepEqual(codeLines('n=${#x} m=$# a#b\n', "sh"), ["n=${#x} m=$# a#b"]);
  // A here-string is no here document.
  assert.deepEqual(codeLines("cat <<< x\n# c\n", "sh"), ["cat <<< x"]);
});

test("sh: a file the scan cannot close, or a line continued by a backslash, is judged with care", () => {
  assert.equal(codeLines("cat <<EOF\nno end\n", "sh"), undefined);
  assert.equal(codeLines("echo 'open\n", "sh"), undefined);
  assert.equal(codeLines("echo a \\", "sh"), undefined);
  const cont = "echo a \\\n  # b\necho c\n";
  assert.deepEqual(codeLines(cont, "sh"), ["echo a \\", "  # b", "echo c"]);
});

test("markdown reaches no test unless a map names a test for it or it is data", () => {
  const map = "skills/*/SKILL.md routing::\ndocs/install.mdx adapters::\ndocs/** -\n";
  assert.ok(docReachesNoTest("README.md", [map]));
  assert.ok(docReachesNoTest("docs/page.mdx", [map]));
  assert.ok(docReachesNoTest("NOTES.MD", []));
  assert.ok(!docReachesNoTest("docs/install.mdx", [map]));
  assert.ok(!docReachesNoTest("skills/jig-task/SKILL.md", []));
  // Knowledge is no data of its own: it reaches a test when a map names one for it, as any markdown.
  assert.ok(docReachesNoTest(".ai/knowledge/RULES.md", []));
  assert.ok(docReachesNoTest(".ai/knowledge/RULES.md", [map]));
  assert.ok(!docReachesNoTest(".ai/knowledge/RULES.md", [".ai/knowledge/** repo-knowledge::\n"]));
  assert.ok(!docReachesNoTest(".ai/verify/php.map", []));
  assert.ok(!docReachesNoTest("tests/fixtures/a.md", []));
  assert.ok(!docReachesNoTest("pkg/fixtures/a.md", []));
  assert.ok(!docReachesNoTest("templates/AGENTS.md", []));
  assert.ok(!docReachesNoTest("a.txt", []));
  assert.ok(!docReachesNoTest("README.md", ["* ALL\n"]));
});

test("renamed, deleted, added and re-moded files: only markdown moves carry", async () => {
  const blobs: Record<string, string> = { o: "// a\nconst a = 1;\n", n: "// b\nconst a = 1;\n" };
  const blob = (sha: string): Promise<string | undefined> => Promise.resolve(blobs[sha]);
  const c = (status: string, p: string, more: Partial<TreeChange> = {}): TreeChange => ({
    status, oldMode: "100644", newMode: "100644", oldBlob: "o", newBlob: "n", path: p, ...more,
  });
  assert.ok(await nonCode(c("M", "src/a.ts"), [], blob));
  assert.ok(!(await nonCode(c("M", "src/a.ts", { newMode: "100755" }), [], blob)));
  assert.ok(!(await nonCode(c("M", "src/a.js"), [], blob)));
  assert.ok(await nonCode(c("A", "notes.md", { oldMode: "000000" }), [], blob));
  assert.ok(await nonCode(c("D", "notes.md", { newMode: "000000" }), [], blob));
  assert.ok(!(await nonCode(c("A", "src/new.ts", { oldMode: "000000" }), [], blob)));
  assert.ok(!(await nonCode(c("D", "src/old.sh", { newMode: "000000" }), [], blob)));
  assert.ok(await nonCode(c("R", "docs/b.md", { from: "docs/a.md" }), [], blob));
  assert.ok(!(await nonCode(c("R", "src/b.ts", { from: "src/a.ts" }), [], blob)));
  assert.ok(!(await nonCode(c("R", "docs/b.txt", { from: "docs/a.md" }), [], blob)));
  assert.ok(!(await nonCode(c("M", "link.md", { oldMode: "120000", newMode: "120000" }), [], blob)));
  assert.ok(!(await nonCode(c("T", "a.md"), [], blob)));
  assert.deepEqual(
    parseRawDiff(":100644 100644 aaa bbb M\0a.md\0:100644 100644 ccc ddd R100\0x.md\0y.md\0"),
    [
      { status: "M", oldMode: "100644", newMode: "100644", oldBlob: "aaa", newBlob: "bbb", path: "a.md" },
      { status: "R", oldMode: "100644", newMode: "100644", oldBlob: "ccc", newBlob: "ddd", from: "x.md", path: "y.md" },
    ],
  );
});

// --- the carry -----------------------------------------------------------------------------------------------------------------

const noDocker: RunEnvIo = { exec, onPath: () => false, environment: () => Promise.reject(new Error("no environment here")) };
const nothingPending = (): Promise<Pending> => Promise.resolve({ code: 0, lines: [] });

function project(t: { after(fn: () => void): void }, config = "profiles: [alpha]\n"): string {
  const root = makeProject(tmpDir(t), config);
  for (const [name, yaml] of [["generic", "detect: always\nverifies: nothing\n"], ["alpha", 'detect: ["**/*.sh"]\nscope: [changed]\n']] as const) {
    const dir = path.join(root, ".ai", "profiles", name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "profile.yaml"), yaml);
    fs.writeFileSync(path.join(dir, "verify.sh"), "#!/usr/bin/env bash\nexit 0\n");
  }
  fs.writeFileSync(path.join(root, "a.sh"), "#!/usr/bin/env bash\n# about\necho hi\n");
  fs.writeFileSync(path.join(root, "a.ts"), "// about\nexport const a = 1;\n");
  fs.writeFileSync(path.join(root, "README.md"), "# Title\n");
  return root;
}

interface Run {
  code: number;
  out: string;
  ran: number;
}

async function verify(root: string, args: readonly string[] = [], answer = 0, env: Record<string, string> = {}): Promise<Run> {
  let out = "";
  let ran = 0;
  const code = await cmdVerify({
    ctx: { root, exec, clock: systemClock({}), env: { HOME: root, PATH: process.env["PATH"], ...env }, keys: KEY_LISTS, lib: undefined },
    args,
    stdin: () => Promise.resolve(""),
    out: { out: (x) => (out += x), err: () => {} },
    runEnvIo: noDocker,
    pending: nothingPending,
    // The generic profile skips, as a fallback does; alpha answers what the test asks, and its runs are counted.
    runScript: (script) => {
      const alpha = path.basename(path.dirname(script)) === "alpha";
      if (alpha) ran++;
      return Promise.resolve({ code: alpha ? answer : 2, stdout: Buffer.from(""), stderr: Buffer.alloc(0) });
    },
  });
  return { code, out, ran };
}

const CARRIED = /^verify: carried the green run of \d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ: /;

test("a green run is carried while only markdown and comment lines change, and named", async (t) => {
  const root = project(t);
  const first = await verify(root);
  assert.equal(first.code, 0, first.out);
  assert.equal(first.ran, 1);
  assert.ok(fs.existsSync(recordPath({ root } as never)));

  const same = await verify(root);
  assert.deepEqual([same.code, same.ran], [0, 0]);
  assert.match(same.out, CARRIED);
  assert.match(same.out, /: nothing changed since \(jig verify --rerun runs the checks\)\n$/);

  fs.writeFileSync(path.join(root, "README.md"), "# Title\n\nMore words.\n");
  fs.writeFileSync(path.join(root, "a.sh"), "#!/usr/bin/env bash\n# about, longer\necho hi\n");
  fs.writeFileSync(path.join(root, "a.ts"), "// about\n/** Doc. */\nexport const a = 1;\n");
  fs.writeFileSync(path.join(root, "NEW.md"), "new\n");
  const docs = await verify(root);
  assert.deepEqual([docs.code, docs.ran], [0, 0]);
  assert.match(docs.out, /: since then only docs and comment lines changed: NEW\.md, README\.md, a\.sh, a\.ts \(jig verify --rerun runs the checks\)\n$/);

  // The same change, committed: the tree is what counts, not the commit.
  const env = cleanEnv({ HOME: root });
  proc("git", ["add", "-A"], { cwd: root, env });
  proc("git", ["commit", "-q", "-m", "docs"], { cwd: root, env });
  assert.equal((await verify(root)).ran, 0);
});

test("a project that ignores .ai/runtime, as an installed one does, carries too", async (t) => {
  const root = project(t);
  fs.writeFileSync(path.join(root, ".gitignore"), ".ai/runtime\n.ai/workspace\n");
  assert.equal((await verify(root)).ran, 1);
  assert.ok(fs.existsSync(recordPath({ root } as never)));
  fs.writeFileSync(path.join(root, "README.md"), "changed\n");
  const again = await verify(root);
  assert.deepEqual([again.code, again.ran], [0, 0]);
  assert.match(again.out, /only docs and comment lines changed: README\.md /);
});

test("a code change, a message string, a red run, --rerun, other arguments and CI all run the checks", async (t) => {
  const root = project(t);
  assert.equal((await verify(root)).ran, 1);

  fs.writeFileSync(path.join(root, "a.sh"), "#!/usr/bin/env bash\n# about\necho ho\n");
  assert.equal((await verify(root)).ran, 1);
  assert.equal((await verify(root)).ran, 0);

  fs.writeFileSync(path.join(root, "a.ts"), "// about\nexport const a = \"// no comment\";\n");
  assert.equal((await verify(root)).ran, 1);

  // --rerun runs, and its green run is the record from then on.
  const rerun = await verify(root, ["--rerun"]);
  assert.deepEqual([rerun.code, rerun.ran], [0, 1]);
  assert.equal((await verify(root)).ran, 0);

  // Other arguments are another key; CI never carries.
  assert.equal((await verify(root, ["--profile", "alpha"])).ran, 1);
  assert.equal((await verify(root, [], 0, { CI: "true" })).ran, 1);

  // A red run forgets the green one: the next run checks, even with nothing changed.
  const red = await verify(root, ["--rerun"], 1);
  assert.deepEqual([red.code, red.ran], [1, 1]);
  assert.ok(!fs.existsSync(recordPath({ root } as never)));
  assert.equal((await verify(root)).ran, 1);
});

test("a run that checked nothing is no record; the clone's settings and a profile's files are part of the key", async (t) => {
  const root = project(t);
  // Every profile skipped: exit 0, but nothing was verified.
  const skipped = await verify(root, [], 2);
  assert.equal(skipped.ran, 1);
  assert.ok(!fs.existsSync(recordPath({ root } as never)));

  assert.equal((await verify(root)).ran, 1);
  fs.writeFileSync(path.join(root, ".ai", "config.local.yaml"), "verify.busy_ttl: 1h\n");
  assert.equal((await verify(root)).ran, 1);
  assert.equal((await verify(root)).ran, 0);
  fs.appendFileSync(path.join(root, ".ai", "profiles", "alpha", "verify.sh"), "# changed\n");
  assert.equal((await verify(root)).ran, 1);
});

test("markdown a map names a test for, knowledge included, runs the checks; a record of a lost tree runs them too", async (t) => {
  const root = project(t);
  fs.mkdirSync(path.join(root, ".ai", "verify"), { recursive: true });
  fs.writeFileSync(path.join(root, ".ai", "verify", "alpha.map"), "guide.md tests::\n.ai/knowledge/** tests::\n");
  fs.writeFileSync(path.join(root, "guide.md"), "one\n");
  assert.equal((await verify(root)).ran, 1);
  fs.writeFileSync(path.join(root, "guide.md"), "two\n");
  assert.equal((await verify(root)).ran, 1);

  fs.mkdirSync(path.join(root, ".ai", "knowledge"), { recursive: true });
  fs.writeFileSync(path.join(root, ".ai", "knowledge", "RULES.md"), "---\nid: rules\n---\n");
  assert.equal((await verify(root)).ran, 1);

  const file = recordPath({ root } as never);
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/^tree: [0-9a-f]+/m, `tree: ${"0".repeat(40)}`));
  fs.writeFileSync(path.join(root, "README.md"), "changed\n");
  assert.equal((await verify(root)).ran, 1);
});

test("knowledge no map names a test for is markdown like any other, and carries", async (t) => {
  const root = project(t);
  fs.mkdirSync(path.join(root, ".ai", "verify"), { recursive: true });
  fs.writeFileSync(path.join(root, ".ai", "verify", "alpha.map"), "guide.md tests::\n");
  fs.writeFileSync(path.join(root, "guide.md"), "one\n");
  assert.equal((await verify(root)).ran, 1);
  fs.mkdirSync(path.join(root, ".ai", "knowledge"), { recursive: true });
  fs.writeFileSync(path.join(root, ".ai", "knowledge", "RULES.md"), "---\nid: rules\n---\n");
  const r = await verify(root);
  assert.deepEqual([r.code, r.ran], [0, 0]);
  assert.match(r.out, /only docs and comment lines changed: \.ai\/knowledge\/RULES\.md /);
});

test("a plan and a run of named files neither carry nor write a record", async (t) => {
  const root = project(t);
  await verify(root, ["--files", "a.sh"]);
  assert.ok(!fs.existsSync(recordPath({ root } as never)));
  assert.equal((await verify(root)).ran, 1);
  assert.equal((await verify(root, ["--files", "a.sh"])).ran, 1);
});
