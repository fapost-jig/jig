// The queue's rendering, `_queue_apply` (core/queue/apply.ts): every change, in canonical order, and each refusal the
// awk names by an exit status. Pure text in, text out; no project on disk.

import assert from "node:assert/strict";
import { test } from "node:test";
import { awkRound, queueApply } from "../src/core/queue/apply.ts";
import type { QueueOp } from "../src/core/queue/apply.ts";

const HEAD = "# jig queue 1 — written by `jig queue` only; do not edit by hand\n";
const q = (...rows: string[]): string => HEAD + rows.map((r) => `${r}\n`).join("");
const item = (ref: string, level: string, pos: number, pri: string): string => `item\t${ref}\t${level}\t${pos}\t${pri}`;

function apply(text: string, op: QueueOp): string {
  const r = queueApply(text, op);
  assert.equal(r.kind, "ok", JSON.stringify(r));
  return r.kind === "ok" ? r.text : "";
}

function refused(text: string, op: QueueOp): number {
  const r = queueApply(text, op);
  assert.equal(r.kind, "refused");
  return r.kind === "refused" ? r.status : 0;
}

test("read puts items by level (the top first), position and reference, then waits, requests, and what it does not know", () => {
  const text = [
    "# jig queue 1 — old header",
    "# a comment goes",
    "",
    "future\tkept\tas it was",
    "request\ttask:b\tpause\t2026-11-27T14:00:00Z\tlater",
    "request\ttask:a\tpause\t2026-11-27T13:00:00Z\t",
    "dep\ttask:b\ttask:a\tone",
    "dep\ttask:a\ttask:z\ttwo",
    item("task:c", "epic:s", 100, "-"),
    item("task:b", "-", 300, "2"),
    item("epic:s", "-", 200, "-"),
    item("task:a", "-", 300, "1"),
    "item\ttask:short\t-\t1",
    "",
  ].join("\n");
  assert.equal(
    apply(text, { op: "read" }),
    q(
      item("epic:s", "-", 200, "-"),
      item("task:a", "-", 300, "1"),
      item("task:b", "-", 300, "2"),
      item("task:c", "epic:s", 100, "-"),
      "dep\ttask:a\ttask:z\ttwo",
      "dep\ttask:b\ttask:a\tone",
      "request\ttask:a\tpause\t2026-11-27T13:00:00Z\t",
      "request\ttask:b\tpause\t2026-11-27T14:00:00Z\tlater",
      "future\tkept\tas it was",
      "item\ttask:short\t-\t1",
    ),
  );
});

test("the first line of an item or a pair wins; no queue reads as an empty one", () => {
  assert.equal(apply(q(item("task:a", "-", 100, "1"), item("task:a", "-", 200, "2")), { op: "read" }), q(item("task:a", "-", 100, "1")));
  assert.equal(apply("", { op: "read" }), HEAD);
});

test("a queue of another format version is refused, and a file with no header is read", () => {
  assert.equal(refused("# jig queue 2 — x\nitem\ttask:a\t-\t100\t-\n", { op: "read" }), 6);
  assert.equal(apply("item\ttask:a\t-\t100\t-\n", { op: "read" }), q(item("task:a", "-", 100, "-")));
});

test("set places a new item by priority: right after the last item whose number is not above its own, else at the top", () => {
  const base = q(item("task:a", "-", 100, "1"), item("task:b", "-", 200, "3"), item("task:c", "-", 300, "-"));
  assert.equal(
    apply(base, { op: "set", ref: "task:n", level: "-", priority: "2" }),
    q(item("task:a", "-", 100, "1"), item("task:n", "-", 150, "2"), item("task:b", "-", 200, "3"), item("task:c", "-", 300, "-")),
  );
  assert.equal(
    apply(base, { op: "set", ref: "task:n", level: "-", priority: "0" }),
    q(item("task:n", "-", 50, "0"), item("task:a", "-", 100, "1"), item("task:b", "-", 200, "3"), item("task:c", "-", 300, "-")),
  );
  assert.equal(
    apply(base, { op: "set", ref: "task:n", level: "-", priority: "-" }),
    q(item("task:a", "-", 100, "1"), item("task:b", "-", 200, "3"), item("task:c", "-", 300, "-"), item("task:n", "-", 400, "-")),
  );
  assert.equal(
    apply(q(), { op: "set", ref: "task:n", level: "-", priority: "4" }),
    q(item("task:n", "-", 100, "4")),
  );
});

