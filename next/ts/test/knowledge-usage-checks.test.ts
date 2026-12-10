// Small behaviours of `jig knowledge` seen through the command line, in-process: the usage, what `check` says of rejected,
// superseded and stage-only documents, the stages writer, `proposed`, `inventory`, `changed`, and the context that does not
// resolve a rejected document. Moved from v0.51.2 tests/knowledge.t.sh (task bash-tests-to-ts-4): the check_*, proposed_*,
// inventory_*, usage, stages, stage_only and knowledge_changed tests of its second half.

import assert from "node:assert/strict";
import { test } from "node:test";
import { jigContext } from "./context-helpers.ts";
import { lines } from "./fixture-helpers.ts";
import { commitAll, doc, jigKnowledge, project, read, write } from "./knowledge-helpers.ts";

const ACTIVE = { type: "feature", status: "active", domains: ["core"] };

test("check passes a rejected document; a rejected, superseded or proposed one gets no missing-summary warning", async (t) => {
  const dir = project(t);
  doc(dir, "features/rej.md", { id: "feature-rej", type: "feature", status: "rejected", domains: ["core"] });
  const r = await jigKnowledge(dir, ["check"]);
  assert.equal(r.code, 0);
  assert.equal(r.out, "knowledge check: 4 documents, 0 failures, 0 warnings\n");
  doc(dir, "features/old.md", { id: "feature-old", type: "feature", status: "superseded", domains: ["core"] });
  doc(dir, "features/prop.md", { id: "feature-prop", type: "feature", status: "proposed", domains: ["core"] });
  const more = await jigKnowledge(dir, ["check"]);
  assert.equal(more.code, 0);
  assert.doesNotMatch(more.out, /no summary; it reads as/);
});

test("a summary written by the command survives a check", async (t) => {
  const dir = project(t);
  doc(dir, "features/a.md", { id: "feature-a", ...ACTIVE });
  const s = await jigKnowledge(dir, ["summary", "feature-a", "Terms: resolution, selector"]);
  assert.equal(s.code, 0, s.err);
  const r = await jigKnowledge(dir, ["check"]);
  assert.equal(r.code, 0);
  assert.equal(r.out, "knowledge check: 4 documents, 0 failures, 0 warnings\n");
});

test("a rejected document is not resolved by context unless --all asks for every status", async (t) => {
  const dir = project(t);
  doc(dir, "features/a.md", { id: "feature-a", type: "feature", status: "rejected", load: "always", domains: ["core"] });
  commitAll(dir);
  const plain = await jigContext(dir, ["resolve", "--domains", "core", "--catalog"]);
  assert.equal(plain.code, 0, plain.err);
  assert.doesNotMatch(plain.out, /required: {2}\.ai\/knowledge\/features\/a\.md/);
  assert.doesNotMatch(plain.out, /catalog: {3}\.ai\/knowledge\/features\/a\.md/);
  const all = await jigContext(dir, ["resolve", "--domains", "core", "--catalog", "--all"]);
  assert.equal(all.code, 0, all.err);
  assert.match(all.out, /^required: {2}\.ai\/knowledge\/features\/a\.md {2}\(load: always\)$/m);
});

test("proposed lists exactly the proposed documents, not an active or a rejected one", async (t) => {
  const dir = project(t);
  doc(dir, "features/prop.md", { id: "feature-prop", type: "feature", status: "proposed", summary: "A proposed feature.", domains: ["core"] });
  doc(dir, "features/active.md", { id: "feature-active", type: "feature", status: "active", summary: "An active feature.", domains: ["core"] });
  doc(dir, "adr/0001-old.md", { id: "adr-0001-old", type: "adr", status: "rejected", date: "2026-01-01", domains: ["core"] });
  const r = await jigKnowledge(dir, ["proposed"]);
  assert.equal(r.code, 0);
  assert.equal(r.out, "proposed:  feature-prop  (feature)  .ai/knowledge/features/prop.md  A proposed feature.\nknowledge proposed: 1 proposed\n");
});

