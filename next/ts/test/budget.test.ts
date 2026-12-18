// The time budget of a test file (tools/budget.ts, convention-test-layers): the verdict on tables, the speed of the run
// as the median against the history, the history read from a directory that may be missing or garbage, and the command line.
// Layer 1: data in, answer out; the only files are the ones the command line reads.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { budgetMain, coefficient, means, parseDurations, readHistory, verdict } from "../tools/budget.ts";
import type { Durations } from "../tools/budget.ts";
import { packageRoot, tmpDir } from "./helpers.ts";

const table = (o: Record<string, number>): Durations => new Map(Object.entries(o));
const FIVE = ["test/a.test.ts", "test/b.test.ts", "test/c.test.ts", "test/d.test.ts", "test/e.test.ts"];
/** Five files that took `s` seconds each, the files the speed of a run is read from. */
const five = (s: number): Record<string, number> => Object.fromEntries(FIVE.map((f) => [f, s]));
const NONE = new Set<string>();

describe("budget: the verdict", () => {
  test("a file within the budget passes, a file over it is named with its seconds", () => {
    const v = verdict({ current: table({ "test/fast.test.ts": 0.4, "test/slow.test.ts": 3.2 }), history: [], listed: NONE, budget: 2 });
    assert.deepEqual(v.over, [{ file: "test/slow.test.ts", seconds: 3.2, normalised: 3.2 }]);
  });

  test("the budget itself passes and the next tenth of a second does not", () => {
    const at = verdict({ current: table({ "test/edge.test.ts": 2.0 }), history: [], listed: NONE, budget: 2 });
    assert.deepEqual(at.over, []);
    const past = verdict({ current: table({ "test/edge.test.ts": 2.1 }), history: [], listed: NONE, budget: 2 });
    assert.deepEqual(past.over.map((o) => o.file), ["test/edge.test.ts"]);
  });

  test("a file of the list is not judged, whatever it took", () => {
    const v = verdict({ current: table({ "test/old.test.ts": 90, "test/new.test.ts": 3 }), history: [], listed: new Set(["test/old.test.ts"]), budget: 2 });
    assert.deepEqual(v.over.map((o) => o.file), ["test/new.test.ts"]);
  });

  test("the slowest file is named first, and a file outside test/ is not judged", () => {
    const v = verdict({ current: table({ "test/a.test.ts": 3, "test/b.test.ts": 9, "rollback/x.test.ts": 50 }), history: [], listed: NONE, budget: 2 });
    assert.deepEqual(v.over.map((o) => o.file), ["test/b.test.ts", "test/a.test.ts"]);
  });

  test("a scenario file is judged like any other: it is not in the list", () => {
    const v = verdict({ current: table({ "test/scenario/spec.test.ts": 2.6 }), history: [], listed: NONE, budget: 2 });
    assert.deepEqual(v.over.map((o) => o.file), ["test/scenario/spec.test.ts"]);
  });
});

