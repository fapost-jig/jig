// The metrics store, `.ai/runtime/jig.db` in the clone's main checkout (adr-20261216-task-metrics-are-captured-at-stage-ends,
// amended): a SQLite database in place of the extract journal, `.ai/runtime/extract.jsonl`. The readers still get the objects the
// journal held (`JournalLine`: `v`, `kind`, `at`, then the fields), so what they do with them did not change; what is new is how
// they are kept. A line is placed in a table by `placeLine`, the one mapping both a write and the import of the old journal use;
// a field no column holds goes to the row's `extra` and is merged back on reading, so nothing is lost silently.
//
// Every operation opens the database, does its work and closes it: no handle outlives a call, a Windows file is not held open,
// and several short processes (agents capturing at once) wait for each other for two seconds at most. Whatever is written here
// is written best-effort: a failure is reported once through the caller's `err` sink, when it has one, and is never thrown, because
// a measurement must never break the command it measures. A reader of a store it cannot read gets nothing.
//
// The journal is imported on every such open (`peekFindingsAndTasks`, which may write nothing, is not one), by the offset into
// the file and the head (its first bytes) the last import saw. The file is never renamed or changed: builds of other versions
// work in one clone for days, and an older Jig keeps appending to it.

import { randomUUID } from "node:crypto";
import { fixedClock, nowUtc } from "../clock.ts";
import type { Ctx } from "../context.ts";
import { git } from "../exec.ts";
import { paths } from "../os/paths.ts";
import { fileSize, isFile, makeDirs, readBytes, readHead, statIfThere } from "../storage/files.ts";
import { cloneRoot } from "../storage/revision.ts";
import { openDb, openDbReadOnly } from "../storage/sqlite.ts";
import type { Db } from "../storage/sqlite.ts";

/** A line of the old journal and of the objects the store gives back: `v`, `kind` and `at` first, then the fields. */
export interface JournalLine {
  readonly v: number;
  readonly kind: string;
  readonly at: string;
  readonly [field: string]: unknown;
}

/** The store's path relative to the clone root, as `jig metrics --json` names it. */
export const STORE_REL = ".ai/runtime/jig.db";
/** What a `stage` row written for a stage mark says in `source`. */
export const MARKS_SOURCE = "stage marks";
/** What a `stage` row of an autopilot run says in `source`. */
export const RUN_SOURCE = "autopilot journal";
/** The schema this code reads and writes; the database says its own in `PRAGMA user_version`. */
export const SCHEMA_VERSION = 1;
/** The version of a journal line, which the import reads. */
const LINE_VERSION = 1;
/** How much of the journal's start tells a file that was replaced from the one that was appended to. */
const HEAD_BYTES = 256;
/** How many unplaced lines the import names. */
const NAMED = 5;

/** Where a failure of a write is told: the caller's stderr, one line at a time. */
export type Sink = (text: string) => void;

/** Where the store lives: the clone's main checkout, not a task worktree, which is deleted with its task. */
export function storePath(ctx: Pick<Ctx, "root">): string {
  return paths.join(cloneRoot(ctx.root), ".ai", "runtime", "jig.db");
}

function journalPath(ctx: Pick<Ctx, "root">): string {
  return paths.join(cloneRoot(ctx.root), ".ai", "runtime", "extract.jsonl");
}

// --- the schema ----------------------------------------------------------------------------------------------------------

// Every entity of the spec is a table at once; only the ones written today have columns beyond their keys, the others get theirs by
// a migration of the task that writes them. `at` (UTC, when the row was written) is on every row: housekeeping trims by it.
const V1 = `
CREATE TABLE clone (
  id TEXT PRIMARY KEY,
  project_id TEXT,
  root TEXT, remote TEXT,
  created_at TEXT NOT NULL,
  journal_offset INTEGER NOT NULL DEFAULT 0,
  journal_head TEXT
);
CREATE TABLE task (
  task TEXT PRIMARY KEY, at TEXT NOT NULL,
  class TEXT, depth TEXT, route TEXT, status TEXT, created TEXT,
  autopilot_mode TEXT, autopilot_started TEXT, autopilot_ended TEXT, autopilot_end_reason TEXT,
  autopilot_stops TEXT, autopilot_repairs INTEGER, autopilot_resumes INTEGER,
  autopilot_decides INTEGER, autopilot_approves INTEGER, autopilot_runner TEXT, autopilot_pickups INTEGER,
  seconds_total INTEGER, seconds_waiting_person INTEGER, seconds_waiting_ci INTEGER, seconds_waiting_ci_source TEXT,
  review_rounds INTEGER,
  findings_p0 INTEGER, findings_p1 INTEGER, findings_p2 INTEGER, findings_p3 INTEGER,
  findings_open INTEGER, findings_fixed INTEGER, findings_closed INTEGER, findings_dismissed INTEGER,
  gate_state TEXT, gate_by TEXT, gate_questions INTEGER,
  change_commits INTEGER, change_files INTEGER, change_added INTEGER, change_deleted INTEGER,
  pr_url TEXT,
  tokens_known INTEGER NOT NULL DEFAULT 0,
  missing TEXT, extra TEXT
);
CREATE TABLE stage (
  id INTEGER PRIMARY KEY, task TEXT NOT NULL, at TEXT NOT NULL,
  stage TEXT, from_at TEXT, to_at TEXT, seconds INTEGER,
  tokens_known INTEGER NOT NULL DEFAULT 0, tokens_source TEXT,
  context_start INTEGER, context_start_source TEXT,
  extra TEXT,
  UNIQUE (task, stage, from_at, to_at)
);
CREATE TABLE usage (
  id INTEGER PRIMARY KEY, task TEXT NOT NULL, at TEXT NOT NULL,
  stage_id INTEGER REFERENCES stage(id) ON DELETE CASCADE,
  model TEXT NOT NULL, speed TEXT NOT NULL, messages INTEGER, input INTEGER, output INTEGER,
  cache_read INTEGER, cache_write_5m INTEGER, cache_write_1h INTEGER,
  effort TEXT, runtime TEXT
);
CREATE TABLE finding (
  task TEXT NOT NULL, finding TEXT NOT NULL, at TEXT NOT NULL,
  severity TEXT, status TEXT, location TEXT, summary TEXT, date TEXT, reason TEXT,
  finder TEXT, finder_source TEXT, extra TEXT,
  PRIMARY KEY (task, finding)
);
CREATE TABLE event (
  id INTEGER PRIMARY KEY, kind TEXT NOT NULL, task TEXT, at TEXT NOT NULL,
  data TEXT, source TEXT UNIQUE
);
CREATE TABLE review_round  (id INTEGER PRIMARY KEY, task TEXT, at TEXT NOT NULL);
CREATE TABLE ship          (id INTEGER PRIMARY KEY, task TEXT, at TEXT NOT NULL);
CREATE TABLE ci_run        (id INTEGER PRIMARY KEY, task TEXT, at TEXT NOT NULL);
CREATE TABLE verify_run    (id INTEGER PRIMARY KEY, task TEXT, at TEXT NOT NULL);
CREATE TABLE tool_failure  (id INTEGER PRIMARY KEY, task TEXT, at TEXT NOT NULL);
CREATE TABLE context_given (id INTEGER PRIMARY KEY, task TEXT, at TEXT NOT NULL);
CREATE TABLE defect_link   (id INTEGER PRIMARY KEY, task TEXT, at TEXT NOT NULL);
CREATE INDEX stage_task ON stage(task);
CREATE INDEX usage_task ON usage(task);
CREATE INDEX event_kind ON event(kind);
`;