test("usage: no subcommand lists the decisions and inventory; `new` without a slug shows --proposed on both lines", async (t) => {
  const dir = project(t);
  const bare = await jigKnowledge(dir, []);
  assert.equal(bare.code, 1);
  for (const line of [
    "jig knowledge proposed",
    "jig knowledge accept <id>",
    "jig knowledge reject <id>",
    "jig knowledge inventory [--scope <dir>]",
    "jig knowledge new <feature|adr|convention> <slug> [--domains a,b] [--paths g,g] [--proposed]",
    "jig knowledge new <domain|glossary|rule> <domain> [--paths g,g] [--proposed]",
  ]) {
    assert.ok(bare.err.includes(line), line);
  }
  const noSlug = await jigKnowledge(dir, ["new", "feature"]);
  assert.equal(noSlug.code, 1);
  assert.ok(noSlug.err.includes("[--proposed]"));
});

test("inventory: tracked root files are named and make no tree group; instruction files at the root and nested; trees are counted", async (t) => {
  const dir = project(t);
  write(dir, "composer.json", "{}");
  write(dir, "AGENTS.md", "# agents\n");
  write(dir, "CLAUDE.md", "# claude\n");
  write(dir, "sub/AGENTS.md", "# sub agents\n");
  write(dir, "NOTES.md", "# notes\n");
  write(dir, "src/widget/a.php", "a\n");
  write(dir, "src/widget/b.php", "b\n");
  write(dir, "src/other/c.php", "c\n");
  write(dir, "lib/only.php", "d\n");
  write(dir, "scripts/top.sh", "x\n");
  write(dir, "scripts/lib/a.sh", "y\n");
  write(dir, "scripts/lib/b.sh", "z\n");
  commitAll(dir);
  write(dir, "package.json", "{}");
  const r = await jigKnowledge(dir, ["inventory"]);
  assert.equal(r.code, 0, r.err);
  const out = lines(r.out);
  assert.ok(out.includes("root:          composer.json"));
  assert.ok(!r.out.includes("package.json"));
  assert.ok(!r.out.includes("tree:          (root)"));
  for (const f of ["AGENTS.md", "CLAUDE.md", "sub/AGENTS.md"]) assert.ok(out.includes(`instructions:  ${f}`), f);
  assert.ok(!r.out.includes("instructions:  NOTES.md"));
  assert.ok(out.includes("tree:          src  (3 files)"));
  assert.ok(out.includes("tree:          lib  (1 file)"));
  const scoped = await jigKnowledge(dir, ["inventory", "--scope", "scripts"]);
  assert.equal(scoped.code, 0, scoped.err);
  assert.ok(lines(scoped.out).includes("root:          scripts/top.sh"));
  assert.ok(lines(scoped.out).includes("tree:          scripts/lib  (2 files)"));
  assert.ok(!scoped.out.includes("src/"));
  assert.ok(!scoped.out.includes("tree:          lib"));
});

test("a requires chain a -> b -> c passes the check", async (t) => {
  const dir = project(t);
  doc(dir, "features/a.md", { id: "feature-a", ...ACTIVE, summary: "S.", requires: "[feature-b]" });
  doc(dir, "features/b.md", { id: "feature-b", ...ACTIVE, summary: "S.", requires: "[feature-c]" });
  doc(dir, "features/c.md", { id: "feature-c", ...ACTIVE, summary: "S." });
  const r = await jigKnowledge(dir, ["check"]);
  assert.equal(r.code, 0);
  assert.equal(r.out, "knowledge check: 6 documents, 0 failures, 0 warnings\n");
});

