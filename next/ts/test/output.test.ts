// The section blocks of core/output.ts (out_heading, out_section, out_row, out_join of scripts/lib/output.sh) in-process.
// What `jig status` draws with them at a terminal was held to the bash recordings by the parity replay until it was
// retired; these pin what a replay reached only through a whole report: the locale's marks and how a width is counted.

import assert from "node:assert/strict";
import { test } from "node:test";
import { Out } from "../src/core/output.ts";

const plain = new Out({ JIG_TERMINAL: "1", NO_COLOR: "1", LC_ALL: "C" }, false);

test("a row pads each cell to its width, gives a too-wide text one space and pads nothing after the last text", () => {
  assert.equal(plain.row(["plain", 6, "ok"], ["plain", 14, "drift"], ["plain", 0, "x"]), "  ok    drift         x\n");
  assert.equal(plain.row(["plain", 4, "toolong"], ["plain", 0, "x"]), "  toolong x\n");
  assert.equal(plain.row(["plain", 12, "label"], ["plain", 0, ""]), "  label\n");
  // An empty cell's spaces are paid only when a later text comes.
  assert.equal(plain.row(["plain", 3, ""], ["plain", 4, "T1"], ["plain", 0, "id"]), "     T1  id\n");
});

test("a heading puts the verdict on the right edge, and a section its title on a rule of the section width", () => {
  const h = plain.heading("jig 1.0", "ok", "nothing needs you");
  assert.equal(h.length, 81);
  assert.ok(h.endsWith(" nothing needs you\n"));
  assert.equal(plain.heading("x".repeat(79), "ok", "v"), `${"x".repeat(79)}  v\n`);
  const s = plain.section("Tasks", "2 active");
  assert.equal(s, `\n-- Tasks  (2 active) ${"-".repeat(80 - "-- Tasks  (2 active) ".length)}\n`);
});

test("the marks are UTF-8 only at a terminal in a UTF-8 locale, read LC_ALL, then LC_CTYPE, then LANG", () => {
  assert.equal(new Out({ JIG_TERMINAL: "1", LANG: "en_US.UTF-8" }, false).sep, " · ");
  assert.equal(new Out({ JIG_TERMINAL: "1", LC_CTYPE: "C", LANG: "en_US.UTF-8" }, false).sep, " | ");
  assert.equal(new Out({ JIG_TERMINAL: "1", LC_ALL: "", LC_CTYPE: "C.utf8" }, false).mark, "·");
  assert.equal(new Out({ JIG_TERMINAL: "0", LC_ALL: "en_US.UTF-8" }, true).sep, " | ");
});

test("a width counts characters in a UTF-8 locale and bytes otherwise, as bash's ${#var} does", () => {
  const utf8 = new Out({ JIG_TERMINAL: "1", LANG: "en_US.UTF-8" }, false);
  assert.equal(utf8.len("café"), 4);
  assert.equal(plain.len("café"), 5);
  assert.equal(utf8.row(["plain", 6, "café"], ["plain", 0, "x"]), "  café  x\n");
  assert.equal(plain.row(["plain", 6, "café"], ["plain", 0, "x"]), "  café x\n");
});

test("colour styles a cell, the title and the rule, and resets after each", () => {
  const c = new Out({ JIG_TERMINAL: "1", TERM: "xterm", LC_ALL: "C" }, false);
  assert.equal(c.row(["bold", 5, "t-a"], ["warn", 0, "base x"]), "  \x1b[1mt-a\x1b[0m  \x1b[33mbase x\x1b[0m\n");
  assert.ok(c.section("Needs you", "1").startsWith("\n\x1b[2m--\x1b[0m \x1b[1;36mNeeds you\x1b[0m  (1) \x1b[2m---"));
  assert.equal(c.heading("a", "warn", "1 item needs you"), `a${" ".repeat(80 - 17)}\x1b[33m1 item needs you\x1b[0m\n`);
});
