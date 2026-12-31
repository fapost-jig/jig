// The line arithmetic of `jig spec item` and the rewrite of `jig spec drop` (core/spec/map.ts, drop.ts): the cases the
// parity replay of the bash tests did not name one by one.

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

// How a person or an agent names an item: its handle, its task id, its name (the text before the first " — ", as in
// Waves) or its whole text.
const NAMED = bytes(
  [
    "# R",
    "",
    "## Phase 1",
    "",
    "- [ ] `stuck-detection` — a run going in circles stops",
    "- [x] Export — CSV (after: `stuck-detection` — needs it)",
    "- [ ] fog: Кириллица — почему",
    "- [ ] Twice — one",
    "- [ ] Twice — one more, with a text that goes on past what a refusal shows of it",
    "",
    "## Phase 2",
    "",
    "- [ ] Twice — two",
    "- [ ] stuck-other",
    "- [ ] `export` — PDF",
  ].join("\n") + "\n",
);
const find = (ref: string): number => mapFind(mapLoad(NAMED), bytes(ref), "x", "spec/x");
const handle = (i: number): string => mapLoad(NAMED).items[i]?.id ?? "";

test("an item is found by its handle, task id, name or whole text", () => {
  const forms: ReadonlyArray<readonly [string, number]> = [
    [handle(1), 1],
    ["stuck-detection", 0],
    ["`stuck-detection`", 0],
    ["a run going in circles stops", 0],
    ["Export — CSV (after: `stuck-detection` — needs it)", 1],
    ["Кириллица", 2],
    ["fog: Кириллица — почему", 2],
    ["Twice — two", 5],
    ["Stuck-Other", 6],
  ];
  for (const [ref, want] of forms) assert.equal(find(ref), want, ref);
  // A part of a name is not a name.
  assert.throws(() => find("going in circles"), /no item/);
});

test("a name two items answer to is refused with their handles, never picked", () => {
  assert.throws(
    () => find("Twice"),
    (e: Error & { code?: string }) => {
      assert.equal(e.code, "usage");
      assert.ok(e.message.includes("names 3 items"), e.message);
      // Each by its own text, so that the reader can tell them apart.
      assert.ok(e.message.includes(`Twice — one (${handle(3)}, phase 1)`), e.message);
      assert.ok(e.message.includes(`Twice — one more, with a text that goes on past what a refus… (${handle(4)}, phase 1)`), e.message);
      assert.ok(e.message.includes(`Twice — two (${handle(5)}, phase 2)`), e.message);
      return true;
    },
  );
  // One item's name is another's task id.
  assert.throws(
    () => find("export"),
    (e: Error) => e.message.includes(`(${handle(1)}, phase 1, checked)`) && e.message.includes(`\`export\` — PDF (${handle(7)}, phase 2)`),
  );
});

test("a value that names no item is refused with the forms and the closest items", () => {
  assert.throws(
    () => find("stuck-det"),
    (e: Error & { code?: string }) => {
      assert.equal(e.code, "not-found");
      assert.match(e.message, /no item stuck-det in the roadmap of x on spec\/x; name it by its task id, its name/);
      assert.ok(e.message.includes(`closest: stuck-detection (${handle(0)}, phase 1)`), e.message);
      return true;
    },
  );
  assert.throws(() => find("Нет такого"), /items: stuck-detection \(.*, and 3 more/);
  // A handle that names nothing is a stale one.
  assert.throws(() => find("i-000000000000"), /no item i-000000000000 in the roadmap of x on spec\/x; read it again$/);
});
