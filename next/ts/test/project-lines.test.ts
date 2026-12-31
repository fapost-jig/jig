// The lines of templates/gitignore and templates/gitattributes (core/install/project-lines.ts; convention-test-layers, layers 1
// and 2): which of them a project lacks, as git answers, and what `jig init` appends to a project's file.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { PROJECT_LINES, UNNAMED_LINES, linesToAppend, missingLines, missingProjectLines } from "../src/core/install/project-lines.ts";
import type { LineFacts } from "../src/core/install/project-lines.ts";
import { coreCtx, git, repoOnce, writeFile } from "./kit.ts";
import type { CoreCtxOpts, TestCtx } from "./kit.ts";
import { repoRoot, tmpDir } from "./helpers.ts";

const BOTH = ["claude", "codex"];
const IGNORE = [".ai/workspace", ".ai/runtime", ".ai/config.local.yaml", ".claude/worktrees/"];
const ATTRIBUTES = [
  ".ai/manifest text eol=lf",
  ".ai/scripts/** text eol=lf",
  ".ai/profiles/** text eol=lf",
  ".ai/templates/** text eol=lf",
  ".claude/skills/** text eol=lf",
  ".codex/skills/** text eol=lf",
];

// --- what `init` appends ---------------------------------------------------------------------------------------------

const TEMPLATE = "# a comment\n.ai/workspace\n\n.ai/runtime\n";

test("init appends after a last line with no line end, adds nothing where all is there, and keeps a CRLF file CRLF", () => {
  const rows: ReadonlyArray<readonly [string, string]> = [
    ["", ".ai/workspace\n.ai/runtime\n"],
    ["node_modules/\n", ".ai/workspace\n.ai/runtime\n"],
    ["node_modules/", "\n.ai/workspace\n.ai/runtime\n"],
    ["node_modules/\n.ai/runtime", "\n.ai/workspace\n"],
    [".ai/workspace\n.ai/runtime", ""],
    [".ai/workspace\r\n.ai/runtime\r\n", ""],
    ["a\r\n.ai/runtime\r\n", ".ai/workspace\r\n"],
    ["a\r\nb", "\r\n.ai/workspace\r\n.ai/runtime\r\n"],
  ];
  for (const [current, added] of rows) assert.equal(linesToAppend(current, TEMPLATE), added, JSON.stringify(current));
  const once = "a\r\nb";
  assert.equal(linesToAppend(once + linesToAppend(once, TEMPLATE), TEMPLATE), "", "a second run adds nothing");
});

// --- the decision, on data -------------------------------------------------------------------------------------------

/** Nothing covered: every probe answered "not ignored", every attribute unspecified. */
function facts(o: Partial<LineFacts> = {}): LineFacts {
  return {
    ignored: new Map(PROJECT_LINES.filter((r) => r.file === ".gitignore").map((r) => [r.probe, false])),
    attributes: new Map(PROJECT_LINES.filter((r) => r.file === ".gitattributes").map((r) => [r.probe, { text: "unspecified", eol: "unspecified" }])),
    ignoreText: "",
    attributesText: "",
    adapters: BOTH,
    link: false,
    ...o,
  };
}

test("a project with nothing covered is named every line; a commented line or a negation is its answer", () => {
  assert.deepEqual(missingLines(facts()), { ignore: IGNORE, attributes: ATTRIBUTES });
  for (const answer of ["# .claude/worktrees/", "#.claude/worktrees/\r", "!.claude/worktrees", "# .claude/worktrees", "# /.claude/worktrees/", ".claude/worktrees/"]) {
    assert.deepEqual(missingLines(facts({ ignoreText: `a\n${answer}\nb\n` })).ignore, IGNORE.slice(0, 3), JSON.stringify(answer));
  }
  assert.deepEqual(missingLines(facts({ ignoreText: "# .ai/workspace/\r\n" })).ignore, IGNORE.slice(1));
  assert.deepEqual(missingLines(facts({ attributesText: "#  .ai/manifest   text  eol=lf\r\n" })).attributes, ATTRIBUTES.slice(1));
  // Words after the rule make the line another one: it has to stand alone.
  assert.deepEqual(missingLines(facts({ ignoreText: "# .claude/worktrees/ is ours\n" })).ignore, IGNORE);
});

