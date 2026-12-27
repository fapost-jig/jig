// The simple commands of a shell text: what an agent's command runs, told from what it only mentions. Enough of the shell's
// grammar for that question and no more: quotes, escapes, comments, here-documents and the words that end a command. Of what the shell
// expands only one thing is followed, by `placed`: a variable the same text gave a plain value.

import { paths } from "../os/paths.ts";

/** What a shell text was read as. */
export interface ShellText {
  /** The words of each simple command, in order, quotes taken off. A here-document's body belongs to no command. */
  readonly commands: readonly string[][];
  /** The commands whose output goes to a file, by their place in `commands`. */
  readonly written: ReadonlySet<number>;
  /**
   * Whether every word is known to stand where it was read. False once a quoted substitution holds what this does not follow for
   * certain (a here-document, a `case`, a comment), a list is assigned (`A=(b c)`) or a quote never ends: a word may then be a value
   * or a piece of a text.
   */
  readonly sure: boolean;
}

/** What reading a quoted text found out: `unsure` as in `ShellText`, `lost` when where the quote ends is not known at all. */
interface Doubt {
  unsure: boolean;
  lost: boolean;
}

export const shellCommands = (text: string): readonly string[][] => readShell(text).commands;

/** The simple commands of `text`; where a quote's end is not known, only those before the command it stands in. */
export function readShell(text: string): ShellText {
  const doubt: Doubt = { unsure: false, lost: false };
  const out: string[][] = [];
  let words: string[] = [];
  let word = "";
  let open = false;
  /** The end markers of the here-documents this line started; their bodies begin after its line break. */
  let heredocs: Heredoc[] = [];
  /** What the next word is: the end marker of a here-document, or the file of a redirection, which is no argument. */
  let next: "" | "heredoc" | "heredoc-tabs" | "file" | "output" = "";
  const written = new Set<number>();
  const endWord = (): void => {
    if (!open) return;
    if (next === "heredoc" || next === "heredoc-tabs") heredocs.push({ end: word, tabs: next === "heredoc-tabs" });
    else if (next === "output" && word !== "/dev/null") written.add(out.length);
    else if (next === "") words.push(word);
    next = "";
    word = "";
    open = false;
  };
  const endCommand = (): void => {
    endWord();
    next = "";
    if (words.length > 0) out.push(words);
    else written.delete(out.length);
    words = [];
  };
  let i = 0;
  while (i < text.length) {
    const c = text[i] as string;
    if (c === "\\") {
      if (text[i + 1] !== "\n") {
        word += text[i + 1] ?? "";
        open = true;
      }
      i += 2;
    } else if (c === "'" || c === '"') {
      const end = quoteEnd(text, i, doubt);
      if (doubt.lost) return { commands: out, written, sure: false };
      const inside = text.slice(i + 1, end - 1);
      word += c === "'" ? inside : inside.replace(/\\([\s\S])/g, "$1");
      open = true;
      i = end;
    } else if (c === "#" && !open) {
      const end = text.indexOf("\n", i);
      i = end < 0 ? text.length : end;
    } else if (c === "\n") {
      endCommand();
      i++;
      for (const h of heredocs) i = afterHeredoc(text, i, h);
      heredocs = [];
    } else if (c === " " || c === "\t" || c === "\r") {
      endWord();
      i++;
    } else if (c === "<" || c === ">") {
      // `2>` and `2>&1`: the digits before a redirection are its file descriptor, not a word.
      const of = /^[0-9]+$/.test(word) ? word : "";
      if (of !== "") {
        word = "";
        open = false;
      }
      endWord();
      const here = /^<<(-?)(?!<)/.exec(text.slice(i, i + 4));
      if (here !== null) {
        next = here[1] === "-" ? "heredoc-tabs" : "heredoc";
        i += here[0].length;
      } else {
        const op = /^(?:<<<|<>|>>|>\||[<>]&?)/.exec(text.slice(i, i + 3)) as RegExpExecArray;
        i += op[0].length;
        // `<(` and `>(` start a command of their own.
        next = text[i] === "(" ? "" : /^>[>|]?$/.test(op[0]) && (of === "" || of === "1") ? "output" : "file";
      }
    } else if (";&|(){}".includes(c)) {
      // A brace is a word of its own only where the shell takes it for one: `{` and `}` inside a word are the word's.
      if ((c === "{" || c === "}") && (open || !/[\s;]|^$/.test(text[i + 1] ?? ""))) {
        word += c;
        open = true;
      } else {
        if (c === "(" && open && word.endsWith("=")) doubt.unsure = true;
        endCommand();
      }
      i++;
    } else if (c === "`") {
      endCommand();
      i++;
    } else {
      word += c;
      open = true;
      i++;
    }
  }
  endCommand();
  return { commands: out, written, sure: !doubt.unsure };
}

