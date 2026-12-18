// What review found before in the files of a call, named by `jig context --files` and `jig context resolve`
// (adr-20261216-past-findings-reach-the-agent-in-context). Through the command line only: the extract journal at the clone root (imported into the metrics store) and
// the findings ledgers of live tasks are written as files, the output is read. JIG_NOW is 2026-11-27 (context-helpers.ts).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { doc, jigContext, knowledgeProject, task, write } from "./context-helpers.ts";

const JOURNAL = ".ai/runtime/extract.jsonl";
const RECENT = "2026-11-20";
const OLD = "2026-06-01";
const X = "next/ts/src/x.ts";

interface F {
  task: string;
  id: string;
  sev?: string;
  status?: string;
  where?: string | null;
  summary?: string;
  date?: string | null;
}

/** One `finding` line of the extract journal. */
function jline(f: F, at = "2026-11-21T10:00:00Z"): string {
  return JSON.stringify({
    v: 1,
    kind: "finding",
    at,
    task: f.task,
    finding: f.id,
    severity: f.sev ?? "P1",
    status: f.status ?? "fixed",
    where: f.where === undefined ? `${X}:371` : f.where,
    summary: f.summary ?? "the summary",
    date: f.date === undefined ? RECENT : f.date,
    reason: null,
    finder: null,
    finder_source: "not recorded",
  });
}

function journal(dir: string, lines: readonly string[]): void {
  write(dir, JOURNAL, lines.map((l) => `${l}\n`).join(""));
}

/** The findings ledger of a live task: id, severity, status, where, summary, date, reason. */
function ledger(dir: string, id: string, rows: readonly F[], raw: readonly string[] = []): void {
  task(dir, id, { status: "active", branch: `b-${id}` });
  const text = rows.map((f) => [f.id, f.sev ?? "P1", f.status ?? "open", f.where ?? `${X}:371`, f.summary ?? "the summary", f.date ?? RECENT, ""].join("\t"));
  write(dir, `.ai/workspace/tasks/${id}/findings`, [...text, ...raw].map((l) => `${l}\n`).join(""));
}

const findingLines = (out: string): string[] => out.split("\n").filter((l) => l.startsWith("finding:"));
const files = (dir: string, f: string, extra: string[] = []): ReturnType<typeof jigContext> => jigContext(dir, ["--no-task", "--files", f, ...extra]);
const resolve = (dir: string, args: string[]): ReturnType<typeof jigContext> => jigContext(dir, ["resolve", ...args]);

test("a finding of the journal and one of a live ledger are named for a file of the call", async (t) => {
  const dir = knowledgeProject(t);
  journal(dir, [jline({ task: "old", id: "F1", where: `${X}:371`, summary: "a lock is taken twice" })]);
  ledger(dir, "live", [{ task: "live", id: "F5", sev: "P2", where: `${X}:12`, summary: "a retry never ends", date: "2026-11-25" }]);
  const r = await files(dir, X);
  assert.equal(r.code, 0);
  assert.deepEqual(findingLines(r.out), [
    `finding:   P1 ${X}:371  a lock is taken twice  [old F1, ${RECENT}]`,
    `finding:   P2 ${X}:12  a retry never ends  [live F5, 2026-11-25]`,
  ]);
});

test("the finding lines come after the matched rows and before the workspace rows", async (t) => {
  const dir = knowledgeProject(t);
  doc(dir, "features/x.md", { id: "x", type: "feature", status: "active", paths: [X] });
  task(dir, "cur", { status: "active", branch: "b-cur" });
  journal(dir, [jline({ task: "old", id: "F1" })]);
  const r = await jigContext(dir, ["--task", "cur", "--files", X]);
  const labels = r.out.split("\n").filter((l) => l !== "").map((l) => l.split(":")[0]);
  const first = labels.indexOf("finding");
  assert.ok(first > labels.lastIndexOf("matched"), r.out);
  assert.ok(first < labels.indexOf("workspace"), r.out);
});

test("the live ledger wins over the journal for one (task, finding)", async (t) => {
  const dir = knowledgeProject(t);
  journal(dir, [jline({ task: "live", id: "F1", summary: "from the journal" })]);
  ledger(dir, "live", [{ task: "live", id: "F1", summary: "from the ledger" }]);
  const r = await files(dir, X);
  assert.deepEqual(findingLines(r.out), [`finding:   P1 ${X}:371  from the ledger  [live F1, ${RECENT}]`]);
});