/** The tables whose rows carry an `at`: all of them but `clone`. Housekeeping trims these. */
const TIMED = ["task", "stage", "usage", "finding", "event", "review_round", "ship", "ci_run", "verify_run", "tool_failure", "context_given", "defect_link"];

interface Birth {
  readonly root: string;
  readonly now: string;
}

/** Each migration brings a database to the version of its index plus one. */
const MIGRATIONS: ReadonlyArray<(db: Db, birth: Birth) => void> = [
  (db, birth) => {
    db.exec(V1);
    db.prepare("INSERT INTO clone (id, root, created_at) VALUES (?, ?, ?)").run(randomUUID(), birth.root, birth.now);
  },
];

if (MIGRATIONS.length !== SCHEMA_VERSION) throw new Error("metrics store: SCHEMA_VERSION is not the number of migrations");

/** A store of a schema newer than this code knows: it is left exactly as it is. */
class NewerSchema extends Error {
  readonly version: number;
  constructor(version: number) {
    super(`it has schema ${version}; this Jig writes up to ${SCHEMA_VERSION}`);
    this.version = version;
  }
}

const userVersion = (db: Db): number => (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;

/** Runs `fn` in a write transaction taken at once, so two writers queue instead of failing at their first write. */
function transaction<T>(db: Db, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const out = fn();
    db.exec("COMMIT");
    return out;
  } catch (e) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // The first error is the one to report.
    }
    throw e;
  }
}

/** Brings the database up to this code's schema; throws `NewerSchema` for one it must not touch. */
function migrate(db: Db, ctx: Pick<Ctx, "root" | "clock">): void {
  const before = userVersion(db);
  if (before > SCHEMA_VERSION) throw new NewerSchema(before);
  if (before === SCHEMA_VERSION) return;
  transaction(db, () => {
    // Another process may have migrated while this one waited for the lock.
    const v = userVersion(db);
    if (v > SCHEMA_VERSION) throw new NewerSchema(v);
    for (let i = v; i < MIGRATIONS.length; i++) (MIGRATIONS[i] as (db: Db, birth: Birth) => void)(db, { root: cloneRoot(ctx.root), now: nowUtc(ctx.clock) });
    db.exec(`PRAGMA user_version = ${MIGRATIONS.length}`);
  });
}

// --- opening ---------------------------------------------------------------------------------------------------------------

/** `unimported` is why the journal is not in the store: `fn` then ran over less than there is. */
type Outcome<T> = { readonly ok: true; readonly value: T; readonly unimported?: string | undefined } | { readonly ok: false; readonly why: string; readonly newer?: number };

const oneLine = (e: unknown): string => (e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ").trim();

/**
 * Opens the store, migrates it, imports the journal, runs `fn` and closes it. With `create` false nothing is made: no
 * database and no journal to import is `undefined`, not an empty store. A failure of `fn`, of the open or of the migration is an
 * `Outcome` that says why, never a throw.
 */
function attempt<T>(ctx: Pick<Ctx, "root" | "clock">, create: boolean, fn: (db: Db) => T, err?: Sink): Outcome<T> | undefined {
  const file = storePath(ctx);
  if (!create && !isFile(file) && !isFile(journalPath(ctx))) return undefined;
  let db: Db | undefined;
  try {
    if (!makeDirs(paths.dirname(file))) throw new Error(`cannot make ${paths.dirname(file)}`);
    db = openDb(file);
    migrate(db, ctx);
    const unimported = importJournal(db, ctx, err);
    return { ok: true, value: fn(db), unimported };
  } catch (e) {
    return e instanceof NewerSchema ? { ok: false, why: e.message, newer: e.version } : { ok: false, why: oneLine(e) };
  } finally {
    try {
      db?.close();
    } catch {
      // Nothing to do about a handle that will not close.
    }
  }
}

/**
 * Opens the store for `fn` (creating it) and gives back what it returns; undefined when it cannot be opened, with one line to
 * `err`. `fn` runs outside any transaction: it takes its own.
 */
export function withStore<T>(ctx: Pick<Ctx, "root" | "clock">, fn: (db: Db) => T, err?: Sink): T | undefined {
  const r = attempt(ctx, true, fn, err);
  if (r !== undefined && r.ok) return r.value;
  if (r !== undefined) err?.(`jig: metrics: could not use ${STORE_REL}: ${r.why}\n`);
  return undefined;
}

/**
 * What `fn` gives over the whole store; a throw with the reason when the store, or the journal still to be imported into it,
 * cannot be read. No store and no journal is `empty`. For a count or a list somebody acts on.
 */
function mustRead<T>(ctx: Pick<Ctx, "root" | "clock">, fn: (db: Db) => T, empty: () => T): T {
  // A file that `stat` cannot see for a reason other than not being there is not "no store".
  for (const file of [storePath(ctx), journalPath(ctx)]) statIfThere(file);
  const r = attempt(ctx, false, fn);
  if (r === undefined) return empty();
  if (!r.ok) throw new Error(r.why);
  if (r.unimported !== undefined) throw new Error(r.unimported);
  return r.value;
}

/** What `fn` gives when the store can be read, else `empty`. Reading never reports and never creates a store. */
function read<T>(ctx: Pick<Ctx, "root" | "clock">, fn: (db: Db) => T, empty: () => T): T {
  const r = attempt(ctx, false, fn);
  return r !== undefined && r.ok ? r.value : empty();
}

// --- placing a line --------------------------------------------------------------------------------------------------------

type Raw = Record<string, unknown>;
type Value = string | number | null;

const isObj = (v: unknown): v is Raw => typeof v === "object" && v !== null && !Array.isArray(v);
const isInt = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v);