/** The index after the quoted text that begins at `from`; past the end of the text, and `lost`, when it is not closed. */
function quoteEnd(text: string, from: number, doubt: Doubt): number {
  if (text[from] === "'") {
    // `$'…'` alone knows an escaped quote.
    const escapes = text[from - 1] === "$";
    let i = from + 1;
    while (i < text.length && text[i] !== "'") i += escapes && text[i] === "\\" ? 2 : 1;
    if (i >= text.length) doubt.lost = true;
    return i + 1;
  }
  let i = from + 1;
  while (i < text.length && text[i] !== '"') i = inner(text, i, doubt);
  if (i >= text.length) doubt.lost = true;
  return i + 1;
}

/** The index after what stands at `i` inside double quotes: a substitution there has quotes of its own, which do not end the outer ones. */
function inner(text: string, i: number, doubt: Doubt): number {
  const c = text[i];
  if (c === "\\") return i + 2;
  if (c === "`") {
    let j = i + 1;
    while (j < text.length && text[j] !== "`") j += text[j] === "\\" ? 2 : 1;
    return j + 1;
  }
  const close = c === "$" ? { "(": ")", "{": "}" }[text[i + 1] ?? ""] : undefined;
  return close === undefined ? i + 1 : nestEnd(text, i + 2, close, doubt);
}

/**
 * The index after the bracket that closes the one before `from`, past the quotes, the brackets and the here-documents between them.
 * In a `case` a bracket closes nothing, and in a comment a quote opens nothing: where the end is, is then not known.
 */