test("a disabled adapter's lines are not asked for, link mode asks for no attribute, and a probe git did not answer is silent", () => {
  assert.deepEqual(missingLines(facts({ adapters: ["codex"] })), { ignore: IGNORE.slice(0, 3), attributes: ATTRIBUTES.filter((l) => !l.startsWith(".claude/")) });
  assert.deepEqual(missingLines(facts({ link: true })), { ignore: IGNORE, attributes: [] });
  assert.deepEqual(missingLines(facts({ ignored: new Map([[".ai/runtime/x", false]]), attributes: new Map() })), { ignore: [".ai/runtime"], attributes: [] });
});

test("every line of the two templates is asked about or named as left unasked", () => {
  for (const file of [".gitignore", ".gitattributes"] as const) {
    const template = fs.readFileSync(path.join(repoRoot, "templates", file.slice(1)), "utf8").split("\n").map((l) => l.trim()).filter((l) => l !== "" && !l.startsWith("#"));
    const known = PROJECT_LINES.filter((r) => r.file === file).map((r) => r.line);
    const unnamed = file === ".gitignore" ? Object.keys(UNNAMED_LINES) : [];
    assert.deepEqual([...known, ...unnamed].sort(), [...template].sort(), file);
  }
});

// --- git's answers ---------------------------------------------------------------------------------------------------

const repo = repoOnce("project-lines", (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  // This machine's own ignore and attributes files must not answer for the project.
  git(dir, "config", "core.excludesFile", "no-such-excludes");
  git(dir, "config", "core.attributesFile", "no-such-attributes");
  return dir;
});

async function asked(dir: string, o: CoreCtxOpts & { link?: boolean } = {}): Promise<{ missing: { ignore: readonly string[]; attributes: readonly string[] }; calls: string[] }> {
  const ctx = coreCtx(dir, o);
  const missing = await missingProjectLines(ctx, { adapters: BOTH, link: o.link === true });
  return { missing, calls: ctx.gitCalls.map((c) => /check-(ignore|attr)/.exec(c)?.[0] ?? c) };
}

test("git answers for a wider rule, a CRLF file, a trailing slash, info/exclude and the old attribute lines", async (t) => {
  const dir = repo(t);
  assert.deepEqual((await asked(dir)).missing, { ignore: IGNORE, attributes: ATTRIBUTES });

  writeFile(dir, ".gitignore", "node_modules/\r\n.ai/\r\n");
  writeFile(dir, ".gitattributes", ".ai/scripts/** text eol=lf\r\n.ai/profiles/**/*.sh text eol=lf\r\n.claude/** -text");
  const second = await asked(dir);
  assert.deepEqual(second.missing, { ignore: [".claude/worktrees/"], attributes: [".ai/manifest text eol=lf", ".ai/profiles/** text eol=lf", ".ai/templates/** text eol=lf", ".codex/skills/** text eol=lf"] });
  assert.deepEqual(second.calls, ["check-ignore", "check-attr"]);

  writeFile(dir, ".gitignore", ".ai/workspace/\n.ai/runtime/\n.ai/config.local.yaml\n");
  writeFile(dir, ".git/info/exclude", ".claude/worktrees/\n");
  writeFile(dir, ".gitattributes", "* text eol=lf\n");
  assert.deepEqual((await asked(dir)).missing, { ignore: [], attributes: [] });

  const linked = await asked(dir, { link: true });
  assert.deepEqual(linked.calls, ["check-ignore"]);
});

test("a git that fails says nothing about what it could not answer", async (t) => {
  const dir = repo(t);
  const noAttr: CoreCtxOpts["wrapExec"] = (inner) => (cmd, args, o) =>
    args.includes("check-attr") ? Promise.resolve({ code: 128, stdout: Buffer.alloc(0), stderr: Buffer.from("fatal: no\n") }) : inner(cmd, args, o);
  assert.deepEqual((await asked(dir, { wrapExec: noAttr })).missing, { ignore: IGNORE, attributes: [] });

  const plain = tmpDir(t);
  assert.deepEqual((await asked(plain)).missing, { ignore: [], attributes: [] });
});

/** Whether this machine lets a symbolic link be made (Windows without the privilege does not). */
function linked(t: TestCtx, dir: string, rel: string): boolean {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  try {
    fs.symlinkSync(tmpDir(t), path.join(dir, rel), "dir");
    return true;
  } catch {
    return false;
  }
}

test("a symbolic link where a directory would be silences that line alone", async (t) => {
  const dir = repo(t);
  if (!linked(t, dir, ".ai/workspace")) return t.skip("symbolic links cannot be made here");
  assert.deepEqual((await asked(dir)).missing.ignore, IGNORE.slice(1));
});
