// The time budget of a test file (tools/budget.ts, convention-test-layers): the verdict on tables, the speed of the run
// as the median against the history, the history read from a directory that may be missing or garbage, the files a change
// writes, the measurement as three copies (through a fake run of a copy that writes its table) and the command line.
// Layer 1, data in, answer out, except the diff of the change, which runs real git on a repository built once (layer 2).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { budgetMain, changedTests, coefficient, gitChangedNames, means, median, parseDurations, readHistory, references, trioMeasure, verdict } from "../tools/budget.ts";
import type { Durations, Io } from "../tools/budget.ts";
import { commitAll, git, repoOnce, writeFile } from "./kit.ts";
import { packageRoot, tmpDir } from "./helpers.ts";

const table = (o: Record<string, number>): Durations => new Map(Object.entries(o));
const FIVE = ["test/a.test.ts", "test/b.test.ts", "test/c.test.ts", "test/d.test.ts", "test/e.test.ts"];
/** Five files that took `s` seconds each, the files the speed of a run is read from. */
const five = (s: number): Record<string, number> => Object.fromEntries(FIVE.map((f) => [f, s]));
const NONE = new Set<string>();
/** The verdict of the share alone: nothing judged, so what it says is what is reported. */
const shareVerdict = (input: { current: Durations; history: readonly Durations[]; listed: ReadonlySet<string>; budget: number }) =>
  verdict({ ...input, gate: [], trio: new Map(), trioBudget: 1 });

describe("budget: the verdict", () => {
  test("a file within the budget passes, a file over it is named with its seconds", () => {
    const v = shareVerdict({ current: table({ "test/fast.test.ts": 0.4, "test/slow.test.ts": 3.2 }), history: [], listed: NONE, budget: 2 });
    assert.deepEqual(v.reported, [{ file: "test/slow.test.ts", seconds: 3.2, normalised: 3.2 }]);
    assert.deepEqual(v.over, []);
  });

  test("the budget itself passes and the next tenth of a second does not", () => {
    const at = shareVerdict({ current: table({ "test/edge.test.ts": 2.0 }), history: [], listed: NONE, budget: 2 });
    assert.deepEqual(at.reported, []);
    const past = shareVerdict({ current: table({ "test/edge.test.ts": 2.1 }), history: [], listed: NONE, budget: 2 });
    assert.deepEqual(past.reported.map((o) => o.file), ["test/edge.test.ts"]);
  });

  test("a file of the list is not judged, whatever it took", () => {
    const v = shareVerdict({ current: table({ "test/old.test.ts": 90, "test/new.test.ts": 3 }), history: [], listed: new Set(["test/old.test.ts"]), budget: 2 });
    assert.deepEqual(v.reported.map((o) => o.file), ["test/new.test.ts"]);
  });

  test("the slowest file is named first, and a file outside test/ is not judged", () => {
    const v = shareVerdict({ current: table({ "test/a.test.ts": 3, "test/b.test.ts": 9, "rollback/x.test.ts": 50 }), history: [], listed: NONE, budget: 2 });
    assert.deepEqual(v.reported.map((o) => o.file), ["test/b.test.ts", "test/a.test.ts"]);
  });

  test("a scenario file is judged like any other: it is not in the list", () => {
    const v = shareVerdict({ current: table({ "test/scenario/spec.test.ts": 2.6 }), history: [], listed: NONE, budget: 2 });
    assert.deepEqual(v.reported.map((o) => o.file), ["test/scenario/spec.test.ts"]);
  });
});

