// `jig knowledge paths` (the report) and `jig knowledge proposed`, in-process (tests/knowledge.t.sh: paths_* and proposed).

import assert from "node:assert/strict";
import { test } from "node:test";
import { commitAll, doc, jigKnowledge, project, task, write } from "./knowledge-helpers.ts";

test("paths: a touched directory no document claims is uncovered, a claimed one is not, and a glob that matches nothing is unmatched", async (t) => {
  const dir = project(t);
  write(dir, "src/a.php", "x\n");
  write(dir, "src/b.php", "x\n");
  write(dir, "lib/c.php", "x\n");
  write(dir, "top.txt", "x\n");
  doc(dir, "features/f.md", { id: "feature-f", type: "feature", status: "active", paths: ["lib/**", "gone/**"] });
  const r = await jigKnowledge(dir, ["paths", "--files", "src/a.php,src/b.php lib/c.php,top.txt"]);
  assert.equal(r.code, 0);
  assert.equal(
    r.out,
    "uncovered: ./  (1 file)\nuncovered: src/  (2 files)\nunmatched: .ai/knowledge/features/f.md  (gone/**)\nknowledge paths: 2 uncovered directories, 1 unmatched globs\n",
  );
});

test("paths: the files are the changes in the checkout when none are named; .ai files and deleted paths are not the subject", async (t) => {
  const dir = project(t);
  write(dir, "old/a.txt", "x\n");
  commitAll(dir);
  write(dir, "new/b.txt", "x\n");
  write(dir, ".ai/notes/n.md", "x\n");
  const r = await jigKnowledge(dir, ["paths"]);
  assert.equal(r.out, "uncovered: new/  (1 file)\nknowledge paths: 1 uncovered directories, 0 unmatched globs\n");
  const named = await jigKnowledge(dir, ["paths", "--files", "old/missing.txt,.ai/x.md"]);
  assert.equal(named.out, "knowledge paths: 0 uncovered directories, 0 unmatched globs\n");
});

test("paths: --files - reads one path a line from standard input, spaces kept", async (t) => {
  const dir = project(t);
  write(dir, "a b/c.txt", "x\n");
  const r = await jigKnowledge(dir, ["paths", "--files", "-"], "a b/c.txt\n\na b/c.txt\n");
  assert.equal(r.out, "uncovered: a b/  (1 file)\nknowledge paths: 1 uncovered directories, 0 unmatched globs\n");
});

test("paths: --task must name a task that has a workspace, and its own base branch judges the changes", async (t) => {
  const dir = project(t);
  const bad = await jigKnowledge(dir, ["paths", "--task", "nope"]);
  assert.equal(bad.code, 1);
  assert.equal(bad.err, "jig: error: knowledge paths: unknown task: nope\n");
  assert.equal((await jigKnowledge(dir, ["paths", "--task", "../x"])).err, "jig: error: invalid task id: ../x\njig: error: knowledge paths: unknown task: ../x\n");
  task(dir, "t1", { status: "active", branch: "main" });
  const ok = await jigKnowledge(dir, ["paths", "--task", "t1", "--files", "zzz"]);
  assert.equal(ok.code, 0);
});

test("paths: words it does not know print the usage; a value is required", async (t) => {
  const dir = project(t);
  assert.match((await jigKnowledge(dir, ["paths", "--bogus"])).err, /^jig: error: usage: jig knowledge check \[--quiet\]\n/);
  assert.equal((await jigKnowledge(dir, ["paths", "--task"])).err, "jig: error: knowledge paths: --task requires a value\n");
  assert.equal((await jigKnowledge(dir, ["paths", "--files"])).err, "jig: error: knowledge paths: --files requires a value\n");
});

test("proposed: lists every proposed document, a stub with its source, a summary last; nothing proposed says so", async (t) => {
  const dir = project(t);
  assert.equal((await jigKnowledge(dir, ["proposed"])).out, "knowledge proposed: nothing proposed\n");
  doc(dir, "features/a.md", { id: "feature-a", type: "feature", status: "proposed", summary: "Does a thing." });
  doc(dir, "features/b.md", { id: "feature-b", type: "feature", status: "active" });
  write(dir, ".ai/knowledge/sources/s.md", "---\nid: convention-s\ntype: convention\nstatus: proposed\nsource: docs/x.md\n---\n");
  const r = await jigKnowledge(dir, ["proposed"]);
  assert.equal(
    r.out,
    "proposed:  feature-a  (feature)  .ai/knowledge/features/a.md  Does a thing.\nproposed:  convention-s  (convention)  .ai/knowledge/sources/s.md  -> docs/x.md\nknowledge proposed: 2 proposed\n",
  );
  assert.equal((await jigKnowledge(dir, ["proposed", "x"])).err, "jig: error: usage: jig knowledge proposed\n");
});

test("paths names a document YAML refuses once on stderr; stdout is what it was", async (t) => {
  const dir = project(t);
  write(dir, ".ai/knowledge/features/dup.md", "---\nid: feature-dup\nid: feature-two\ntype: feature\nstatus: active\nsummary: S.\npaths: [gone/**]\n---\n");
  const r = await jigKnowledge(dir, ["paths", "--files", "x"]);
  assert.equal(r.code, 0);
  assert.equal(
    r.err,
    "jig: warning: knowledge: .ai/knowledge/features/dup.md: invalid frontmatter, line 3: Map keys must be unique; a field may be missing or wrong; fix the document (jig knowledge check names every fault)\n",
  );
  assert.equal(r.out, "unmatched: .ai/knowledge/features/dup.md  (gone/**)\nknowledge paths: 0 uncovered directories, 1 unmatched globs\n");
});

test("an item that starts with a character YAML reserves is written quoted: the check passes what the commands wrote", async (t) => {
  const dir = project(t);
  const globs = ["@types/a.ts", "!gen/a.ts", "&b/a.ts", "%c/a.ts", "'d/a.ts"];
  for (const g of globs) write(dir, g, "x\n");
  let r = await jigKnowledge(dir, ["new", "feature", "one", "--domains", "core", "--paths", globs[0] as string]);
  assert.equal(r.code, 0, r.err);
  for (const g of globs.slice(1)) {
    r = await jigKnowledge(dir, ["paths", "add", "feature-one", g]);
    assert.equal(r.code, 0, r.err);
  }
  r = await jigKnowledge(dir, ["check", "--quiet"]);
  assert.equal(r.out, "");
  assert.equal(r.code, 0);
  r = await jigKnowledge(dir, ["paths", "--files", globs.join(",")]);
  assert.equal(r.err, "");
  assert.equal(r.out, "knowledge paths: 0 uncovered directories, 0 unmatched globs\n");
});
