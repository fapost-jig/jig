// The metrics store (core/metrics/store.ts): `.ai/runtime/jig.db`, migrated by `PRAGMA user_version`, the extract journal imported
// into it again and again, lines read back as the objects the journal held, trimmed by the age of a row, and never a reason for
// a command to fail. Temp directories and a fixed clock (layer 1); `ensureClone`, which asks git, runs through `coreCtx` on a
// repository built once (layer 2).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fixedClock } from "../src/core/clock.ts";
import { paths } from "../src/core/os/paths.ts";
import {
  SCHEMA_VERSION,
  STORE_REL,
  ensureClone,
  placeLine,
  readFindingLines,
  readStageLines,
  readTaskLines,
  recordLines,
  storeInfo,
  storePath,
  trimStore,
  withStore,
} from "../src/core/metrics/store.ts";
import type { JournalLine } from "../src/core/metrics/store.ts";
import { cleanEnv, proc, tmpDir } from "./helpers.ts";
import { coreCtx, git, gitEnv, repoOnce } from "./kit.ts";
import { T0, iso } from "./metrics-helpers.ts";

type Ctx = { root: string; clock: ReturnType<typeof fixedClock> };

function ctxIn(t: { after(fn: () => void): void }, offset = 0): Ctx {
  return { root: tmpDir(t), clock: fixedClock(T0 + offset) };
}

const journalFile = (ctx: Pick<Ctx, "root">): string => path.join(ctx.root, ".ai", "runtime", "extract.jsonl");

function writeJournal(ctx: Pick<Ctx, "root">, lines: readonly string[]): void {
  fs.mkdirSync(path.dirname(journalFile(ctx)), { recursive: true });
  fs.writeFileSync(journalFile(ctx), lines.map((l) => `${l}\n`).join(""));
}

const OPUS = { model: "claude-opus-5-5", speed: "standard", messages: 225, input: 460, output: 92506, cache_read: 34483419, cache_write_5m: 284764, cache_write_1h: 0 };

/** A `task` line as the journal held it, an old one: its autopilot has neither `runner` nor `pickups`. */
function taskLine(over: Record<string, unknown> = {}): JournalLine {
  return {
    v: 1,
    kind: "task",
    at: "2026-12-16T12:39:13Z",
    task: "bundle-lint-inert",
    class: "T2",
    depth: "full",
    route: ["analyze", "plan", "implement"],
    status: "consolidated",
    created: "2026-12-16",
    autopilot: { mode: "unattended", started: "2026-12-16T08:32:05Z", ended: "2026-12-16T12:16:51Z", end_reason: "merged: PR #911", stops: [{ at: "2026-12-16T09:00:00Z", reason: "x" }], repairs: 0, resumes: 1, decides: 2, approves: 0 },
    stages: [{ stage: "start", from: "2026-12-16T08:32:05Z", to: "2026-12-16T08:36:09Z", seconds: 244 }],
    seconds: { total: 13486, waiting_person: 0, waiting_ci: null, waiting_ci_source: "not recorded" },
    review_rounds: 1,
    findings: { by_severity: { P0: 0, P1: 0, P2: 4, P3: 0 }, by_status: { open: 0, fixed: 0, closed: 4, dismissed: 0 } },
    gate: { state: "approved", by: "agent", questions: 6 },
    change: { commits: 1, files: 7, added: 155, deleted: 2 },
    pr_url: "https://example.test/pull/911",
    missing: { gate: "not a T3 or T4 task with a design" },
    tokens: [OPUS],
    ...over,
  };
}

function stageLine(over: Record<string, unknown> = {}): JournalLine {
  return { v: 1, kind: "stage", at: "2026-12-16T03:16:22Z", task: "a", stage: "implement", from: "2026-12-16T02:54:22Z", to: "2026-12-16T03:16:22Z", seconds: 1320, tokens: [OPUS], tokens_source: "claude-code: 2 transcripts", ...over };
}

