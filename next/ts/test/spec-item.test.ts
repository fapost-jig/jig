// The line arithmetic of `jig spec item` and the rewrite of `jig spec drop` (core/spec/map.ts, drop.ts): the cases the
// parity replay of the bash tests (tests/parity-spec-ts.t.sh) does not name one by one.

import assert from "node:assert/strict";
import { test } from "node:test";
import { dropRewrite } from "../src/core/spec/drop.ts";
import { mapFind, mapLoad, mapPhase, mapPlace, mapSplice, textId } from "../src/core/spec/map.ts";
import { awkLines } from "../src/core/spec/roadmap.ts";

// Texts are byte strings, one character per byte, as the port reads files.
const bytes = (s: string): string => Buffer.from(s, "utf8").toString("latin1");
const ROADMAP = bytes(["# R", "", "## Phase 1", "", "- [ ] `t-1` — one", "  continued", "- [ ] two", "", "## Phase 2", "", "## Phase 3", "", "- [ ] three"].join("\n") + "\n");

test("the map names each item by its place and handle", () => {
  const m = mapLoad(ROADMAP);
  assert.equal(m.items.length, 3);
  assert.deepEqual(
    m.sections.map((s) => s.phase),
    ["1", "2", "3"],
  );
  assert.equal(m.items[0]?.first, 5);
  assert.equal(m.items[0]?.last, 6);
  assert.equal(m.items[0]?.task, "t-1");
  assert.equal(mapFind(m, textId("two"), "x", "spec/x"), 1);
  assert.throws(() => mapFind(m, "i-000000000000", "x", "spec/x"), /no item i-000000000000 in the roadmap of x on spec\/x/);
  assert.throws(() => mapPhase(m, "9", "x"), /has no phase 9/);
});

test("a block goes after the last item of a section, or into an empty one after a blank line", () => {
  const m = mapLoad(ROADMAP);
  const lines = awkLines(ROADMAP);
  const bottom = mapPlace(m, 0, "bottom", -1, lines);
  assert.deepEqual(bottom, { at: 7, pre: false, post: false });
  const top = mapPlace(m, 0, "top", -1, lines);
  assert.equal(top.at, 4);
  const empty = mapPlace(m, 1, "bottom", -1, lines);
  // The line after the heading is blank already, so only the line before the block is added.
  assert.deepEqual(empty, { at: 9, pre: true, post: false });
  const out = mapSplice(lines, empty.at, empty.pre, empty.post, 0, 0, "- [ ] new");
  assert.deepEqual(awkLines(out).slice(8, 13), ["## Phase 2", "", "- [ ] new", "", "## Phase 3"]);
});

test("the one item of a section stays where it stands when it moves within it", () => {
  const m = mapLoad(ROADMAP);
  const lines = awkLines(ROADMAP);
  const p = mapPlace(m, 2, "top", 2, lines);
  assert.equal(p.at, 12);
  const it = m.items[2];
  assert.ok(it !== undefined);
  assert.equal(mapSplice(lines, p.at, p.pre, p.post, it.first, it.last, "- [ ] three"), ROADMAP);
});

test("the rewrite closes an open item after its last continuation line and says which lines changed", () => {
  const r = dropRewrite(ROADMAP, "t-1", bytes(" — dropped (2026-01-01): gone"));
  assert.equal(r.rc, 0);
  assert.deepEqual(r.out, [bytes("- [x] `t-1` — one"), bytes("  continued — dropped (2026-01-01): gone")]);
  assert.equal(awkLines(r.text).length, awkLines(ROADMAP).length);
  assert.equal(dropRewrite(r.text, "t-1", "").rc, 4);
  assert.equal(dropRewrite(ROADMAP, "t-9", "").rc, 3);
  // The id is a string, not a pattern: `.` matches only itself.
  assert.equal(dropRewrite(bytes("- [ ] `a.b` — x\n"), "axb", "").rc, 3);
});