describe("budget: the speed of the run", () => {
  const history = [table(five(1)), table(five(1)), table(five(1))];

  test("a run twice as slow as the history gets twice the time, so a file at its usual 1.5 s does not turn red", () => {
    const current = table({ ...five(2), "test/usual.test.ts": 3.0 });
    const v = shareVerdict({ current, history: [...history.map((h) => new Map([...h, ["test/usual.test.ts", 1.5]]))], listed: NONE, budget: 2 });
    assert.equal(v.coefficient, 2);
    assert.deepEqual(v.reported, []);
  });

  test("a file that became slower than the rest of its own run is over, on a normal day", () => {
    const current = table({ ...five(1), "test/usual.test.ts": 3.0 });
    const v = shareVerdict({ current, history: history.map((h) => new Map([...h, ["test/usual.test.ts", 1.0]])), listed: NONE, budget: 2 });
    assert.equal(v.coefficient, 1);
    assert.deepEqual(v.reported.map((o) => o.file), ["test/usual.test.ts"]);
  });

  test("the same file on a run twice as slow is over only when it is more than twice as slow as itself", () => {
    const h = history.map((x) => new Map([...x, ["test/usual.test.ts", 1.0]]));
    assert.deepEqual(shareVerdict({ current: table({ ...five(2), "test/usual.test.ts": 3.9 }), history: h, listed: NONE, budget: 2 }).reported, []);
    assert.deepEqual(shareVerdict({ current: table({ ...five(2), "test/usual.test.ts": 4.4 }), history: h, listed: NONE, budget: 2 }).reported.map((o) => o.file), ["test/usual.test.ts"]);
  });

  test("a fast runner earns no extra time: the speed is never below 1", () => {
    assert.equal(coefficient(table(five(0.5)), history), 1);
    assert.deepEqual(shareVerdict({ current: table({ ...five(0.5), "test/x.test.ts": 2.4 }), history, listed: NONE, budget: 2 }).reported.map((o) => o.file), ["test/x.test.ts"]);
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
    const v = shareVerdict({ current: table({ ...five(1), "test/new.test.ts": 2.5 }), history, listed: NONE, budget: 2 });
    assert.deepEqual(v.reported.map((o) => o.file), ["test/new.test.ts"]);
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

  test("a table with one decimal (old artifacts, test/durations.tsv) and a table with two decimals are both read", () => {
    const t = parseDurations("12.5\ttest/a.test.ts\n0.87\ttest/b.test.ts\n3\ttest/c.test.ts\n");
    assert.deepEqual([...t], [
      ["test/a.test.ts", 12.5],
      ["test/b.test.ts", 0.87],
      ["test/c.test.ts", 3],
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


describe("budget: the files a change writes", () => {
  const share = table({ "test/a.test.ts": 1, "test/b.test.ts": 1, "test/old.test.ts": 9, "test/sub/c.test.ts": 1, "test/helper.ts": 1 });
  const listed = new Set(["test/old.test.ts"]);

  test("repo-relative names, backslashes and CRLF are made relative to next/ts, sorted, once each", () => {
    const names = "next/ts/test/b.test.ts\r\nnext\\ts\\test\\sub\\c.test.ts\r\nnext/ts/test/a.test.ts\nnext/ts/test/a.test.ts\n";
    assert.deepEqual(changedTests(names, share, listed), ["test/a.test.ts", "test/b.test.ts", "test/sub/c.test.ts"]);
  });

  test("a file of the list, outside test/, of another share, not a test file, or not named is not judged", () => {
    const names = [
      "next/ts/test/old.test.ts", // the list
      "next/ts/src/core/x.test.ts", // outside test/
      "docs/test/a.test.ts", // another tree
      "next/ts/test/other-share.test.ts", // another share's file
      "next/ts/test/helper.ts", // not a test file
      "next/ts/test/a.test.ts.bak",
      "",
    ].join("\n");
    assert.deepEqual(changedTests(names, share, listed), []);
  });

  test("no change, no file", () => {
    assert.deepEqual(changedTests("", share, listed), []);
  });
});

describe("budget: the judged verdict", () => {
  const judge = (current: Durations, gate: string[], trio: Record<string, number[]>, extra: { history?: Durations[]; listed?: Set<string> } = {}) =>
    verdict({ current, history: extra.history ?? [], listed: extra.listed ?? NONE, budget: 2, gate, trio: new Map(Object.entries(trio)), trioBudget: 1 });

  test("a file the change writes is over when the median of its trio is above the trio budget, with the trio and the share seconds", () => {
    const v = judge(table({ "test/new.test.ts": 3 }), ["test/new.test.ts"], { "test/new.test.ts": [1.4, 1.5, 1.6, 1.5, 1.5, 1.5] });
    assert.deepEqual(v.over, [{ file: "test/new.test.ts", trio: 1.5, share: 3 }]);
    assert.deepEqual(v.judged, v.over);
  });

  test("the trio budget itself passes, the next hundredth does not", () => {
    assert.deepEqual(judge(table({ "test/n.test.ts": 2 }), ["test/n.test.ts"], { "test/n.test.ts": [1, 1, 1] }).over, []);
    assert.equal(judge(table({ "test/n.test.ts": 2 }), ["test/n.test.ts"], { "test/n.test.ts": [1.01, 1.01, 1.01] }).over.length, 1);
  });

  test("a file the change does not touch is never over, whatever it took in the share: it is only reported", () => {
    const v = judge(table({ "test/mine.test.ts": 0.5, "test/theirs.test.ts": 90 }), ["test/mine.test.ts"], { "test/mine.test.ts": [0.3, 0.3, 0.3] });
    assert.deepEqual(v.over, []);
    assert.deepEqual(v.reported.map((o) => o.file), ["test/theirs.test.ts"]);
  });

  test("a judged file is not reported as well, and a file of the list is neither judged nor reported", () => {
    const v = judge(table({ "test/mine.test.ts": 9, "test/old.test.ts": 90 }), ["test/mine.test.ts"], { "test/mine.test.ts": [0.4] }, { listed: new Set(["test/old.test.ts"]) });
    assert.deepEqual(v.reported, []);
    assert.deepEqual(v.over, []);
  });

  test("a regression of a file of the change from 1 s to 5 s in the share is over (about 2.5 s as a trio); the same file not in the change is reported only", () => {
    const current = table({ "test/own.test.ts": 5 });
    const trio = { "test/own.test.ts": [2.4, 2.5, 2.6, 2.5, 2.4, 2.6] };
    const gated = judge(current, ["test/own.test.ts"], trio);
    assert.deepEqual(gated.over.map((o) => o.file), ["test/own.test.ts"]);
    const apart = judge(current, [], {});
    assert.deepEqual(apart.over, []);
    assert.deepEqual(apart.reported.map((o) => o.file), ["test/own.test.ts"]);
  });

  test("one or two outliers out of six move the verdict neither way", () => {
    const f = "test/o.test.ts";
    const cur = table({ [f]: 1 });
    assert.deepEqual(judge(cur, [f], { [f]: [0.6, 0.6, 0.6, 0.6, 0.6, 30] }).over, []);
    assert.deepEqual(judge(cur, [f], { [f]: [0.6, 0.6, 0.6, 0.6, 30, 30] }).over, []);
    assert.equal(judge(cur, [f], { [f]: [1.6, 1.6, 1.6, 1.6, 1.6, 0.1] }).over.length, 1);
    assert.equal(judge(cur, [f], { [f]: [1.6, 1.6, 1.6, 1.6, 0.1, 0.1] }).over.length, 1);
  });

  test("the median of an even number of values is the mean of the middle two", () => {
    assert.equal(median([1, 3]), 2);
    assert.equal(median([3, 1, 2, 4]), 2.5);
    assert.equal(median([5, 1, 3]), 3);
    const f = "test/e.test.ts";
    assert.deepEqual(judge(table({ [f]: 1 }), [f], { [f]: [0.9, 0.9, 1.1, 1.1] }).over, []);
    assert.equal(judge(table({ [f]: 1 }), [f], { [f]: [0.9, 1.0, 1.1, 1.2] }).over.length, 1);
  });

  test("the run's speed is not applied to the trio: a slow share does not give a judged file more time", () => {
    const history = [table(five(1)), table(five(1)), table(five(1))];
    const f = "test/s.test.ts";
    const v = judge(table({ ...five(3), [f]: 3 }), [f], { [f]: [1.5, 1.5, 1.5] }, { history });
    assert.equal(v.coefficient, 3);
    assert.deepEqual(v.over.map((o) => o.file), [f]);
  });

  test("a judged file with no trio values, or one the share does not know, is an error and never a pass", () => {
    const f = "test/n.test.ts";
    assert.throws(() => judge(table({ [f]: 1 }), [f], {}), /test\/n\.test\.ts.*no trio measurement/);
    assert.throws(() => judge(table({ [f]: 1 }), [f], { [f]: [] }), /no trio measurement/);
    assert.throws(() => judge(table({}), [f], { [f]: [0.1] }), /not in the share's table/);
  });

  test("the reference files are the longest unjudged, unlisted files of test/ within the share's budget, three at most, ties by name", () => {
    const current = table({ "test/slow.test.ts": 5, "test/b.test.ts": 1.5, "test/a.test.ts": 1.5, "test/c.test.ts": 1.2, "test/d.test.ts": 1.1, "test/old.test.ts": 1.9, "test/mine.test.ts": 1.8, "rollback/x.test.ts": 1.9 });
    assert.deepEqual(references(current, new Set(["test/old.test.ts"]), ["test/mine.test.ts"], 2), ["test/a.test.ts", "test/b.test.ts", "test/c.test.ts"]);
  });
});

describe("budget: the measurement as three copies", () => {
  const f = "test/x.test.ts";
  const table2 = (s: number): string => `${s.toFixed(2)}\t${f}\n0.10\ttest/other.test.ts\n`;
  const measure = async (t: { after(fn: () => void): void }, runCopy: (file: string, out: string) => Promise<number>): Promise<number[]> => trioMeasure(runCopy, tmpDir(t))(f);

  test("three copies run at once, once untimed to warm up and then twice, each into a table of its own, and the six timed values come back", async (t) => {
    let live = 0;
    let most = 0;
    const outs = new Set<string>();
    let n = 0;
    const values = await measure(t, async (file, out) => {
      assert.equal(file, f);
      outs.add(out);
      live++;
      most = Math.max(most, live);
      await new Promise((r) => setImmediate(r));
      fs.writeFileSync(out, table2(0.5 + 0.1 * n++));
      live--;
      return 0;
    });
    assert.equal(outs.size, 9);
    assert.equal(most, 3);
    // The first three tables (0.50–0.70) are the warm-up: a cold start is not the file's time.
    assert.deepEqual(values.map((v) => Math.round(v * 100)), [80, 90, 100, 110, 120, 130]);
  });

  test("a copy that fails is an error that names the file and says it failed beside copies of itself", async (t) => {
    let n = 0;
    await assert.rejects(
      measure(t, async (_f, out) => {
        fs.writeFileSync(out, table2(0.5));
        return n++ === 7 ? 1 : 0;
      }),
      /test\/x\.test\.ts failed when run as 3 copies side by side \(copy 2 of 3 in round 2 of 2 exited 1\)/,
    );
  });

  test("a copy that fails in the warm-up fails the measurement too: the file cannot stand next to itself", async (t) => {
    let n = 0;
    await assert.rejects(
      measure(t, async (_f, out) => {
        fs.writeFileSync(out, table2(0.5));
        return n++ === 2 ? 1 : 0;
      }),
      /test\/x\.test\.ts failed when run as 3 copies side by side \(copy 3 of 3 in the warm-up exited 1\)/,
    );
  });

  test("a table without the file, and a copy that wrote no table, are errors, never a value", async (t) => {
    await assert.rejects(measure(t, async (_f, out) => (fs.writeFileSync(out, "0.10\ttest/other.test.ts\n"), 0)), /test\/x\.test\.ts: the durations table of copy 1 .* has no line for it/);
    await assert.rejects(measure(t, async () => 0), /left no durations table/);
  });

  test("a copy that cannot be started is an error naming the file", async (t) => {
    await assert.rejects(measure(t, () => Promise.reject(new Error("spawn failed"))), /test\/x\.test\.ts: copy 1 of 3 in the warm-up could not be run: spawn failed/);
  });
});

describe("budget: the files a change touches, from git", () => {
  const repo = repoOnce("budget-diff", (t) => {
    const dir = tmpDir(t);
    git(dir, "init", "-q", "-b", "main", ".");
    writeFile(dir, "next/ts/test/kept.test.ts", "1\n");
    writeFile(dir, "next/ts/test/edited.test.ts", "1\n");
    writeFile(dir, "next/ts/test/gone.test.ts", "to be deleted, and not like the added file, or git sees a rename\n");
    commitAll(dir, "base");
    writeFile(dir, "next/ts/test/edited.test.ts", "2\n");
    writeFile(dir, "next/ts/test/added.test.ts", "1\n");
    git(dir, "rm", "-q", "next/ts/test/gone.test.ts");
    commitAll(dir, "change");
    return dir;
  });
  const single = repoOnce("budget-diff-single", (t) => {
    const dir = tmpDir(t);
    git(dir, "init", "-q", "-b", "main", ".");
    writeFile(dir, "next/ts/test/a.test.ts", "1\n");
    commitAll(dir, "only");
    return dir;
  });

  test("an added and a modified file are listed, a deleted and an untouched one are not", (t) => {
    const names = gitChangedNames(repo(t), "HEAD^1").split("\n").filter((l) => l !== "").sort();
    assert.deepEqual(names, ["next/ts/test/added.test.ts", "next/ts/test/edited.test.ts"]);
  });

  test("a checkout with no first parent cannot give the diff: it throws, it does not say nothing changed", (t) => {
    assert.throws(() => gitChangedNames(single(t), "HEAD^1"), /git diff HEAD\^1 HEAD failed/);
  });
});

describe("budget: the command line", () => {
  interface Stub {
    readonly diff?: string | Error;
    readonly trio?: Record<string, number[] | Error>;
  }
  const run = async (argv: string[], stub: Stub = {}): Promise<{ code: number; out: string; err: string; summary: string; diffs: string[]; measured: string[] }> => {
    let out = "";
    let err = "";
    let summary = "";
    const diffs: string[] = [];
    const measured: string[] = [];
    const io: Io = {
      out: (t) => (out += t),
      err: (t) => (err += t),
      diff: (rev) => {
        diffs.push(rev);
        if (stub.diff instanceof Error) throw stub.diff;
        return stub.diff ?? "";
      },
      trio: async (file) => {
        measured.push(file);
        const v = stub.trio?.[file];
        if (v === undefined) throw new Error(`no stub for ${file}`);
        if (v instanceof Error) throw v;
        return v;
      },
      summary: (t) => (summary += t),
    };
    const code = await budgetMain(argv, io, packageRoot);
    return { code, out, err, summary, diffs, measured };
  };
  const write = (dir: string, name: string, text: string): string => {
    fs.writeFileSync(path.join(dir, name), text);
    return path.join(dir, name);
  };
  const LIST = "# list\ntest/old.test.ts\t3\tdispatcher\n";

  test("without --changed-since nothing is judged and nothing is measured; a slow file is only reported, with a GitHub warning", async (t) => {
    const dir = tmpDir(t);
    const d = write(dir, "d.tsv", "0.50\ttest/a.test.ts\n6.30\ttest/slow.test.ts\n");
    const r = await run(["--durations", d, "--history", path.join(dir, "missing"), "--ratchet", write(dir, "r.tsv", LIST)]);
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(r.diffs, []);
    assert.deepEqual(r.measured, []);
    assert.match(r.out, /0 earlier run\(s\), the run's speed 1\.00x, 0 judged against 2 s as 3 copies, 0 over; 1 other file\(s\) over 2 s in the share \(reported\)/);
    assert.match(r.out, /^::warning file=next\/ts\/test\/slow\.test\.ts::test\/slow\.test\.ts took 6\.30 s in the share/m);
    assert.match(r.summary, /Reported, not judged[^]*`test\/slow\.test\.ts`: 6\.30 s in the share/);
  });

  test("a changed file within the trio budget exits 0, and the file of the change is measured, not the others", async (t) => {
    const dir = tmpDir(t);
    const d = write(dir, "d.tsv", "1.80\ttest/new.test.ts\n1.50\ttest/ref.test.ts\n0.40\ttest/small.test.ts\n");
    const r = await run(["--durations", d, "--ratchet", write(dir, "r.tsv", LIST), "--changed-since", "HEAD^1"], {
      diff: "next/ts/test/new.test.ts\nnext/ts/README.md\n",
      trio: { "test/new.test.ts": [0.8, 0.9, 0.9, 0.9, 1, 0.8], "test/ref.test.ts": [0.7, 0.7, 0.8], "test/small.test.ts": [0.2, 0.2, 0.2] },
    });
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(r.diffs, ["HEAD^1"]);
    assert.deepEqual(r.measured, ["test/new.test.ts", "test/ref.test.ts", "test/small.test.ts"]);
    assert.match(r.out, /^judged\ttest\/new\.test\.ts\ttrio 0\.90 s\tshare 1\.80 s$/m);
    assert.match(r.summary, /Judged \(changed since `HEAD\^1`, 2 s as 3 copies\): 1, over: 0\./);
    assert.match(r.summary, /^- `test\/new\.test\.ts`: trio median 0\.90 s \(budget 2 s\), in the share 1\.80 s$/m);
  });

  test("the calibration line gives the trio / share ratio of each reference and their median, and never changes the exit status", async (t) => {
    const dir = tmpDir(t);
    const d = write(dir, "d.tsv", "1.80\ttest/new.test.ts\n1.50\ttest/r1.test.ts\n1.00\ttest/r2.test.ts\n0.80\ttest/r3.test.ts\n0.70\ttest/r4.test.ts\n");
    const r = await run(["--durations", d, "--ratchet", write(dir, "r.tsv", LIST), "--changed-since", "HEAD^1"], {
      diff: "next/ts/test/new.test.ts",
      trio: { "test/new.test.ts": [0.5], "test/r1.test.ts": [0.75], "test/r2.test.ts": [0.4], "test/r3.test.ts": [9] },
    });
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(r.measured, ["test/new.test.ts", "test/r1.test.ts", "test/r2.test.ts", "test/r3.test.ts"]);
    assert.match(r.out, /^calibration\ttest\/r1\.test\.ts\t1\.50\t0\.75\t0\.50$/m);
    assert.match(r.out, /^calibration\ttest\/r2\.test\.ts\t1\.00\t0\.40\t0\.40$/m);
    assert.match(r.out, /^calibration median ratio 0\.50 over 3 file\(s\)$/m);
    assert.match(r.summary, /median ratio 0\.50 over 3 file\(s\)/);
  });

  test("a reference that cannot be timed is named on the calibration line and fails nothing: the change did not touch it", async (t) => {
    const dir = tmpDir(t);
    const d = write(dir, "d.tsv", "1.80\ttest/new.test.ts\n1.50\ttest/r1.test.ts\n1.00\ttest/r2.test.ts\n");
    const r = await run(["--durations", d, "--ratchet", write(dir, "r.tsv", LIST), "--changed-since", "HEAD^1"], {
      diff: "next/ts/test/new.test.ts",
      trio: { "test/new.test.ts": [0.5], "test/r1.test.ts": new Error("test/r1.test.ts failed when run as 3 copies side by side"), "test/r2.test.ts": [0.4] },
    });
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /^calibration\ttest\/r1\.test\.ts\tnot timed: test\/r1\.test\.ts failed when run as 3 copies side by side$/m);
    assert.match(r.out, /^calibration median ratio 0\.40 over 1 file\(s\)$/m);
  });

  test("a changed file over the trio budget exits 1 with a table of the trio median and the share seconds, and what to do", async (t) => {
    const dir = tmpDir(t);
    const d = write(dir, "d.tsv", "5.00\ttest/slow-new.test.ts\n0.50\ttest/a.test.ts\n");
    const r = await run(["--durations", d, "--ratchet", write(dir, "r.tsv", LIST), "--changed-since", "HEAD^1"], {
      diff: "next/ts/test/slow-new.test.ts",
      trio: { "test/slow-new.test.ts": [2.4, 2.5, 2.6, 2.5, 2.5, 2.5], "test/a.test.ts": [0.2, 0.2, 0.2] },
    });
    assert.equal(r.code, 1);
    assert.match(r.err, /^file\ttrio median \(s\)\tshare \(s\)\ttrio budget \(s\)\ntest\/slow-new\.test\.ts\t2\.50\t5\.00\t2\n/);
    assert.match(r.err, /split it into files of a shorter life, or move the check down a layer/);
  });

  test("a slow file the change does not touch does not fail the run, even with files changed", async (t) => {
    const dir = tmpDir(t);
    const d = write(dir, "d.tsv", "0.50\ttest/mine.test.ts\n40.00\ttest/theirs.test.ts\n");
    const r = await run(["--durations", d, "--ratchet", write(dir, "r.tsv", LIST), "--changed-since", "HEAD^1"], {
      diff: "next/ts/test/mine.test.ts",
      trio: { "test/mine.test.ts": [0.3, 0.3, 0.3] },
    });
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /::warning file=next\/ts\/test\/theirs\.test\.ts::/);
    assert.deepEqual(r.measured, ["test/mine.test.ts"]);
  });

  test("a file of the list and a file of another share are not measured", async (t) => {
    const dir = tmpDir(t);
    const d = write(dir, "d.tsv", "60.00\ttest/old.test.ts\n0.50\ttest/mine.test.ts\n");
    const r = await run(["--durations", d, "--ratchet", write(dir, "r.tsv", LIST), "--changed-since", "HEAD^1"], {
      diff: "next/ts/test/old.test.ts\nnext/ts/test/elsewhere.test.ts\n",
      trio: { "test/mine.test.ts": [0.2, 0.2, 0.2] },
    });
    assert.equal(r.code, 0, r.err);
    assert.ok(!r.measured.includes("test/old.test.ts") && !r.measured.includes("test/elsewhere.test.ts"));
  });

  test("the real list names the files it does not judge: a listed slow file passes", async (t) => {
    const dir = tmpDir(t);
    const d = write(dir, "d.tsv", "28.00\ttest/findings-policy.test.ts\n");
    assert.equal((await run(["--durations", d])).code, 0);
  });

  test("--trio-budget moves the line", async (t) => {
    const dir = tmpDir(t);
    const d = write(dir, "d.tsv", "2.00\ttest/n.test.ts\n");
    const argv = ["--durations", d, "--ratchet", write(dir, "r.tsv", LIST), "--changed-since", "HEAD^1"];
    const stub = { diff: "next/ts/test/n.test.ts", trio: { "test/n.test.ts": [2.5, 2.5, 2.5] } };
    assert.equal((await run(argv, stub)).code, 1);
    assert.equal((await run([...argv, "--trio-budget", "2.5"], stub)).code, 0);
  });

  test("exit 2: an unreadable durations file, a missing option, a bad option value are a usage error, not a verdict", async (t) => {
    const dir = tmpDir(t);
    assert.equal((await run(["--durations", path.join(dir, "nope.tsv")])).code, 2);
    assert.equal((await run([])).code, 2);
    assert.equal((await run(["--durations", write(dir, "d.tsv", ""), "--budget", "zero"])).code, 2);
    assert.equal((await run(["--durations", write(dir, "d.tsv", ""), "--trio-budget", "0"])).code, 2);
    assert.equal((await run(["--bogus", "x"])).code, 2);
    assert.equal((await run(["--durations", write(dir, "d.tsv", ""), "--changed-since"])).code, 2);
  });

  test("exit 2: an unreadable ratchet is no verdict", async (t) => {
    const dir = tmpDir(t);
    const r = await run(["--durations", write(dir, "d.tsv", "1.00\ttest/a.test.ts\n"), "--ratchet", path.join(dir, "nope.tsv")]);
    assert.equal(r.code, 2);
  });

  test("exit 2: a diff that cannot be had (HEAD^1 missing in a shallow checkout) is no 'nothing changed'", async (t) => {
    const dir = tmpDir(t);
    const r = await run(["--durations", write(dir, "d.tsv", "9.00\ttest/a.test.ts\n"), "--ratchet", write(dir, "r.tsv", LIST), "--changed-since", "HEAD^1"], {
      diff: new Error("unknown revision HEAD^1"),
    });
    assert.equal(r.code, 2);
    assert.match(r.err, /the files changed since HEAD\^1 cannot be listed: unknown revision HEAD\^1/);
  });

  test("exit 2: a failed copy names the file and says it failed beside copies of itself", async (t) => {
    const dir = tmpDir(t);
    const r = await run(["--durations", write(dir, "d.tsv", "0.50\ttest/a.test.ts\n"), "--ratchet", write(dir, "r.tsv", LIST), "--changed-since", "HEAD^1"], {
      diff: "next/ts/test/a.test.ts",
      trio: { "test/a.test.ts": new Error("test/a.test.ts failed when run as 3 copies side by side (copy 1 of 3 in round 1 of 2 exited 1)") },
    });
    assert.equal(r.code, 2);
    assert.match(r.err, /test\/a\.test\.ts failed when run as 3 copies side by side/);
  });

  test("exit 2: a measurement with no values for a judged file is no pass", async (t) => {
    const dir = tmpDir(t);
    const r = await run(["--durations", write(dir, "d.tsv", "9.00\ttest/a.test.ts\n"), "--ratchet", write(dir, "r.tsv", LIST), "--changed-since", "HEAD^1"], {
      diff: "next/ts/test/a.test.ts",
      trio: { "test/a.test.ts": [] },
    });
    assert.equal(r.code, 2);
  });
});