/** How a column holds a value: `s` text, `i` an integer, `j` JSON of an array or an object. */
type Kind = "s" | "i" | "j";

interface Col {
  readonly col: string;
  readonly path: readonly string[];
  readonly kind: Kind;
}

const scalar = (col: string, kind: Kind, key = col): Col => ({ col, path: [key], kind });

/** Whether `v` can be kept in a column of `kind`; null is NULL in any. */
function fits(v: unknown, kind: Kind): boolean {
  if (v === null) return true;
  if (kind === "s") return typeof v === "string";
  if (kind === "i") return isInt(v);
  return typeof v === "object";
}

const toCell = (v: unknown, kind: Kind): Value => (v === null || v === undefined ? null : kind === "j" ? JSON.stringify(v) : (v as string | number));
const fromCell = (v: unknown, kind: Kind): unknown => (v === null || v === undefined ? null : kind === "j" ? (JSON.parse(String(v)) as unknown) : v);

function getAt(o: unknown, p: readonly string[]): unknown {
  let cur = o;
  for (const k of p) {
    if (!isObj(cur)) return undefined;
    cur = cur[k];
  }
  return cur;
}

/** Removes the value at `p` and the objects it leaves empty. */
function dropAt(o: Raw, p: readonly string[]): void {
  const [k, ...rest] = p as [string, ...string[]];
  if (rest.length === 0) {
    delete o[k];
    return;
  }
  const child = o[k];
  if (!isObj(child)) return;
  dropAt(child, rest);
  if (Object.keys(child).length === 0) delete o[k];
}

/** The columns of one nested object of a line: it lives in them only whole, with no key and no type of its own. */
interface Group {
  readonly key: string;
  readonly cols: readonly Col[];
  /** The leaf that must be a value for the object to be there at all: a NULL there reads back as no object. */
  readonly present?: string;
}

/** The columns of a group whose leaves sit one level down: `[column, kind, leaf]`. */
const sub = (key: string, ...cols: ReadonlyArray<readonly [string, Kind, string]>): Col[] => cols.map(([col, kind, leaf]) => ({ col, kind, path: [key, leaf] }));

const SEVERITIES = ["P0", "P1", "P2", "P3"] as const;
const STATUSES = ["open", "fixed", "closed", "dismissed"] as const;

const AUTOPILOT: Group = {
  key: "autopilot",
  present: "autopilot_started",
  cols: sub(
    "autopilot",
    ["autopilot_mode", "s", "mode"],
    ["autopilot_started", "s", "started"],
    ["autopilot_ended", "s", "ended"],
    ["autopilot_end_reason", "s", "end_reason"],
    ["autopilot_stops", "j", "stops"],
    ["autopilot_repairs", "i", "repairs"],
    ["autopilot_resumes", "i", "resumes"],
    ["autopilot_decides", "i", "decides"],
    ["autopilot_approves", "i", "approves"],
    ["autopilot_runner", "s", "runner"],
    ["autopilot_pickups", "i", "pickups"],
  ),
};
const SECONDS: Group = {
  key: "seconds",
  cols: sub("seconds", ["seconds_total", "i", "total"], ["seconds_waiting_person", "i", "waiting_person"], ["seconds_waiting_ci", "i", "waiting_ci"], ["seconds_waiting_ci_source", "s", "waiting_ci_source"]),
};
const FINDINGS: Group = {
  key: "findings",
  cols: [
    ...SEVERITIES.map((s): Col => ({ col: `findings_${s.toLowerCase()}`, kind: "i", path: ["findings", "by_severity", s] })),
    ...STATUSES.map((s): Col => ({ col: `findings_${s}`, kind: "i", path: ["findings", "by_status", s] })),
  ],
};
const GATE: Group = { key: "gate", present: "gate_state", cols: sub("gate", ["gate_state", "s", "state"], ["gate_by", "s", "by"], ["gate_questions", "i", "questions"]) };
const CHANGE: Group = { key: "change", present: "change_commits", cols: sub("change", ["change_commits", "i", "commits"], ["change_files", "i", "files"], ["change_added", "i", "added"], ["change_deleted", "i", "deleted"]) };

const TASK_SCALARS: readonly Col[] = [
  scalar("class", "s"),
  scalar("depth", "s"),
  scalar("route", "j"),
  scalar("status", "s"),
  scalar("created", "s"),
  scalar("review_rounds", "i"),
  scalar("pr_url", "s"),
  scalar("missing", "j"),
];
const GROUPS: readonly Group[] = [AUTOPILOT, SECONDS, FINDINGS, GATE, CHANGE];

const STAGE_SCALARS: readonly Col[] = [scalar("seconds", "i"), scalar("tokens_source", "s")];
const FINDING_SCALARS: readonly Col[] = [
  scalar("severity", "s"),
  scalar("status", "s"),
  scalar("location", "s", "where"),
  scalar("summary", "s"),
  scalar("date", "s"),
  scalar("reason", "s"),
  scalar("finder", "s"),
  scalar("finder_source", "s"),
];

