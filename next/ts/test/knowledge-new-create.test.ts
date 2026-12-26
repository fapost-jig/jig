// `jig knowledge new` with the framework's own templates, in-process: the files it creates, the status a flag sets and
// what it refuses before it writes (moved from v0.51.2 tests/knowledge.t.sh, task bash-tests-to-ts-4). knowledge-writes
// holds `--source` and `--copy` with templates of its own; these tests read the real ones, so a change to a template that
// breaks a command shows here.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { jigContext } from "./context-helpers.ts";
import { PINNED_DAY, PINNED_STAMP, readOnlyDirs } from "./fixture-helpers.ts";
import { jigKnowledge, project, read } from "./knowledge-helpers.ts";
import { filesIn, installTemplates } from "./knowledge-validate-helpers.ts";

const day = PINNED_DAY;
const stamp = PINNED_STAMP;

function fresh(t: { after(fn: () => void): void }): string {
  const dir = project(t);
  installTemplates(dir);
  return dir;
}

test("new: a feature, a convention and an adr land at their paths with their ids, the adr dated and headed", async (t) => {
  const dir = fresh(t);
  const f = await jigKnowledge(dir, ["new", "feature", "my-feature"]);
  assert.deepEqual([f.code, f.out], [0, ".ai/knowledge/features/my-feature.md\n"]);
  assert.match(read(dir, ".ai/knowledge/features/my-feature.md"), /^---\nid: feature-my-feature\n/);
  const c = await jigKnowledge(dir, ["new", "convention", "my-convention"]);
  assert.deepEqual([c.code, c.out], [0, ".ai/knowledge/conventions/my-convention.md\n"]);
  assert.match(read(dir, ".ai/knowledge/conventions/my-convention.md"), /^---\nid: convention-my-convention\n/);
  const a = await jigKnowledge(dir, ["new", "adr", "my-decision"]);
  assert.deepEqual([a.code, a.out], [0, `.ai/knowledge/adr/${stamp}-my-decision.md\n`]);
  const adr = read(dir, `.ai/knowledge/adr/${stamp}-my-decision.md`);
  assert.match(adr, new RegExp(`^---\nid: adr-${stamp}-my-decision\n`));
  assert.ok(adr.includes(`\ndate: ${day}\n`));
  assert.ok(adr.includes("\nstatus: accepted\n"));
  assert.ok(adr.includes("\n# <Decision in one sentence>\n"));
  assert.ok(read(dir, ".ai/knowledge/features/my-feature.md").includes("\nstatus: active\n"));
});

test("new: a second document of the same name, even an adr of the same day, is refused and leaves nothing behind", async (t) => {
  const dir = fresh(t);
  await jigKnowledge(dir, ["new", "adr", "fourth"]);
  const again = await jigKnowledge(dir, ["new", "adr", "fourth"]);
  assert.equal(again.code, 1);
  assert.equal(again.err, `jig: error: knowledge: document already exists: .ai/knowledge/adr/${stamp}-fourth.md\n`);
  await jigKnowledge(dir, ["new", "feature", "dup"]);
  const dup = await jigKnowledge(dir, ["new", "feature", "dup"]);
  assert.equal(dup.err, "jig: error: knowledge: document already exists: .ai/knowledge/features/dup.md\n");
  assert.deepEqual(filesIn(dir, ".ai/knowledge/features"), ["dup.md"]);
  assert.deepEqual(filesIn(dir, ".ai/knowledge/adr"), [`${stamp}-fourth.md`]);
});

test("new: --domains and --paths are written as block lists, a glob quoted and a plain word not, --proposed in either place", async (t) => {
  const dir = fresh(t);
  const first = await jigKnowledge(dir, ["new", "feature", "widget", "--domains", " core, ui ,", "--paths", "src/widget/**, README.md"]);
  assert.equal(first.code, 0, first.err);
  assert.equal(filesIn(dir, ".ai/runtime/revision").filter((n) => /^[0-9]+$/.test(n)).length, 1, "one document raises the revision once");
  const body = read(dir, ".ai/knowledge/features/widget.md");
  const front = '---\nid: feature-widget\ntype: feature\nstatus: active\ndomains:\n  - core\n  - ui\npaths:\n  - "src/widget/**"\n  - README.md\n---\n';
  assert.equal(body.slice(0, front.length), front);
  for (const [name, args] of [
    ["after", ["--domains", "core, ui", "--paths", "src/widget/**, README.md", "--proposed"]],
    ["before", ["--proposed", "--domains", "core, ui", "--paths", "src/widget/**, README.md"]],
  ] as const) {
    const r = await jigKnowledge(dir, ["new", "feature", `widget-${name}`, ...args]);
    assert.equal(r.code, 0, r.err);
    const text = read(dir, `.ai/knowledge/features/widget-${name}.md`);
    assert.equal(text, body.replace("id: feature-widget", `id: feature-widget-${name}`).replace("status: active", "status: proposed"));
  }
});

