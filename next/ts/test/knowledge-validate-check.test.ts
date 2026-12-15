// `jig knowledge check`: the validation scenarios of tests/knowledge.t.sh of v0.51.2 that no other test of the port
// holds (task bash-tests-to-ts-4); the rest of the check is knowledge-check.test.ts. Each test is a project with the
// documents of several scenarios and the whole output asserted, so a line that appears where it should not fails too.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { lines, windowsLinkCheck } from "./fixture-helpers.ts";
import { repoRoot } from "./helpers.ts";
import { doc, jigKnowledge, project, write } from "./knowledge-helpers.ts";

const S = '"S."';
const fm = (id: string, type: string, status: string, rest = ""): string =>
  `---\nid: ${id}\ntype: ${type}\nstatus: ${status}\nsummary: S.\n${rest}---\n`;

test("check: a feature may not be accepted, an adr may be superseded", async (t) => {
  const dir = project(t);
  doc(dir, "features/bad.md", { id: "feature-bad", type: "feature", status: "accepted", summary: S, domains: ["core"] });
  write(dir, ".ai/knowledge/adr/20260101-decision.md", fm("adr-20260101-decision", "adr", "superseded", "date: 2026-01-01\ndomains: [core]\n"));
  write(dir, ".ai/knowledge/adr/20260102-next.md", fm("adr-20260102-next", "adr", "accepted", "date: 2026-01-02\ndomains: [core]\nsupersedes: adr-20260101-decision\n"));
  const r = await jigKnowledge(dir, ["check"]);
  assert.equal(r.code, 1);
  assert.equal(
    r.out,
    "FAIL .ai/knowledge/features/bad.md: missing or invalid status\nknowledge check: 6 documents, 1 failures, 0 warnings\n",
  );
});

test("check: an adr file named for day 00 or dated in another format fails; a legacy and a dated name together pass", async (t) => {
  const dir = project(t);
  const adr = (name: string, date: string): void =>
    write(dir, `.ai/knowledge/adr/${name}.md`, fm(`adr-${name}`, "adr", "accepted", `date: ${date}\ndomains: [core]\n`));
  adr("20260100-decision", "2026-01-00");
  adr("0001-baddate", "01/01/2026");
  adr("0002-legacy", "2026-01-01");
  adr("20261211-dated", "2026-12-11");
  const r = await jigKnowledge(dir, ["check"]);
  assert.equal(r.code, 1);
  assert.deepEqual(lines(r.out), [
    "FAIL .ai/knowledge/adr/0001-baddate.md: missing or invalid date",
    "FAIL .ai/knowledge/adr/20260100-decision.md: ADR file name starts with an invalid date: 20260100",
    "knowledge check: 7 documents, 2 failures, 0 warnings",
  ]);
  fs.rmSync(path.join(dir, ".ai/knowledge/adr/0001-baddate.md"));
  fs.rmSync(path.join(dir, ".ai/knowledge/adr/20260100-decision.md"));
  const ok = await jigKnowledge(dir, ["check"]);
  assert.equal(ok.code, 0);
  assert.equal(ok.out, "knowledge check: 5 documents, 0 failures, 0 warnings\n");
});

test("check: supersedes a known id passes; a proposed feature and a proposed legacy-numbered adr pass without a warning", async (t) => {
  const dir = project(t);
  doc(dir, "features/old.md", { id: "feature-old", type: "feature", status: "deprecated", domains: ["core"] });
  doc(dir, "features/new.md", { id: "feature-new", type: "feature", status: "active", summary: S, domains: ["core"], supersedes: "feature-old" });
  doc(dir, "features/prop.md", { id: "feature-prop", type: "feature", status: "proposed", domains: ["core"] });
  write(dir, ".ai/knowledge/adr/0001-prop.md", "---\nid: adr-0001-prop\ntype: adr\nstatus: proposed\ndate: 2026-01-01\ndomains: [core]\n---\n");
  const r = await jigKnowledge(dir, ["check"]);
  assert.equal(r.code, 0);
  assert.equal(r.out, "knowledge check: 7 documents, 0 failures, 0 warnings\n");
});