test("set with the same priority leaves the place; a changed priority moves the item", () => {
  const base = q(item("task:a", "-", 100, "1"), item("task:b", "-", 200, "3"), item("task:c", "-", 300, "3"));
  assert.equal(apply(base, { op: "set", ref: "task:c", level: "-", priority: "3" }), base);
  assert.equal(
    apply(base, { op: "set", ref: "task:c", level: "-", priority: "2" }),
    q(item("task:a", "-", 100, "1"), item("task:c", "-", 150, "2"), item("task:b", "-", 200, "3")),
  );
});

test("an item that changes its level is placed on the new one, as a new one is", () => {
  const base = q(item("task:a", "-", 100, "1"), item("task:b", "epic:s", 100, "1"), item("task:c", "epic:s", 200, "5"));
  assert.equal(
    apply(base, { op: "set", ref: "task:a", level: "epic:s", priority: "1" }),
    q(item("task:b", "epic:s", 100, "1"), item("task:a", "epic:s", 150, "1"), item("task:c", "epic:s", 200, "5")),
  );
});

test("move before, after, top and bottom take the gap between neighbours and move nothing else", () => {
  const base = q(item("task:a", "-", 100, "-"), item("task:b", "-", 200, "-"), item("task:c", "-", 300, "-"));
  const order = (t: string): string[] => t.split("\n").filter((l) => l.startsWith("item")).map((l) => l.split("\t").slice(1, 4).join(" "));
  assert.deepEqual(order(apply(base, { op: "move", ref: "task:c", level: "-", place: "before", anchor: "task:b" })), ["task:a - 100", "task:c - 150", "task:b - 200"]);
  assert.deepEqual(order(apply(base, { op: "move", ref: "task:a", level: "-", place: "after", anchor: "task:b" })), ["task:b - 200", "task:a - 250", "task:c - 300"]);
  assert.deepEqual(order(apply(base, { op: "move", ref: "task:c", level: "-", place: "top", anchor: "" })), ["task:c - 50", "task:a - 100", "task:b - 200"]);
  assert.deepEqual(order(apply(base, { op: "move", ref: "task:a", level: "-", place: "bottom", anchor: "" })), ["task:b - 200", "task:c - 300", "task:a - 400"]);
});

test("move respaces the level in the same write when the neighbours leave no room", () => {
  const base = q(item("task:a", "-", 100, "-"), item("task:b", "-", 101, "-"), item("task:c", "-", 500, "-"));
  const out = apply(base, { op: "move", ref: "task:c", level: "-", place: "before", anchor: "task:b" });
  assert.equal(out, q(item("task:a", "-", 100, "-"), item("task:c", "-", 200, "-"), item("task:b", "-", 300, "-")));
  // at the top with no room below the first
  const tight = q(item("task:a", "-", 1, "-"), item("task:b", "-", 2, "-"));
  assert.equal(apply(tight, { op: "move", ref: "task:b", level: "-", place: "top", anchor: "" }), q(item("task:b", "-", 100, "-"), item("task:a", "-", 200, "-")));
});

test("move and depend add an item that is not queued, at the bottom of its level", () => {
  const base = q(item("task:a", "-", 100, "-"));
  assert.equal(apply(base, { op: "move", ref: "task:n", level: "-", place: "bottom", anchor: "" }), q(item("task:a", "-", 100, "-"), item("task:n", "-", 200, "-")));
  assert.equal(
    apply(base, { op: "depend", ref: "task:n", level: "-", on: "task:a", reason: "r" }),
    q(item("task:a", "-", 100, "-"), item("task:n", "-", 200, "-"), "dep\ttask:n\ttask:a\tr"),
  );
});

test("move refuses an anchor that is not queued (3), is on another level (4), or is the item itself (5)", () => {
  const base = q(item("task:a", "-", 100, "-"), item("task:b", "epic:s", 100, "-"));
  assert.equal(refused(base, { op: "move", ref: "task:a", level: "-", place: "before", anchor: "task:zz" }), 3);
  assert.equal(refused(base, { op: "move", ref: "task:a", level: "-", place: "after", anchor: "task:b" }), 4);
  assert.equal(refused(base, { op: "move", ref: "task:a", level: "-", place: "after", anchor: "task:a" }), 5);
});

