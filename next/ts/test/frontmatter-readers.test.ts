// The frontmatter readers of the port, on the corners of the grammar bash's `fm_has`, `fm_block`, `fm_get`, `fm_list`,
// `fm_keys` and `fm_body_start` answered (scripts/lib/frontmatter.sh, schemas/frontmatter.md): `scanBlock`, `getScalar`
// and `getList` of core/storage/frontmatter-bash.ts, and the YAML reader's key order and body line.
// Moved from tests/frontmatter.t.sh (task bash-tests-to-ts-7); a port reads any file 0.51.2 reads exactly as 0.51.2 does
// (adr-20261126-jig-1-0-is-rewritten-off-bash-and-the-pilot-picks-the-language).

import assert from "node:assert/strict";
import { test } from "node:test";
import { getList, getScalar, scanBlock } from "../src/core/storage/frontmatter-bash.ts";
import { loadYaml, parseFrontmatter } from "../src/core/storage/frontmatter.ts";

await loadYaml();

/** The block of a document the reader found, or undefined when there is no closed frontmatter (`fm_has` false). */
function blockOf(text: string): string | undefined {
  const s = scanBlock(text);
  return s?.closed === true ? s.block : undefined;
}

const get = (text: string, key: string): string => getScalar(blockOf(text) ?? "", key);
const list = (text: string, key: string): string[] => getList(blockOf(text) ?? "", key).filter((i) => i !== "");

test("fm_has: a closed frontmatter is found, none or an unclosed one is not, and a closing fence with no newline counts", () => {
  assert.equal(scanBlock("---\nid: feature-x\ntype: feature\nstatus: active\n---\n# Body\n")?.closed, true);
  assert.equal(scanBlock("# Just a heading, no frontmatter.\n"), undefined);
  assert.equal(scanBlock("---\nid: feature-x\ntype: feature\n")?.closed, false);
  const bare = "---\nid: x\n---";
  assert.equal(scanBlock(bare)?.closed, true);
  assert.equal(get(bare, "id"), "x");
});

test("fm_block: only the lines between the fences, even with a literal fence in the body; an unclosed one is still read", () => {
  const doc = "---\nid: feature-x\ntype: feature\n---\n# Body\n\nNot part of the block, even a literal `---` line below.\n\n---\n";
  assert.equal(blockOf(doc), "id: feature-x\ntype: feature");
  const open = scanBlock("---\nid: x\n");
  assert.equal(open?.closed, false);
  assert.equal(open?.block, "id: x");
});

test("fm_block: a block with no lines is empty, blank lines inside are kept and blank lines at the end are dropped", () => {
  assert.equal(blockOf("---\n---\n"), "");
  assert.equal(blockOf("---\n\nid: x\n\nnote: y\n\n\n---\n"), "\nid: x\n\nnote: y");
});

test("fm_get and fm_list read the block the same fetched once as from the document", () => {
  const doc = "---\nid: feature-x\ntype: feature\nstatus: active\ndomains:\n  - core\n  - ui\n---\n";
  const block = blockOf(doc) as string;
  assert.deepEqual([getScalar(block, "id"), getScalar(block, "status"), ...getList(block, "domains")], ["feature-x", "active", "core", "ui"]);
  assert.equal(get(doc, "id"), getScalar(block, "id"));
  assert.deepEqual(list(doc, "domains"), getList(block, "domains"));
  const paths = "---\nid: feature-x\npaths:\n  - \"src/**\"\n  - \"README.md\"\n---\n";
  assert.deepEqual(list(paths, "paths"), ["src/**", "README.md"]);
});

test("fm_get: a trailing comment and whitespace are stripped, one pair of double quotes too, a lone quote stays", () => {
  assert.equal(get("---\nid: feature-x   # trailing comment\ntype: feature\n---\n", "id"), "feature-x");
  assert.equal(get('---\ndate: "2026-01-01"\n---\n', "date"), "2026-01-01");
  assert.equal(get('---\npair: "two words"\nlone: "\n---\n', "pair"), "two words");
  assert.equal(get('---\npair: "two words"\nlone: "\n---\n', "lone"), '"');
});