function nestEnd(text: string, from: number, close: string, doubt: Doubt): number {
  const command = close === ")";
  const opens = command ? "(" : "{";
  let heredocs: Heredoc[] = [];
  let i = from;
  while (i < text.length && text[i] !== close && !doubt.lost) {
    const c = text[i];
    const rest = command ? text.slice(i, i + 200) : "";
    if (command && /^(?:case\s|#)/.test(rest) && /[\s;&|(`]/.test(text[i - 1] ?? "")) doubt.lost = true;
    else if (rest.startsWith("<<<")) i += 3;
    else if (rest.startsWith("<<")) {
      doubt.unsure = true;
      // In arithmetic, `$((1<<2))`, it is a shift.
      const here = text[from] === "(" ? null : /^<<(-?)[ \t]*(?:'([^'\n]*)'|"([^"\n]*)"|\\?([^\s;&|<>()'"\\]+))/.exec(rest);
      if (here !== null) heredocs.push({ end: here[2] ?? here[3] ?? here[4] ?? "", tabs: here[1] === "-" });
      i += here === null ? 2 : here[0].length;
    } else if (c === "\n") {
      i++;
      for (const h of heredocs) i = afterHeredoc(text, i, h);
      heredocs = [];
    } else if (c === '"' || (c === "'" && command)) i = quoteEnd(text, i, doubt);
    else if (c === opens) i = nestEnd(text, i + 1, close, doubt);
    else i = inner(text, i, doubt);
  }
  if (i >= text.length) doubt.lost = true;
  return i + 1;
}

/** A here-document that was started and whose body is still to come. */
interface Heredoc {
  readonly end: string;
  /** Tabs before its end marker are dropped: `<<-`. */
  readonly tabs: boolean;
}

/** The index after the here-document that starts at `from`: past the line that is its end marker, or the end of the text. */
function afterHeredoc(text: string, from: number, h: Heredoc): number {
  let i = from;
  while (i < text.length) {
    const nl = text.indexOf("\n", i);
    const line = text.slice(i, nl < 0 ? undefined : nl);
    i = nl < 0 ? text.length : nl + 1;
    if ((h.tabs ? line.replace(/^\t+/, "") : line).replace(/\r$/, "") === h.end) return i;
  }
  return text.length;
}

/** Whether a word is `NAME=value`. */
const assigns = (w: string): boolean => /^[A-Za-z_][A-Za-z0-9_]*\+?=/.test(w);

/** Words the shell reads before a command, and programs that only run another one given after them. */
const BEFORE: ReadonlySet<string> = new Set(["then", "do", "else", "elif", "if", "while", "until", "!", "time", "command", "exec", "builtin", "nohup", "env", "nice", "sudo"]);

/** The command without what stands before it: assignments, `if`, `time`, `env`, `timeout 60` and the like, their options included. */
export function bare(words: readonly string[]): string[] {
  let i = 0;
  while (i < words.length) {
    const w = words[i] as string;
    if (assigns(w) || BEFORE.has(w)) {
      i++;
      // The options of a program that runs another: `env -i`, `nice -n 5`.
      if (BEFORE.has(w)) while (/^-/.test(words[i] ?? "")) i += /^-[nu]$/.test(words[i] as string) ? 2 : 1;
    } else if (/(^|\/)g?timeout$/.test(w)) {
      i++;
      while (/^-/.test(words[i] ?? "")) i += /^-[ks]$/.test(words[i] as string) ? 2 : 1;
      i++;
    } else break;
  }
  return words.slice(i);
}

/** The last part of a program's path, without `.exe`. */
export const programName = (word: string): string => (word.replaceAll("\\", "/").split("/").pop() ?? "").replace(/\.exe$/i, "");

/** A shell, which runs the script it is given, or the text after `-c`. */
export const isShell = (program: string): boolean => /^(?:ba|z|da)?sh$/.test(program);

/** A simple command as it runs. */
export interface Placed {
  /** Its words, `bare`, with the variables in them that the text itself gave a plain value. */
  readonly words: readonly string[];
  /** The directory it runs in; undefined where a `cd` before it went somewhere the text does not say. */
  readonly dir: string | undefined;
  /** Its output goes to a file. */
  readonly writes: boolean;
}

/** The commands of a shell text and where each runs, from `cwd` on; those that are only assignments have no words. */
export function placed(text: string, cwd?: string): { readonly commands: readonly Placed[]; readonly sure: boolean } {
  const { commands, written, sure } = readShell(text);
  const values = new Map<string, string>();
  let dir = cwd;
  const all = commands.map((c, i): Placed => {
    const own = bare(c);
    remember(c, own, values);
    const words = own.map((w) => expand(w, values));
    const at = dir;
    if (words[0] === "cd" || words[0] === "pushd") dir = into(dir, words.slice(1).find((w) => !/^-./.test(w)));
    return { words, dir: at, writes: written.has(i) };
  });
  return { commands: all, sure };
}

/** The directories a command names as the place of its work, in the order it does: each `cd` of it, then each `git -C`. */
export function foldersOf(commands: readonly Placed[]): string[] {
  const at = (c: Placed, w: string | undefined): string[] => [into(c.dir, w)].filter((d) => d !== undefined);
  const cd = commands.flatMap((c) => (c.words[0] === "cd" || c.words[0] === "pushd" ? at(c, c.words.slice(1).find((w) => !/^-./.test(w))) : []));
  const git = commands.flatMap((c) => (programName(c.words[0] ?? "") === "git" && c.words[1] === "-C" ? at(c, c.words[2]) : []));
  return [...cd, ...git];
}

/** The directory `to` is, seen from `dir`; undefined where the text does not say it: a variable of elsewhere, `-`, the home directory. */
function into(dir: string | undefined, to: string | undefined): string | undefined {
  if (to === undefined || to === "" || to === "-" || /[$`*?]|^~/.test(to)) return undefined;
  const path = paths.fromOs(to);
  if (paths.isAbsolute(path)) return paths.resolve(path);
  return dir === undefined ? undefined : paths.resolve(dir, path);
}

const expand = (word: string, values: ReadonlyMap<string, string>): string => word.replace(/\$(?:(\w+)|\{(\w+)\})/g, (whole, a: string | undefined, b: string | undefined) => values.get(a ?? b ?? "") ?? whole);

/** Keeps the variables a command that is nothing but assignments gives a plain word to, and drops the ones it gives anything else. */
function remember(all: readonly string[], words: readonly string[], values: Map<string, string>): void {
  const set = words.length === 0 ? all : words[0] === "export" ? words.slice(1) : [];
  for (const w of set) {
    const m = /^(\w+)(\+?)=([\s\S]*)$/.exec(w);
    if (m === null) continue;
    const value = expand(m[3] as string, values);
    if (m[2] === "" && /^[\w./:-]+$/.test(value)) values.set(m[1] as string, value);
    else values.delete(m[1] as string);
  }
}