test("stages add and remove keep the body, are idempotent and leave the check clean; bad input is refused", async (t) => {
  const dir = project(t);
  const F = ".ai/knowledge/features/stages.md";
  write(dir, F, "---\nid: feature-stages\ntype: feature\nstatus: active\ndomains: [payments]\nsummary: Stage guidance.\n---\nBody stays intact.\n");
  for (let i = 0; i < 2; i++) assert.equal((await jigKnowledge(dir, ["stages", "add", "feature-stages", "implement"])).code, 0);
  assert.equal(read(dir, F).split("\n").filter((l) => l === "  - implement").length, 1);
  assert.equal((await jigKnowledge(dir, ["check"])).code, 0);
  for (let i = 0; i < 2; i++) assert.equal((await jigKnowledge(dir, ["stages", "remove", "feature-stages", "implement"])).code, 0);
  assert.match(read(dir, F), /^stages: \[\]$/m);
  assert.match(read(dir, F), /Body stays intact\./);
  const err = async (...a: string[]): Promise<string> => {
    const r = await jigKnowledge(dir, ["stages", ...a]);
    assert.equal(r.code, 1);
    return r.err;
  };
  assert.equal(await err("add", "feature-stages", "deploy"), "jig: error: knowledge stages: invalid stage: deploy\n");
  assert.equal(await err("add", "unknown", "implement"), "jig: error: knowledge: no document with id: unknown\n");
  assert.equal(await err("set", "feature-stages", "implement"), "jig: error: knowledge stages: invalid operation: set\n");
  assert.match(await err("add"), /^jig: error: usage:/);
  write(dir, F, "---\nid: feature-stages\ntype: feature\nstatus: active\ndomains: [payments]\nstages: [deploy]\n---\n");
  const check = await jigKnowledge(dir, ["check"]);
  assert.equal(check.code, 1);
  assert.match(check.out, /invalid stage: deploy/);
});

test("a stage-only document needs stages; with stages it has no catalog warning, and a stage no skill resolves warns", async (t) => {
  const dir = project(t);
  const F = ".ai/knowledge/features/so.md";
  const so = (stages: string): void =>
    write(dir, F, `---\nid: feature-so\ntype: feature\nstatus: active\ndomains: []\npaths: []\nload: stage\n${stages}summary: S.\n---\n`);
  so("");
  const none = await jigKnowledge(dir, ["check"]);
  assert.equal(none.code, 1);
  assert.match(none.out, /load: stage without stages/);
  so("stages: []\n");
  const empty = await jigKnowledge(dir, ["check"]);
  assert.equal(empty.code, 1);
  assert.match(empty.out, /load: stage without stages/);
  so("stages: [consolidate]\n");
  const one = await jigKnowledge(dir, ["check"]);
  assert.equal(one.code, 0);
  assert.doesNotMatch(one.out, /neither domains nor paths/);
  so("stages: [consolidate, plan]\n");
  const two = await jigKnowledge(dir, ["check"]);
  assert.equal(two.code, 0);
  assert.match(two.out, /stage plan is resolved by no skill/);
  assert.doesNotMatch(two.out, /stage consolidate is resolved by no skill/);
});

test("changed through the command line: a document created since the base, nothing for files that are not knowledge, and the usage without a base", async (t) => {
  const dir = project(t);
  doc(dir, "adr/0001-base.md", { id: "adr-0001-base", type: "adr", status: "accepted" });
  commitAll(dir, "knowledge baseline");
  doc(dir, "adr/0002-new.md", { id: "adr-0002-new", type: "adr", status: "accepted" });
  const r = await jigKnowledge(dir, ["changed", "--base", "HEAD"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes("created    .ai/knowledge/adr/0002-new.md\n"));
  assert.ok(r.out.includes("1 created, 0 modified, 0 renamed, 0 deleted"));
  // Untracked, and not a knowledge document: a script elsewhere, and a text file among the documents.
  write(dir, "somewhere.sh", "code\n");
  write(dir, ".ai/knowledge/features/notes.txt", "not markdown\n");
  const more = await jigKnowledge(dir, ["changed", "--base", "HEAD"]);
  assert.equal(more.out, r.out);
  assert.ok(!more.out.includes("somewhere.sh") && !more.out.includes("notes.txt"));
  const bare = await jigKnowledge(dir, ["changed"]);
  assert.equal(bare.code, 1);
  assert.ok(bare.err.includes("usage: jig knowledge changed"));
});
