// The writes of `jig knowledge` to the working tree, in-process (tests/knowledge.t.sh: new_*, paths_add_*,
// reviewed_*, accept_*, reject_*, supersede_*): what each writes, what each refuses before writing, and the bytes a
// document keeps.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { commitAll, doc, jigKnowledge, project, read, write } from "./knowledge-helpers.ts";

const FEATURE_TEMPLATE = "---\nid: feature-<slug>\ntype: feature\nstatus: active\ndomains: []\npaths: []\nsummary: S.\n---\n# <Title>\n";
const SOURCE_TEMPLATE = "---\nid: convention-<slug>\ntype: convention\nstatus: proposed\ndomains: []\npaths: []\n---\n# T\n\nLinked source: {{SOURCE_LINK}}.\n";

function templates(dir: string): void {
  write(dir, ".ai/templates/knowledge/feature.md", FEATURE_TEMPLATE);
  write(dir, ".ai/templates/knowledge/adr.md", FEATURE_TEMPLATE.replace("type: feature", "type: adr").replace("status: active", "status: accepted"));
  write(dir, ".ai/templates/knowledge/convention.md", FEATURE_TEMPLATE.replace("type: feature", "type: convention"));
  write(dir, ".ai/templates/knowledge/source.md", SOURCE_TEMPLATE);
  write(dir, ".ai/templates/knowledge/domain/OVERVIEW.md", FEATURE_TEMPLATE.replace("type: feature", "type: domain"));
}

function revisions(dir: string): number {
  const d = path.join(dir, ".ai/runtime/revision");
  return fs.existsSync(d) ? fs.readdirSync(d).filter((n) => /^[0-9]+$/.test(n)).length : 0;
}

