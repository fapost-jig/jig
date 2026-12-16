// The extract journal (core/metrics/journal.ts): appended a line at a time, read back leniently, trimmed by the age of a line.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fixedClock } from "../src/core/clock.ts";
import { paths } from "../src/core/os/paths.ts";
import { JOURNAL_REL, appendJournal, journalPath, lastFindingLines, lastTaskLines, readJournal, stageLines, trimJournal } from "../src/core/metrics/journal.ts";
import { tmpDir } from "./helpers.ts";
import { T0, iso } from "./metrics-helpers.ts";

function ctxIn(t: { after(fn: () => void): void }, offset = 0): { root: string; clock: ReturnType<typeof fixedClock> } {
  return { root: tmpDir(t), clock: fixedClock(T0 + offset) };
}

test("a line is appended with v, kind and at first, one write each, and the journal sits where jig metrics names it", (t) => {
  const ctx = ctxIn(t);
  // Jig joins paths with forward slashes on every platform (core/os/paths.ts).
  assert.equal(journalPath(ctx), paths.join(ctx.root, JOURNAL_REL));
  assert.ok(appendJournal(ctx, "stage", { task: "a", seconds: 3 }));
  assert.ok(appendJournal({ ...ctx, clock: fixedClock(T0 + 60) }, "stage", { task: "a", seconds: 4 }));
  const text = fs.readFileSync(journalPath(ctx), "utf8");
  assert.equal(text, `{"v":1,"kind":"stage","at":"${iso(0)}","task":"a","seconds":3}\n{"v":1,"kind":"stage","at":"${iso(60)}","task":"a","seconds":4}\n`);
});

test("a write that cannot be made is swallowed", (t) => {
  const ctx = ctxIn(t);
  // `.ai/runtime` is a file, so the directory cannot be made.
  fs.mkdirSync(path.join(ctx.root, ".ai"));
  fs.writeFileSync(path.join(ctx.root, ".ai", "runtime"), "");
  assert.equal(appendJournal(ctx, "stage", { task: "a" }), false);
  assert.deepEqual(readJournal(ctx), []);
});

test("a reader skips a line that is not JSON, not an object, of another version or without kind and at; the last task line wins", (t) => {
  const ctx = ctxIn(t);
  fs.mkdirSync(path.dirname(journalPath(ctx)), { recursive: true });
  fs.writeFileSync(
    journalPath(ctx),
    [
      "not json",
      "[1,2]",
      '{"v":2,"kind":"task","at":"2026-11-01T00:00:00Z","task":"a","class":"T9"}',
      '{"v":1,"kind":"task"}',
      '{"v":1,"kind":"task","at":"2026-11-01T00:00:00Z","task":"a","class":"T1"}',
      '{"v":1,"kind":"task","at":"2026-11-02T00:00:00Z","task":"a","class":"T2"}',
      '{"v":1,"kind":"task","at":"2026-11-02T00:00:00Z","task":"b","class":"T3"}',
      '{"v":1,"kind":"stage","at":"2026-11-02T00:00:00Z","task":"a","stage":"x","from":"1","to":"2","seconds":1}',
      '{"v":1,"kind":"stage","at":"2026-11-03T00:00:00Z","task":"a","stage":"x","from":"1","to":"2","seconds":5}',
      '{"v":1,"kind":"stage","at":"2026-11-03T00:00:00Z","task":"b","stage":"x","from":"1","to":"2","seconds":9}',
      '{"v":1,"kind":"stage","at":"2026-11-03T00:00:00Z","task":"a","stage":"y","from":"2","to":"3","seconds":7}',
      '{"v":1,"kind":"stage","at":"torn',
    ].join("\n"),
  );
  const lines = readJournal(ctx);
  assert.equal(lines.length, 7);
  const tasks = lastTaskLines(lines);
  assert.deepEqual([...tasks.keys()], ["a", "b"]);
  assert.equal(tasks.get("a")?.["class"], "T2");
  // The same window of a stage twice is one stretch, the later line.
  assert.deepEqual(stageLines(lines, "a").map((l) => [l["stage"], l["seconds"]]), [["x", 5], ["y", 7]]);
});

