// `jig task receipt <id> --since-review [--format paths]`: what the task's own change did since its receipt was written, the
// interdiff a re-review reads, and how wide that re-review is. Moved from tests/task.t.sh (task bash-tests-to-ts-3). The
// behaviour rests on adr-20261019-a-re-review-reads-what-changed-since-review (narrow: the diff since the receipt, full: when
// the design or the knowledge the review relied on moved) and adr-20261029-a-global-knowledge-edit-narrows-a-re-review (an edit
// of a global document narrows the re-review and is shown as its own diff). Each scenario runs the command in-process in a
// project of real git history; a fixture shared by several is mutated step by step, and a receipt rewritten for a case is
// restored before the next.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { git, jigTask, ok, writeFile } from "./task-helpers.ts";
import { RECEIPT, WORK_CONVENTION, append, baseMoves, receiptText, reviewed } from "./task-receipt-helpers.ts";

const since = (dir: string, ...extra: string[]) => jigTask(dir, ["receipt", "T-1", "--since-review", ...extra]);

/** Run `--since-review` against a receipt rewritten by `edit`, then put the receipt back. */
async function withReceipt(dir: string, edit: (text: string) => string, ...extra: string[]): ReturnType<typeof since> {
  const original = receiptText(dir);
  writeFile(dir, RECEIPT, edit(original));
  try {
    return await since(dir, ...extra);
  } finally {
    writeFile(dir, RECEIPT, original);
  }
}

test("a re-review of a current receipt is none; narrow reads the task's own change since, with a base merge and the ledger left out", async (t) => {
  const dir = await reviewed(t);
  // Current: none, on stdout for a report and on stderr for paths.
  let r = await since(dir);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, "re-review: none — the receipt is current\n");
  r = await since(dir, "--format", "paths");
  assert.equal(r.code, 0);
  assert.equal(r.out, "");
  assert.match(r.err, /re-review: none/);

  // A ledger-only change is narrow with no path to read.
  await ok(dir, ["task", "finding", "add", "T-1", "--severity", "P2", "--where", "-", "--summary", "minor"]);
  await ok(dir, ["task", "receipt", "T-1", "--stage", "review"]);
  await ok(dir, ["task", "finding", "set", "T-1", "F1", "fixed"]);
  r = await since(dir);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /re-review: narrow \(findings\)/);
  assert.match(r.out, /changed since review: 0 paths/);
  assert.ok(!r.out.includes("diff --git"), r.out);

  // The approved design changed since the review: the re-review is full.
  writeFile(dir, ".ai/workspace/tasks/T-1/design.md", "# design v1\n");
  await ok(dir, ["task", "receipt", "T-1", "--stage", "review"]);
  writeFile(dir, ".ai/workspace/tasks/T-1/design.md", "# design v2\n");
  r = await since(dir);
  assert.equal(r.code, 1);
  assert.match(r.out, /re-review: full — the approved design changed since the review/);
  await ok(dir, ["task", "receipt", "T-1", "--stage", "review"]);

  // What a merge of the base brought in is not the task's change.
  baseMoves(dir, () => writeFile(dir, "other.txt", "someone else\n"), "unrelated change on the base");
  assert.ok(fs.existsSync(path.join(dir, "other.txt")));
  writeFile(dir, "work.txt", "two\n");
  r = await since(dir);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /re-review: narrow \(diff\)/);
  assert.match(r.out, /changed since review: 1 paths/);
  assert.match(r.out, /diff --git a\/work\.txt b\/work\.txt/);
  assert.match(r.out, /^-one$/m);
  assert.match(r.out, /^\+two$/m);
  assert.ok(!r.out.includes("steady.txt") && !r.out.includes("other.txt"), r.out);

  // A new untracked file counts, and `--format paths` prints only the paths, sorted.
  writeFile(dir, "added.txt", "fresh\n");
  r = await since(dir);
  assert.match(r.out, /changed since review: 2 paths/);
  assert.match(r.out, /added\.txt/);
  assert.match(r.out, /^\+fresh$/m);
  r = await since(dir, "--format", "paths");
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, "added.txt\nwork.txt\n");

  // A receipt that cannot be read against the tree makes the re-review full, in the stream its format uses.
  const full = async (edit: (s: string) => string, message: RegExp): Promise<void> => {
    const f = await withReceipt(dir, edit);
    assert.equal(f.code, 1, f.out);
    assert.match(f.out, message);
  };
  await full((s) => s.replace(/^diff:.*\n/m, ""), /re-review: full — the receipt predates the task's own diff/);
  await full((s) => s.replace(/^merge_base:.*\n/m, ""), /re-review: full — /);
  await full((s) => s.replace(/^merge_base:.*$/m, "merge_base: "), /re-review: full — /);
  await full((s) => s.replace(/^tree:.*$/m, `tree: ${"0".repeat(39)}1`), /re-review: full — /);
  const p = await withReceipt(dir, (s) => s.replace(/^diff:.*\n/m, ""), "--format", "paths");
  assert.equal(p.code, 1);
  assert.equal(p.out, "");
  assert.match(p.err, /re-review: full — the receipt predates/);

  // No receipt at all, and a branch that is checked out nowhere.
  const original = receiptText(dir);
  fs.rmSync(path.join(dir, RECEIPT));
  r = await since(dir);
  assert.equal(r.code, 1);
  assert.match(r.out, /re-review: full — /);
  r = await since(dir, "--format", "paths");
  assert.equal(r.code, 1);
  assert.equal(r.out, "");
  assert.match(r.err, /re-review: full — /);
  writeFile(dir, RECEIPT, original);
  fs.rmSync(path.join(dir, "added.txt"));
  git(dir, "checkout", "--", "work.txt");
  git(dir, "checkout", "-q", "main");
  r = await since(dir);
  assert.equal(r.code, 1);
  assert.match(r.out, /re-review: full — /);
});