test("resolve names the same findings, with and without a stage", async (t) => {
  const dir = knowledgeProject(t);
  task(dir, "cur", { status: "active", branch: "b-cur" });
  journal(dir, [jline({ task: "old", id: "F1", summary: "a lock is taken twice" })]);
  const want = [`finding:   P1 ${X}:371  a lock is taken twice  [old F1, ${RECENT}]`];
  const bare = await resolve(dir, ["--no-task", "--files", X]);
  assert.deepEqual(findingLines(bare.out), want);
  const staged = await resolve(dir, ["--task", "cur", "--stage", "implement", "--files", X]);
  assert.equal(staged.code, 0);
  assert.deepEqual(findingLines(staged.out), want);
  const labels = staged.out.split("\n").filter((l) => l !== "").map((l) => l.split(":")[0]);
  assert.ok(labels.indexOf("finding") < labels.indexOf("workspace"), staged.out);
  const cat = await resolve(dir, ["--no-task", "--files", X, "--catalog"]);
  assert.deepEqual(findingLines(cat.out), want);
});

test("nothing is added without history, for other files, or when the call has no files", async (t) => {
  const dir = knowledgeProject(t);
  assert.deepEqual(findingLines((await files(dir, X)).out), []);
  journal(dir, [jline({ task: "old", id: "F1" })]);
  assert.deepEqual(findingLines((await files(dir, "next/ts/src/other.ts")).out), []);
  assert.deepEqual(findingLines((await files(dir, "x.ts")).out), []);
  assert.deepEqual(findingLines((await resolve(dir, ["--no-task", "--files", "next/ts/src/other.ts"])).out), []);
});

test("the current task's own findings, dismissed, P3, older than 90 days and undated are not named", async (t) => {
  const dir = knowledgeProject(t);
  ledger(dir, "cur", [{ task: "cur", id: "F1", summary: "my own" }]);
  journal(dir, [
    jline({ task: "cur", id: "F2", summary: "my own, in the journal" }),
    jline({ task: "a", id: "F1", status: "dismissed", summary: "dismissed" }),
    jline({ task: "a", id: "F2", sev: "P3", summary: "minor" }),
    jline({ task: "a", id: "F3", date: OLD, summary: "too old" }),
    jline({ task: "a", id: "F4", date: null, summary: "undated, and the line's own date is not used" }, "not a date"),
    jline({ task: "a", id: "F5", where: null, summary: "no place" }),
    jline({ task: "a", id: "F6", summary: "shown" }),
  ]);
  const r = await jigContext(dir, ["--task", "cur", "--files", X]);
  assert.deepEqual(findingLines(r.out), [`finding:   P1 ${X}:371  shown  [a F6, ${RECENT}]`]);
  // a finding without a date of its own takes the date of its journal line; what the store imported stays in it
  fs.appendFileSync(path.join(dir, JOURNAL), `${jline({ task: "b", id: "F1", date: null, summary: "dated by its line" }, "2026-11-22T08:00:00Z")}\n`);
  const dated = await jigContext(dir, ["--task", "cur", "--files", X]);
  assert.deepEqual(findingLines(dated.out), [`finding:   P1 ${X}:371  dated by its line  [b F1, 2026-11-22]`, `finding:   P1 ${X}:371  shown  [a F6, ${RECENT}]`]);
});

test("a line of the journal or a row of a ledger that cannot be read is skipped without an error", async (t) => {
  const dir = knowledgeProject(t);
  ledger(dir, "live", [{ task: "live", id: "F1", summary: "good row" }], ["garbage", "\t\t\t\t", "F9\tP1"]);
  journal(dir, [
    "{not json",
    JSON.stringify({ v: 1, kind: "finding", at: "2026-11-21T10:00:00Z" }),
    JSON.stringify({ v: 2, kind: "finding", at: "2026-11-21T10:00:00Z", task: "z", finding: "F1", severity: "P1", where: X, summary: "future", date: RECENT }),
    JSON.stringify([1, 2]),
    jline({ task: "old", id: "F1", summary: "good line" }),
  ]);
  const r = await files(dir, X);
  assert.equal(r.code, 0);
  assert.equal(r.err, "");
  assert.deepEqual(findingLines(r.out), [
    `finding:   P1 ${X}:371  good row  [live F1, ${RECENT}]`,
    `finding:   P1 ${X}:371  good line  [old F1, ${RECENT}]`,
  ]);
});