/** The row being built: column values, and what is left of the line's fields after the columns took theirs. */
interface Row {
  readonly cells: Map<string, Value>;
  readonly rest: Raw;
}

function takeScalars(row: Row, cols: readonly Col[]): void {
  for (const c of cols) {
    const v = row.rest[c.path[0] as string];
    if (v === undefined) continue;
    if (!fits(v, c.kind)) continue;
    row.cells.set(c.col, toCell(v, c.kind));
    delete row.rest[c.path[0] as string];
  }
}

/** Takes a nested object into its columns when every part of it fits; else it stays whole in `rest`. */
function takeGroup(row: Row, g: Group): void {
  let v = row.rest[g.key];
  if (v === undefined || v === null) {
    if (v === null) delete row.rest[g.key];
    return;
  }
  if (!isObj(v)) return;
  // A line that names its runner and no pickups reads the same as one that names none: the report counts a missing one as 0.
  if (g === AUTOPILOT && "runner" in v && !("pickups" in v)) v = { ...v, pickups: 0 };
  const copy = JSON.parse(JSON.stringify({ [g.key]: v })) as Raw;
  const cells = new Map<string, Value>();
  for (const c of g.cols) {
    const got = getAt(copy, c.path);
    if (got === undefined) continue;
    if (!fits(got, c.kind)) return;
    cells.set(c.col, toCell(got, c.kind));
    dropAt(copy, c.path);
  }
  if (Object.keys(copy).length > 0) return;
  if (g.present !== undefined && cells.get(g.present) == null) return;
  for (const [k, x] of cells) row.cells.set(k, x);
  delete row.rest[g.key];
}

const ENVELOPE = ["v", "kind", "at"];

function openRow(line: JournalLine, skip: readonly string[]): Row {
  const rest: Raw = {};
  for (const [k, x] of Object.entries(line)) if (!ENVELOPE.includes(k) && !skip.includes(k)) rest[k] = x;
  return { cells: new Map(), rest };
}

const extraOf = (rest: Raw): string | null => (Object.keys(rest).length === 0 ? null : JSON.stringify(rest));

const TOKEN_KEYS = ["model", "speed", "messages", "input", "output", "cache_read", "cache_write_5m", "cache_write_1h"] as const;

const TOKEN_EXTRA_KEYS = ["effort", "runtime"];

/** The usage rows of a `tokens` value, or undefined when it is not a list of rows this table holds whole. */
function tokenRows(v: unknown): Array<Record<(typeof TOKEN_KEYS)[number], string | number>> | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: Array<Record<(typeof TOKEN_KEYS)[number], string | number>> = [];
  for (const r of v) {
    // `effort` and `runtime` come with Codex rows (they have their own columns); a row of any other shape stays in `extra`.
    if (!isObj(r) || Object.keys(r).some((k) => !(TOKEN_KEYS as readonly string[]).includes(k) && !TOKEN_EXTRA_KEYS.includes(k))) return undefined;
    for (const k of TOKEN_EXTRA_KEYS) if (r[k] !== undefined && typeof r[k] !== "string") return undefined;
    for (const k of TOKEN_KEYS) {
      const x = r[k];
      if (k === "model" || k === "speed" ? typeof x !== "string" : !isInt(x)) return undefined;
    }
    out.push(r as Record<(typeof TOKEN_KEYS)[number], string | number>);
  }
  return out;
}

/** Takes `tokens` out of `rest`: the rows to insert, or none with `known` 0 (null, absent, or left in `rest` for `extra`). */
function takeTokens(row: Row): { rows: ReturnType<typeof tokenRows>; known: 0 | 1 } {
  const v = row.rest["tokens"];
  if (v === undefined) return { rows: undefined, known: 0 };
  if (v === null) {
    delete row.rest["tokens"];
    return { rows: undefined, known: 0 };
  }
  const rows = tokenRows(v);
  if (rows === undefined) return { rows: undefined, known: 0 };
  delete row.rest["tokens"];
  return { rows, known: 1 };
}

function insertUsage(db: Db, task: string, at: string, stageId: number | null, rows: ReturnType<typeof tokenRows>): void {
  if (rows === undefined) return;
  const q = db.prepare("INSERT INTO usage (task, at, stage_id, model, speed, messages, input, output, cache_read, cache_write_5m, cache_write_1h, effort, runtime) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  for (const r of rows) {
    const x = r as Record<string, unknown>;
    q.run(task, at, stageId, r.model as string, r.speed as string, r.messages as number, r.input as number, r.output as number, r.cache_read as number, r.cache_write_5m as number, r.cache_write_1h as number, (x["effort"] as string | undefined) ?? null, (x["runtime"] as string | undefined) ?? null);
  }
}

function insertRow(db: Db, table: string, cells: ReadonlyMap<string, Value>): number {
  const names = [...cells.keys()];
  const r = db.prepare(`INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`).run(...cells.values());
  return Number(r.lastInsertRowid);
}

/** What `placeLine` did with a line: put it in its table, kept it as an `event`, or kept it as `unplaced` for a reason. */
export type Placed = "placed" | "event" | { readonly unplaced: string };

export interface PlaceOptions {
  /** The raw journal line the line came from: an event keeps it, so that importing the same line twice keeps it once. */
  readonly source?: string | undefined;
}

function keepEvent(db: Db, kind: string, task: string | null, at: string, data: unknown, source: string | null): void {
  db.prepare("INSERT OR IGNORE INTO event (kind, task, at, data, source) VALUES (?, ?, ?, ?, ?)").run(kind, task, at, data === undefined ? null : JSON.stringify(data), source);
}

/** Of two lines of one key the one with the later `at` is kept, and of equal `at` the later placed. */
const stale = (existing: unknown, at: string): boolean => typeof existing === "string" && existing > at;