function findingLine(over: Record<string, unknown> = {}): JournalLine {
  return { v: 1, kind: "finding", at: "2026-12-16T12:39:13Z", task: "a", finding: "F1", severity: "P2", status: "closed", where: "x.ts:1", summary: "s", date: "2026-12-16", reason: null, finder: null, finder_source: "not recorded", ...over };
}

const place = (ctx: Ctx, ...lines: JournalLine[]): void => {
  assert.ok(withStore(ctx, (db) => lines.map((l) => placeLine(db, l))) !== undefined);
};

test("a new store is migrated from nothing to version 1: every table of the schema is there, and opening again changes nothing", (t) => {
  const ctx = ctxIn(t);
  assert.equal(storePath(ctx), paths.join(ctx.root, STORE_REL));
  assert.equal(STORE_REL, ".ai/runtime/jig.db");
  const tables = withStore(ctx, (db) => (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as Array<{ name: string }>).map((r) => r.name));
  assert.deepEqual(
    tables,
    ["ci_run", "clone", "context_given", "defect_link", "event", "finding", "review_round", "ship", "stage", "task", "tool_failure", "usage", "verify_run"],
  );
  const version = (): unknown => withStore(ctx, (db) => (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version);
  assert.equal(version(), SCHEMA_VERSION);
  assert.equal(SCHEMA_VERSION, 1);
  const cloneId = withStore(ctx, (db) => (db.prepare("SELECT id FROM clone").all() as Array<{ id: string }>).map((r) => r.id));
  assert.equal(cloneId?.length, 1);
  assert.equal(version(), 1);
  assert.deepEqual(
    withStore(ctx, (db) => (db.prepare("SELECT id FROM clone").all() as Array<{ id: string }>).map((r) => r.id)),
    cloneId,
  );
});

test("a task line is read back as the object that was written, in each of its shapes", (t) => {
  const ctx = ctxIn(t);
  const old = taskLine();
  // The newer shape: runner and pickups, a task of no run, tokens known to be empty, a field no column holds.
  const newer = taskLine({ task: "newer", autopilot: { ...(old["autopilot"] as object), runner: "session", pickups: 2 }, future_field: { a: [1, 2] }, tokens: [] });
  const bare = taskLine({ task: "bare", autopilot: null, gate: null, change: null, tokens: null, route: null, class: null, review_rounds: null, pr_url: null, missing: {} });
  place(ctx, old, newer, bare);
  const got = readTaskLines(ctx);
  assert.deepEqual([...got.keys()].sort(), ["bare", "bundle-lint-inert", "newer"]);
  assert.deepEqual(got.get("bundle-lint-inert"), old);
  assert.deepEqual(got.get("newer"), newer);
  assert.deepEqual(got.get("bare"), bare);
  // A task whose tokens are `[]` and one whose tokens are null stay different.
  assert.deepEqual(got.get("newer")?.["tokens"], []);
  assert.equal(got.get("bare")?.["tokens"], null);
});

test("a stage line is read back as written: context_start only when it was there, tokens [] and null apart, extra fields kept", (t) => {
  const ctx = ctxIn(t);
  const plain = stageLine();
  const start = stageLine({ stage: "start", context_start: 97997, context_start_source: "claude-code" });
  const unknownContext = stageLine({ stage: "verify", context_start: null, context_start_source: "unavailable: no request" });
  const empty = stageLine({ stage: "review", tokens: [] });
  const unknown = stageLine({ stage: "consolidate", tokens: null, tokens_source: "unavailable: no root" });
  const extra = stageLine({ stage: "design", sessions: 3, note: { x: 1 } });
  place(ctx, plain, start, unknownContext, empty, unknown, extra);
  const got = readStageLines(ctx).get("a");
  assert.deepEqual(got, [plain, start, unknownContext, empty, unknown, extra]);
  assert.ok(!("context_start" in (got?.[0] ?? {})));
  assert.ok("context_start" in (got?.[2] ?? {}));
  assert.deepEqual(got?.[3]?.["tokens"], []);
  assert.equal(got?.[4]?.["tokens"], null);
});

test("token rows with effort and runtime (Codex's) are kept in the usage table and read back with the keys; a row without them reads back without; another extra key keeps the list in extra", (t) => {
  const ctx = ctxIn(t);
  const codex = { model: "gpt-5-codex", speed: "standard", messages: 3, input: 10, output: 5, cache_read: 7, cache_write_5m: 0, cache_write_1h: 0, runtime: "codex", effort: "high" };
  const noEffort = { ...codex, effort: undefined };
  delete (noEffort as { effort?: string }).effort;
  const mixed = stageLine({ stage: "implement", tokens: [OPUS, codex, noEffort] });
  const odd = stageLine({ stage: "review", tokens: [{ ...OPUS, cost: 1 }] });
  const bad = stageLine({ stage: "verify", tokens: [{ ...OPUS, effort: 5 }] });
  place(ctx, mixed, odd, bad);
  const got = readStageLines(ctx).get("a");
  assert.deepEqual(got, [mixed, odd, bad]);
  const first = (got?.[0]?.["tokens"] as object[])[0] as object;
  assert.ok(!("runtime" in first) && !("effort" in first));
  // The whole rows are in the usage table, effort and runtime in their columns; a list that is not whole rows stays in extra:
  // no usage rows. (Read out of withStore, which keeps a failure in its callback to itself.)
  const usage = withStore(ctx, (db) => (db.prepare("SELECT stage.stage AS stage, model, effort, runtime FROM usage JOIN stage ON stage.id = usage.stage_id ORDER BY usage.id").all() as object[]).map((r) => ({ ...r })));
  assert.deepEqual(usage, [
    { stage: "implement", model: OPUS.model, effort: null, runtime: null },
    { stage: "implement", model: "gpt-5-codex", effort: "high", runtime: "codex" },
    { stage: "implement", model: "gpt-5-codex", effort: null, runtime: "codex" },
  ]);
});

test("a finding line is read back as written, with a field of no column kept", (t) => {
  const ctx = ctxIn(t);
  const a = findingLine();
  const b = findingLine({ task: "b", finding: "F2", where: null, severity: "P3", date: null, round: 2 });
  place(ctx, a, b);
  assert.deepEqual(
    [...readFindingLines(ctx)].sort((x, y) => String(x["task"]).localeCompare(String(y["task"]))),
    [a, b],
  );
});

test("of two lines of one key the later `at` wins, and of equal `at` the one placed last", (t) => {
  const ctx = ctxIn(t);
  place(ctx, taskLine({ at: "2026-12-02T00:00:00Z", class: "T2" }), taskLine({ at: "2026-12-01T00:00:00Z", class: "T9" }));
  assert.equal(readTaskLines(ctx).get("bundle-lint-inert")?.["class"], "T2");
  place(ctx, taskLine({ at: "2026-12-02T00:00:00Z", class: "T3" }));
  assert.equal(readTaskLines(ctx).get("bundle-lint-inert")?.["class"], "T3");
  // A stage of one window is one stage: the later line replaces it and its tokens, and keeps its place.
  place(ctx, stageLine({ stage: "x", at: "2026-12-02T00:00:00Z", seconds: 1 }), stageLine({ stage: "y" }), stageLine({ stage: "x", at: "2026-12-03T00:00:00Z", seconds: 5, tokens: [] }), stageLine({ stage: "x", at: "2026-12-01T00:00:00Z", seconds: 9 }));
  const stages = readStageLines(ctx).get("a") ?? [];
  assert.deepEqual(stages.map((l) => [l["stage"], l["seconds"], l["tokens"]]), [["x", 5, []], ["y", 1320, [OPUS]]]);
});

test("a finding written twice is one finding: a retried purge does not repeat it", (t) => {
  const ctx = ctxIn(t, 100);
  const one = { kind: "finding", fields: { task: "a", finding: "F1", severity: "P2", status: "open", where: "x.ts:1", summary: "s", date: "2026-11-27", reason: null, finder: null, finder_source: "not recorded" } };
  assert.equal(recordLines(ctx, [one, { kind: "task", fields: { task: "a", class: "T1" } }]), true);
  assert.equal(recordLines(ctx, [one]), true);
  assert.equal(readFindingLines(ctx).length, 1);
  assert.equal(readFindingLines(ctx)[0]?.at, iso(100));
  assert.equal(readTaskLines(ctx).get("a")?.["class"], "T1");
});

test("recordLines writes every line of a call or none, with the clock's time, and says v 1", (t) => {
  const ctx = ctxIn(t, 60);
  assert.equal(recordLines(ctx, [{ kind: "stage", fields: { task: "a", stage: "s", from: "f", to: "t", seconds: 3, tokens: null, tokens_source: "n" } }]), true);
  assert.deepEqual(readStageLines(ctx).get("a"), [{ v: 1, kind: "stage", at: iso(60), task: "a", stage: "s", from: "f", to: "t", seconds: 3, tokens: null, tokens_source: "n" }]);
  // A line of a known kind that cannot be placed is kept as an `unplaced` event; it fails nothing and loses nothing.
  const errs: string[] = [];
  assert.equal(
    recordLines(ctx, [{ kind: "task", fields: { task: "b", class: "T1" } }, { kind: "stage", fields: { seconds: 3 } }], (s) => errs.push(s)),
    true,
  );
  assert.equal(readTaskLines(ctx).get("b")?.["class"], "T1");
  assert.deepEqual(errs, []);
  assert.equal(storeInfo(ctx).unplaced, 1);
});

test("the extract journal is imported: the three kinds are placed, another kind and an unreadable line are kept as events, and the file is not touched", (t) => {
  const ctx = ctxIn(t, 500);
  const task = taskLine({ autopilot: null, gate: null, change: null, tokens: null });
  const stage = stageLine({ context_start: 5, context_start_source: "claude-code" });
  const finding = findingLine();
  const lines = [
    JSON.stringify(task),
    "not json",
    JSON.stringify(stage),
    JSON.stringify({ v: 1, kind: "hypothesis", at: "2026-12-01T00:00:00Z", task: "a", verdict: "kept" }),
    JSON.stringify({ v: 2, kind: "task", at: "2026-12-01T00:00:00Z", task: "z", class: "T9" }),
    "[1,2]",
    JSON.stringify(finding),
    JSON.stringify({ v: 1, kind: "task" }),
  ];
  writeJournal(ctx, lines);
  const before = fs.readFileSync(journalFile(ctx), "utf8");
  const errs: string[] = [];
  const got = withStore(ctx, (db) => ({
    events: db.prepare("SELECT kind, task, at, data FROM event ORDER BY id").all().map((r) => ({ ...r })),
  }), (s) => errs.push(s));
  assert.deepEqual(readTaskLines(ctx).get("bundle-lint-inert"), task);
  assert.deepEqual(readStageLines(ctx).get("a"), [stage]);
  assert.deepEqual(readFindingLines(ctx), [finding]);
  const kinds = (got?.events as Array<{ kind: string }>).map((e) => e.kind);
  assert.deepEqual(kinds, ["unplaced", "hypothesis", "unplaced", "unplaced", "unplaced"]);
  const hypo = (got?.events as Array<{ kind: string; task: string | null; at: string; data: string }>)[1];
  assert.deepEqual([hypo?.task, hypo?.at, JSON.parse(hypo?.data ?? "null")], ["a", "2026-12-01T00:00:00Z", { verdict: "kept" }]);
  // Counted, and named by the line they stood on.
  assert.deepEqual(storeInfo(ctx).unplaced, 4);
  const all = errs.join("");
  assert.match(all, /imported 8 lines of extract\.jsonl into jig\.db; 4 not placed: line 2 \(not JSON\), line 5 \(version 2\), line 6 \(not an object\), line 8 \(no kind or no at\)/);
  // The file is where it was and as it was; nothing was renamed beside it.
  assert.equal(fs.readFileSync(journalFile(ctx), "utf8"), before);
  assert.deepEqual(fs.readdirSync(path.dirname(journalFile(ctx))).filter((n) => n.startsWith("extract")), ["extract.jsonl"]);
});

test("importing again repeats nothing, a tail that was appended is imported, a torn last line waits for its end", (t) => {
  const ctx = ctxIn(t, 500);
  const errs: string[] = [];
  writeJournal(ctx, [JSON.stringify(stageLine()), "garbage", JSON.stringify(findingLine())]);
  const count = (): { events: number; stages: number; findings: number } =>
    withStore(ctx, (db) => ({
      events: (db.prepare("SELECT COUNT(*) AS n FROM event").get() as { n: number }).n,
      stages: (db.prepare("SELECT COUNT(*) AS n FROM stage").get() as { n: number }).n,
      findings: (db.prepare("SELECT COUNT(*) AS n FROM finding").get() as { n: number }).n,
    }), (s) => errs.push(s)) as { events: number; stages: number; findings: number };
  assert.deepEqual(count(), { events: 1, stages: 1, findings: 1 });
  assert.deepEqual(count(), { events: 1, stages: 1, findings: 1 });
  const offset = (): number => withStore(ctx, (db) => (db.prepare("SELECT journal_offset AS o FROM clone").get() as { o: number }).o) as number;
  assert.equal(offset(), fs.statSync(journalFile(ctx)).size);
  // An old Jig appends, the last line not yet finished.
  fs.appendFileSync(journalFile(ctx), `${JSON.stringify(stageLine({ stage: "verify" }))}\n{"v":1,"kind":"stage","at":"2026-12-16T`);
  assert.deepEqual(count(), { events: 1, stages: 2, findings: 1 });
  assert.ok(offset() < fs.statSync(journalFile(ctx)).size, "the torn line is not consumed");
  fs.appendFileSync(journalFile(ctx), `03:16:22Z","task":"a","stage":"consolidate","from":"1","to":"2","seconds":1,"tokens":null,"tokens_source":"n"}\n`);
  assert.deepEqual(count(), { events: 1, stages: 3, findings: 1 });
  // The same garbage line is one `unplaced` row however often the file is read from its start.
  withStore(ctx, (db) => db.exec("UPDATE clone SET journal_offset = 0"));
  assert.deepEqual(count(), { events: 1, stages: 3, findings: 1 });
});

test("a journal whose beginning changed (an old Jig trimmed it) is imported from its start again", (t) => {
  const ctx = ctxIn(t, 500);
  writeJournal(ctx, [JSON.stringify(stageLine({ stage: "one" })), JSON.stringify(stageLine({ stage: "two" }))]);
  assert.deepEqual((readStageLines(ctx).get("a") ?? []).map((l) => l["stage"]), ["one", "two"]);
  // The trim kept only a later line and appended a new one: the file is shorter, its head is another.
  writeJournal(ctx, [JSON.stringify(stageLine({ stage: "two" })), JSON.stringify(stageLine({ stage: "three" }))]);
  assert.deepEqual((readStageLines(ctx).get("a") ?? []).map((l) => l["stage"]), ["one", "two", "three"]);
  // A file that only grew keeps its head, whatever its first bytes were when it was short.
  const before = fs.readFileSync(journalFile(ctx), "utf8");
  fs.appendFileSync(journalFile(ctx), `${JSON.stringify(stageLine({ stage: "four" }))}\n`);
  assert.deepEqual((readStageLines(ctx).get("a") ?? []).map((l) => l["stage"]), ["one", "two", "three", "four"]);
  assert.ok(fs.readFileSync(journalFile(ctx), "utf8").startsWith(before));
});

test("a short journal that grows past 256 bytes is not read from its start again", (t) => {
  const ctx = ctxIn(t, 500);
  const short = JSON.stringify({ v: 1, kind: "hypothesis", at: "2026-12-01T00:00:00Z" });
  writeJournal(ctx, [short]);
  const events = (): number => withStore(ctx, (db) => (db.prepare("SELECT COUNT(*) AS n FROM event").get() as { n: number }).n) as number;
  assert.equal(events(), 1);
  // The head is the first 256 bytes at most: a file that was shorter then still starts with what was kept. Were it read from its
  // start again, the event deleted here would come back.
  withStore(ctx, (db) => db.exec("DELETE FROM event"));
  fs.appendFileSync(journalFile(ctx), `${JSON.stringify(stageLine())}\n${JSON.stringify(stageLine({ stage: "b", note: "x".repeat(400) }))}\n`);
  assert.equal(events(), 0);
  assert.equal(withStore(ctx, (db) => (db.prepare("SELECT journal_offset AS o FROM clone").get() as { o: number }).o), fs.statSync(journalFile(ctx)).size);
});

test("rows older than the ttl are deleted, by their `at`, in every table but clone", (t) => {
  const ctx = ctxIn(t, 200 * 86400);
  const old = "2026-01-01T00:00:00Z";
  place(
    ctx,
    taskLine({ task: "old", at: old }),
    taskLine({ task: "fresh", at: iso(190 * 86400) }),
    stageLine({ task: "old", at: old }),
    stageLine({ task: "fresh", at: iso(190 * 86400) }),
    findingLine({ task: "old", at: old }),
    findingLine({ task: "fresh", at: iso(190 * 86400) }),
    { v: 1, kind: "hypothesis", at: old },
  );
  trimStore(ctx, 180 * 86400);
  assert.deepEqual([...readTaskLines(ctx).keys()], ["fresh"]);
  assert.deepEqual([...readStageLines(ctx).keys()], ["fresh"]);
  assert.deepEqual(readFindingLines(ctx).map((l) => l["task"]), ["fresh"]);
  const rows = withStore(ctx, (db) => ({
    usage: (db.prepare("SELECT COUNT(*) AS n FROM usage").get() as { n: number }).n,
    events: (db.prepare("SELECT COUNT(*) AS n FROM event").get() as { n: number }).n,
    clone: (db.prepare("SELECT COUNT(*) AS n FROM clone").get() as { n: number }).n,
  }));
  assert.deepEqual(rows, { usage: 2, events: 0, clone: 1 });
});

test("a store of a newer schema is left alone: reads are empty, a write says why and writes nothing, metrics is told its version", (t) => {
  const ctx = ctxIn(t);
  place(ctx, taskLine());
  withStore(ctx, (db) => db.exec("PRAGMA user_version = 2"));
  const errs: string[] = [];
  assert.equal(readTaskLines(ctx).size, 0);
  assert.equal(readFindingLines(ctx).length, 0);
  assert.equal(readStageLines(ctx).size, 0);
  assert.equal(recordLines(ctx, [{ kind: "task", fields: { task: "x" } }], (s) => errs.push(s)), false);
  assert.deepEqual(errs, ["jig: metrics: could not write .ai/runtime/jig.db: it has schema 2; this Jig writes up to 1\n"]);
  assert.deepEqual(storeInfo(ctx), { version: 2, project_id: null, unplaced: 0 });
  trimStore(ctx, 1);
  assert.deepEqual(storeInfo(ctx), { version: 2, project_id: null, unplaced: 0 });
});

test("a file that is no database reads as empty and fails a write without throwing", (t) => {
  const ctx = ctxIn(t);
  fs.mkdirSync(path.join(ctx.root, ".ai", "runtime"), { recursive: true });
  fs.writeFileSync(storePath(ctx), "this is not a database, and it is longer than a header would need to be to be one".repeat(20));
  assert.equal(readTaskLines(ctx).size, 0);
  assert.deepEqual(readFindingLines(ctx), []);
  const errs: string[] = [];
  assert.equal(recordLines(ctx, [{ kind: "task", fields: { task: "x" } }], (s) => errs.push(s)), false);
  assert.equal(errs.length, 1);
  assert.match(errs[0] as string, /^jig: metrics: could not write \.ai\/runtime\/jig\.db: .+\n$/);
  assert.equal(recordLines(ctx, [{ kind: "task", fields: { task: "x" } }]), false);
  assert.deepEqual(storeInfo(ctx), { version: null, project_id: null, unplaced: 0 });
});

test("a write that cannot be made is swallowed", (t) => {
  const ctx = ctxIn(t);
  // `.ai/runtime` is a file, so no directory and no database can be made.
  fs.mkdirSync(path.join(ctx.root, ".ai"));
  fs.writeFileSync(path.join(ctx.root, ".ai", "runtime"), "");
  assert.equal(recordLines(ctx, [{ kind: "stage", fields: { task: "a" } }]), false);
  assert.equal(readTaskLines(ctx).size, 0);
});

test("reading creates no database when there is none and no journal to import", (t) => {
  const ctx = ctxIn(t);
  assert.equal(readTaskLines(ctx).size, 0);
  assert.deepEqual(readFindingLines(ctx), []);
  assert.deepEqual(storeInfo(ctx), { version: null, project_id: null, unplaced: 0 });
  assert.equal(fs.existsSync(storePath(ctx)), false);
});

/** A repository with two root commits: the older one is on the branch that was merged in. Its commits are dated, so which is oldest is fixed. */
const twoRoots = repoOnce("metrics-store-two-roots", (t) => {
  const dir = tmpDir(t);
  const run = (when: string, ...args: string[]): void => {
    const r = proc("git", args, { cwd: dir, env: cleanEnv({ ...gitEnv(dir), GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when }) });
    assert.equal(r.code, 0, `${args.join(" ")}: ${r.stderr}`);
  };
  run("2021-01-01T00:00:00Z", "init", "-q", "-b", "main");
  run("2021-01-01T00:00:00Z", "commit", "-q", "--allow-empty", "-m", "newer root");
  run("2021-01-02T00:00:00Z", "checkout", "-q", "--orphan", "older");
  run("2020-01-01T00:00:00Z", "commit", "-q", "--allow-empty", "-m", "older root");
  run("2021-01-03T00:00:00Z", "checkout", "-q", "main");
  run("2021-01-03T00:00:00Z", "merge", "-q", "--allow-unrelated-histories", "-m", "join", "older");
  return dir;
});

test("the clone of a repository with no commits yet has no project to name, and nothing breaks", async (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main");
  fs.mkdirSync(path.join(dir, ".ai", "runtime"), { recursive: true });
  await ensureClone(coreCtx(dir));
  assert.equal(storeInfo({ root: dir, clock: fixedClock(T0) }).project_id, null);
  // The same store learns the project once there is a commit.
  git(dir, "commit", "-q", "--allow-empty", "-m", "first");
  await ensureClone(coreCtx(dir));
  assert.equal(storeInfo({ root: dir, clock: fixedClock(T0) }).project_id, git(dir, "rev-parse", "HEAD").trim());
});

test("the clone knows its project: the oldest root commit and the origin, set once and never overwritten", async (t) => {
  const dir = twoRoots(t);
  const oldest = git(dir, "rev-parse", "older").trim();
  git(dir, "remote", "add", "origin", "https://example.test/a/b.git");
  // Each call is a run of its own: it remembers nothing git answered to the one before.
  const first = coreCtx(dir);
  await ensureClone(first);
  assert.equal(storeInfo(first).project_id, oldest);
  const row = (): unknown => withStore(first, (db) => ({ ...(db.prepare("SELECT root, remote, project_id FROM clone").get() as object) }));
  assert.deepEqual(row(), { root: dir, remote: "https://example.test/a/b.git", project_id: oldest });
  // Another remote and more history later change nothing, and git is not asked again.
  git(dir, "remote", "set-url", "origin", "https://example.test/other.git");
  git(dir, "commit", "-q", "--allow-empty", "-m", "later");
  const second = coreCtx(dir);
  await ensureClone(second);
  assert.deepEqual(row(), { root: dir, remote: "https://example.test/a/b.git", project_id: oldest });
  assert.deepEqual(second.gitCalls.filter((c) => /rev-list|get-url/.test(c)), []);
});