test("new --source: a proposed stub linking a tracked file; an untracked or already linked file is refused", async (t) => {
  const dir = project(t);
  templates(dir);
  write(dir, "docs/style.md", "rules\n");
  commitAll(dir);
  assert.equal((await jigKnowledge(dir, ["new", "convention", "style", "--source", "docs/style.md"])).err, "jig: error: knowledge new: --source requires --proposed; a human accepts every link with jig knowledge accept\n");
  const r = await jigKnowledge(dir, ["new", "convention", "style", "--source", "docs/style.md", "--proposed"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(
    read(dir, ".ai/knowledge/sources/style.md"),
    "---\nid: convention-style\ntype: convention\nstatus: proposed\ndomains: []\npaths: []\nsource: docs/style.md\n---\n# T\n\nLinked source: [docs/style.md](../../../docs/style.md).\n",
  );
  assert.equal((await jigKnowledge(dir, ["new", "convention", "other", "--source", "docs/style.md", "--proposed"])).err, "jig: error: knowledge new: docs/style.md is already linked by convention-style\n");
  write(dir, "docs/loose.md", "x\n");
  assert.equal(
    (await jigKnowledge(dir, ["new", "convention", "loose", "--source", "docs/loose.md", "--proposed"])).err,
    "jig: error: knowledge new: --source is not a regular file git tracks with this exact case (symlinks are refused): docs/loose.md\n",
  );
});

test("new --copy keeps bytes that are not UTF-8", async (t) => {
  const dir = project(t);
  templates(dir);
  fs.writeFileSync(path.join(dir, "raw.md"), Buffer.from([0x61, 0xff, 0x62, 0x0a]));
  const r = await jigKnowledge(dir, ["new", "feature", "raw", "--copy", "raw.md"]);
  assert.equal(r.code, 0, r.err);
  const bytes = fs.readFileSync(path.join(dir, ".ai/knowledge/features/raw.md"));
  assert.deepEqual([...bytes.subarray(bytes.length - 4)], [0x61, 0xff, 0x62, 0x0a]);
});

test("paths add and remove change one document's list, and say so when nothing changes", async (t) => {
  const dir = project(t);
  doc(dir, "features/a.md", { id: "feature-a", type: "feature", status: "active" });
  const F = ".ai/knowledge/features/a.md";
  assert.equal((await jigKnowledge(dir, ["paths", "add", "feature-a", "src/**"])).out, `added      ${F}  src/**\n`);
  assert.equal((await jigKnowledge(dir, ["paths", "add", "feature-a", "src/**"])).out, `unchanged  ${F}  src/** (already listed)\n`);
  assert.equal(read(dir, F), '---\nid: feature-a\ntype: feature\nstatus: active\npaths:\n  - "src/**"\n---\n');
  assert.equal((await jigKnowledge(dir, ["paths", "remove", "feature-a", "lib/**"])).out, `unchanged  ${F}  lib/** (not listed)\n`);
  assert.equal((await jigKnowledge(dir, ["paths", "remove", "feature-a", "src/**"])).out, `removed    ${F}  src/**\n`);
  assert.equal(read(dir, F), "---\nid: feature-a\ntype: feature\nstatus: active\npaths: []\n---\n");
  assert.equal((await jigKnowledge(dir, ["paths", "add", "feature-a"])).err, "jig: error: usage: jig knowledge paths add <id> <glob>\n");
});

test("reviewed stamps the date, and on a stub records the source's hash first; a missing source is refused", async (t) => {
  const dir = project(t);
  doc(dir, "features/a.md", { id: "feature-a", type: "feature", status: "active" });
  write(dir, "docs/x.md", "one\n");
  write(dir, ".ai/knowledge/sources/s.md", "---\nid: convention-s\ntype: convention\nstatus: active\nsource: docs/x.md\n---\n");
  const before = revisions(dir);
  const r = await jigKnowledge(dir, ["reviewed", "feature-a", "convention-s", "feature-a", "--date", "2026-01-02"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, "reviewed   .ai/knowledge/features/a.md  2026-01-02\nreviewed   .ai/knowledge/sources/s.md  2026-01-02\n");
  assert.equal(revisions(dir) - before, 3);
  assert.match(read(dir, ".ai/knowledge/sources/s.md"), /source_hash: 5626abf0f72e58d7a153368ba57db4c673c0e171\nreviewed_at: 2026-01-02\n---/);
  assert.equal((await jigKnowledge(dir, ["reviewed", "feature-a", "--date", "Jan"])).err, "jig: error: knowledge reviewed: invalid date 'Jan' (expected YYYY-MM-DD)\n");
  fs.rmSync(path.join(dir, "docs/x.md"));
  assert.equal((await jigKnowledge(dir, ["reviewed", "convention-s"])).err, "jig: error: knowledge reviewed: convention-s links docs/x.md, which is missing; fix the link or reject it\n");
});

test("reject marks proposals rejected, drops a changed link, and warns about a domain pack", async (t) => {
  const dir = project(t);
  doc(dir, "domains/x/OVERVIEW.md", { id: "domain-x", type: "domain", status: "proposed" });
  write(dir, "docs/x.md", "one\n");
  write(dir, ".ai/knowledge/sources/s.md", "---\nid: convention-s\ntype: convention\nstatus: active\nsource: docs/x.md\nsource_hash: 0000\n---\n");
  doc(dir, "features/c.md", { id: "feature-c", type: "feature", status: "active" });
  assert.equal((await jigKnowledge(dir, ["reject", "feature-c"])).err, "jig: error: knowledge: not a proposed document: feature-c (status: active)\n");
  const r = await jigKnowledge(dir, ["reject", "domain-x", "convention-s"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(
    r.out,
    "rejected   .ai/knowledge/domains/x/OVERVIEW.md  (status: rejected)\nrejected   .ai/knowledge/sources/s.md  (status: rejected; link to docs/x.md dropped)\nknowledge reject: 2 rejected\n",
  );
  assert.equal(r.err, "jig: warning: a rejected domain pack keeps its domain's only slot; to revise a draft instead, edit it while it is still proposed\n");
});

test("a write keeps the bytes of the document that are not UTF-8", async (t) => {
  const dir = project(t);
  const file = path.join(dir, ".ai/knowledge/features/a.md");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.concat([Buffer.from("---\nid: feature-a\ntype: feature\nstatus: active\nsummary: a"), Buffer.from([0xff]), Buffer.from("b\n---\n")]));
  const r = await jigKnowledge(dir, ["reviewed", "feature-a", "--date", "2026-01-02"]);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(
    fs.readFileSync(file),
    Buffer.concat([Buffer.from("---\nid: feature-a\ntype: feature\nstatus: active\nsummary: a"), Buffer.from([0xff]), Buffer.from("b\nreviewed_at: 2026-01-02\n---\n")]),
  );
});
