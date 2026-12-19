// A reporter for node's test runner (`--test-reporter=./tools/durations.ts`): how long each test file took, as the sum of
// its top-level tests, one line `<seconds>\t<file>` per file at the end, the file relative to next/ts with forward slashes.
// tools/test.ts adds it with `--durations <file>`; the lines are the form test/durations.tsv holds, which divides the
// suite into shares of about equal time (adr-20261212-ci-runs-the-typescript-suite-in-a-job-of-its-own).

import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

interface Event {
  readonly type: string;
  readonly data?: { readonly nesting?: number; readonly file?: string; readonly details?: { readonly duration_ms?: number } };
}

/** The file of an event, relative to next/ts, forward slashes; undefined outside it. */
export function relFile(file: string, base: string = root): string | undefined {
  const rel = path.relative(base, file).replaceAll("\\", "/");
  return rel === "" || rel.startsWith("../") || path.isAbsolute(rel) ? undefined : rel;
}

/** The lines for the durations gathered: slowest first, then by name, seconds to two decimals (the time budget is one second). */
export function durationLines(ms: ReadonlyMap<string, number>): string {
  return [...ms]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([f, v]) => `${(v / 1000).toFixed(2)}\t${f}\n`)
    .join("");
}

export default async function* durations(source: AsyncIterable<Event>): AsyncGenerator<string> {
  const ms = new Map<string, number>();
  for await (const ev of source) {
    if (ev.type !== "test:pass" && ev.type !== "test:fail") continue;
    const d = ev.data;
    if (d?.nesting !== 0 || d.file === undefined) continue;
    const f = relFile(d.file);
    if (f !== undefined) ms.set(f, (ms.get(f) ?? 0) + (d.details?.duration_ms ?? 0));
  }
  yield durationLines(ms);
}