function placeTask(db: Db, line: JournalLine, task: string): void {
  const old = db.prepare("SELECT at FROM task WHERE task = ?").get(task) as { at: string } | undefined;
  if (old !== undefined && stale(old.at, line.at)) return;
  const row = openRow(line, ["task"]);
  takeScalars(row, TASK_SCALARS);
  for (const g of GROUPS) takeGroup(row, g);
  const tokens = takeTokens(row);
  row.cells.set("task", task);
  row.cells.set("at", line.at);
  row.cells.set("tokens_known", tokens.known);
  row.cells.set("extra", extraOf(row.rest));
  db.prepare("DELETE FROM usage WHERE task = ? AND stage_id IS NULL").run(task);
  db.prepare("DELETE FROM task WHERE task = ?").run(task);
  insertRow(db, "task", row.cells);
  insertUsage(db, task, line.at, null, tokens.rows);
}

function placeStage(db: Db, line: JournalLine, task: string, stage: string, from: string, to: string): void {
  const old = db.prepare("SELECT id, at FROM stage WHERE task = ? AND stage = ? AND from_at = ? AND to_at = ?").get(task, stage, from, to) as { id: number; at: string } | undefined;
  if (old !== undefined && stale(old.at, line.at)) return;
  const row = openRow(line, ["task", "stage", "from", "to"]);
  takeScalars(row, STAGE_SCALARS);
  const tokens = takeTokens(row);
  // `context_start` is in the object exactly when its source is: the source is what says the question was asked.
  const source = row.rest["context_start_source"];
  const start = row.rest["context_start"];
  if (typeof source === "string" && (start === undefined || fits(start, "i"))) {
    row.cells.set("context_start_source", source);
    row.cells.set("context_start", start === undefined ? null : toCell(start, "i"));
    delete row.rest["context_start_source"];
    delete row.rest["context_start"];
  }
  row.cells.set("tokens_known", tokens.known);
  row.cells.set("extra", extraOf(row.rest));
  row.cells.set("at", line.at);
  let id: number;
  if (old === undefined) {
    row.cells.set("task", task);
    row.cells.set("stage", stage);
    row.cells.set("from_at", from);
    row.cells.set("to_at", to);
    id = insertRow(db, "stage", row.cells);
  } else {
    id = old.id;
    const names = ["at", "seconds", "tokens_known", "tokens_source", "context_start", "context_start_source", "extra"];
    db.prepare(`UPDATE stage SET ${names.map((n) => `${n} = ?`).join(", ")} WHERE id = ?`).run(...names.map((n) => row.cells.get(n) ?? null), id);
    db.prepare("DELETE FROM usage WHERE stage_id = ?").run(id);
  }
  insertUsage(db, task, line.at, id, tokens.rows);
}

function placeFinding(db: Db, line: JournalLine, task: string, finding: string): void {
  const old = db.prepare("SELECT at FROM finding WHERE task = ? AND finding = ?").get(task, finding) as { at: string } | undefined;
  if (old !== undefined && stale(old.at, line.at)) return;
  const row = openRow(line, ["task", "finding"]);
  takeScalars(row, FINDING_SCALARS);
  row.cells.set("task", task);
  row.cells.set("finding", finding);
  row.cells.set("at", line.at);
  row.cells.set("extra", extraOf(row.rest));
  db.prepare("DELETE FROM finding WHERE task = ? AND finding = ?").run(task, finding);
  insertRow(db, "finding", row.cells);
}

/**
 * Puts one line in its table: the one mapping a write and the import of the old journal share. A `task`, `stage` or `finding`
 * line is an upsert on its key, so a line written twice is one row; any other kind of a line of version 1 is an `event`; a line of
 * a known kind without the fields its key needs is kept as `unplaced`. Throws what SQLite throws.
 */
export function placeLine(db: Db, line: JournalLine, opts: PlaceOptions = {}): Placed {
  const raw = (): string => opts.source ?? JSON.stringify(line);
  const unplaced = (reason: string): Placed => {
    keepEvent(db, "unplaced", null, line.at, { line: raw(), reason }, raw());
    return { unplaced: reason };
  };
  const task = line["task"];
  switch (line.kind) {
    case "task":
      if (typeof task !== "string") return unplaced("no task");
      placeTask(db, line, task);
      return "placed";
    case "stage": {
      const [stage, from, to] = [line["stage"], line["from"], line["to"]];
      if (typeof task !== "string" || typeof stage !== "string" || typeof from !== "string" || typeof to !== "string") return unplaced("no task, stage or window");
      placeStage(db, line, task, stage, from, to);
      return "placed";
    }
    case "finding": {
      const finding = line["finding"];
      if (typeof task !== "string" || typeof finding !== "string") return unplaced("no task or finding id");
      placeFinding(db, line, task, finding);
      return "placed";
    }
    default: {
      const data = openRow(line, typeof task === "string" ? ["task"] : []).rest;
      keepEvent(db, line.kind, typeof task === "string" ? task : null, line.at, data, opts.source ?? null);
      return "event";
    }
  }
}

// --- the import of the journal ----------------------------------------------------------------------------------------------

/** One raw line as a line of the journal, or why it is not one this code reads. */
function parseLine(raw: string): { line: JournalLine } | { why: string } {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return { why: "not JSON" };
  }
  if (!isObj(value)) return { why: "not an object" };
  if (value["v"] !== LINE_VERSION) return { why: value["v"] === undefined ? "no version" : `version ${JSON.stringify(value["v"])}` };
  if (typeof value["kind"] !== "string" || typeof value["at"] !== "string") return { why: "no kind or no at" };
  return { line: value as unknown as JournalLine };
}

interface Seen {
  readonly offset: number;
  readonly head: string | null;
}

/** Where the next import reads from, or undefined when the journal holds nothing it has not read. */
function pending(db: Db, file: string): { from: number; size: number; head: string } | undefined {
  const size = fileSize(file);
  const headBytes = readHead(file, HEAD_BYTES);
  if (size === undefined || headBytes === undefined || size === 0) return undefined;
  const head = headBytes.toString("latin1");
  const seen = db.prepare("SELECT journal_offset AS offset, journal_head AS head FROM clone LIMIT 1").get() as Seen | undefined;
  if (seen === undefined) return undefined;
  // A shorter file or another beginning is not the file that was read: an older Jig trimmed it. It is read from its start
  // again, which repeats nothing, since every line is an upsert or an event that is kept once.
  const same = seen.head !== null && head.startsWith(seen.head) && size >= seen.offset;
  const from = same ? seen.offset : 0;
  return same && from === size ? undefined : { from, size, head };
}

