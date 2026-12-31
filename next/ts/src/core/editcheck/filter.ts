// The output of a check that looks at the whole project (tsc, mypy), cut down to the diagnostics of the edited file. What an
// edit causes in other files (its callers) is left to verify and review, and an error that was in the project already is not
// repeated on every edit of every other file. A tool in an environment may name a file by its path there.

import { paths } from "../os/paths.ts";
import type { PathRules } from "../os/paths.ts";
import type { Filter } from "./plan.ts";

/** The file a diagnostic line starts with, as the tool wrote it; undefined when the line does not start a diagnostic. */
function diagnosticPath(kind: Filter, line: string): string | undefined {
  if (kind === "tsc") {
    // `src/a.ts(12,5): error TS2322: ...`
    const m = /^(.+?)\(\d+,\d+\): (?:error|warning) TS\d+:/.exec(line);
    return m === null ? undefined : (m[1] as string);
  }
  // `src/a.py:12: error: ...`, `src/a.py:12:5: note: ...`; a drive letter is part of the path.
  const m = /^((?:[A-Za-z]:)?[^:]+?):\d+(?::\d+)?: (?:error|note|warning):/.exec(line);
  return m === null ? undefined : (m[1] as string);
}

/** The project's folder in the environment, a POSIX path on any host, and on this machine. */
export interface Moved {
  readonly container: string;
  readonly root: string;
}

/** The path a diagnostic names, as this machine has the file: under the project's folder there, the same under the one here. */
function here(at: string, rules: PathRules, moved: Moved | undefined): string {
  if (moved === undefined) return rules.fromOs(at);
  const top = moved.container.endsWith("/") ? moved.container : `${moved.container}/`;
  return at.startsWith(top) ? `${moved.root}/${at.slice(top.length)}` : rules.fromOs(at);
}

/**
 * The lines of `output` that belong to diagnostics of `file`: a diagnostic's own line, when the path it starts with is the
 * file (as written, relative to `cwd`, or absolute), and the lines after it that do not start a diagnostic (tsc indents the
 * explanation of an error, mypy prints a note on a line of its own that starts with the path again). Empty when the file has
 * none: the check passes for this edit whatever the tool said about the rest of the project.
 */
export function onlyFile(kind: Filter, output: string, cwd: string, file: string, rules: PathRules = paths, moved?: Moved): string {
  const kept: string[] = [];
  let mine = false;
  for (const raw of output.split("\n")) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    const at = diagnosticPath(kind, line);
    if (at !== undefined) {
      const p = here(at, rules, moved);
      mine = rules.same(rules.isAbsolute(p) ? rules.resolve(p) : rules.resolve(cwd, p), file);
    } else if (kind === "tsc" ? !/^\s/.test(line) : /^(Found \d+ error|Success:)/.test(line) || line === "") {
      // A line that is neither a diagnostic nor the explanation of one ends the diagnostic before it; mypy's summary too.
      mine = false;
    }
    if (mine) kept.push(line);
  }
  return kept.join("\n");
}
