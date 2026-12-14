// `jig knowledge check`, in-process (tests/knowledge.t.sh: the check_* and frontmatter tests).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { doc, gitIn, jigKnowledge, project, write } from "./knowledge-helpers.ts";

const FEATURE = { type: "feature", status: "active", summary: '"S."', paths: ["src/**"] };

function lines(out: string): string[] {
  return out.split("\n").filter((l) => l !== "");
}

test("a clean project passes with the summary line and exit 0", async (t) => {
  const dir = project(t);
  write(dir, "src/a.txt", "x\n");
  doc(dir, "features/a.md", { id: "feature-a", ...FEATURE });
  const r = await jigKnowledge(dir, ["check"]);
  assert.equal(r.code, 0);
  assert.equal(r.out, "knowledge check: 4 documents, 0 failures, 0 warnings\n");
  assert.equal(r.err, "");
});

test("a failure exits 1 with no error line; --quiet drops the warnings and the summary but not the failures", async (t) => {
  const dir = project(t);
  write(dir, "src/a.txt", "x\n");
  doc(dir, "features/a.md", { id: "BAD ID", ...FEATURE });
  doc(dir, "features/b.md", { id: "feature-b", type: "feature", status: "active" });
  const r = await jigKnowledge(dir, ["check"]);
  assert.equal(r.code, 1);
  assert.equal(r.err, "");
  assert.deepEqual(lines(r.out), [
    "FAIL .ai/knowledge/features/a.md: missing or invalid id",
    "WARN .ai/knowledge/features/b.md: document has neither domains nor paths: listed in every catalog, never required",
    "WARN .ai/knowledge/features/b.md: no summary; it reads as (no summary) in the context catalog",
    "knowledge check: 5 documents, 1 failures, 2 warnings",
  ]);
  const q = await jigKnowledge(dir, ["check", "--quiet"]);
  assert.equal(q.code, 1);
  assert.equal(q.out, "FAIL .ai/knowledge/features/a.md: missing or invalid id\n");
});

test("a bad argument is the one-line usage", async (t) => {
  const dir = project(t);
  const r = await jigKnowledge(dir, ["check", "--loud"]);
  assert.equal(r.code, 1);
  assert.equal(r.err, "jig: error: usage: jig knowledge check [--quiet]\n");
});

test("frontmatter: a missing block fails when required and warns when the config says it need not be there", async (t) => {
  const dir = project(t);
  write(dir, ".ai/knowledge/features/plain.md", "no frontmatter\n");
  assert.match((await jigKnowledge(dir, ["check"])).out, /^FAIL \.ai\/knowledge\/features\/plain\.md: missing frontmatter$/m);
  write(dir, ".ai/config.yaml", "git.base_branch: main\nknowledge.require_frontmatter: false\n");
  const r = await jigKnowledge(dir, ["check"]);
  assert.equal(r.code, 0);
  assert.match(r.out, /^WARN \.ai\/knowledge\/features\/plain\.md: missing frontmatter$/m);
});