/**
 * Imports what `.ai/runtime/extract.jsonl` holds past the last import, up to its last complete line. The file is not changed or
 * renamed. Counts and names (to `err`) the lines it kept only as `unplaced`. A journal that cannot be read is no reason for the
 * store to fail.
 */
function importJournal(db: Db, ctx: Pick<Ctx, "root" | "clock">, err?: Sink): string | undefined {
  const file = journalPath(ctx);
  try {
    if (pending(db, file) === undefined) {
      // Nothing new to import, or a journal that gives neither its size nor its head: the second is said.
      if ((statIfThere(file) ?? 0) > 0 && readHead(file, HEAD_BYTES) === undefined) throw new Error(`cannot read ${file}`);
      return undefined;
    }
    const named: string[] = [];
    let total = 0;
    let bad = 0;
    transaction(db, () => {
      const todo = pending(db, file);
      const buf = readBytes(file);
      if (buf === undefined) throw new Error(`cannot read ${file}`);
      if (todo === undefined) return;
      const end = buf.lastIndexOf(0x0a) + 1;
      let at = 1;
      for (let i = 0; i < Math.min(todo.from, buf.length); i++) if (buf[i] === 0x0a) at++;
      const now = nowUtc(ctx.clock);
      if (end > todo.from) {
        for (const raw of buf.subarray(todo.from, end).toString("utf8").split("\n").slice(0, -1)) {
          const lineNo = at++;
          if (raw.trim() === "") continue;
          total++;
          const parsed = parseLine(raw);
          let why: string | undefined;
          if ("why" in parsed) {
            keepEvent(db, "unplaced", null, now, { line: raw, reason: parsed.why }, raw);
            why = parsed.why;
          } else {
            const placed = placeLine(db, parsed.line, { source: raw });
            if (typeof placed === "object") why = placed.unplaced;
          }
          if (why !== undefined) {
            bad++;
            if (named.length < NAMED) named.push(`line ${lineNo} (${why})`);
          }
        }
      }
      db.prepare("UPDATE clone SET journal_offset = ?, journal_head = ?").run(Math.max(end, todo.from), todo.head);
    });
    if (bad > 0) err?.(`jig: metrics: imported ${total} lines of extract.jsonl into jig.db; ${bad} not placed: ${named.join(", ")}${bad > named.length ? `, and ${bad - named.length} more` : ""}\n`);
  } catch (e) {
    err?.(`jig: metrics: could not import extract.jsonl into ${STORE_REL}: ${oneLine(e)}\n`);
    return `could not import extract.jsonl: ${oneLine(e)}`;
  }
  return undefined;
}

// --- writing ---------------------------------------------------------------------------------------------------------------

/**
 * Writes lines (`kind` and the fields that follow `v` and `at`; `at` is now) in one transaction; true when they are all in. An
 * `event` line with a `source` is kept once. A failure is one line to `err`, `jig: metrics: could not write .ai/runtime/jig.db: <why>`, and false. Never throws.
 */
export function recordLines(ctx: Pick<Ctx, "root" | "clock">, lines: ReadonlyArray<{ readonly kind: string; readonly fields: Readonly<Record<string, unknown>>; readonly source?: string }>, err?: Sink): boolean {
  let built: JournalLine[];
  try {
    const at = nowUtc(ctx.clock);
    built = lines.map((l) => JSON.parse(JSON.stringify({ v: LINE_VERSION, kind: l.kind, at, ...l.fields })) as JournalLine);
  } catch (e) {
    err?.(`jig: metrics: could not write ${STORE_REL}: ${oneLine(e)}\n`);
    return false;
  }
  const r = attempt(ctx, true, (db) => transaction(db, () => built.forEach((l, i) => placeLine(db, l, { source: lines[i]?.source }))), err);
  if (r !== undefined && r.ok) return true;
  err?.(`jig: metrics: could not write ${STORE_REL}: ${r?.why ?? "no store"}\n`);
  return false;
}

/**
 * Records `closed` or `dismissed` over a deferred finding of a task that left the workspace: status, date, reason and
 * `at` change, every other column stays. False when no deferred row was changed or the store did not take the write.
 */
export function recordFindingOutcome(ctx: Pick<Ctx, "root" | "clock">, task: string, finding: string, status: string, date: string, reason: string | null, err?: Sink): boolean {
  const r = attempt(ctx, false, (db) =>
    db.prepare("UPDATE finding SET status = ?, date = ?, reason = ?, at = MAX(at, ?) WHERE task = ? AND finding = ? AND status = 'deferred'").run(status, date, reason, nowUtc(ctx.clock), task, finding),
  );
  if (r !== undefined && r.ok) return Number(r.value.changes) === 1;
  err?.(`jig: metrics: could not write ${STORE_REL}: ${r?.why ?? "no store"}\n`);
  return false;
}

/** The oldest root commit and the origin of the clone, written once when the clone has a commit; never again. Never throws. */
export async function ensureClone(ctx: Pick<Ctx, "root" | "clock" | "exec">): Promise<void> {
  try {
    const known = attempt(ctx, true, (db) => (db.prepare("SELECT project_id AS id FROM clone LIMIT 1").get() as { id: string | null } | undefined)?.id ?? null);
    if (known === undefined || !known.ok || known.value !== null) return;
    const dir = cloneRoot(ctx.root);
    const roots = await git(ctx, dir, ["rev-list", "--max-parents=0", "HEAD"]);
    if (roots.code !== 0) return;
    // The default order is newest first: the last root is the oldest, the same whichever clone of the project is asked.
    const id = roots.stdout.toString("utf8").split("\n").filter((l) => l.trim() !== "").pop()?.trim();
    if (id === undefined || id === "") return;
    const remote = await git(ctx, dir, ["remote", "get-url", "origin"]);
    const url = remote.code === 0 ? remote.stdout.toString("utf8").trim() : "";
    attempt(ctx, true, (db) => db.prepare("UPDATE clone SET project_id = ?, remote = COALESCE(remote, ?) WHERE project_id IS NULL").run(id, url === "" ? null : url));
  } catch {
    // The measurement is not what the command is for.
  }
}