test("depend records a wait, replaces the reason of one it has, and refuses itself (5) and a cycle (7)", () => {
  const base = q(item("task:a", "-", 100, "-"), item("task:b", "-", 200, "-"), "dep\ttask:a\ttask:b\told");
  assert.equal(
    apply(base, { op: "depend", ref: "task:a", level: "-", on: "task:b", reason: "new" }),
    q(item("task:a", "-", 100, "-"), item("task:b", "-", 200, "-"), "dep\ttask:a\ttask:b\tnew"),
  );
  assert.equal(refused(base, { op: "depend", ref: "task:a", level: "-", on: "task:a", reason: "x" }), 5);
  assert.equal(refused(base, { op: "depend", ref: "task:b", level: "-", on: "task:a", reason: "x" }), 7);
  const chain = q(item("task:a", "-", 100, "-"), "dep\ttask:a\ttask:b\t1", "dep\ttask:b\ttask:c\t2");
  assert.equal(refused(chain, { op: "depend", ref: "task:c", level: "-", on: "task:a", reason: "x" }), 7);
});

test("undepend and remove refuse what is not there (8); remove takes the item with its waits, and keeps what waits for it", () => {
  const base = q(item("task:a", "-", 100, "-"), item("task:b", "-", 200, "-"), "dep\ttask:a\ttask:b\tr", "dep\ttask:b\ttask:c\tr2");
  assert.equal(refused(base, { op: "undepend", ref: "task:a", on: "task:zz" }), 8);
  assert.equal(apply(base, { op: "undepend", ref: "task:a", on: "task:b" }), q(item("task:a", "-", 100, "-"), item("task:b", "-", 200, "-"), "dep\ttask:b\ttask:c\tr2"));
  assert.equal(refused(base, { op: "remove", ref: "task:zz" }), 8);
  assert.equal(apply(base, { op: "remove", ref: "task:b" }), q(item("task:a", "-", 100, "-"), "dep\ttask:a\ttask:b\tr"));
});

test("request is refused when there is one (9), cancel when there is none (8); the pair is taken out", () => {
  const base = q(item("task:a", "-", 100, "-"), "request\ttask:a\tpause\t2026-11-27T14:00:00Z\twhy");
  assert.equal(refused(base, { op: "request", ref: "task:a", kind: "pause", at: "t", reason: "r" }), 9);
  assert.equal(apply(base, { op: "cancel", ref: "task:a", kind: "pause" }), q(item("task:a", "-", 100, "-")));
  assert.equal(refused(q(item("task:a", "-", 100, "-")), { op: "cancel", ref: "task:a", kind: "pause" }), 8);
  assert.equal(
    apply(q(item("task:a", "-", 100, "-")), { op: "request", ref: "task:a", kind: "pause", at: "2026-11-27T14:00:00Z", reason: "" }),
    q(item("task:a", "-", 100, "-"), "request\ttask:a\tpause\t2026-11-27T14:00:00Z\t"),
  );
});

test("absorb moves what waited for a task onto the one that took its work, and what it waited for", () => {
  const base = q(
    item("task:a", "-", 100, "-"),
    item("task:b", "-", 200, "-"),
    item("task:x", "-", 300, "-"),
    "dep\ttask:a\ttask:old\tr1",
    "dep\ttask:old\ttask:z\tr2",
    "dep\ttask:old\ttask:new\tr3",
  );
  assert.equal(
    apply(base, { op: "absorb", ref: "task:old", on: "task:new" }),
    q(item("task:a", "-", 100, "-"), item("task:b", "-", 200, "-"), item("task:x", "-", 300, "-"), "dep\ttask:a\ttask:new\tr1", "dep\ttask:new\ttask:z\tr2"),
  );
  const cyc = q("dep\ttask:new\ttask:z\tr", "dep\ttask:z\ttask:old\tr");
  assert.equal(refused(cyc, { op: "absorb", ref: "task:old", on: "task:new" }), 7);
});

test("prune takes the finished refs with what they wait for and asked, and every wait on a met ref", () => {
  const base = q(
    item("task:a", "-", 100, "-"),
    item("task:done", "-", 200, "-"),
    "dep\ttask:a\ttask:done\tr",
    "dep\ttask:a\ttask:kept\tr",
    "dep\ttask:done\ttask:a\tr",
    "request\ttask:done\tpause\tt\tr",
    "request\ttask:a\tpause\tt\tr",
  );
  assert.equal(
    apply(base, { op: "prune", drop: ["task:done"], met: ["task:done"] }),
    q(item("task:a", "-", 100, "-"), "dep\ttask:a\ttask:kept\tr", "request\ttask:a\tpause\tt\tr"),
  );
});

test("awk's %.0f: halves go to the even neighbour", () => {
  assert.deepEqual([0.5, 1.5, 2.5, -2.5, 100, -0.2].map(awkRound), ["0", "2", "2", "-2", "100", "-0"]);
});