test("new --proposed: a feature, an adr and a rule are proposed, a rule takes its domain's name, and without the flag the template's status stays", async (t) => {
  const dir = fresh(t);
  const f = await jigKnowledge(dir, ["new", "feature", "my-feature", "--proposed"]);
  assert.equal(f.out, ".ai/knowledge/features/my-feature.md\n");
  assert.ok(read(dir, ".ai/knowledge/features/my-feature.md").includes("\nstatus: proposed\n"));
  const a = await jigKnowledge(dir, ["new", "adr", "my-decision", "--proposed"]);
  assert.equal(a.out, `.ai/knowledge/adr/${stamp}-my-decision.md\n`);
  const adr = read(dir, `.ai/knowledge/adr/${stamp}-my-decision.md`);
  assert.ok(adr.includes(`id: adr-${stamp}-my-decision\n`));
  assert.ok(adr.includes("\nstatus: proposed\n"));
  assert.ok(!adr.includes("status: accepted"));
  assert.ok(adr.includes(`\ndate: ${day}\n`));
  assert.ok(adr.includes("\n# <Decision in one sentence>\n"));
  const r = await jigKnowledge(dir, ["new", "rule", "payments", "--proposed"]);
  assert.equal(r.out, ".ai/knowledge/domains/payments/RULES.md\n");
  const rule = read(dir, ".ai/knowledge/domains/payments/RULES.md");
  assert.ok(rule.includes("id: rule-payments\n"));
  assert.ok(rule.includes("\nstatus: proposed\n"));
  assert.ok(rule.includes("\ndomains:\n  - payments\n"));
});

test("new: bad types, names and words are refused with their messages", async (t) => {
  const dir = fresh(t);
  const err = async (...a: string[]): Promise<string> => (await jigKnowledge(dir, ["new", ...a])).err;
  assert.equal(await err("bogus", "slug"), "jig: error: knowledge: unknown type 'bogus' (expected one of: feature adr convention domain glossary rule)\n");
  const name = (n: string): string => `jig: error: knowledge: invalid name '${n}': expected [a-z0-9-], no leading or trailing '-'\n`;
  assert.equal(await err("feature", "../evil"), name("../evil"));
  assert.equal(await err("feature", "Bad_Slug"), name("Bad_Slug"));
  assert.equal(await err("feature", "Bad"), name("Bad"));
  const usage = await jigKnowledge(dir, ["new", "feature"]);
  assert.equal(usage.code, 1);
  assert.match(usage.err, /^jig: error: usage: jig knowledge check \[--quiet\]\n.*\n? *jig knowledge new <feature\|adr\|convention> <slug> /);
  assert.equal(await err("feature", "widget", "--status", "active"), "jig: error: knowledge new: unknown argument: --status\n");
  assert.deepEqual(filesIn(dir, ".ai/knowledge/features"), []);
});

test("new: a domain, a rule and a glossary of a domain pack take the domain as their id and their only domain; a bad domain is refused", async (t) => {
  const dir = fresh(t);
  for (const [type, file, prefix] of [
    ["domain", "OVERVIEW.md", "domain"],
    ["rule", "RULES.md", "rule"],
    ["glossary", "GLOSSARY.md", "glossary"],
  ] as const) {
    const r = await jigKnowledge(dir, ["new", type, "payments"]);
    assert.equal(r.out, `.ai/knowledge/domains/payments/${file}\n`, r.err);
    const body = read(dir, `.ai/knowledge/domains/payments/${file}`);
    assert.ok(body.includes(`id: ${prefix}-payments\n`), type);
    assert.ok(body.includes("\ndomains:\n  - payments\n"), type);
  }
  const bad = await jigKnowledge(dir, ["new", "domain", "Bad Name"]);
  assert.equal(bad.code, 1);
  assert.match(bad.err, /^jig: error: knowledge: invalid domain 'Bad Name'/);
  assert.equal(fs.existsSync(path.join(dir, ".ai/knowledge/domains/Bad Name")), false);
  const trav = await jigKnowledge(dir, ["new", "rule", "../escape"]);
  assert.match(trav.err, /^jig: error: knowledge: invalid domain '\.\.\/escape'/);
  assert.deepEqual(filesIn(dir, ".ai/knowledge/domains"), ["payments"]);
});