test("a file has at most 3 findings and a call at most 10, worst and newest first, the rest counted", async (t) => {
  const dir = knowledgeProject(t);
  journal(dir, [
    jline({ task: "t1", id: "F1", sev: "P2", date: "2026-11-26", summary: "p2 newest" }),
    jline({ task: "t1", id: "F2", sev: "P1", date: "2026-11-01", summary: "p1 older" }),
    jline({ task: "t1", id: "F3", sev: "P1", date: "2026-11-10", summary: "p1 newer" }),
    jline({ task: "t1", id: "F4", sev: "P0", date: "2026-10-20", summary: "p0 oldest" }),
    jline({ task: "t1", id: "F5", sev: "P2", date: "2026-11-02", summary: "p2 dropped" }),
  ]);
  const r = await files(dir, X);
  assert.deepEqual(findingLines(r.out), [
    `finding:   P0 ${X}:371  p0 oldest  [t1 F4, 2026-10-20]`,
    `finding:   P1 ${X}:371  p1 newer  [t1 F3, 2026-11-10]`,
    `finding:   P1 ${X}:371  p1 older  [t1 F2, 2026-11-01]`,
    "finding:   2 more not shown",
  ]);

  const many: string[] = [];
  const names: string[] = [];
  for (let f = 0; f < 4; f++) {
    names.push(`src/f${f}.ts`);
    for (let n = 0; n < 3; n++) many.push(jline({ task: "t2", id: `F${f}${n}`, where: `src/f${f}.ts:${n + 1}`, summary: `s${f}${n}` }));
  }
  journal(dir, many);
  const wide = await files(dir, names.join(","));
  const shown = findingLines(wide.out);
  assert.equal(shown.filter((l) => l.includes("more not shown")).length, 1);
  assert.equal(shown.length, 11);
  assert.equal(shown[10], "finding:   2 more not shown");
});

test("a summary is its first line, cut to 160 characters with an ellipsis", async (t) => {
  const dir = knowledgeProject(t);
  journal(dir, [
    jline({ task: "t1", id: "F1", summary: `${"a".repeat(200)}` }),
    jline({ task: "t1", id: "F2", where: "src/two.ts:1", summary: "first line\nsecond line" }),
    jline({ task: "t1", id: "F3", where: "src/three.ts:1", summary: "b".repeat(160) }),
  ]);
  const long = findingLines((await files(dir, X)).out);
  assert.equal(long.length, 1);
  const text = /^finding: {3}P1 \S+ {2}(.*) {2}\[t1 F1, /.exec(long[0] ?? "")?.[1] ?? "";
  assert.equal(text.length, 160);
  assert.equal(text, `${"a".repeat(159)}…`);
  assert.deepEqual(findingLines((await files(dir, "src/two.ts")).out), [`finding:   P1 src/two.ts:1  first line  [t1 F2, ${RECENT}]`]);
  assert.match(findingLines((await files(dir, "src/three.ts")).out)[0] ?? "", /  b{160}  \[/);
});

test("where matches with :line:col, :a-b, no line, a leading ./ and backslashes; so do the files of the call", async (t) => {
  const dir = knowledgeProject(t);
  // one finding at a time: a file has at most 3
  const places: [string, string][] = [
    [`${X}:371:5`, `${X}:371:5`],
    [`${X}:10-20`, `${X}:10-20`],
    [X, X],
    [`./${X}:3`, `./${X}:3`],
    ["next\\ts\\src\\x.ts:9", `${X}:9`],
  ];
  for (const [where, printed] of places) {
    journal(dir, [jline({ task: "t1", id: "F1", where, summary: "the place" })]);
    assert.deepEqual(findingLines((await files(dir, `./${X}`)).out), [`finding:   P1 ${printed}  the place  [t1 F1, ${RECENT}]`], where);
    // a backslash in the call's own file names the same file
    assert.equal(findingLines((await files(dir, "next\\ts\\src\\x.ts")).out).length, 1, where);
  }
  // a different file with the same tail is not the file
  assert.deepEqual(findingLines((await files(dir, `other/${X}`)).out), []);
});

test("--format paths is the same with and without history", async (t) => {
  const dir = knowledgeProject(t);
  doc(dir, "features/x.md", { id: "x", type: "feature", status: "active", paths: [X] });
  const before = await files(dir, X, ["--format", "paths"]);
  journal(dir, [jline({ task: "old", id: "F1" })]);
  ledger(dir, "live", [{ task: "live", id: "F1" }]);
  const after = await files(dir, X, ["--format", "paths"]);
  assert.equal(after.out, before.out);
  assert.doesNotMatch(after.out, /finding/);
  // the list form of the same call does name them
  assert.equal(findingLines((await files(dir, X)).out).length, 2);
});

test("--format paths never opens the metrics store: no database is made for it", async (t) => {
  const dir = knowledgeProject(t);
  journal(dir, [jline({ task: "old", id: "F1" })]);
  const r = await files(dir, X, ["--format", "paths"]);
  assert.deepEqual(findingLines(r.out), []);
  assert.equal(fs.existsSync(path.join(dir, ".ai", "runtime", "jig.db")), false);
  // The list format does open it, and imports the journal.
  assert.equal(findingLines((await files(dir, X)).out).length, 1);
  assert.equal(fs.existsSync(path.join(dir, ".ai", "runtime", "jig.db")), true);
});
