// The simple commands of a shell text: what an agent's command runs, told from what it only mentions. Enough of the shell's
// grammar for that question and no more: quotes, escapes, comments, here-documents and the words that end a command. Nothing is
// expanded, so a variable stays as it is written.

/** What a shell text was read as. */
export interface ShellText {
  /** The words of each simple command, in order, quotes taken off. A here-document's body belongs to no command. */
  readonly commands: readonly string[][];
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
  let next: "" | "heredoc" | "heredoc-tabs" | "file" = "";
  const endWord = (): void => {
    if (!open) return;
    if (next === "heredoc" || next === "heredoc-tabs") heredocs.push({ end: word, tabs: next === "heredoc-tabs" });
    else if (next === "") words.push(word);
    next = "";
    word = "";
    open = false;
  };
  const endCommand = (): void => {
    endWord();
    next = "";
    if (words.length > 0) out.push(words);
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
      if (doubt.lost) return { commands: out, sure: false };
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
      if (/^[0-9]+$/.test(word)) {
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
        next = text[i] === "(" ? "" : "file";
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
  return { commands: out, sure: !doubt.unsure };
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