describe("budget: the speed of the run", () => {
  const history = [table(five(1)), table(five(1)), table(five(1))];

  test("a run twice as slow as the history gets twice the time, so a file at its usual 1.5 s does not turn red", () => {
    const current = table({ ...five(2), "test/usual.test.ts": 3.0 });
    const v = verdict({ current, history: [...history.map((h) => new Map([...h, ["test/usual.test.ts", 1.5]]))], listed: NONE, budget: 2 });
    assert.equal(v.coefficient, 2);
    assert.deepEqual(v.over, []);
  });

  test("a file that became slower than the rest of its own run is over, on a normal day", () => {
    const current = table({ ...five(1), "test/usual.test.ts": 3.0 });
    const v = verdict({ current, history: history.map((h) => new Map([...h, ["test/usual.test.ts", 1.0]])), listed: NONE, budget: 2 });
    assert.equal(v.coefficient, 1);
    assert.deepEqual(v.over.map((o) => o.file), ["test/usual.test.ts"]);
  });

  test("the same file on a run twice as slow is over only when it is more than twice as slow as itself", () => {
    const h = history.map((x) => new Map([...x, ["test/usual.test.ts", 1.0]]));
    assert.deepEqual(verdict({ current: table({ ...five(2), "test/usual.test.ts": 3.9 }), history: h, listed: NONE, budget: 2 }).over, []);
    assert.deepEqual(verdict({ current: table({ ...five(2), "test/usual.test.ts": 4.4 }), history: h, listed: NONE, budget: 2 }).over.map((o) => o.file), ["test/usual.test.ts"]);
  });

  test("a fast runner earns no extra time: the speed is never below 1", () => {
    assert.equal(coefficient(table(five(0.5)), history), 1);
    assert.deepEqual(verdict({ current: table({ ...five(0.5), "test/x.test.ts": 2.4 }), history, listed: NONE, budget: 2 }).over.map((o) => o.file), ["test/x.test.ts"]);
  });

  test("fewer than five files that count give no estimate", () => {
    const four = Object.fromEntries(FIVE.slice(0, 4).map((f) => [f, 1]));
    assert.equal(coefficient(table(Object.fromEntries(FIVE.slice(0, 4).map((f) => [f, 3]))), [table(four)]), 1);
    assert.equal(coefficient(table(Object.fromEntries(FIVE.map((f) => [f, 3]))), [table(five(1))]), 3);
  });

  test("a file with a mean under half a second says nothing about the speed", () => {
    const small = Object.fromEntries(FIVE.map((f) => [f, 0.2]));
    assert.equal(coefficient(table(Object.fromEntries(FIVE.map((f) => [f, 1.5]))), [table(small)]), 1);
  });

  test("a file the history does not know is judged, and the speed is read from the others", () => {
    const v = verdict({ current: table({ ...five(1), "test/new.test.ts": 2.5 }), history, listed: NONE, budget: 2 });
    assert.deepEqual(v.over.map((o) => o.file), ["test/new.test.ts"]);
  });

  test("one outlier does not move the median", () => {
    const current = table({ ...five(1), "test/f.test.ts": 40, "test/g.test.ts": 1 });
    const h = [table({ ...five(1), "test/f.test.ts": 1, "test/g.test.ts": 1 })];
    assert.equal(coefficient(current, h), 1);
  });

  test("the mean of a file is over the runs that have it", () => {
    const m = means([table({ "test/a.test.ts": 1, "test/b.test.ts": 4 }), table({ "test/a.test.ts": 3 })]);
    assert.equal(m.get("test/a.test.ts"), 2);
    assert.equal(m.get("test/b.test.ts"), 4);
  });
});