test("the receipt lists the documents the review read, each by the hash of its content, which stays stored", async (t) => {
  const dir = await reviewed(t, { convention: true });
  const docs = receiptText(dir)
    .split("\n")
    .filter((l) => l.startsWith("context_doc: "))
    .map((l) => l.slice("context_doc: ".length));
  const rules = docs.find((d) => d.startsWith(".ai/knowledge/RULES.md ")) as string;
  assert.ok(rules !== undefined, docs.join("\n"));
  assert.ok(docs.some((d) => d.startsWith(".ai/knowledge/rule-work.md ")), docs.join("\n"));
  const hash = rules.split(" ")[1] as string;
  assert.equal(hash, git(dir, "hash-object", "--no-filters", ".ai/knowledge/RULES.md").trim());
  assert.equal(git(dir, "cat-file", "-t", hash).trim(), "blob");
});

test("a rewrite of a convention that resolves for the task's files makes the re-review full", async (t) => {
  const dir = await reviewed(t, { convention: true });
  baseMoves(dir, () => append(dir, ".ai/knowledge/rule-work.md", "v2\n"), "the base rewrites the convention");
  const r = await since(dir);
  assert.equal(r.code, 1);
  assert.match(r.out, /re-review: full — \.ai\/knowledge\/rule-work\.md, which resolves for the task's files, changed since the review/);
});

test("an edit of a global document narrows the re-review and is shown as its own diff, apart from the task's paths", async (t) => {
  const dir = await reviewed(t);
  baseMoves(dir, () => append(dir, ".ai/knowledge/RULES.md", "a rule from another task\n"), "the base moves the knowledge");
  // The edit still makes the receipt stale.
  const c = await jigTask(dir, ["receipt", "T-1", "--check"]);
  assert.equal(c.code, 1, c.out);
  let r = await since(dir);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /re-review: narrow \(context\)/);
  assert.match(r.out, /changed since review: 0 paths/);
  assert.match(r.out, /knowledge changed since review: 1 documents/);
  assert.match(r.out, /knowledge: \.ai\/knowledge\/RULES\.md/);
  assert.match(r.out, /^\+a rule from another task$/m);

  // With the task's own edit as well, both are shown; the paths format lists the task's paths only.
  writeFile(dir, "work.txt", "two\n");
  r = await since(dir);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /re-review: narrow \(diff, context\)/);
  assert.match(r.out, /diff --git a\/work\.txt b\/work\.txt/);
  assert.match(r.out, /knowledge: \.ai\/knowledge\/RULES\.md/);
  r = await since(dir, "--format", "paths");
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, "work.txt\n");

  // What the review read in the document must still be there to diff against: a pruned blob, or a document it found absent.
  const pruned = await withReceipt(dir, (s) => s.replace(/^(context_doc: \.ai\/knowledge\/RULES\.md) .*$/m, `$1 ${"1".repeat(40)}`));
  assert.equal(pruned.code, 1);
  assert.match(pruned.out, /re-review: full — what the review read in \.ai\/knowledge\/RULES\.md is no longer in the repository/);
  const absent = await withReceipt(dir, (s) => s.replace(/^(context_doc: \.ai\/knowledge\/RULES\.md) .*$/m, "$1 -"));
  assert.equal(absent.code, 1);
  assert.match(absent.out, /re-review: full — what the review read in \.ai\/knowledge\/RULES\.md is no longer in the repository/);
  // A receipt that does not list its documents cannot say which moved.
  const unlisted = await withReceipt(dir, (s) => s.replace(/^context_doc:.*\n/gm, ""));
  assert.equal(unlisted.code, 1);
  assert.match(unlisted.out, /the receipt does not list which documents it read/);
});

test("a new document for other files leaves the re-review narrow; one that now resolves for the task's files makes it full", async (t) => {
  const dir = await reviewed(t);
  baseMoves(dir, () => {
    writeFile(
      dir,
      ".ai/knowledge/adr/20260101-elsewhere.md",
      "---\nid: adr-20260101-elsewhere\ntype: adr\nstatus: accepted\npaths:\n  - elsewhere/**\nsummary: Not about the task's files.\n---\n# Elsewhere\n",
    );
    append(dir, ".ai/knowledge/ARCHITECTURE.md", "the closing route\n");
  });
  let r = await since(dir);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /re-review: narrow \(context\)/);
  assert.match(r.out, /knowledge changed since review: 1 documents/);
  assert.ok(!r.out.includes("elsewhere"), r.out);

  baseMoves(dir, () => writeFile(dir, ".ai/knowledge/rule-work.md", WORK_CONVENTION));
  r = await since(dir);
  assert.equal(r.code, 1);
  assert.match(
    r.out,
    /re-review: full — a document resolves for the task's files that did not at the review, or no longer does: \.ai\/knowledge\/rule-work\.md/,
  );
});
