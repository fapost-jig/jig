// `jig knowledge new --source`, in-process: a stub that links a tracked file instead of copying it (ADR-0036), and every
// source the command refuses before it writes anything. Moved from v0.51.2 tests/knowledge.t.sh (task bash-tests-to-ts-4):
// test_new_source_*.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { noSymlinks, track, windowsLinkCheck } from "./fixture-helpers.ts";
import { commitAll, jigKnowledge, project, read, write } from "./knowledge-helpers.ts";

const STUBS = ".ai/knowledge/sources";

test("new --source: a convention stub has the frontmatter and the link body, prints its path, and passes the check", windowsLinkCheck, async (t) => {
  const dir = project(t);
  track(dir, "docs/coding-style.md");
  const r = await jigKnowledge(dir, ["new", "convention", "coding-style", "--source", "docs/coding-style.md", "--proposed", "--domains", "a"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, `${STUBS}/coding-style.md\n`);
  const content = read(dir, `${STUBS}/coding-style.md`);
  for (const line of ["id: convention-coding-style", "type: convention", "status: proposed", "source: docs/coding-style.md"]) {
    assert.ok(content.split("\n").includes(line), line);
  }
  assert.ok(content.includes("Linked source: [docs/coding-style.md](../../../docs/coding-style.md)"));
  const check = await jigKnowledge(dir, ["check"]);
  assert.equal(check.code, 0);
  assert.match(check.out, /0 failures/);
});

test("new --source: an adr stub lives under sources/, keeps the team's own number in the slug and has no date", windowsLinkCheck, async (t) => {
  const dir = project(t);
  track(dir, "docs/adr/0003-use-postgres.md");
  const r = await jigKnowledge(dir, ["new", "adr", "0003-use-postgres", "--source", "docs/adr/0003-use-postgres.md", "--proposed", "--domains", "a"]);
  assert.equal(r.code, 0, r.err);
  // Under sources/, never under adr/: the team's number is not the NNNN- prefix a Jig ADR would claim.
  assert.equal(r.out, `${STUBS}/0003-use-postgres.md\n`);
  const content = read(dir, `${STUBS}/0003-use-postgres.md`);
  assert.ok(content.split("\n").includes("id: adr-0003-use-postgres"));
  assert.ok(content.split("\n").includes("type: adr"));
  assert.ok(!content.includes("date:"));
  assert.equal(fs.existsSync(path.join(dir, ".ai/knowledge/adr")), false);
  const check = await jigKnowledge(dir, ["check"]);
  assert.equal(check.code, 0);
  assert.match(check.out, /0 failures/);
});

test("new --source accepts a tracked file whose name is not ASCII", windowsLinkCheck, async (t) => {
  const dir = project(t);
  track(dir, "docs/правила.md");
  const r = await jigKnowledge(dir, ["new", "convention", "rules", "--source", "docs/правила.md", "--proposed", "--domains", "a"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, `${STUBS}/rules.md\n`);
  assert.ok(read(dir, `${STUBS}/rules.md`).split("\n").includes("source: docs/правила.md"));
  const check = await jigKnowledge(dir, ["check"]);
  assert.equal(check.code, 0);
  assert.match(check.out, /0 failures/);
});

test("new --source links adr, convention or feature documents, not a domain, a glossary or a rule", async (t) => {
  const dir = project(t);
  track(dir, "docs/coding-style.md");
  for (const type of ["domain", "glossary", "rule"]) {
    const r = await jigKnowledge(dir, ["new", type, "coding-style", "--source", "docs/coding-style.md", "--proposed"]);
    assert.equal(r.code, 1, type);
    assert.equal(r.err, `jig: error: knowledge new: --source links adr, convention or feature documents, not: ${type}\n`);
  }
  assert.equal(fs.existsSync(path.join(dir, STUBS)), false);
  assert.equal(fs.existsSync(path.join(dir, ".ai/knowledge/domains")), false);
});

describe("new --source refuses a path before anything is created", () => {
  let dir = "";
  // The project is built once for the suite: every case only reads it, and a refusal creates nothing.
  const cleanups: (() => void)[] = [];
  after(() => cleanups.forEach((fn) => fn()));
  before(() => {
    dir = project({ after: (fn) => void cleanups.push(fn) });
    write(dir, "Mixed/a.md", "x\n");
    write(dir, "docs/sub/inner.md", "x\n");
    write(dir, "docs/gone.md", "x\n");
    commitAll(dir);
    // Deleted from the work tree, still in the index.
    fs.rmSync(path.join(dir, "docs/gone.md"));
    write(dir, "docs/untracked.md", "x\n");
  });

  async function refused(src: string): Promise<string> {
    const r = await jigKnowledge(dir, ["new", "convention", "stub", "--source", src, "--proposed", "--domains", "a"]);
    assert.equal(r.code, 1, `source: ${src}`);
    assert.equal(fs.existsSync(path.join(dir, STUBS, "stub.md")), false, `source: ${src}`);
    return r.err;
  }
  const invalid = (src: string, why: string): string => `jig: error: knowledge new: invalid --source '${src}': ${why}\n`;
  const notTracked = (src: string): string =>
    `jig: error: knowledge new: --source is not a regular file git tracks with this exact case (symlinks are refused): ${src}\n`;

  test("an absolute path, a dot segment and a double slash", async () => {
    assert.equal(await refused("/docs/coding-style.md"), invalid("/docs/coding-style.md", "must be repository-relative"));
    for (const src of ["docs/../coding-style.md", "docs/./coding-style.md", "docs//coding-style.md"]) {
      assert.equal(await refused(src), invalid(src, "must be a plain file path without dot segments"));
    }
  });

  test("a path inside .ai/", async () => {
    assert.equal(await refused(".ai/notes.md"), invalid(".ai/notes.md", "may not point inside .ai/"));
  });

  test("a character that would break the link or the frontmatter", async () => {
    const why = "may not contain '#', '\"', a backslash, brackets, parentheses, a tab or a newline";
    for (const src of ["docs/a#b.md", 'docs/a"b.md', "docs/a(b).md", "docs/a[b].md", "docs/a\\b.md", "docs/a\tb.md"]) {
      assert.equal(await refused(src), invalid(src, why));
    }
  });

  test("CLAUDE.local.md, in any case and in any directory", async () => {
    for (const src of ["CLAUDE.local.md", "docs/claude.local.md"]) assert.equal(await refused(src), invalid(src, "CLAUDE.local.md is never linked"));
  });

  test("an untracked file, the wrong case of a tracked path, a directory, and a file deleted but still indexed", async () => {
    // The case is compared as a plain string against `git ls-files`, not as a path on disk: on a case-insensitive file
    // system `mixed/a.md` and `Mixed/a.md` are one file, and only the string comparison tells them apart.
    for (const src of ["docs/untracked.md", "mixed/a.md", "docs/sub", "docs/gone.md"]) assert.equal(await refused(src), notTracked(src));
  });

  test("a tracked symlink", noSymlinks, async () => {
    // `-f` follows a symlink, so `docs/link.md -> ../README.md` is a well-formed path to a file, just not the file git
    // tracks at that path.
    write(dir, "README.md", "readme\n");
    fs.symlinkSync("../README.md", path.join(dir, "docs/link.md"));
    commitAll(dir, "add symlink");
    assert.equal(await refused("docs/link.md"), notTracked("docs/link.md"));
  });
});
