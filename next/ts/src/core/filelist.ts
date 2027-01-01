// The `--files` lists of a command line, read against the checkout: core/filewords.ts decides on words alone, and what
// it needs to know about a word (a folder, a file of the working directory, a path git knows) is asked here.

import type { Ctx } from "./context.ts";
import { fileWords, listedWords } from "./filewords.ts";
import { headPaths, indexPaths } from "./git/read.ts";
import { paths } from "./os/paths.ts";
import { isDirectory } from "./storage/checkout.ts";
import { isSymlink } from "./storage/files.ts";
import { exists } from "./storage/owntree.ts";
import { projectRoot } from "./storage/project.ts";
import { rootRelative } from "./verify/scope.ts";

/** How many unknown words the note names; the rest it counts. */
const NAMED = 10;

/**
 * The words with each spaced `--files` list joined (core/filewords.ts). The lists are relative to the repository's root; a
 * word is looked for there and from the working directory.
 */
export async function joinedFiles(ctx: Ctx, cwd: string, cmd: string, args: readonly string[], err: (text: string) => void): Promise<string[]> {
  const root = await projectRoot(ctx, cwd);
  const at = (base: string, word: string): string => {
    const w = paths.fromOs(word);
    return paths.isAbsolute(w) ? w : paths.join(base, w);
  };
  const bases = root === undefined ? [cwd] : [cwd, root];
  // A link to a folder is the file git names. With a slash at the end it is the folder behind it.
  const folder = (word: string): boolean =>
    bases.some((b) => isDirectory(at(b, word)) && (/[/\\]$/.test(word) || !isSymlink(at(b, word))));
  const onlyHere = (word: string): boolean => root !== undefined && exists(at(cwd, word)) && !exists(at(root, word));
  // A word as git lists it: `./a`, `a//b`, an absolute path. One that is no path of the project stays as it is.
  const listed = (word: string, set: ReadonlySet<string>): boolean => {
    try {
      return set.has(rootRelative({ root: root as string }, word, cmd));
    } catch {
      return set.has(word);
    }
  };
  // The index is asked once for both questions below, and only when one of them has a word to ask about.
  let indexed: Promise<Set<string> | undefined> | undefined;
  const index = (): Promise<Set<string> | undefined> => (indexed ??= indexPaths(ctx, root as string));
  // A path git knows at the root is that file, deleted or not yet checked out, whatever has its name here.
  const taken = new Set<string>();
  let doubtful = listedWords(cmd, args).filter(onlyHere);
  for (const ask of [index, () => headPaths(ctx, root as string)]) {
    if (doubtful.length === 0) break;
    const set = (await ask()) ?? new Set<string>();
    for (const word of doubtful) if (listed(word, set)) taken.add(word);
    doubtful = doubtful.filter((word) => !taken.has(word));
  }
  const missing: string[] = [];
  const words = fileWords(
    cmd,
    args,
    folder,
    (word) => onlyHere(word) && !taken.has(word),
    (word) => {
      if (root !== undefined && !exists(at(root, word))) missing.push(word);
    },
  );
  // A mistyped subcommand or flag is read as a path, so the words nothing answers to are named.
  const set = missing.length === 0 ? undefined : await index();
  const unknown = set === undefined ? [] : missing.filter((word) => !listed(word, set));
  if (unknown.length > 0) {
    const rest = unknown.length > NAMED ? ` and ${unknown.length - NAMED} more` : "";
    err(`jig: note: --files: no file here and not in git's index, read as a path: ${unknown.slice(0, NAMED).join(", ")}${rest}\n`);
  }
  return words;
}
