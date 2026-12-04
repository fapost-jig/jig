// The housekeeping log, `.ai/runtime/housekeeping.log` (`_hk_log`, `_hk_log_at`, `_hk_log_trim` of
// scripts/lib/housekeeping.sh): one `<UTC time> key=value ...` record per decision, a `--- run` marker per run, read by
// `jig status`, `jig measure` and `jig queue` (hklog.sh).

import type { Ctx } from "../context.ts";
import { nowUtc } from "../clock.ts";
import { paths } from "../os/paths.ts";
import { appendLine, isFile, mkdirsOk, readByteText, removeQuiet, writeByteText } from "../storage/housekeeping.ts";

/** How much of the log a trim keeps: the last runs whole (`_hk_log_keep_runs`), and per run that many lines of output. */
export const LOG_KEEP_RUNS = 10;
export const LOG_KEEP_OUTPUT = 200;

export function runtimeDir(ctx: Pick<Ctx, "root">): string {
  return paths.join(ctx.root, ".ai", "runtime");
}

export function logFile(ctx: Pick<Ctx, "root">): string {
  return paths.join(runtimeDir(ctx), "housekeeping.log");
}

/** `_hk_log <line>`. */
export function hkLog(ctx: Pick<Ctx, "root">, line: string): void {
  const dir = runtimeDir(ctx);
  if (!mkdirsOk(dir)) throw new Error(`cannot create ${dir}`);
  appendLine(logFile(ctx), line);
}

/** `_hk_log_at <record>`: the record behind the current UTC time. */
export function hkLogAt(ctx: Pick<Ctx, "root" | "clock">, record: string): void {
  hkLog(ctx, `${nowUtc(ctx.clock)} ${record}`);
}

const RECORD = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:]*Z /;
const PURGE = /(^| )action=purge( |$)/;

/**
 * The trimmed text of a log (`_hk_log_trim`'s awk): of the blocks before the last LOG_KEEP_RUNS only the purge lines; in
 * a kept block every record and the first LOG_KEEP_OUTPUT other lines, then a note counting the rest.
 */
export function trimmedLog(text: string): string {
  const lines = text.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  let runs = 0;
  for (const l of lines) if (l.startsWith("--- run ")) runs++;
  const pre = (lines[0] ?? "").startsWith("--- run ") ? 0 : 1;
  const first = runs + pre - LOG_KEEP_RUNS + 1;
  let b = pre;
  let out = 0;
  let over = 0;
  let res = "";
  const flush = (): void => {
    if (over > 0) res += `housekeeping: log trimmed: ${over} more lines of output in this run dropped\n`;
    out = 0;
    over = 0;
  };
  for (const l of lines) {
    if (l.startsWith("--- run ")) {
      flush();
      b++;
    }
    if (b < first) {
      if (PURGE.test(l)) res += `${l}\n`;
      continue;
    }
    if (l.startsWith("--- run ") || RECORD.test(l) || l.startsWith("housekeeping: log trimmed: ")) {
      res += `${l}\n`;
      continue;
    }
    if (++out <= LOG_KEEP_OUTPUT) res += `${l}\n`;
    else over++;
  }
  flush();
  return res;
}

/** `_hk_log_trim <log>`: rewritten in place, and only when the result is smaller; never fails the run. */
export function trimLog(file: string): void {
  if (!isFile(file)) return;
  const text = readByteText(file);
  if (text === undefined || text === "") return;
  const tmp = `${file}.trim`;
  const trimmed = trimmedLog(text);
  if (writeByteText(tmp, trimmed) && trimmed.length < text.length) writeByteText(file, trimmed);
  removeQuiet(tmp);
}
