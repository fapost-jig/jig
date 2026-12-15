// A profile's input from the `JIG_VERIFY_*` environment: the inverse of `runCompat` (core/verify/profile-run.ts), which turns a
// `ProfileInput` into that environment and the files behind it. A test helper: the round trip in profile-lib.test.ts holds
// `runCompat` to the `JIG_VERIFY_*` contract a project's own `verify.sh` reads; `jig verify` builds the input itself.

import * as vfs from "../src/core/storage/verify-files.ts";
import type { MergedRow } from "../src/core/verify/profiles.ts";
import type { ProfileInput } from "../src/core/verify/profile-run.ts";

/** The lines of a file, its final newline dropped; undefined when it cannot be read as a file. */
function fileLines(file: string | undefined): string[] | undefined {
  if (file === undefined || file === "" || !vfs.isFile(file)) return undefined;
  const text = vfs.readText(file);
  if (text === undefined) return undefined;
  if (text === "") return [];
  return (text.endsWith("\n") ? text.slice(0, -1) : text).split("\n");
}

/** `<role><TAB><field><TAB><value>` rows, the value being the rest of the line. */
function rowsOf(lines: readonly string[]): MergedRow[] {
  const rows: MergedRow[] = [];
  for (const line of lines) {
    const a = line.indexOf("\t");
    if (a < 0) continue;
    const b = line.indexOf("\t", a + 1);
    rows.push({ role: line.slice(0, a), field: b < 0 ? line.slice(a + 1) : line.slice(a + 1, b), value: b < 0 ? "" : line.slice(b + 1) });
  }
  return rows;
}

/** The input a profile named `name`, installed in `dir`, is handed by the variables `jig verify` sets in `env`. */
export function inputFromEnv(name: string, dir: string, env: Readonly<Record<string, string | undefined>>): ProfileInput {
  const files = env["JIG_VERIFY_SCOPE"] === "changed" ? fileLines(env["JIG_VERIFY_FILES"]) : undefined;
  const changed = fileLines(env["JIG_VERIFY_MAPPED"]);
  return {
    name,
    dir,
    explain: env["JIG_VERIFY_EXPLAIN"] === "1",
    scope: files === undefined ? undefined : { files, base: env["JIG_VERIFY_BASE"] ?? "", fullRun: env["JIG_VERIFY_FULL_RUN"] ?? "" },
    mapped: changed === undefined ? undefined : { changed, all: fileLines(env["JIG_VERIFY_MAPPED_ALL"]) ?? [] },
    covered: env["JIG_VERIFY_COVERED"] ?? "",
    checks: rowsOf(fileLines(env["JIG_VERIFY_CHECKS"]) ?? []),
    streams: "merged",
  };
}
