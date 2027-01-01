// The reader of the decisions a spec marks as differing from the request (core/spec/differs.ts, convention-test-layers,
// layer 1): which list items it takes from spec.md, how far one runs, and the block it adds to a text once.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { differing, differsTail } from "../src/core/spec/differs.ts";
import { specSummary } from "../src/core/spec/roadmap.ts";

const HEADING = "Decisions that differ from the request:";

test("a marked item is taken whole, over its lines, in any section, bullet, case and bold form, with CRLF", () => {
  const spec = [
    "# X",
    "",
    "## Decisions",
    "",
    "- Differs from the request: mail goes out with a prefix — asked: no mail;\r",
    "  because тестеры должны видеть письма.\r",
    "- Another decision, not marked — rejected: it.",
    "",
    "## Scope",
    "* differs FROM the request: star bullet.",
    "- **Differs from the request:** bold with the colon inside.",
    "- **Differs from the request**: bold with the colon outside.",
    "  - Differs from the request: a nested one.",
    "- **Differs from the request: bold to the end.**",
  ].join("\n");
  assert.deepEqual(differing(spec), [
    "mail goes out with a prefix — asked: no mail; because тестеры должны видеть письма.",
    "star bullet.",
    "bold with the colon inside.",
    "bold with the colon outside.",
    "a nested one.",
    "bold to the end.",
  ]);
});

test("an item stops at a blank line, a heading and the next item, nested or numbered; an empty one is none", () => {
  const spec = [
    "- Differs from the request: one.",
    "  - why it is safe",
    "- Differs from the request: two.",
    "",
    "  a paragraph after it",
    "- Differs from the request: three.",
    "## Open questions",
    "- Differs from the request: four.",
    "1. numbered",
    "- Differs from the request:",
    "",
    "Text that says Differs from the request: is no item.",
    "- It differs from the request: not at the start.",
  ].join("\n");
  assert.deepEqual(differing(spec), ["one.", "two.", "three.", "four."]);
});

test("a line that opens with a card's number goes on with the item: a heading has a blank after its #", () => {
  assert.deepEqual(differing("- Differs from the request: one token; asked: a key and secret in\n  #482; because one account.\n###### Next\n"), ["one token; asked: a key and secret in #482; because one account."]);
  assert.deepEqual(differing("- Differs from the request: one.\n#\nrest"), ["one."]);
  assert.equal(specSummary("# X\n\nSummary: one token, as\n#482 asks.\n# Idea\n"), "one token, as #482 asks.", "the spec's summary, read the same way");
});

test("the template's own placeholder is not a decision, a decision that opens with `<` otherwise is", () => {
  const template = fs.readFileSync(path.join(import.meta.dirname, "../../../templates/spec/spec.md"), "utf8");
  assert.ok(template.includes("- Differs from the request: <decision>"), "the template shows the marker");
  assert.deepEqual(differing(template), []);
  assert.deepEqual(differing("- Differs from the request: <video> tags are dropped — asked: kept; because no."), ["<video> tags are dropped — asked: kept; because no."]);
});

test("the block holds only the lines the text does not have, a person's CRLF aside, and each once", () => {
  const lines = ["one — a", "two — б", "one — a"];
  assert.equal(differsTail(lines, "Title\n\nBody.\n"), `\n${HEADING}\n- one — a\n- two — б\n`);
  assert.equal(differsTail(lines, `Title\r\n\r\n${HEADING}\r\n- one — a\r\n`), `\n${HEADING}\n- two — б\n`);
  assert.equal(differsTail(lines, `- one — a\n- two — б\n`), "");
  assert.equal(differsTail([], "Title\n"), "");
  assert.equal(differsTail(["one"], "Title"), `\n\n${HEADING}\n- one\n`, "a title with no line end stays a line of its own");
});

test("a wrapped line that opens with a number goes on with the item unless it is 1 or stands left of the item's text", () => {
  const one = (next: string): string[] => differing(`- Differs from the request: one token; because the contract ends in\n${next}\n`);
  assert.deepEqual(one("  2026. Then a review."), ["one token; because the contract ends in 2026. Then a review."]);
  assert.deepEqual(one("      12) more"), ["one token; because the contract ends in 12) more"]);
  for (const next of ["  1. a list of its own", "  01) a list of its own", " 2026. left of the text", "2. the next item", "  - why"]) {
    assert.deepEqual(one(next), ["one token; because the contract ends in"], next);
  }
});

test("one stray ** goes with a bold opened before the marker: the closing one, and bold of the item's own stays", () => {
  const of = (rest: string): string | undefined => differing(`- **Differs from the request: ${rest}`)[0];
  assert.equal(of("one token** - asked: two"), "one token - asked: two");
  assert.equal(of("one token** - asked: **two**"), "one token - asked: **two**");
  assert.equal(of("match `src/**` only; asked: all files**"), "match `src/**` only; asked: all files");
  assert.equal(of("match src/** only**"), "match src/** only");
  assert.equal(of("match `src/**`** - asked: all"), "match `src/**` - asked: all");
});

test("the ** that goes is the one that can close the bold before the marker, else the one the item ends with", () => {
  const of = (rest: string): string | undefined => differing(`- **Differs from the request: ${rest}`)[0];
  assert.equal(of("use **one** token; asked: two**"), "use **one** token; asked: two");
  assert.equal(of("2**10 rows, not 2**12**"), "2**10 rows, not 2**12");
  assert.equal(of("one token** - asked: **two**"), "one token - asked: **two**");
});