test("a trim drops the lines older than the ttl by their at and keeps the fresh and the unreadable ones", (t) => {
  const ctx = ctxIn(t, 200 * 86400);
  fs.mkdirSync(path.dirname(journalPath(ctx)), { recursive: true });
  const old = new Date((T0 + 10 * 86400) * 1000).toISOString();
  const fresh = new Date((T0 + 190 * 86400) * 1000).toISOString();
  fs.writeFileSync(
    journalPath(ctx),
    [`{"v":1,"kind":"stage","at":"${old}","task":"old"}`, "garbage", `{"v":1,"kind":"stage","at":"${fresh}","task":"fresh"}`, `{"v":2,"kind":"x","at":"${old}"}`, ""].join("\n"),
  );
  trimJournal(ctx, 180 * 86400);
  assert.equal(fs.readFileSync(journalPath(ctx), "utf8"), `garbage\n{"v":1,"kind":"stage","at":"${fresh}","task":"fresh"}\n`);
  assert.deepEqual(fs.readdirSync(path.dirname(journalPath(ctx))), ["extract.jsonl"], "no temporary left behind");
});

test("a trim with nothing old does not rewrite the file, and a missing journal is no error", (t) => {
  const ctx = ctxIn(t);
  trimJournal(ctx, 180 * 86400);
  appendJournal(ctx, "stage", { task: "a" });
  const before = fs.statSync(journalPath(ctx)).ino;
  trimJournal(ctx, 180 * 86400);
  assert.equal(fs.statSync(journalPath(ctx)).ino, before);
  assert.equal(readJournal(ctx).length, 1);
});

test("last wins by at, then by place in the file, for tasks and for findings; a retried purge's finding lines count once", (t) => {
  const ctx = ctxIn(t);
  fs.mkdirSync(path.dirname(journalPath(ctx)), { recursive: true });
  const task = (at: string, cls: string): string => JSON.stringify({ v: 1, kind: "task", at, task: "a", class: cls });
  const finding = (at: string, id: string, status: string): string => JSON.stringify({ v: 1, kind: "finding", at, task: "a", finding: id, status });
  fs.writeFileSync(
    journalPath(ctx),
    [task("2026-11-03T00:00:00Z", "new"), task("2026-11-02T00:00:00Z", "old"), task("2026-11-03T00:00:00Z", "same-at-later"), finding("2026-11-02T00:00:00Z", "F1", "open"), finding("2026-11-03T00:00:00Z", "F1", "fixed"), finding("2026-11-03T00:00:00Z", "F2", "open"), finding("2026-11-03T00:00:00Z", "F1", "fixed")].join("\n") + "\n",
  );
  const lines = readJournal(ctx);
  assert.equal(lastTaskLines(lines).get("a")?.["class"], "same-at-later");
  assert.deepEqual(lastFindingLines(lines).map((l) => [l["finding"], l["status"]]), [["F1", "fixed"], ["F2", "open"]]);
});

test("a trim keeps a line appended while it works: the journal is renamed away first and the kept lines appended back", (t) => {
  const ctx = ctxIn(t, 200 * 86400);
  fs.mkdirSync(path.dirname(journalPath(ctx)), { recursive: true });
  const old = new Date((T0 + 10 * 86400) * 1000).toISOString();
  const fresh = new Date((T0 + 190 * 86400) * 1000).toISOString();
  fs.writeFileSync(journalPath(ctx), `{"v":1,"kind":"stage","at":"${old}","task":"old"}\n{"v":1,"kind":"stage","at":"${fresh}","task":"fresh"}\n`);
  trimJournal(ctx, 180 * 86400);
  appendJournal({ ...ctx, clock: fixedClock(T0 + 200 * 86400) }, "stage", { task: "later" });
  assert.deepEqual(readJournal(ctx).map((l) => l["task"]), ["fresh", "later"]);
});

test("a trim that died after its rename left its lines aside: the next trim folds them back and trims them like the rest", (t) => {
  const ctx = ctxIn(t, 200 * 86400);
  fs.mkdirSync(path.dirname(journalPath(ctx)), { recursive: true });
  const old = new Date((T0 + 10 * 86400) * 1000).toISOString();
  const fresh = new Date((T0 + 190 * 86400) * 1000).toISOString();
  fs.writeFileSync(`${journalPath(ctx)}.trim.999999`, `{"v":1,"kind":"stage","at":"${old}","task":"lost-old"}\n{"v":1,"kind":"stage","at":"${fresh}","task":"lost-fresh"}\n`);
  fs.writeFileSync(journalPath(ctx), `{"v":1,"kind":"stage","at":"${fresh}","task":"live"}\n`);
  trimJournal(ctx, 180 * 86400);
  assert.deepEqual(readJournal(ctx).map((l) => l["task"]).sort(), ["live", "lost-fresh"]);
  assert.deepEqual(fs.readdirSync(path.dirname(journalPath(ctx))), ["extract.jsonl"]);
});
