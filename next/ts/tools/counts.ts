// A reporter for node's test runner that prints nothing: it adds a line, `pass` or `fail`, to a file for each test that ended, so
// that the `jig verify` this run belongs to can say how far it is (src/core/verify/counts.ts; `jig monitor` shows it). A `fail` is
// followed by a line with the test's name.
// tools/test.ts adds it when it was given such a file, whose path is in JIG_TEST_COUNTS_REPORTER.
//
// A suite is not a test, and a skipped or unfinished (`todo`) test neither passed nor failed. A line that cannot be written is lost, never a failure.

import fs from "node:fs";
import { failedLine } from "../src/core/verify/counts.ts";
import { COUNTS_FILE } from "./test.ts";

export interface TestEvent {
  readonly type: string;
  readonly data?: { readonly name?: string; readonly skip?: unknown; readonly todo?: unknown; readonly details?: { readonly type?: string } };
}

/** The line of an event; undefined for one that is no test's end. */
export function countOf(ev: TestEvent): "pass" | "fail" | undefined {
  if (ev.type !== "test:pass" && ev.type !== "test:fail") return undefined;
  const d = ev.data;
  // `skip` and `todo` are true or the reason; an empty reason is one too.
  const set = (v: unknown): boolean => v !== undefined && v !== false;
  if (d?.details?.type === "suite" || set(d?.skip) || set(d?.todo)) return undefined;
  return ev.type === "test:pass" ? "pass" : "fail";
}

export default async function* counts(source: AsyncIterable<TestEvent>): AsyncGenerator<string> {
  const file = process.env[COUNTS_FILE] ?? "";
  for await (const ev of source) {
    const line = countOf(ev);
    if (line === undefined || file === "") continue;
    try {
      fs.appendFileSync(file, `${line}\n${line === "fail" ? failedLine(ev.data?.name ?? "", Math.floor(Date.now() / 1000)) : ""}`);
    } catch {
      // The count is an extra.
    }
  }
}
