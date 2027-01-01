// `--files a b` means `--files a,b`: the words after the list, up to the next flag, are part of it (`jig context`,
// `jig verify`, `jig knowledge paths`, `jig task changes`). The parsers go on reading one value, so the words are joined
// here, before any of them sees them. A list that could make a check pass over something it never checked stays refused:
// a path that is there only from the working directory in any list, a folder or a subcommand in a spaced one.

import { JigError } from "./errors.ts";
import { CTX_USAGE, subcommands } from "./usage.ts";

const CONTEXT_SUBS: readonly string[] = subcommands(CTX_USAGE, "context");

/** Whether the command reads `--files <list>` and takes it spaced. */
function takesList(cmd: string, args: readonly string[]): boolean {
  if (cmd === "verify" || cmd === "context") return true;
  if (cmd === "knowledge") return args[0] === "paths" && args[1] !== "add" && args[1] !== "remove";
  return cmd === "task" && args[0] === "changes";
}

/** The words that go on the list after `args[at]`, its first value: none after a flag or `-`, and an empty word, first or later, ends them. */
function followers(args: readonly string[], at: number): readonly string[] {
  const first = args[at] ?? "";
  if (first === "" || first.startsWith("-")) return [];
  let end = at + 1;
  while (end < args.length && args[end] !== "" && !(args[end] as string).startsWith("-")) end++;
  return args.slice(at + 1, end);
}

/** The words of one list value, as the command itself splits it: by commas and lines, `jig knowledge` by blanks too. */
function split(cmd: string, values: readonly string[]): string[] {
  const separator = cmd === "knowledge" ? /[,\s]/ : /[,\n]/;
  return values.flatMap((v) => v.split(separator)).map((w) => w.trim()).filter((w) => w !== "");
}

/** The list that starts at `args[at]`, the value of a `--files`: none for a missing or empty one, a flag or `-`. */
function listAt(args: readonly string[], at: number): readonly string[] {
  const first = args[at] ?? "";
  return first === "" || first.startsWith("-") ? [] : [first, ...followers(args, at)];
}

/** Every word of every `--files` list of the command, one value or spaced. */
export function listedWords(cmd: string, args: readonly string[]): string[] {
  if (!takesList(cmd, args)) return [];
  return args.flatMap((a, i) => (a === "--files" ? split(cmd, listAt(args, i + 1)) : []));
}

/**
 * The words of `jig <cmd> <args>` with each spaced `--files` list joined by commas. Throws where a list is not accepted.
 * `isDir` says whether a word names a folder; `elsewhere`, a path that is there from the working directory and not from
 * the repository's root. `spaced` is told each word of a spaced list.
 */
export function fileWords(cmd: string, args: readonly string[], isDir: (word: string) => boolean, elsewhere: (word: string) => boolean = () => false, spaced: (word: string) => void = () => {}): string[] {
  if (!takesList(cmd, args)) return [...args];
  const sub = cmd === "context" && CONTEXT_SUBS.includes(args[0] ?? "") ? (args[0] as string) : "";
  const out: string[] = [];
  const name = cmd === "task" || cmd === "knowledge" ? `${cmd} ${args[0] as string}` : cmd;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    out.push(a);
    if (a !== "--files") continue;
    const list = listAt(args, i + 1);
    const many = list.length > 1;
    // `acknowledge` checks every path it is given itself and refuses aloud. A pattern such as `.ai/knowledge/**` spaced
    // would record as read what nobody opened.
    if (sub === "acknowledge") {
      if (many) throw new JigError("failed", `context: unknown argument: ${list[1] as string} (acknowledge takes its files comma-separated: --files a,b)`);
      continue;
    }
    for (const word of split(cmd, list)) {
      if (many) {
        spaced(word);
        // `jig context --files a guard` would read `guard` as a file and answer 0 with nothing checked.
        if (cmd === "context" && sub === "" && CONTEXT_SUBS.includes(word)) throw new JigError("failed", `context: put ${word} before --files`);
        // A folder matches neither the documents nor the tests of the files in it.
        if (isDir(word)) throw new JigError("failed", `${name}: ${word} is a folder: name its files, a spaced --files list takes no folder`);
      }
      // A path or a shell pattern written below the root: the lists are relative to the root, where nothing answers to it.
      if (elsewhere(word)) {
        throw new JigError(
          "failed",
          `${name}: ${word} is relative to the current directory: --files takes paths from the repository's root; for a file that is to be at the root, run from the root or pass the list on standard input (--files -)`,
        );
      }
    }
    if (list.length === 0) continue;
    out.push(list.join(","));
    i += list.length;
  }
  return out;
}
