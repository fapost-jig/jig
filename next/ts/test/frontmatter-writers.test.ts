// The frontmatter writers of the port: `setScalar` (bash's `fm_set`, `_fm_quote_scalar`) of core/knowledge/summary.ts and
// `setList` (`fm_list_set`, `_fm_quote_item`) of core/knowledge/stages.ts, on the text of a document, and the
// add/remove of a list item through `jig knowledge stages`, which is how the port reaches `fm_list_add` / `fm_list_remove`.
// Moved from tests/frontmatter.t.sh (task bash-tests-to-ts-7).

import assert from "node:assert/strict";
import { test } from "node:test";
import { setList } from "../src/core/knowledge/stages.ts";
import { setScalar } from "../src/core/knowledge/summary.ts";
import type { Doc } from "../src/core/knowledge/doc.ts";
import { scanBlock } from "../src/core/storage/frontmatter-bash.ts";
import { getList, getScalar } from "../src/core/storage/frontmatter-bash.ts";
import { doc as knowledgeDoc, jigKnowledge, project, read } from "./knowledge-helpers.ts";

function mk(text: string): Doc {
  const s = scanBlock(text);
  return { rel: "doc.md", text, block: s?.block ?? "", has: s?.closed === true };
}

const BASE = "---\nid: feature-x\ntype: feature\nstatus: active\n---\nBody text.\n";

function setOk(text: string, key: string, value: string): string {
  const r = setScalar(mk(text), key, value);
  assert.ok(r.ok, r.ok ? "" : r.message);
  return r.text;
}

test("fm_set: a present scalar is replaced in place and the body stays; an absent one goes just before the closing fence", () => {
  const replaced = setOk(BASE, "status", "deprecated");
  assert.equal(replaced, "---\nid: feature-x\ntype: feature\nstatus: deprecated\n---\nBody text.\n");
  const appended = setOk("---\nid: feature-x\ntype: feature\n---\nBody text.\n", "status", "active");
  assert.equal(appended, "---\nid: feature-x\ntype: feature\nstatus: active\n---\nBody text.\n");
});

test("fm_set: a document without frontmatter is refused", () => {
  assert.deepEqual(setScalar(mk("# No frontmatter\n"), "status", "active"), { ok: false, message: "" });
});

test("fm_set: a scalar is quoted when plain YAML would read it as anything else, and only then", () => {
  const colon = setOk(BASE, "summary", "Terms: a, b");
  assert.ok(colon.split("\n").includes('summary: "Terms: a, b"'));
  assert.equal(getScalar(scanBlock(colon)?.block ?? "", "summary"), "Terms: a, b");
  const indicator = setOk(BASE, "summary", "- not a list item");
  assert.ok(indicator.split("\n").includes('summary: "- not a list item"'));
  assert.equal(getScalar(scanBlock(indicator)?.block ?? "", "summary"), "- not a list item");
  assert.ok(setOk(BASE, "status", "active").includes("status: active\n"));
  assert.ok(!setOk("---\nid: x\ntype: feature\n---\n", "status", "active").includes('"active"'));
  assert.ok(setOk("---\nid: adr-0001-x\ntype: adr\n---\nBody text.\n", "date", "2026-09-09").split("\n").includes("date: 2026-09-09"));
});

test("fm_set: a value holding a hash or a quote is refused with bash's message, and a key that holds a list is refused", () => {
  for (const value of ["has # hash", 'has " quote']) {
    const r = setScalar(mk("---\nid: feature-x\ntype: feature\n---\nBody text.\n"), "summary", value);
    assert.deepEqual(r, { ok: false, message: `jig: error: frontmatter: summary may not contain '#' or '"': ${value}\n` });
  }
  const r = setScalar(mk("---\nid: x\nsummary: [a]\n---\n"), "summary", "x");
  assert.deepEqual(r, { ok: false, message: "jig: error: frontmatter: summary holds a list; use fm_list_set\n" });
});

test("fm_list_set: an inline list becomes a block list, the body untouched; an empty list becomes brackets", () => {
  const inline = setList(mk("---\nid: feature-x\ndomains: [core, scripts]\n---\nBody.\n"), "domains", ["core", "new"]);
  assert.equal(inline.text, "---\nid: feature-x\ndomains:\n  - core\n  - new\n---\nBody.\n");
  const body = "# Heading\n\nBody paragraph that must survive.\n";
  const kept = setList(mk(`---\nid: feature-x\ndomains: [core]\n---\n${body}`), "domains", ["core", "ui"]);
  assert.ok(kept.text?.endsWith(`---\n${body}`));
  const emptied = setList(mk('---\nid: feature-x\npaths:\n  - "src/**"\n  - README.md\n---\nBody.\n'), "paths", []);
  assert.equal(emptied.text, "---\nid: feature-x\npaths: []\n---\nBody.\n");
});

test("fm_list_set: items are quoted only when they hold syntax characters; a document without frontmatter or an item with a hash is refused", () => {
  const quoted = setList(mk("---\nid: feature-x\npaths: []\n---\n"), "paths", ["src/**", "plain"]);
  assert.equal(quoted.text, '---\nid: feature-x\npaths:\n  - "src/**"\n  - plain\n---\n');
  assert.deepEqual(getList(scanBlock(quoted.text ?? "")?.block ?? "", "paths"), ["src/**", "plain"]);
  assert.deepEqual(setList(mk("# none\n"), "paths", ["a"]), { message: "" });
  assert.equal(setList(mk("---\nid: x\n---\n"), "paths", ["a#b"]).text, undefined);
});

test("fm_list_add and fm_list_remove: adding appends, adding a present item or removing an absent one changes nothing, removing the last leaves brackets", async (t) => {
  const dir = project(t);
  const A = ".ai/knowledge/features/thing.md";
  knowledgeDoc(dir, "features/thing.md", { id: "feature-thing", type: "feature", status: "active", stages: "[review]" });
  assert.equal((await jigKnowledge(dir, ["stages", "add", "feature-thing", "review"])).code, 0);
  assert.ok(read(dir, A).includes("stages: [review]\n"), "adding a present item leaves the document as it was");
  assert.equal((await jigKnowledge(dir, ["stages", "remove", "feature-thing", "implement"])).code, 0);
  assert.ok(read(dir, A).includes("stages: [review]\n"), "removing an absent item leaves the document as it was");
  await jigKnowledge(dir, ["stages", "add", "feature-thing", "implement"]);
  assert.ok(read(dir, A).includes("stages:\n  - review\n  - implement\n"));
  await jigKnowledge(dir, ["stages", "remove", "feature-thing", "implement"]);
  assert.ok(read(dir, A).includes("stages:\n  - review\n"));
  await jigKnowledge(dir, ["stages", "remove", "feature-thing", "review"]);
  assert.ok(read(dir, A).includes("stages: []\n"));
  assert.ok(!read(dir, A).includes("  - "));
});