/** Deletes the rows older than `ttlSeconds` by their `at`, in every table but `clone`. Never throws; the store is not made for it. */
export function trimStore(ctx: Pick<Ctx, "root" | "clock">, ttlSeconds: number, err?: Sink): void {
  const cutoff = nowUtc(fixedClock(ctx.clock.epoch() - ttlSeconds));
  const r = attempt(ctx, false, (db) => transaction(db, () => TIMED.forEach((t) => db.prepare(`DELETE FROM ${t} WHERE at < ?`).run(cutoff))));
  if (r !== undefined && !r.ok) err?.(`jig: metrics: could not trim ${STORE_REL}: ${r.why}\n`);
}

/** One `event` row to be written by `replaceEvents`; `source` is its key. */
export interface EventRow {
  readonly kind: string;
  readonly at: string;
  readonly source: string;
  readonly data: unknown;
}

/**
 * Writes event rows, each in place of the row with its `source`, in one transaction (`keepEvent` ignores a repeated source, so it
 * cannot update). True when they are all in; a failure is one line to `err` and false. Never throws.
 */
export function replaceEvents(ctx: Pick<Ctx, "root" | "clock">, rows: readonly EventRow[], err?: Sink): boolean {
  const r = attempt(
    ctx,
    true,
    (db) =>
      transaction(db, () => {
        for (const row of rows) {
          db.prepare("DELETE FROM event WHERE source = ?").run(row.source);
          keepEvent(db, row.kind, null, row.at, row.data, row.source);
        }
      }),
    err,
  );
  if (r !== undefined && r.ok) return true;
  err?.(`jig: metrics: could not write ${STORE_REL}: ${r?.why ?? "no store"}\n`);
  return false;
}

// --- reading ---------------------------------------------------------------------------------------------------------------

type Cells = Record<string, unknown>;

function merge(base: Raw, extra: unknown): JournalLine {
  if (typeof extra === "string") Object.assign(base, JSON.parse(extra) as Raw);
  return base as unknown as JournalLine;
}

/** The usage rows of every task (`stage` null) or stage, in the order they were put in. */
function usageBy(db: Db, byStage: boolean): Map<string | number, Raw[]> {
  const out = new Map<string | number, Raw[]>();
  const rows = db.prepare(`SELECT * FROM usage WHERE stage_id IS ${byStage ? "NOT " : ""}NULL ORDER BY id`).all() as Cells[];
  for (const r of rows) {
    const key = (byStage ? r["stage_id"] : r["task"]) as string | number;
    const row: Raw = {};
    for (const k of TOKEN_KEYS) row[k] = r[k];
    for (const k of TOKEN_EXTRA_KEYS) if (r[k] !== null && r[k] !== undefined) row[k] = r[k];
    out.set(key, [...(out.get(key) ?? []), row]);
  }
  return out;
}

const cell = (r: Cells, c: Col): unknown => fromCell(r[c.col], c.kind);

function setAt(o: Raw, p: readonly string[], v: unknown): void {
  let cur = o;
  for (const k of p.slice(0, -1)) cur = (cur[k] ??= {}) as Raw;
  cur[p[p.length - 1] as string] = v;
}

/** A nested object of a `task` row: null when the group has a leaf that says whether it is there and the leaf is NULL. */
function groupOf(r: Cells, g: Group): Raw | null {
  if (g.present !== undefined && r[g.present] === null) return null;
  const out: Raw = {};
  for (const c of g.cols) {
    // `runner` and `pickups` came with later lines: a line that has neither keeps having neither.
    if ((c.col === "autopilot_runner" || c.col === "autopilot_pickups") && r["autopilot_pickups"] === null) continue;
    setAt(out, c.path, cell(r, c));
  }
  return out[g.key] as Raw;
}

function taskLineOf(r: Cells, usage: ReadonlyMap<string | number, Raw[]>): JournalLine {
  const sc = (name: string): unknown => cell(r, TASK_SCALARS.find((c) => c.col === name) as Col);
  const o: Raw = { v: LINE_VERSION, kind: "task", at: r["at"], task: r["task"] };
  for (const name of ["class", "depth", "route", "status", "created"]) o[name] = sc(name);
  o["autopilot"] = groupOf(r, AUTOPILOT);
  o["seconds"] = groupOf(r, SECONDS);
  o["review_rounds"] = sc("review_rounds");
  o["findings"] = groupOf(r, FINDINGS);
  o["gate"] = groupOf(r, GATE);
  o["change"] = groupOf(r, CHANGE);
  o["pr_url"] = sc("pr_url");
  o["missing"] = sc("missing");
  o["tokens"] = r["tokens_known"] === 1 ? (usage.get(r["task"] as string) ?? []) : null;
  return merge(o, r["extra"]);
}

/** Every task's last `task` line, by task. Nothing when the store is missing, busy, broken or of a newer schema. */
export function readTaskLines(ctx: Pick<Ctx, "root" | "clock">): Map<string, JournalLine> {
  return read(ctx, taskLines, () => new Map());
}

/** `readTaskLines` that throws, instead of giving nothing, when they cannot be read in full. */
export function mustReadTaskLines(ctx: Pick<Ctx, "root" | "clock">): Map<string, JournalLine> {
  return mustRead(ctx, taskLines, () => new Map());
}

function taskLines(db: Db): Map<string, JournalLine> {
  const usage = usageBy(db, false);
  const out = new Map<string, JournalLine>();
  for (const r of db.prepare("SELECT * FROM task ORDER BY rowid").all() as Cells[]) out.set(r["task"] as string, taskLineOf(r, usage));
  return out;
}

