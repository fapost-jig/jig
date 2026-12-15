// `jig knowledge paths` without a subcommand: the report of how well `paths` describe the code (km_paths_report).
// Two directions of one question: directories of touched files no document claims, and globs that claim nothing.

import type { JigCtx, Output } from "../context.ts";
import { die } from "../errors.ts";
import { touchedFiles } from "../git/read.ts";
import { sortBytes } from "../storage/bytes.ts";
import { existsPath } from "../storage/knowledge.ts";
import { paths } from "../os/paths.ts";
import { validTaskId } from "../storage/state-read.ts";
import { hasState } from "../storage/tasks.ts";
import { taskBase } from "../task/current.ts";
import { dirnameOf } from "./check.ts";
import { allDocs, fmList, nonEmpty, repoFiles } from "./doc.ts";
import { warnMalformed } from "./docs.ts";
import { globRegExp, pathMatchesAny } from "./match.ts";

export interface PathsOptions {
  readonly task: string;
  /** The `--files` value; meaningful only when `haveFiles`. */
  readonly filesArg: string;
  readonly haveFiles: boolean;
  /** `--files -`: the list is read from standard input. */
  readonly filesStdin: boolean;
}

/** `km_files_word`. */
function filesWord(n: number): string {
  return n === 1 ? "1 file" : `${n} files`;
}

export async function knowledgePaths(ctx: JigCtx, o: PathsOptions, stdin: () => Promise<string>, out: Output): Promise<number> {
  if (o.task !== "") {
    // `task_dir` refuses an invalid id inside a command substitution, which ends only that subshell: the message is
    // printed and the check goes on, with an empty path, to refuse once more.
    if (!validTaskId(o.task)) out.err(`jig: error: invalid task id: ${o.task}\n`);
    if (!hasState(ctx, o.task)) throw die(`knowledge paths: unknown task: ${o.task}`);
  }

  let files: string[];
  if (o.haveFiles) {
    const raw = o.filesStdin ? (await stdin()).replace(/\n+$/, "") : o.filesArg.replace(/[, ]/g, "\n");
    files = [...new Set(raw.split("\n").filter((f) => f !== ""))];
    files = sortBytes(files);
  } else {
    files = await touchedFiles(ctx, taskBase(ctx, o.task));
  }

  await warnMalformed(ctx, out, "knowledge");
  const docs = allDocs(ctx).filter((d) => d.has);
  const globs = sortBytes([...new Set(docs.flatMap((d) => nonEmpty(fmList(d, "paths"))))]);

  const uncoveredDirs: string[] = [];
  for (const file of files) {
    if (file === "") continue;
    if (file.startsWith(".ai/")) continue;
    if (!existsPath(paths.join(ctx.root, file))) continue;
    if (globs.some((g) => pathMatchesAny(g, [file]))) continue;
    uncoveredDirs.push(`${dirnameOf(file)}/`);
  }

  let text = "";
  let uncovered = 0;
  let unmatched = 0;
  const sorted = sortBytes(uncoveredDirs);
  for (let i = 0; i < sorted.length; ) {
    let j = i;
    while (j < sorted.length && sorted[j] === sorted[i]) j++;
    uncovered++;
    text += `uncovered: ${sorted[i] as string}  (${filesWord(j - i)})\n`;
    i = j;
  }

  const repo = await repoFiles(ctx);
  const matches = (glob: string): boolean => {
    const re = globRegExp(glob);
    return repo.some((f) => re.test(f));
  };
  for (const d of docs) {
    for (const glob of nonEmpty(fmList(d, "paths"))) {
      if (matches(glob)) continue;
      unmatched++;
      text += `unmatched: ${d.rel}  (${glob})\n`;
    }
  }
  text += `knowledge paths: ${uncovered} uncovered directories, ${unmatched} unmatched globs\n`;
  out.out(text);
  return 0;
}