test("frontmatter: id, type, status, duplicates, supersedes, reviewed_at, load, topics and stages", async (t) => {
  const dir = project(t);
  write(dir, "src/a.txt", "x\n");
  doc(dir, "features/a.md", { id: "feature-a", type: "bogus", status: "active", summary: '"S."', paths: ["src/**"] });
  doc(dir, "features/b.md", { id: "feature-a", type: "feature", status: "weird", summary: '"S."', paths: ["src/**"] });
  doc(dir, "features/c.md", { id: "feature-c", ...FEATURE, supersedes: "feature-gone", reviewed_at: "yesterday", load: "sometimes" });
  doc(dir, "features/d.md", { id: "feature-d", ...FEATURE, load: "stage" });
  doc(dir, "features/e.md", { id: "feature-e", ...FEATURE, topics: ["Bad", "-x", "ok"], stages: ["nonsense", "plan"] });
  const r = await jigKnowledge(dir, ["check"]);
  assert.equal(r.code, 1);
  assert.deepEqual(lines(r.out), [
    "FAIL .ai/knowledge/features/a.md: missing or invalid type",
    "FAIL .ai/knowledge/features/b.md: duplicate id: feature-a",
    "FAIL .ai/knowledge/features/b.md: missing or invalid status",
    "FAIL .ai/knowledge/features/c.md: invalid reviewed_at: yesterday (expected YYYY-MM-DD)",
    "FAIL .ai/knowledge/features/c.md: supersedes unknown id: feature-gone",
    "FAIL .ai/knowledge/features/c.md: invalid load: sometimes (expected always, domain, matched or stage)",
    "FAIL .ai/knowledge/features/d.md: load: stage without stages: the document is required at no stage",
    "FAIL .ai/knowledge/features/e.md: invalid topic: Bad (expected [a-z0-9-], no leading or trailing '-')",
    "FAIL .ai/knowledge/features/e.md: invalid topic: -x (expected [a-z0-9-], no leading or trailing '-')",
    "FAIL .ai/knowledge/features/e.md: invalid stage: nonsense",
    "WARN .ai/knowledge/features/e.md: stage plan is resolved by no skill: the document is never read at it",
    "knowledge check: 8 documents, 10 failures, 1 warnings",
  ]);
});

test("warnings: no domains or paths, a glob that matches nothing, no summary on a resolvable document", async (t) => {
  const dir = project(t);
  write(dir, "src/a.txt", "x\n");
  doc(dir, "features/a.md", { id: "feature-a", type: "feature", status: "active", paths: ["src/**", "nothing/**"] });
  const r = await jigKnowledge(dir, ["check"]);
  assert.equal(r.code, 0);
  assert.deepEqual(lines(r.out), [
    "WARN .ai/knowledge/features/a.md: paths glob matches no file: nothing/**",
    "WARN .ai/knowledge/features/a.md: no summary; it reads as (no summary) in the context catalog",
    "knowledge check: 4 documents, 0 failures, 2 warnings",
  ]);
});

