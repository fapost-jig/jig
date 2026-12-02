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

test("new: the template with its id, domains and paths, moved into place whole; the path is printed", async (t) => {
  const dir = project(t);
  templates(dir);
  const before = revisions(dir);
  const r = await jigKnowledge(dir, ["new", "feature", "widget", "--domains", " a, b ,", "--paths", "src/**", "--proposed"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, ".ai/knowledge/features/widget.md\n");
  assert.equal(
    read(dir, ".ai/knowledge/features/widget.md"),
    '---\nid: feature-widget\ntype: feature\nstatus: proposed\ndomains:\n  - a\n  - b\npaths:\n  - "src/**"\nsummary: S.\n---\n# <Title>\n',
  );
  assert.equal(revisions(dir) - before, 1);
  assert.deepEqual(fs.readdirSync(path.join(dir, ".ai/knowledge/features")), ["widget.md"]);
  const again = await jigKnowledge(dir, ["new", "feature", "widget"]);
  assert.equal(again.err, "jig: error: knowledge: document already exists: .ai/knowledge/features/widget.md\n");
});

test("new: an adr is named and dated by the day; a domain pack claims its domain; bad names and types are refused", async (t) => {
  const dir = project(t);
  templates(dir);
  // The day of JIG_NOW in the local time zone, as `date +%Y-%m-%d` gives it.
  const now = new Date(1795788180 * 1000);
  const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const stamp = day.replaceAll("-", "");
  const adr = await jigKnowledge(dir, ["new", "adr", "pick-x"]);
  assert.equal(adr.out, `.ai/knowledge/adr/${stamp}-pick-x.md\n`);
  assert.match(read(dir, `.ai/knowledge/adr/${stamp}-pick-x.md`), new RegExp(`^---\nid: adr-${stamp}-pick-x\n.*date: ${day}\n---\n`, "s"));
  const pack = await jigKnowledge(dir, ["new", "domain", "billing"]);
  assert.equal(pack.out, ".ai/knowledge/domains/billing/OVERVIEW.md\n");
  assert.match(read(dir, ".ai/knowledge/domains/billing/OVERVIEW.md"), /domains:\n {2}- billing\n/);
  assert.equal((await jigKnowledge(dir, ["new", "feature", "Bad"])).err, "jig: error: knowledge: invalid name 'Bad': expected [a-z0-9-], no leading or trailing '-'\n");
  assert.equal((await jigKnowledge(dir, ["new", "thing", "x"])).err, "jig: error: knowledge: unknown type 'thing' (expected one of: feature adr convention domain glossary rule)\n");
  assert.equal((await jigKnowledge(dir, ["new", "feature", "x", "--domains", "a#b"])).err, 'jig: error: frontmatter: domains item may not contain "#": a#b\njig: error: knowledge new: invalid --domains value: a#b\n');
  assert.equal(fs.existsSync(path.join(dir, ".ai/knowledge/features/x.md")), false);
});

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

test("new --copy: the body under the template's frontmatter, another tool's frontmatter dropped, secrets refused until reviewed", async (t) => {
  const dir = project(t);
  templates(dir);
  write(dir, "notes.mdc", "---\nglobs: x\n---\nBody line\n");
  const r = await jigKnowledge(dir, ["new", "convention", "notes", "--copy", "notes.mdc"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, "copied notes.mdc -> .ai/knowledge/conventions/notes.md (proposed)\n");
  assert.equal(
    r.err,
    "jig: warning: knowledge new: no obvious secrets in notes.mdc; the check finds obvious ones only, so read the file before it is committed\n" +
      "removed frontmatter:\n---\nglobs: x\n---\n" +
      "jig: the original notes.mdc stays where it is; another tool may still load it, and jig never deletes it\n",
  );
  assert.equal(read(dir, ".ai/knowledge/conventions/notes.md"), "---\nid: convention-notes\ntype: convention\nstatus: proposed\ndomains: []\npaths: []\nsummary: S.\n---\n\nBody line\n");
  write(dir, "secret.md", "a\napi_key = abcdefghijkl\nAKIAABCDEFGHIJKLMNOP and token: abcdefghij\n");
  const s = await jigKnowledge(dir, ["new", "convention", "secret", "--copy", "secret.md"]);
  assert.equal(s.code, 1);
  assert.equal(
    s.err,
    "  line 2: assignment\n  line 3: aws-access-key\njig: error: knowledge new: possible secrets in secret.md (above); look at those lines, remove real secrets from the file, then run again with --secrets-reviewed\n",
  );
  const ok = await jigKnowledge(dir, ["new", "convention", "secret", "--copy", "secret.md", "--secrets-reviewed"]);
  assert.equal(ok.code, 0, ok.err);
  commitAll(dir);
  assert.equal((await jigKnowledge(dir, ["new", "convention", "again", "--copy", "notes.mdc"])).err, "jig: error: knowledge new: notes.mdc is tracked by git; link it in place with --source instead\n");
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

test("accept makes a proposal resolvable and records a stub's source; anything not proposed is refused before any write", async (t) => {
  const dir = project(t);
  doc(dir, "features/a.md", { id: "feature-a", type: "feature", status: "proposed" });
  doc(dir, "adr/b.md", { id: "adr-b", type: "adr", status: "proposed" });
  doc(dir, "features/c.md", { id: "feature-c", type: "feature", status: "active" });
  const refused = await jigKnowledge(dir, ["accept", "feature-a", "feature-c"]);
  assert.equal(refused.err, "jig: error: knowledge: not a proposed document: feature-c (status: active)\n");
  assert.match(read(dir, ".ai/knowledge/features/a.md"), /status: proposed/);
  const r = await jigKnowledge(dir, ["accept", "feature-a", "adr-b", "feature-a"]);
  assert.equal(r.out, "accepted   .ai/knowledge/features/a.md  (status: active)\naccepted   .ai/knowledge/adr/b.md  (status: accepted)\nknowledge accept: 2 accepted\n");
  write(dir, ".ai/knowledge/sources/s.md", "---\nid: convention-s\ntype: convention\nstatus: proposed\nsource: docs/untracked.md\n---\n");
  write(dir, "docs/untracked.md", "x\n");
  assert.equal(
    (await jigKnowledge(dir, ["accept", "convention-s"])).err,
    "jig: error: knowledge accept: convention-s links docs/untracked.md, which is missing, invalid or not tracked by git with this exact case; fix the link or reject it\n",
  );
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

test("supersede retires the old document and names it in the new one; mismatches are refused", async (t) => {
  const dir = project(t);
  doc(dir, "features/old.md", { id: "feature-old", type: "feature", status: "active" });
  doc(dir, "features/new.md", { id: "feature-new", type: "feature", status: "active" });
  doc(dir, "adr/x.md", { id: "adr-x", type: "adr", status: "accepted" });
  assert.equal(
    (await jigKnowledge(dir, ["supersede", "feature-old", "--by", "adr-x"])).err,
    "jig: error: knowledge supersede: feature-old is type feature but adr-x is type adr; a document is replaced by one of its own type\n",
  );
  assert.equal((await jigKnowledge(dir, ["supersede", "feature-old"])).err, "jig: error: usage: jig knowledge supersede <old-id> --by <new-id>\n");
  const r = await jigKnowledge(dir, ["supersede", "feature-old", "--by", "feature-new"]);
  assert.equal(r.out, "superseded .ai/knowledge/features/old.md  by feature-new\nsupersedes .ai/knowledge/features/new.md  feature-old\n");
  assert.match(read(dir, ".ai/knowledge/features/old.md"), /status: superseded/);
  assert.match(read(dir, ".ai/knowledge/features/new.md"), /supersedes: feature-old/);
  assert.equal((await jigKnowledge(dir, ["supersede", "feature-old", "--by", "feature-new"])).err, "jig: error: knowledge supersede: feature-old is already superseded\n");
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

// tests/knowledge.t.sh's test_new_copy_rejects_a_hard_link, which no recording can replay (the recorder rebuilds two
// names of one file as two files): a hard link can be a file outside the repository.
test("new --copy: a hard link is refused and nothing is written", async (t) => {
  const dir = project(t);
  templates(dir);
  write(dir, "notes/rules.md", "rules\n");
  fs.linkSync(path.join(dir, "notes/rules.md"), path.join(dir, "notes/twin.md"));
  const r = await jigKnowledge(dir, ["new", "convention", "copystub", "--copy", "notes/twin.md", "--domains", "a"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /is a hard link \(2 links\)/);
  assert.equal(fs.existsSync(path.join(dir, ".ai/knowledge/conventions/copystub.md")), false);
});