/** The `stage` lines of each task (of one task, when `task` is named), a repeated window counted once, in the order first seen. */
export function readStageLines(ctx: Pick<Ctx, "root" | "clock">, task?: string): Map<string, JournalLine[]> {
  return read(
    ctx,
    (db) => {
      const usage = usageBy(db, true);
      const out = new Map<string, JournalLine[]>();
      const rows = (task === undefined ? db.prepare("SELECT * FROM stage ORDER BY id").all() : db.prepare("SELECT * FROM stage WHERE task = ? ORDER BY id").all(task)) as Cells[];
      for (const r of rows) {
        const o: Raw = { v: LINE_VERSION, kind: "stage", at: r["at"], task: r["task"], stage: r["stage"], from: r["from_at"], to: r["to_at"], seconds: r["seconds"] };
        o["tokens"] = r["tokens_known"] === 1 ? (usage.get(r["id"] as number) ?? []) : null;
        o["tokens_source"] = r["tokens_source"];
        if (r["context_start_source"] !== null) {
          o["context_start"] = r["context_start"];
          o["context_start_source"] = r["context_start_source"];
        }
        out.set(r["task"] as string, [...(out.get(r["task"] as string) ?? []), merge(o, r["extra"])]);
      }
      return out;
    },
    () => new Map(),
  );
}

/** The last `finding` line of each (task, finding id). */
export function readFindingLines(ctx: Pick<Ctx, "root" | "clock">): JournalLine[] {
  return read(ctx, findingLines, () => []);
}

/** `readFindingLines` that throws, instead of giving nothing, when they cannot be read in full. */
export function mustReadFindingLines(ctx: Pick<Ctx, "root" | "clock">): JournalLine[] {
  return mustRead(ctx, findingLines, () => []);
}

function findingLines(db: Db): JournalLine[] {
  return (db.prepare("SELECT * FROM finding ORDER BY rowid").all() as Cells[]).map((r) => {
    const o: Raw = { v: LINE_VERSION, kind: "finding", at: r["at"], task: r["task"], finding: r["finding"] };
    for (const c of FINDING_SCALARS) o[c.path[0] as string] = cell(r, c);
    return merge(o, r["extra"]);
  });
}

/**
 * The finding and task lines of the store as it is, for a caller that may write nothing (`jig housekeeping --dry-run`): no
 * database, no migration, no import of the journal. No side file is made while there is no log beside the store; with a
 * log that holds something and no `-shm`, SQLite makes the `-shm` itself. Undefined with no store, one of
 * another schema, or one that cannot be read.
 */
export function peekFindingsAndTasks(ctx: Pick<Ctx, "root">): { findings: JournalLine[]; tasks: Map<string, JournalLine> } | undefined {
  const file = storePath(ctx);
  if (!isFile(file)) return undefined;
  let db: Db | undefined;
  try {
    // With no log beside it the file holds everything, and reading it as immutable makes none.
    db = openDbReadOnly(file, { immutable: (fileSize(`${file}-wal`) ?? 0) === 0 });
    return userVersion(db) === SCHEMA_VERSION ? { findings: findingLines(db), tasks: taskLines(db) } : undefined;
  } catch {
    return undefined;
  } finally {
    try {
      db?.close();
    } catch {
      // Nothing to do about a handle that will not close.
    }
  }
}

/**
 * The events of one kind (of one task, when `task` is named) in the order they were written, each as the line that was
 * written: `v`, `kind`, `at`, then the fields. A kind that has no table of its own yet (the `ship` table has only its keys) is
 * kept as an event, and this is how it is read back.
 */
export function readEventLines(ctx: Pick<Ctx, "root" | "clock">, kind: string, task?: string): JournalLine[] {
  return read(
    ctx,
    (db) => {
      const rows = (task === undefined ? db.prepare("SELECT * FROM event WHERE kind = ? ORDER BY id").all(kind) : db.prepare("SELECT * FROM event WHERE kind = ? AND task = ? ORDER BY id").all(kind, task)) as Cells[];
      return rows.map((r) => {
        const o: Raw = { v: LINE_VERSION, kind: r["kind"], at: r["at"] };
        if (typeof r["task"] === "string") o["task"] = r["task"];
        return merge(o, r["data"]);
      });
    },
    () => [],
  );
}

export interface StoreInfo {
  /** `PRAGMA user_version`; null when there is no store or it cannot be read. */
  readonly version: number | null;
  readonly project_id: string | null;
  /** Journal lines kept only as `unplaced`. */
  readonly unplaced: number;
}

/** What `jig metrics` says about the store itself. A store of a newer schema is named by its version and read no further. */
export function storeInfo(ctx: Pick<Ctx, "root" | "clock">): StoreInfo {
  const r = attempt(ctx, false, (db): StoreInfo => ({
    version: userVersion(db),
    project_id: (db.prepare("SELECT project_id AS id FROM clone LIMIT 1").get() as { id: string | null } | undefined)?.id ?? null,
    unplaced: (db.prepare("SELECT COUNT(*) AS n FROM event WHERE kind = 'unplaced'").get() as { n: number }).n,
  }));
  if (r === undefined) return { version: null, project_id: null, unplaced: 0 };
  if (r.ok) return r.value;
  return { version: r.newer ?? null, project_id: null, unplaced: 0 };
}

/** The `event` rows of one kind, oldest first: the task they are about (null for none), when, and the fields they kept. */
export function readEvents(ctx: Pick<Ctx, "root" | "clock">, kind: string): Array<{ task: string | null; at: string; data: Record<string, unknown> }> {
  return read(
    ctx,
    (db) =>
      (db.prepare("SELECT task, at, data FROM event WHERE kind = ? ORDER BY id").all(kind) as Cells[]).map((r) => {
        const data: unknown = typeof r["data"] === "string" ? JSON.parse(r["data"]) : null;
        return { task: (r["task"] as string | null) ?? null, at: r["at"] as string, data: isObj(data) ? data : {} };
      }),
    () => [],
  );
}
