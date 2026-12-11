// What the v0.51.2 scenarios of `knowledge inventory` and `knowledge changed` hold that no other test of the port does
// (task bash-tests-to-ts-4, from tests/knowledge.t.sh: test_inventory_never_lists_claude_local_md_*,
// test_knowledge_changed_reports_a_renamed_source_as_deleted, _counts_a_source_once_when_both_layers_see_it,
// _does_not_report_a_tracked_file_that_is_nobodys_source, _ignores_a_superseded_stub_source). It sits among the knowledge-copy
// files only because the files this task adds for knowledge.t.sh are named after what they hold at their largest.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { rev } from "./fixture-helpers.ts";
import { commitAll, gitIn, jigKnowledge, project, read, write } from "./knowledge-helpers.ts";

/** A tracked file, and a proposed stub linking it, at `type`. */
async function linked(dir: string, rel: string, type: string, slug: string): Promise<void> {
  const r = await jigKnowledge(dir, ["new", type, slug, "--source", rel, "--proposed", "--domains", "a"]);
  assert.equal(r.code, 0, r.err);
}

async function changed(dir: string, base: string): Promise<string> {
  const r = await jigKnowledge(dir, ["changed", "--base", base]);
  assert.equal(r.code, 0, r.err);
  return r.out;
}

test("inventory never gives CLAUDE.local.md a doc or instructions line, untracked or ignored, at the root or deeper", async (t) => {
  const dir = project(t);
  write(dir, "sub/keep.md", "k\n");
  write(dir, ".gitignore", "sub/CLAUDE.local.md\n");
  commitAll(dir, "track sub/keep.md");
  write(dir, "CLAUDE.local.md", "# mine\n");
  write(dir, "sub/CLAUDE.local.md", "# mine too\n");
  write(dir, "other/claude.LOCAL.md", "# mine three\n");
  const r = await jigKnowledge(dir, ["inventory"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes("doc:           sub/keep.md  (tracked, 2 bytes)\n"), r.out);
  assert.ok(!r.out.toLowerCase().includes("claude.local.md"), r.out);
  assert.ok(!/instructions:/.test(r.out), r.out);
});

test("changed: a source that moved reads as deleted, never as the file it moved to", async (t) => {
  const dir = project(t);
  write(dir, "docs/old.md", "linked source\n");
  commitAll(dir, "add docs/old.md");
  const base = rev(dir, "HEAD");
  await linked(dir, "docs/old.md", "convention", "old");
  gitIn(dir, ["mv", "docs/old.md", "docs/renamed.md"]);
  const out = await changed(dir, base);
  assert.ok(out.includes("deleted    docs/old.md  (source of convention-old)\n"), out);
  assert.ok(!out.includes("docs/renamed.md"), out);
  assert.ok(out.endsWith(", 1 source edits\n"), out);
});

test("changed: a source removed from the index but kept on disk is one deleted edit, not also a created one", async (t) => {
  const dir = project(t);
  write(dir, "docs/x.md", "linked source\n");
  commitAll(dir, "add docs/x.md");
  const base = rev(dir, "HEAD");
  await linked(dir, "docs/x.md", "convention", "x");
  gitIn(dir, ["rm", "-q", "--cached", "docs/x.md"]);
  assert.equal(read(dir, "docs/x.md"), "linked source\n");
  const out = await changed(dir, base);
  assert.ok(out.includes("deleted    docs/x.md  (source of convention-x)\n"), out);
  assert.ok(!out.includes("created    docs/x.md"), out);
  assert.ok(out.endsWith(", 1 source edits\n"), out);
});

test("changed: an edited file nobody links is not a source edit, and a superseded stub's source is not watched", async (t) => {
  const dir = project(t);
  write(dir, "docs/unrelated.md", "line one\n");
  write(dir, "docs/adr/0010-old.md", "linked source\n");
  commitAll(dir, "add the files");
  const base = rev(dir, "HEAD");
  await linked(dir, "docs/adr/0010-old.md", "adr", "old");
  const stub = ".ai/knowledge/sources/old.md";
  write(dir, stub, read(dir, stub).replace(/^status: proposed$/m, "status: superseded"));
  fs.appendFileSync(path.join(dir, "docs/unrelated.md"), "line two\n");
  fs.appendFileSync(path.join(dir, "docs/adr/0010-old.md"), "edit\n");
  const out = await changed(dir, base);
  assert.ok(!out.includes("docs/unrelated.md"), out);
  assert.ok(!out.includes("docs/adr/0010-old.md"), out);
  assert.ok(out.endsWith(", 0 source edits\n"), out);
});