describe("budget: the tables and the history on disk", () => {
  test("a table is read as the reporter writes it, a bad line skipped, CRLF tolerated, a Windows path made one", () => {
    const t = parseDurations("12.5\ttest/a.test.ts\r\nnot a line\r\n\r\n3\t\n0.1\ttest\\os\\b.test.ts\n-4\ttest/c.test.ts\n1e3\ttest/d.test.ts\n");
    assert.deepEqual([...t], [
      ["test/a.test.ts", 12.5],
      ["test/os/b.test.ts", 0.1],
    ]);
  });

  test("a missing directory, an empty one and one holding garbage are no history", (t) => {
    const dir = tmpDir(t);
    assert.deepEqual(readHistory(path.join(dir, "missing")), []);
    fs.mkdirSync(path.join(dir, "empty"));
    assert.deepEqual(readHistory(path.join(dir, "empty")), []);
    fs.mkdirSync(path.join(dir, "junk", "123", "ts-durations-ubuntu-latest-0"), { recursive: true });
    fs.writeFileSync(path.join(dir, "junk", "123", "ts-durations-ubuntu-latest-0", "ts-durations.tsv"), Buffer.from([0, 255, 254, 1, 2, 3, 0x0a, 0x80]));
    fs.writeFileSync(path.join(dir, "junk", "123", "notes.txt"), "5\ttest/a.test.ts\n");
    fs.writeFileSync(path.join(dir, "junk", "plain-file.tsv"), "<html>rate limited</html>\n");
    assert.deepEqual(readHistory(path.join(dir, "junk")), []);
    assert.equal(coefficient(table(five(9)), readHistory(path.join(dir, "junk"))), 1);
  });

  test("the shares of a run make its table, and each run is its own", (t) => {
    const dir = tmpDir(t);
    const put = (rel: string, text: string): void => {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), text);
    };
    put("111/ts-durations-ubuntu-latest-0/ts-durations.tsv", "1.0\ttest/a.test.ts\n");
    put("111/ts-durations-ubuntu-latest-1/ts-durations.tsv", "2.0\ttest/b.test.ts\n");
    put("222/ts-durations-ubuntu-latest-0/ts-durations.tsv", "3.0\ttest/a.test.ts\n2.0\ttest/b.test.ts\n");
    const runs = readHistory(dir);
    assert.equal(runs.length, 2);
    const m = means(runs);
    assert.equal(m.get("test/a.test.ts"), 2);
    assert.equal(m.get("test/b.test.ts"), 2);
  });
});

describe("budget: the command line", () => {
  const run = (argv: string[]): { code: number; out: string; err: string } => {
    let out = "";
    let err = "";
    const code = budgetMain(argv, { out: (t) => (out += t), err: (t) => (err += t) }, packageRoot);
    return { code, out, err };
  };
  const write = (dir: string, name: string, text: string): string => {
    fs.writeFileSync(path.join(dir, name), text);
    return path.join(dir, name);
  };

  test("within the budget it says so and exits 0, with a history that is not there", (t) => {
    const dir = tmpDir(t);
    const d = write(dir, "d.tsv", "0.5\ttest/a.test.ts\n1.9\ttest/b.test.ts\n");
    const r = run(["--durations", d, "--history", path.join(dir, "missing")]);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /0 earlier run\(s\), the run's speed 1\.00x, 0 over 2 s/);
  });

  test("over the budget it exits 1 with a table and what to do", (t) => {
    const dir = tmpDir(t);
    const r = run(["--durations", write(dir, "d.tsv", "0.5\ttest/a.test.ts\n6.3\ttest/slow-new.test.ts\n"), "--history", dir]);
    assert.equal(r.code, 1);
    assert.match(r.err, /^file\tseconds\tnormalised\tbudget\ntest\/slow-new\.test\.ts\t6\.3\t6\.3\t2\n/);
    assert.match(r.err, /split it into files of a shorter life, or move the check down a layer/);
  });

  test("a file of the list is not judged", (t) => {
    const dir = tmpDir(t);
    const ratchet = write(dir, "r.tsv", "# list\ntest/old.test.ts\t3\tdispatcher\n");
    const d = write(dir, "d.tsv", "60.0\ttest/old.test.ts\n");
    assert.equal(run(["--durations", d, "--ratchet", ratchet]).code, 0);
  });

  test("the real list names the files it does not judge: a listed slow file passes", (t) => {
    const dir = tmpDir(t);
    const d = write(dir, "d.tsv", "28.0\ttest/findings-policy.test.ts\n");
    assert.equal(run(["--durations", d]).code, 0);
  });

  test("an unreadable durations file or a bad option is a usage error, not a verdict", (t) => {
    const dir = tmpDir(t);
    assert.equal(run(["--durations", path.join(dir, "nope.tsv")]).code, 2);
    assert.equal(run([]).code, 2);
    assert.equal(run(["--durations", write(dir, "d.tsv", ""), "--budget", "zero"]).code, 2);
    assert.equal(run(["--bogus", "x"]).code, 2);
  });
});
