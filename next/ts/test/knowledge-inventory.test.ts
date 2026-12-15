// `jig knowledge inventory`, in-process (tests/knowledge.t.sh: test_inventory_*).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { commitAll, gitIn, jigKnowledge, project, write } from "./knowledge-helpers.ts";

function track(dir: string, rel: string, text = "linked source\n"): void {
  write(dir, rel, text);
  commitAll(dir, `add ${rel}`);
}

async function inventory(dir: string, ...args: string[]): Promise<string> {
  const r = await jigKnowledge(dir, ["inventory", ...args]);
  assert.equal(r.code, 0, r.err);
  return r.out;
}

const row = (label: string, rest: string): string => `${label.padEnd(14)} ${rest}\n`;

test("inventory names tracked root files, groups trees and counts singular and plural", async (t) => {
  const dir = project(t);
  write(dir, "composer.json", "{}");
  write(dir, "src/widget/a.php", "a\n");
  write(dir, "src/widget/b.php", "b\n");
  write(dir, "src/other/c.php", "c\n");
  write(dir, "lib/only.php", "d\n");
  commitAll(dir);
  write(dir, "package.json", "{}");
  const out = await inventory(dir);
  assert.ok(out.includes(row("root:", "composer.json")));
  assert.ok(out.includes("root:          README.md\n") || !fs.existsSync(path.join(dir, "README.md")));
  assert.ok(!out.includes("package.json"));
  assert.ok(out.includes(row("tree:", "src  (3 files)")));
  assert.ok(out.includes(row("tree:", "lib  (1 file)")));
});

test("inventory --scope restricts and prefixes the labels", async (t) => {
  const dir = project(t);
  write(dir, "scripts/top.sh", "x\n");
  write(dir, "scripts/lib/a.sh", "y\n");
  write(dir, "scripts/lib/b.sh", "z\n");
  write(dir, "other/file.sh", "w\n");
  commitAll(dir);
  const out = await inventory(dir, "--scope", "scripts/");
  assert.ok(out.includes(row("root:", "scripts/top.sh")));
  assert.ok(out.includes(row("tree:", "scripts/lib  (2 files)")));
  assert.ok(!out.includes("other"));
});

test("inventory refuses a bad scope and unknown arguments", async (t) => {
  const dir = project(t);
  const err = async (...a: string[]): Promise<string> => {
    const r = await jigKnowledge(dir, ["inventory", ...a]);
    assert.equal(r.code, 1);
    return r.err;
  };
  assert.equal(await err("--scope", "/etc"), "jig: error: knowledge inventory: --scope must be repository-relative: /etc\n");
  assert.equal(await err("--scope", "../escape"), "jig: error: knowledge inventory: --scope may not contain '..': ../escape\n");
  assert.equal(await err("--scope", "sc ripts"), "jig: error: knowledge inventory: invalid --scope 'sc ripts': expected [A-Za-z0-9._/-]\n");
  assert.match(await err("--scope", "a;b"), /invalid --scope/);
  assert.equal(await err("--scope", "does/not/exist"), "jig: error: knowledge inventory: no such directory: does/not/exist\n");
  assert.equal(await err("--scope"), "jig: error: knowledge inventory: --scope requires a value\n");
  assert.equal(await err("--bogus"), "jig: error: knowledge inventory: unknown argument: --bogus\n");
});