test("new: a --domains or --paths item the reader would cut at a # is refused, proposed or not, and no file is left", async (t) => {
  const dir = fresh(t);
  for (const proposed of [[], ["--proposed"]]) {
    const d = await jigKnowledge(dir, ["new", "feature", "widget", ...proposed, "--domains", "bad#value"]);
    assert.equal(d.code, 1);
    assert.equal(d.err, 'jig: error: frontmatter: domains item may not contain "#": bad#value\njig: error: knowledge new: invalid --domains value: bad#value\n');
    const p = await jigKnowledge(dir, ["new", "feature", "widget", ...proposed, "--paths", "bad#glob"]);
    assert.equal(p.code, 1);
    assert.match(p.err, /jig: error: knowledge new: invalid --paths value: bad#glob\n$/);
    assert.deepEqual(filesIn(dir, ".ai/knowledge/features"), []);
  }
});

test("new: a directory that cannot be written is a message, and leaves nothing", readOnlyDirs, async (t) => {
  const dir = fresh(t);
  const features = path.join(dir, ".ai/knowledge/features");
  fs.mkdirSync(features, { recursive: true });
  fs.chmodSync(features, 0o555);
  t.after(() => {
    // The project's own cleanup may have removed the directory first.
    if (fs.existsSync(features)) fs.chmodSync(features, 0o755);
  });
  const r = await jigKnowledge(dir, ["new", "feature", "widget", "--proposed"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /^jig: error: knowledge new: could not write \.ai\/knowledge\/features\/widget\.md\n/);
  assert.deepEqual(filesIn(dir, ".ai/knowledge/features"), []);
});

test("new --proposed: the proposal is listed, passes the check and is promoted by accept, an adr to accepted", async (t) => {
  const dir = fresh(t);
  await jigKnowledge(dir, ["new", "feature", "widget", "--proposed", "--domains", "core"]);
  await jigKnowledge(dir, ["new", "adr", "my-decision", "--proposed", "--domains", "core"]);
  const adr = `adr-${stamp}-my-decision`;
  const listed = await jigKnowledge(dir, ["proposed"]);
  assert.equal(listed.code, 0);
  assert.ok(listed.out.split("\n").includes("proposed:  feature-widget  (feature)  .ai/knowledge/features/widget.md"), listed.out);
  assert.ok(listed.out.split("\n").includes(`proposed:  ${adr}  (adr)  .ai/knowledge/adr/${stamp}-my-decision.md`), listed.out);
  const check = await jigKnowledge(dir, ["check"]);
  assert.equal(check.code, 0);
  assert.match(check.out, /0 failures/);
  const f = await jigKnowledge(dir, ["accept", "feature-widget"]);
  assert.equal(f.code, 0, f.err);
  assert.match(f.out, /^accepted {3}\.ai\/knowledge\/features\/widget\.md {2}\(status: active\)$/m);
  assert.ok(read(dir, ".ai/knowledge/features/widget.md").includes("\nstatus: active\n"));
  const a = await jigKnowledge(dir, ["accept", adr]);
  assert.match(a.out, new RegExp(`^accepted {3}\\.ai/knowledge/adr/${stamp}-my-decision\\.md {2}\\(status: accepted\\)$`, "m"));
  assert.ok(read(dir, `.ai/knowledge/adr/${stamp}-my-decision.md`).includes("\nstatus: accepted\n"));
});

test("new --proposed: context resolves nothing of it until accept, and then catalogs it", async (t) => {
  const dir = fresh(t);
  await jigKnowledge(dir, ["new", "feature", "ctxtest", "--proposed", "--domains", "core"]);
  const resolve = (): ReturnType<typeof jigContext> => jigContext(dir, ["resolve", "--no-task", "--domains", "core", "--catalog"]);
  const before = await resolve();
  assert.equal(before.code, 0, before.err);
  assert.doesNotMatch(before.out, /ctxtest/);
  const accepted = await jigKnowledge(dir, ["accept", "feature-ctxtest"]);
  assert.equal(accepted.code, 0, accepted.err);
  const after = await resolve();
  assert.equal(after.code, 0, after.err);
  assert.match(after.out, /^catalog: {3}\.ai\/knowledge\/features\/ctxtest\.md /m);
});