test("check: a bare directory with no file under it warns, ? is no wildcard, domains alone need no paths, lists and comments are read", async (t) => {
  const dir = project(t);
  write(dir, "README.md", "x\n");
  write(dir, "src/widget/a.txt", "x\n");
  fs.mkdirSync(path.join(dir, "src/empty"), { recursive: true });
  const f = (name: string, body: string): void => write(dir, `.ai/knowledge/features/${name}.md`, `---\nid: feature-${name}\n${body}---\n`);
  const head = "type: feature\nstatus: active\nsummary: S.\n";
  f("a-empty", `${head}paths:\n  - "src/empty/"\n`);
  f("b-question", `${head}paths:\n  - "READM?.md"\n`);
  f("c-domains", `${head}domains: [core]\n`);
  f("d-lists", `${head}domains: ["core", scripts]\npaths:\n  - "README.md"\n  - "does/not/exist/**"\n`);
  f("e-comments", "type: feature   # a comment\nstatus: active  # another\nsummary: S.\ndomains: [core]\n");
  f("f-bare-dir", `${head}paths:\n  - "src/widget/"\n`);
  const r = await jigKnowledge(dir, ["check"]);
  assert.equal(r.code, 0);
  assert.deepEqual(lines(r.out), [
    "WARN .ai/knowledge/features/a-empty.md: paths glob matches no file: src/empty/",
    "WARN .ai/knowledge/features/b-question.md: paths glob matches no file: READM?.md",
    "WARN .ai/knowledge/features/d-lists.md: paths glob matches no file: does/not/exist/**",
    "knowledge check: 9 documents, 0 failures, 3 warnings",
  ]);
});

test("check: a comment after the id is not part of it", async (t) => {
  const dir = project(t);
  write(dir, ".ai/knowledge/features/a.md", "---\nid: feature-a   # a trailing comment\ntype: feature\nstatus: active\nsummary: S.\ndomains: [core]\n---\n");
  write(dir, ".ai/knowledge/features/b.md", "---\nid: feature-a\ntype: feature\nstatus: active\nsummary: S.\ndomains: [core]\n---\n");
  const r = await jigKnowledge(dir, ["check"]);
  assert.equal(r.out, "FAIL .ai/knowledge/features/b.md: duplicate id: feature-a\nknowledge check: 5 documents, 1 failures, 0 warnings\n");
});

test("check: load always, domain and matched pass, a topic with an underscore fails, valid topics pass", async (t) => {
  const dir = project(t);
  const f = (name: string, extra: string): void =>
    write(dir, `.ai/knowledge/features/${name}.md`, `---\nid: feature-${name}\ntype: feature\nstatus: active\nsummary: S.\ndomains: [core]\n${extra}---\n`);
  f("always", "load: always\n");
  f("domain", "load: domain\n");
  f("matched", "load: matched\n");
  f("topics-ok", "topics: [refunds, order-flow]\n");
  f("topics-bad", "topics: [Bad_Topic]\n");
  const r = await jigKnowledge(dir, ["check"]);
  assert.equal(r.code, 1);
  assert.equal(
    r.out,
    "FAIL .ai/knowledge/features/topics-bad.md: invalid topic: Bad_Topic (expected [a-z0-9-], no leading or trailing '-')\nknowledge check: 8 documents, 1 failures, 0 warnings\n",
  );
});

test("check: a domain pack's RULES.md and GLOSSARY.md are not exempt as global documents", async (t) => {
  const dir = project(t);
  write(dir, ".ai/knowledge/domains/payments/RULES.md", "---\ntype: rule\nstatus: active\ndomains: [payments]\nsummary: S.\n---\n");
  write(dir, ".ai/knowledge/domains/payments/GLOSSARY.md", "---\ntype: glossary\nstatus: active\ndomains: [payments]\nsummary: S.\n---\n");
  const r = await jigKnowledge(dir, ["check", "--quiet"]);
  assert.equal(r.code, 1);
  assert.deepEqual(lines(r.out), [
    "FAIL .ai/knowledge/domains/payments/GLOSSARY.md: missing or invalid id",
    "FAIL .ai/knowledge/domains/payments/RULES.md: missing or invalid id",
  ]);
});

test("check: a project that is not initialised is refused", async (t) => {
  const dir = project(t);
  fs.rmSync(path.join(dir, ".ai/config.yaml"));
  const r = await jigKnowledge(dir, ["check"]);
  assert.equal(r.code, 1);
  assert.equal(r.err, "jig: error: project is not initialised; run: jig init\n");
});

test("check: this repository's own knowledge has no failure", { skip: !fs.existsSync(path.join(repoRoot, ".ai", "knowledge")) ? "no knowledge in this tree" : windowsLinkCheck.skip }, async () => {
  // JIG_INTERNAL_REDRAW keeps the checkout recorder from writing into the tree the test runs in.
  const r = await jigKnowledge(repoRoot, ["check", "--quiet"], "", { JIG_INTERNAL_REDRAW: "1" });
  assert.equal(r.out, "");
  assert.equal(r.code, 0);
});