test("inventory reports instruction files by state, and the stub that links one", async (t) => {
  const dir = project(t);
  write(dir, ".cursorrules", "# rules\n");
  write(dir, ".cursor/rules/a.mdc", "x\n");
  write(dir, ".github/copilot-instructions.md", "x\n");
  write(dir, "sub/GEMINI.md", "x\n");
  write(dir, "NOTES.md", "x\n");
  write(dir, "CLAUDE.md", "Use black.\n");
  write(dir, "AGENTS.md", "agents\n");
  gitIn(dir, ["add", ".cursor", ".github", "sub", "NOTES.md", "CLAUDE.md", "AGENTS.md"]);
  gitIn(dir, ["commit", "-q", "-m", "x"]);
  write(
    dir,
    ".ai/knowledge/sources/claude-md.md",
    "---\nid: convention-claude-md\ntype: convention\nstatus: proposed\nsource: CLAUDE.md\nsummary: S.\ndomains: [x]\n---\n",
  );
  const out = await inventory(dir);
  assert.ok(out.includes(row("instructions:", ".cursorrules  (untracked)")));
  assert.ok(out.includes(row("instructions:", ".cursor/rules/a.mdc")));
  assert.ok(out.includes(row("instructions:", ".github/copilot-instructions.md")));
  assert.ok(out.includes(row("instructions:", "sub/GEMINI.md")));
  assert.ok(out.includes(row("instructions:", "CLAUDE.md  (linked by convention-claude-md)")));
  assert.ok(out.includes(row("instructions:", "AGENTS.md")));
  assert.ok(!out.includes("AGENTS.md  (linked by"));
  assert.ok(!out.includes("instructions:  NOTES.md"));
});

test("inventory doc lines: state, byte size, linking stub, symlinks, tabs, non-ASCII, exclusions", async (t) => {
  const dir = project(t);
  write(dir, "docs/tracked.md", "abc\n");
  write(dir, "docs/правила.md", "0123456789");
  // Windows has no file name with a tab in it.
  if (process.platform !== "win32") write(dir, "docs/a\tb.md", "x\n");
  write(dir, "docs/readme.txt", "x\n");
  write(dir, "notes/keep.md", "k\n");
  write(dir, "sub/CLAUDE.local.md", "mine\n");
  write(dir, ".gitignore", "notes/ignored.md\nnode_modules/\nsub/CLAUDE.local.md\n");
  fs.symlinkSync("../README.md", path.join(dir, "docs/link.md"));
  commitAll(dir);
  write(dir, "TODO-rules.md", "01234");
  write(dir, "notes/ignored.md", "0123456789ab");
  write(dir, "node_modules/pkg/index.md", "# x\n");
  write(dir, ".ai/notes/readme.md", "x\n");
  write(
    dir,
    ".ai/knowledge/sources/policy.md",
    "---\nid: convention-policy\ntype: convention\nstatus: proposed\nsource: docs/tracked.md\nsummary: S.\ndomains: [x]\n---\n",
  );
  const out = await inventory(dir);
  assert.ok(out.includes(row("doc:", "docs/tracked.md  (tracked, 4 bytes, linked by convention-policy)")));
  assert.ok(out.includes(row("doc:", "TODO-rules.md  (untracked, 5 bytes)")));
  assert.ok(out.includes(row("doc:", "notes/ignored.md  (ignored, 12 bytes)")));
  assert.ok(out.includes(row("doc:", "docs/правила.md  (tracked, 10 bytes)")));
  assert.ok(out.includes(row("doc:", "docs/link.md  (tracked)")));
  assert.ok(out.includes(row("skipped:", "node_modules/  (ignored directory, not inspected)")));
  assert.ok(!out.includes("node_modules/pkg"));
  assert.ok(!out.includes("a\tb.md"));
  assert.ok(!out.includes("readme.txt"));
  assert.ok(!out.includes("CLAUDE.local.md"));
  assert.ok(!out.includes("readme.md"));
  assert.ok(!out.includes("\\320"));
});

test("inventory --scope limits doc lines to the directory", async (t) => {
  const dir = project(t);
  track(dir, "scoped/docs/a.md");
  track(dir, "outside/b.md");
  const out = await inventory(dir, "--scope", "scoped");
  assert.ok(out.includes("doc:           scoped/docs/a.md"));
  assert.ok(!out.includes("outside/b.md"));
});

test("inventory skips the framework's reader agent files and nothing else of the agents directories", async (t) => {
  const dir = project(t);
  write(dir, ".claude/agents/jig-reviewer.md", "reader\n");
  write(dir, ".codex/agents/jig-reviewer.toml", "reader\n");
  write(dir, ".claude/agents/mine.md", "mine\n");
  commitAll(dir);
  const out = await inventory(dir);
  assert.ok(!out.includes("jig-reviewer"));
  assert.ok(out.includes(row("doc:", ".claude/agents/mine.md  (tracked, 5 bytes)")));
});
