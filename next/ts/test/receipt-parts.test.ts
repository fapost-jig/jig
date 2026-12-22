// Which parts of a review receipt no longer match, on data (convention-test-layers, layer 1): `changedParts` of
// src/core/task/receipt.ts. Moved from task-receipt.test.ts (a receipt from before `diff` is compared by tree; the
// design and the findings are named). What is read from git to make the current values is receipt-check-*.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { changedParts, receiptGloss } from "../src/core/task/receipt.ts";
import type { ReceiptPins } from "../src/core/task/receipt.ts";

const PINNED: ReceiptPins = { tree: "t1", diff: "d1", context: "c1", design: "g1", findings: "f1" };
const NOW = { tree: "t1", diff: "d1", context: "c1", design: "g1", findings: "f1" };

test("a receipt whose parts all match has changed nothing", () => {
  assert.equal(changedParts(PINNED, NOW), "");
});

test("each part names itself, in the order tree-or-diff, context, design, findings", () => {
  assert.equal(changedParts(PINNED, { ...NOW, diff: "d2" }), "diff");
  assert.equal(changedParts(PINNED, { ...NOW, context: "c2" }), "context");
  assert.equal(changedParts(PINNED, { ...NOW, design: "g2" }), "design");
  assert.equal(changedParts(PINNED, { ...NOW, findings: "f2" }), "findings");
  assert.equal(changedParts(PINNED, { tree: "t1", diff: "d2", context: "c2", design: "g2", findings: "f2" }), "diff, context, design, findings");
});

test("a receipt from before `diff` is compared by tree, and its diff and context are not read", () => {
  const old: ReceiptPins = { ...PINNED, diff: "", context: "" };
  assert.equal(changedParts(old, { tree: "t1", design: "g1", findings: "f1" }), "");
  assert.equal(changedParts(old, { tree: "t2", design: "g1", findings: "f1" }), "tree");
  assert.equal(changedParts(old, { tree: "t2", design: "g2", findings: "f1" }), "tree, design");
});

test("a cheap check leaves the context out and still compares the rest", () => {
  assert.equal(changedParts(PINNED, { tree: "t1", diff: "d1", design: "g1", findings: "f1" }, true), "");
  assert.equal(changedParts(PINNED, { tree: "t1", diff: "d2", design: "g1", findings: "f2" }, true), "diff, findings");
});

test("a part the working tree could not give counts as changed", () => {
  assert.equal(changedParts(PINNED, { tree: "", diff: "", context: "", design: "g1", findings: "f1" }), "diff, context");
});

test("the gloss says what each reason means, and which of them is the knowledge and not the code", () => {
  assert.equal(
    receiptGloss("diff, context"),
    "diff: the task's own change; context: the knowledge the review relied on, not the code",
  );
  assert.equal(receiptGloss("tree"), "tree: the working tree");
});
