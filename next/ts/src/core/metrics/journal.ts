// The extract journal, `.ai/runtime/extract.jsonl` in the clone's main checkout (adr-20261216-task-metrics-are-captured-at-stage-ends):
// JSON Lines, one object a line, `"v":1,"kind":"…","at":"<UTC>"` first. It is only appended to: one write per line, never a
// temporary and a rename, so two agents capturing at once lose nothing. Whatever is written here is written best-effort: a
// failure is swallowed, because a measurement must never break the command it measures. A reader skips a line it cannot parse
// and a line of a version it does not know, and of several `task` lines of one task the last one wins.

import type { Ctx } from "../context.ts";
import { nowUtc } from "../clock.ts";
import { paths } from "../os/paths.ts";
import { appendText, makeDirs, readDirEntries, readText } from "../storage/files.ts";
import { move, removeQuiet } from "../storage/housekeeping.ts";
import { cloneRoot } from "../storage/revision.ts";

/** The version of a line; raised only on an incompatible change of its fields. */
export const JOURNAL_VERSION = 1;

export interface JournalLine {
  readonly v: number;
  readonly kind: string;
  readonly at: string;
  readonly [field: string]: unknown;
}

/** The journal's path relative to the clone root, as `jig metrics --json` names it. */
export const JOURNAL_REL = ".ai/runtime/extract.jsonl";

/** Where the journal lives: the clone's main checkout, not a task worktree, which is deleted with its task. */
export function journalPath(ctx: Pick<Ctx, "root">): string {
  return paths.join(cloneRoot(ctx.root), ".ai", "runtime", "extract.jsonl");
}

/** Appends one line (`v`, `kind`, `at`, then the fields); true when it was written. Never throws. */
export function appendJournal(ctx: Pick<Ctx, "root" | "clock">, kind: string, fields: Readonly<Record<string, unknown>>): boolean {
  try {
    const file = journalPath(ctx);
    makeDirs(paths.dirname(file));
    const line = JSON.stringify({ v: JOURNAL_VERSION, kind, at: nowUtc(ctx.clock), ...fields });
    appendText(file, `${line}\n`);
    return true;
  } catch {
    return false;
  }
}

/** One line of text as a journal line of a version this code reads, or undefined. */
function parseLine(raw: string): JournalLine | undefined {
  if (raw === "") return undefined;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const o = value as Record<string, unknown>;
  if (o["v"] !== JOURNAL_VERSION || typeof o["kind"] !== "string" || typeof o["at"] !== "string") return undefined;
  return o as unknown as JournalLine;
}

/** Every readable line of the journal in file order; nothing when there is no journal. */
export function readJournal(ctx: Pick<Ctx, "root">): JournalLine[] {
  const text = readText(journalPath(ctx));
  if (text === undefined) return [];
  const out: JournalLine[] = [];
  for (const raw of text.split("\n")) {
    const line = parseLine(raw);
    if (line !== undefined) out.push(line);
  }
  return out;
}

/** The last line of each (kind, key): later `at` wins, and of equal `at` the later one in the file. */
function lastBy(lines: readonly JournalLine[], kind: string, key: (l: JournalLine) => string | undefined): Map<string, JournalLine> {
  const out = new Map<string, JournalLine>();
  for (const l of lines) {
    if (l.kind !== kind) continue;
    const k = key(l);
    if (k === undefined) continue;
    const old = out.get(k);
    if (old === undefined || l.at >= old.at) out.set(k, l);
  }
  return out;
}

/** The last `task` line of each task. */
export function lastTaskLines(lines: readonly JournalLine[]): Map<string, JournalLine> {
  return lastBy(lines, "task", (l) => (typeof l["task"] === "string" ? l["task"] : undefined));
}

/** The last `finding` line of each (task, finding id): a purge that was retried wrote them twice. */
export function lastFindingLines(lines: readonly JournalLine[]): JournalLine[] {
  return [...lastBy(lines, "finding", (l) => (typeof l["task"] === "string" && typeof l["finding"] === "string" ? `${l["task"]}\t${l["finding"]}` : undefined)).values()];
}

/** The `stage` lines of one task, a repeated segment (same stage, same window) counted once, the last line winning. */
export function stageLines(lines: readonly JournalLine[], id: string): JournalLine[] {
  const byWindow = new Map<string, JournalLine>();
  for (const l of lines) {
    if (l.kind !== "stage" || l["task"] !== id) continue;
    byWindow.set(`${String(l["stage"])}\t${String(l["from"])}\t${String(l["to"])}`, l);
  }
  return [...byWindow.values()];
}

/**
 * Drops the lines older than `ttlSeconds` (by their `at`) without losing one a concurrent append writes: the journal is renamed
 * away first, so an appender creates a fresh file, and the lines worth keeping are appended back to the live path in one write.
 * Only when a line is old. A line it cannot read is kept. Never throws.
 */
export function trimJournal(ctx: Pick<Ctx, "root" | "clock">, ttlSeconds: number): void {
  try {
    const file = journalPath(ctx);
    const cutoff = (ctx.clock.epoch() - ttlSeconds) * 1000;
    const isOld = (raw: string): boolean => {
      try {
        const value: unknown = JSON.parse(raw);
        const at = typeof value === "object" && value !== null ? (value as Record<string, unknown>)["at"] : undefined;
        if (typeof at !== "string") return false;
        const ms = Date.parse(at);
        return Number.isFinite(ms) && ms < cutoff;
      } catch {
        // A line that does not parse stays: it is not this function's to judge.
        return false;
      }
    };
    const rows = (text: string): string[] => text.split("\n").filter((r) => r !== "");
    // A trim that died between its rename and its append-back left its lines aside: fold them back first. Housekeeping's
    // lock is per checkout and the journal is the clone's, so a trim of another checkout may still be working on one: folding
    // it then can only repeat lines (its own append-back finds its file gone and writes nothing), and every reader keeps one
    // line per key.
    const base = paths.basename(file);
    for (const e of readDirEntries(paths.dirname(file)) ?? []) {
      if (!e.name.startsWith(`${base}.trim.`)) continue;
      const left = paths.join(paths.dirname(file), e.name);
      const text = readText(left);
      if (text !== undefined && rows(text).length > 0) appendText(file, `${rows(text).join("\n")}\n`);
      removeQuiet(left);
    }
    const first = readText(file);
    if (first === undefined || !rows(first).some(isOld)) return;
    const away = `${file}.trim.${process.pid}`;
    move(file, away);
    // What was appended between the read above and the rename is in the renamed file too.
    const kept = rows(readText(away) ?? "").filter((r) => !isOld(r));
    if (kept.length > 0) appendText(file, `${kept.join("\n")}\n`);
    removeQuiet(away);
  } catch {
    // Housekeeping goes on without the trim.
  }
}