test("fm_get: empty for an absent key, a list, no frontmatter; cuts at the first hash with or without a space", () => {
  assert.equal(get("---\nid: feature-x\n---\n", "supersedes"), "");
  assert.equal(get("---\nid: feature-x\ndomains: [core, scripts]\n---\n", "domains"), "");
  assert.equal(get("# No frontmatter\nid: not-really-a-key\n", "id"), "");
  const doc = "---\nspaced: value  # note\ntight: a#b\n---\n";
  assert.equal(get(doc, "spaced"), "value");
  assert.equal(get(doc, "tight"), "a");
});

test("fm_get: the first of a repeated key, and never a key that only ends in the name or is indented", () => {
  assert.equal(get("---\nid: one\nid: two\n---\n", "id"), "one");
  assert.equal(get("---\nmy_id: wrong\n  id: indented\n---\n", "id"), "");
});

test("fm_list: inline and block forms, empty for an absent key and for empty brackets", () => {
  assert.deepEqual(list('---\nid: feature-x\ndomains: [core, scripts, "core-ext"]\n---\n', "domains"), ["core", "scripts", "core-ext"]);
  assert.deepEqual(list('---\nid: feature-x\npaths:\n  - "src/Flow/**"\n  - scripts/knowledge*\nsupersedes: feature-old\n---\n', "paths"), ["src/Flow/**", "scripts/knowledge*"]);
  assert.deepEqual(list("---\nid: feature-x\ntype: feature\n---\n", "domains"), []);
  assert.deepEqual(list("---\nid: feature-x\ndomains: []\n---\n", "domains"), []);
});

test("fm_list inline: a hash is kept, an empty item dropped; an inline list wins over a block one; one never closed is empty", () => {
  assert.deepEqual(getList('paths: [ "a/*", b#c , , d, ]tail', "paths"), ["a/*", "b#c", "d"]);
  assert.deepEqual(getList("paths:\n  - block\npaths: [inline]", "paths"), ["inline"]);
  assert.deepEqual(getList("paths: [a, b", "paths"), []);
});

test("fm_list block: an item ends at its hash and the list stops at the first other line", () => {
  const doc = "---\ndomains: # note\n  - x # why\n  - \"y z\"\n  -  w  \n  -nope\n  - after\n---\n";
  assert.deepEqual(list(doc, "domains"), ["x", "y z", "w"]);
});

test("a document whose lines end in CRLF reads the same as an LF one", () => {
  const doc = "---\r\nid: x\r\nstatus: active\r\npaths:\r\n  - src/**\r\n---\r\nbody\r\n";
  assert.equal(scanBlock(doc)?.closed, true);
  assert.equal(get(doc, "id"), "x");
  assert.equal(get(doc, "status"), "active");
  assert.deepEqual(list(doc, "paths"), ["src/**"]);
});

test("fm_keys and fm_body_start: the YAML reader keeps the top-level keys in order and names the line the body starts on", () => {
  const doc = "---\nid: feature-x\ntype: feature\nstatus: active\ndomains: [core]\npaths:\n  - \"src/**\"\n---\n# Body starts here\n";
  const fm = parseFrontmatter(doc);
  assert.deepEqual(Object.keys(fm?.data ?? {}), ["id", "type", "status", "domains", "paths"]);
  const body = parseFrontmatter("---\nid: feature-x\ntype: feature\n---\n# Body starts here\n");
  assert.equal(body?.bodyLine, 5);
  assert.equal("---\nid: feature-x\ntype: feature\n---\n# Body starts here\n".split("\n")[(body?.bodyLine ?? 0) - 1], "# Body starts here");
  assert.equal(parseFrontmatter("# Body starts on line 1\n"), undefined);
});
