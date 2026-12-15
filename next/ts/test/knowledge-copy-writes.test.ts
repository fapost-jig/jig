// `jig knowledge new --copy`: the document it writes, in-process (moved from v0.51.2 tests/knowledge.t.sh, task
// bash-tests-to-ts-4: test_new_copy_creates_*, _leaves_the_original_*, _strips_foreign_frontmatter_*, _works_for_a_gitignored_file,
// _passes_knowledge_check_with_domains, _not_resolved_by_context_until_accepted).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { commitAll, jigKnowledge, project, read, write } from "./knowledge-helpers.ts";
import { jig } from "./task-helpers.ts";

test("new --copy writes a proposed document with the file's body under the template's frontmatter, and leaves the original alone", async (t) => {
  const dir = project(t);
  const original = "# House Style\n\nAlways write tests first.\n";
  write(dir, "docs/house-style.md", original);
  const r = await jigKnowledge(dir, ["new", "convention", "house-style", "--copy", "docs/house-style.md", "--domains", "a"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, "copied docs/house-style.md -> .ai/knowledge/conventions/house-style.md (proposed)\n");
  assert.ok(
    r.err.endsWith("jig: the original docs/house-style.md stays where it is; another tool may still load it, and jig never deletes it\n"),
    r.err,
  );
  const text = read(dir, ".ai/knowledge/conventions/house-style.md");
  assert.match(text, /^id: convention-house-style$/m);
  assert.match(text, /^type: convention$/m);
  assert.match(text, /^status: proposed$/m);
  assert.ok(text.endsWith(`---\n\n${original}`), text);
  assert.ok(!text.includes("<!-- A stable engineering practice"), "the template's own body is gone");
  assert.equal(read(dir, "docs/house-style.md"), original);
});

test("new --copy removes another tool's frontmatter, shows it on stderr, and makes a .md document of an .mdc file", async (t) => {
  const dir = project(t);
  write(dir, "docs/cursor-rule.mdc", '---\ndescription: Cursor rule\nglobs: "**/*.ts"\n---\n# TypeScript Style\n\nPrefer const over let.\n');
  const r = await jigKnowledge(dir, ["new", "convention", "ts-style", "--copy", "docs/cursor-rule.mdc", "--domains", "a"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.err.includes('removed frontmatter:\n---\ndescription: Cursor rule\nglobs: "**/*.ts"\n---\n'), r.err);
  const text = read(dir, ".ai/knowledge/conventions/ts-style.md");
  assert.ok(text.endsWith("# TypeScript Style\n\nPrefer const over let.\n"), text);
  assert.ok(!text.includes("description: Cursor rule"));
  assert.ok(fs.existsSync(path.join(dir, "docs/cursor-rule.mdc")));
});

test("new --copy copies a file git ignores", async (t) => {
  const dir = project(t);
  write(dir, ".gitignore", "docs/ignored.md\n");
  commitAll(dir, "ignore docs/ignored.md");
  write(dir, "docs/ignored.md", "# Ignored Rule\n\nStay off main.\n");
  const r = await jigKnowledge(dir, ["new", "convention", "ignored-rule", "--copy", "docs/ignored.md", "--domains", "a"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, "copied docs/ignored.md -> .ai/knowledge/conventions/ignored-rule.md (proposed)\n");
  assert.ok(read(dir, ".ai/knowledge/conventions/ignored-rule.md").includes("Stay off main."));
});

test("a copied document passes knowledge check, and context resolves it only once a human accepts it", async (t) => {
  const dir = project(t);
  write(dir, "docs/house-rule.md", "# House Rule\n\nAlways review before merge.\n");
  const made = await jigKnowledge(dir, ["new", "convention", "house-rule", "--copy", "docs/house-rule.md", "--domains", "core"]);
  assert.equal(made.code, 0, made.err);
  const check = await jigKnowledge(dir, ["check"]);
  assert.equal(check.code, 0, check.out + check.err);
  assert.ok(check.out.includes("0 failures"), check.out);
  const resolve = ["context", "resolve", "--no-task", "--domains", "core", "--catalog"];
  const before = await jig(dir, resolve);
  assert.equal(before.code, 0, before.err);
  assert.ok(!before.out.includes(".ai/knowledge/conventions/house-rule.md"), before.out);
  const accepted = await jig(dir, ["knowledge", "accept", "convention-house-rule"]);
  assert.equal(accepted.code, 0, accepted.err);
  const after = await jig(dir, resolve);
  assert.equal(after.code, 0, after.err);
  assert.ok(after.out.includes("catalog:   .ai/knowledge/conventions/house-rule.md"), after.out);
});