test("a glob is matched against the files git tracks and the untracked ones it does not ignore", async (t) => {
  const dir = project(t);
  write(dir, ".gitignore", "ignored/\n");
  write(dir, "ignored/x.txt", "x\n");
  write(dir, "src/a.txt", "x\n");
  doc(dir, "features/a.md", { id: "feature-a", type: "feature", status: "active", summary: '"S."', paths: ["ignored/**", "src/"] });
  const r = await jigKnowledge(dir, ["check"]);
  assert.match(r.out, /paths glob matches no file: ignored\/\*\*/);
  assert.doesNotMatch(r.out, /src\//);
});

test("adr file names: a dated name must carry a valid day and its date; a legacy number is not reused; other names fail", async (t) => {
  const dir = project(t);
  const adr = (name: string, date: string): void =>
    write(dir, `.ai/knowledge/adr/${name}`, `---\nid: adr-${name.replace(/\.md$/, "").replace(/[^a-z0-9-]/g, "-").toLowerCase()}\ntype: adr\nstatus: accepted\ndate: ${date}\nsummary: S.\ndomains: [x]\n---\n`);
  adr("20260918-good.md", "2026-09-18");
  adr("20260932-day.md", "2026-09-32");
  adr("20261318-month.md", "2026-13-18");
  adr("20260918-mismatch.md", "2026-09-19");
  adr("0001-legacy.md", "2026-01-01");
  adr("0001-again.md", "2026-01-01");
  adr("random.md", "2026-01-01");
  adr("20260918-Bad_Slug.md", "2026-09-18");
  const r = await jigKnowledge(dir, ["check", "--quiet"]);
  assert.deepEqual(lines(r.out), [
    "FAIL .ai/knowledge/adr/0001-legacy.md: duplicate ADR number: 0001",
    "FAIL .ai/knowledge/adr/20260918-Bad_Slug.md: ADR file name must match YYYYMMDD-<slug>.md (or a legacy NNNN-<slug>.md)",
    "FAIL .ai/knowledge/adr/20260918-mismatch.md: ADR file date 20260918 does not match date: 2026-09-19",
    "FAIL .ai/knowledge/adr/20260932-day.md: ADR file name starts with an invalid date: 20260932",
    "FAIL .ai/knowledge/adr/20261318-month.md: ADR file name starts with an invalid date: 20261318",
    "FAIL .ai/knowledge/adr/random.md: ADR file name must match YYYYMMDD-<slug>.md (or a legacy NNNN-<slug>.md)",
  ]);
});

test("an adr needs a date unless it is a linked stub, and a feature may not live under adr/", async (t) => {
  const dir = project(t);
  write(dir, ".ai/knowledge/adr/20260918-nodate.md", "---\nid: adr-nodate\ntype: adr\nstatus: accepted\ndomains: [x]\nsummary: S.\n---\n");
  write(dir, ".ai/knowledge/adr/20260918-feat.md", "---\nid: adr-feat\ntype: feature\nstatus: active\ndomains: [x]\nsummary: S.\ndate: 2026-09-18\n---\n");
  const r = await jigKnowledge(dir, ["check", "--quiet"]);
  assert.deepEqual(lines(r.out), [
    "FAIL .ai/knowledge/adr/20260918-feat.md: document under adr/ must have type: adr",
    "FAIL .ai/knowledge/adr/20260918-nodate.md: ADR file date 20260918 does not match date: none",
    "FAIL .ai/knowledge/adr/20260918-nodate.md: missing or invalid date",
  ]);
});

test("links: a broken relative link fails, external ones, anchors and absolute paths are skipped, a global document is checked too", async (t) => {
  const dir = project(t);
  write(dir, "src/a.txt", "x\n");
  write(dir, ".ai/knowledge/features/target.md", "---\nid: feature-target\ntype: feature\nstatus: active\nsummary: S.\ndomains: [x]\n---\n");
  write(
    dir,
    ".ai/knowledge/features/a.md",
    "---\nid: feature-a\ntype: feature\nstatus: active\nsummary: S.\ndomains: [x]\n---\n[ok](target.md) [anchor](target.md#top) [web](https://x.y/z) [mail](mailto:a@b) [h](#h) [abs](/etc/passwd) [bad](missing.md) [dir](../features/) [nodir](nodir/x.md)\n",
  );
  write(dir, ".ai/knowledge/RULES.md", "# R\n[gone](nothing.md)\n");
  const r = await jigKnowledge(dir, ["check", "--quiet"]);
  assert.deepEqual(lines(r.out), [
    "FAIL .ai/knowledge/RULES.md: broken link: nothing.md",
    "FAIL .ai/knowledge/features/a.md: broken link: missing.md",
    "FAIL .ai/knowledge/features/a.md: broken link: nodir/x.md",
  ]);
});

test("a scalar a YAML parser reads as a mapping fails unless quoted; a colon inside a list item or a quoted value is fine", async (t) => {
  const dir = project(t);
  write(dir, ".ai/knowledge/features/a.md", "---\nid: feature-a\ntype: feature\nstatus: active\nsummary: Terms: a, b\ndomains: [x]\n---\n");
  write(dir, ".ai/knowledge/features/b.md", '---\nid: feature-b\ntype: feature\nstatus: active\nsummary: "Terms: a, b"\npaths:\n  - "a: b"\ndomains: [x]\n---\n');
  const r = await jigKnowledge(dir, ["check", "--quiet"]);
  assert.equal(r.out, "FAIL .ai/knowledge/features/a.md: unquoted 'summary' reads as a nested mapping in YAML; quote it\n");
});

test("domain packs: a file under domains/<d>/ must declare <d>, even when it is named like a global document", async (t) => {
  const dir = project(t);
  write(dir, ".ai/knowledge/domains/pay/RULES.md", "---\nid: rule-pay\ntype: rule\nstatus: active\nsummary: S.\ndomains: [other]\n---\n");
  write(dir, ".ai/knowledge/domains/pay/OVERVIEW.md", "---\nid: domain-pay\ntype: domain\nstatus: active\nsummary: S.\ndomains: [pay]\n---\n");
  const r = await jigKnowledge(dir, ["check", "--quiet"]);
  assert.equal(r.out, "FAIL .ai/knowledge/domains/pay/RULES.md: filed under domains/pay/ but does not declare domain: pay\n");
});

test("requires: an unknown target, an inactive one and a cycle are failures", async (t) => {
  const dir = project(t);
  const f = (id: string, status: string, requires: string[]): void =>
    doc(dir, `features/${id}.md`, { id, type: "feature", status, summary: '"S."', domains: ["x"], ...(requires.length > 0 ? { requires } : {}) });
  f("feature-a", "active", ["feature-b"]);
  f("feature-b", "active", ["feature-a"]);
  f("feature-c", "active", ["feature-nope", "feature-old"]);
  f("feature-old", "deprecated", []);
  const r = await jigKnowledge(dir, ["check", "--quiet"]);
  assert.deepEqual(lines(r.out), [
    "FAIL .ai/knowledge/features/feature-c.md: requires unknown id: feature-nope",
    "FAIL .ai/knowledge/features/feature-c.md: requires inactive document: feature-old (status: deprecated)",
    "FAIL .ai/knowledge/features/feature-a.md: requires cycle through: feature-a",
    "FAIL .ai/knowledge/features/feature-b.md: requires cycle through: feature-b",
  ]);
});

test("a superseded document nobody names in supersedes is a warning", async (t) => {
  const dir = project(t);
  doc(dir, "features/old.md", { id: "feature-old", type: "feature", status: "superseded", summary: '"S."', domains: ["x"] });
  const r = await jigKnowledge(dir, ["check"]);
  assert.equal(r.code, 0);
  assert.match(r.out, /^WARN \.ai\/knowledge\/features\/old\.md: status superseded but no document names it in supersedes \(jig knowledge supersede feature-old --by <new-id>\)$/m);
  doc(dir, "features/new.md", { id: "feature-new", type: "feature", status: "active", summary: '"S."', domains: ["x"], supersedes: "feature-old" });
  assert.doesNotMatch((await jigKnowledge(dir, ["check"])).out, /status superseded/);
});

test("stubs: the source must be a tracked regular file with a plain path, linked once, of a linkable type", async (t) => {
  const dir = project(t);
  write(dir, "docs/a.md", "a\n");
  write(dir, "docs/b.md", "b\n");
  write(dir, "docs/untracked.md", "u\n");
  fs.symlinkSync("a.md", path.join(dir, "docs/link.md"));
  gitIn(dir, ["add", "docs/a.md", "docs/b.md", "docs/link.md"]);
  const stub = (name: string, src: string, type = "convention", status = "active"): void =>
    write(
      dir,
      `.ai/knowledge/sources/${name}.md`,
      `---\nid: ${type}-${name}\ntype: ${type}\nstatus: ${status}\nsource: ${src}\nsummary: S.\ndomains: [x]\n---\n[${src}](../../../${src})\n`,
    );
  stub("ok", "docs/a.md");
  stub("twice", "docs/a.md");
  stub("untracked", "docs/untracked.md");
  stub("link", "docs/link.md");
  stub("inside", ".ai/x.md");
  stub("dots", "docs/../docs/b.md");
  stub("rule", "docs/b.md", "rule");
  stub("rejected", "docs/gone.md", "convention", "rejected");
  const r = await jigKnowledge(dir, ["check", "--quiet"]);
  assert.deepEqual(lines(r.out), [
    "FAIL .ai/knowledge/sources/dots.md: invalid source 'docs/../docs/b.md': must be a plain file path without dot segments",
    "FAIL .ai/knowledge/sources/inside.md: invalid source '.ai/x.md': may not point inside .ai/",
    "FAIL .ai/knowledge/sources/inside.md: broken link: ../../../.ai/x.md",
    "FAIL .ai/knowledge/sources/link.md: source is missing, a symlink, or not tracked by git with this exact case: docs/link.md",
    "FAIL .ai/knowledge/sources/rule.md: source: links adr, convention or feature documents, not: rule",
    "FAIL .ai/knowledge/sources/twice.md: source already linked by convention-ok: docs/a.md",
    "FAIL .ai/knowledge/sources/untracked.md: source is missing, a symlink, or not tracked by git with this exact case: docs/untracked.md",
  ]);
});

const HEAD = "id: feature-a\ntype: feature\nstatus: active\nsummary: S.\n";

test("a frontmatter YAML refuses fails with the line and the reason; the line reader still reads it", async (t) => {
  const dir = project(t);
  write(dir, ".ai/knowledge/features/dup.md", `---\n${HEAD}domains: [x]\nid: other\n---\n`);
  write(dir, ".ai/knowledge/features/open.md", "---\nid: feature-b\ntype: feature\nstatus: active\nsummary: S.\npaths: [a, b\n---\n");
  const r = await jigKnowledge(dir, ["check", "--quiet"]);
  assert.equal(r.code, 1);
  assert.deepEqual(lines(r.out), [
    "FAIL .ai/knowledge/features/dup.md: invalid frontmatter, line 7: Map keys must be unique; a field may be missing or wrong: fix it, or quote the value if it is plain text",
    "FAIL .ai/knowledge/features/open.md: invalid frontmatter, line 6: Flow sequence in block collection must be sufficiently indented and end with a ]; a field may be missing or wrong: fix it, or quote the value if it is plain text",
  ]);
});

test("a nested mapping is reported once, not again as invalid frontmatter", async (t) => {
  const dir = project(t);
  write(dir, ".ai/knowledge/features/a.md", `---\n${HEAD.replace("S.", "Terms: a, b")}domains: [x]\n---\n`);
  const r = await jigKnowledge(dir, ["check", "--quiet"]);
  assert.deepEqual(lines(r.out), ["FAIL .ai/knowledge/features/a.md: unquoted 'summary' reads as a nested mapping in YAML; quote it"]);
});

test("a value that only wants its quotes fails with that advice, once a line", async (t) => {
  const dir = project(t);
  write(dir, "a.md", "x\n");
  write(dir, ".ai/knowledge/features/a.md", `---\n${HEAD}paths: [*.md, *.md]\n---\n`);
  write(dir, ".ai/knowledge/features/b.md", "---\nid: feature-b\ntype: feature\nstatus: active\nsummary: @home\npaths: [\"*.md\"]\n---\n");
  const r = await jigKnowledge(dir, ["check", "--quiet"]);
  assert.equal(r.code, 1);
  assert.deepEqual(lines(r.out), [
    "FAIL .ai/knowledge/features/a.md: invalid frontmatter, line 6: YAML reads '*.md' as an alias; quote the value",
    "FAIL .ai/knowledge/features/b.md: invalid frontmatter, line 5: Plain value cannot start with reserved character @; quote the value",
  ]);
});

test("every fault of a document is named, the nested mapping in its own words only", async (t) => {
  const dir = project(t);
  write(dir, ".ai/knowledge/features/a.md", `---\n${HEAD.replace("S.", "Terms: a, b")}domains: [x]\nid: second\npaths: [y, z\n---\n`);
  const r = await jigKnowledge(dir, ["check", "--quiet"]);
  const said = lines(r.out).map((l) => l.replace("FAIL .ai/knowledge/features/a.md: ", ""));
  assert.equal(said[0], "unquoted 'summary' reads as a nested mapping in YAML; quote it");
  assert.equal(said.length, 3, r.out);
  assert.ok(said.some((l) => l.startsWith("invalid frontmatter, line 7: Map keys must be unique;")), r.out);
  assert.ok(said.some((l) => l.startsWith("invalid frontmatter, line 8: Flow sequence")), r.out);
});
