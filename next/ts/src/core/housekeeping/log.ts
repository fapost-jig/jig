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

/** The code points a value must not carry raw: a blank splits a field, a control character a line, `=` and `%` the encoding. */
function mustEscape(ch: string, cp: number): boolean {
  return cp < 0x21 || cp === 0x7f || (cp >= 0x80 && cp <= 0x9f) || ch === "%" || ch === "=" || /\s/.test(ch);
}

/**
 * A value of a log field (`holds=`, `said=`, ...) so that it has no blank and cannot look like another field (`flags=...`):
 * every `%`, `=`, whitespace and control character becomes `%XX` of its UTF-8 bytes; other characters stay as they are.
 */
export function encodeField(value: string): string {
  let out = "";
  for (const ch of value) {
    const cp = ch.codePointAt(0) as number;
    if (!mustEscape(ch, cp)) {
      out += ch;
      continue;
    }
    for (const b of Buffer.from(ch, "utf8")) out += `%${b.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return out;
}

/** `encodeField` read back. A `%` not followed by two hex digits stays as it is: a log written by hand never makes it throw. */
export function decodeField(value: string): string {
  const bytes: number[] = [];
  for (let i = 0; i < value.length; ) {
    const hex = value[i] === "%" ? value.slice(i + 1, i + 3) : "";
    if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
      bytes.push(parseInt(hex, 16));
      i += 3;
      continue;
    }
    const cp = value.codePointAt(i) as number;
    bytes.push(...Buffer.from(String.fromCodePoint(cp), "utf8"));
    i += cp > 0xffff ? 2 : 1;
  }
  return Buffer.from(bytes).toString("utf8");
}

/** What an `action=keep` line says beside its reason (jig 0.51.2 said none of it); each is "" when there is nothing to say. */
export interface KeepFacts {
  cause: string;
  ignored: string;
  holds: string;
  said: string;
}

/** The trailing fields of a keep line, in their order and only the non-empty ones. */
export function keepFields(f: KeepFacts): string {
  let out = "";
  if (f.cause !== "") out += ` cause=${encodeField(f.cause)}`;
  if (f.ignored !== "") out += ` in=${encodeField(f.ignored)}`;
  if (f.holds !== "") out += ` holds=${encodeField(f.holds)}`;
  if (f.said !== "") out += ` said=${encodeField(f.said)}`;
  return out;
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
