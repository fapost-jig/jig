// `jig knowledge stale`, in-process (tests/knowledge.t.sh: stale_*).

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { commitAll, doc, gitIn, jigKnowledge, project, write } from "./knowledge-helpers.ts";

const f = (dir: string, name: string, extra: Record<string, string | string[]>): void =>
  doc(dir, `features/${name}.md`, { id: `feature-${name}`, type: "feature", status: "active", summary: '"S."', ...extra });

test("stale: planned (never matched), orphaned (reviewed, matches nothing), unreviewed, stale and fresh, and the closing count", async (t) => {
  const dir = project(t);
  write(dir, "src/a.txt", "x\n");
  commitAll(dir, "code", "2026-03-01T12:00:00Z");
  f(dir, "planned", { paths: ["future/**"] });
  f(dir, "orphan", { paths: ["gone/**"], reviewed_at: "2026-01-01" });
  f(dir, "unreviewed", { paths: ["src/**"] });
  f(dir, "stale", { paths: ["src/**"], reviewed_at: "2026-02-01" });
  f(dir, "fresh", { paths: ["src/**"], reviewed_at: "2026-03-01" });
  f(dir, "nopaths", { domains: ["x"] });
  f(dir, "done", { status: "deprecated", paths: ["src/**"] });
  const r = await jigKnowledge(dir, ["stale"]);
  assert.equal(r.code, 0);
  assert.equal(
    r.out,
    [
      "orphaned:   .ai/knowledge/features/orphan.md  (reviewed 2026-01-01, no file matches: gone/**)",
      "planned:    .ai/knowledge/features/planned.md  (no file matches yet: future/**)",
      "stale:      .ai/knowledge/features/stale.md  (reviewed 2026-02-01, code changed 2026-03-01)",
      "unreviewed: .ai/knowledge/features/unreviewed.md  (never reconciled with the code)",
      "knowledge stale: 5 documents with paths, 1 stale, 1 unreviewed, 1 orphaned, 1 planned, 0 changed sources",
      "",
    ].join("\n"),
  );
});

test("stale --strict fails on stale, unreviewed, orphaned and changed, and not on planned alone", async (t) => {
  const dir = project(t);
  f(dir, "planned", { paths: ["future/**"] });
  assert.equal((await jigKnowledge(dir, ["stale", "--strict"])).code, 0);
  f(dir, "orphan", { paths: ["gone/**"], reviewed_at: "2026-01-01" });
  assert.equal((await jigKnowledge(dir, ["stale", "--strict"])).code, 1);
  assert.equal((await jigKnowledge(dir, ["stale"])).code, 0);
  assert.equal((await jigKnowledge(dir, ["stale", "--loud"])).err, "jig: error: usage: jig knowledge stale [--strict]\n");
});

test("stale: a linked source drifts by content: changed, unrecorded, and ok when its hash is the recorded one", async (t) => {
  const dir = project(t);
  write(dir, "docs/a.md", "alpha\n");
  write(dir, "docs/b.md", "beta\n");
  write(dir, "docs/c.md", "gamma\n");
  gitIn(dir, ["add", "-A"]);
  const stub = (name: string, src: string, recorded: string): void =>
    write(
      dir,
      `.ai/knowledge/sources/${name}.md`,
      `---\nid: convention-${name}\ntype: convention\nstatus: active\nsource: ${src}\n${recorded === "" ? "" : `source_hash: ${recorded}\n`}summary: S.\ndomains: [x]\n---\n`,
    );
  // git hash-object of "alpha\n" is the blob hash git computes; ask git for it.
  const alpha = spawnSync("git", ["hash-object", "docs/a.md"], { cwd: dir, encoding: "utf8" }).stdout.trim();
  stub("a", "docs/a.md", alpha);
  stub("b", "docs/b.md", "0000000000000000000000000000000000000000");
  stub("c", "docs/c.md", "");
  const r = await jigKnowledge(dir, ["stale"]);
  assert.equal(
    r.out,
    [
      "changed:    .ai/knowledge/sources/b.md  (source docs/b.md differs from the approved text)",
      "changed:    .ai/knowledge/sources/c.md  (source docs/c.md has no approved text recorded)",
      "knowledge stale: 0 documents with paths, 0 stale, 0 unreviewed, 0 orphaned, 0 planned, 2 changed sources",
      "",
    ].join("\n"),
  );
  assert.equal((await jigKnowledge(dir, ["stale", "--strict"])).code, 1);
});

test("stale names a document YAML refuses once on stderr, whatever its status, and stdout is what it was", async (t) => {
  const dir = project(t);
  f(dir, "good", { paths: ["gone/**"] });
  write(dir, ".ai/knowledge/features/dup.md", "---\nid: feature-dup\nid: feature-two\ntype: feature\nstatus: deprecated\nsummary: S.\npaths: [gone/**]\n---\n");
  write(dir, ".ai/knowledge/features/glob.md", "---\nid: feature-glob\ntype: feature\nstatus: active\nsummary: S.\npaths: [*.md]\n---\n");
  const r = await jigKnowledge(dir, ["stale"]);
  assert.equal(r.code, 0);
  assert.equal(
    r.err,
    "jig: warning: knowledge: .ai/knowledge/features/dup.md: invalid frontmatter, line 3: Map keys must be unique; a field may be missing or wrong; fix the document (jig knowledge check names every fault)\n",
  );
  assert.doesNotMatch(r.out, /warning/);
  assert.match(r.out, /^planned: {4}\.ai\/knowledge\/features\/good\.md/m);
});
