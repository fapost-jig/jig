// What a step of an agent is called on the screen. A step says what the agent said it is doing (the `description` it gives a
// command), and without one it is told in plain words: never the technical name of a tool, never the arguments of a command,
// which can hold a secret, and never a word of the conversation or of what a command printed. One kind of argument is an exception:
// a path that is there, in the clone or the runtime's scratch folder, and of it only the last part, of a folder the last two (`Named`).

import { paths } from "../os/paths.ts";
import { foldersOf, placed, programName } from "./commands.ts";
import type { Placed } from "./commands.ts";
import { testsRunBy } from "./tests.ts";
import type { TestsRun } from "./tests.ts";

export interface StepWords {
  readonly text: string;
  /** The step runs tests. */
  readonly test: boolean;
  /** It runs `jig verify`, which keeps a record of how it ended. */
  readonly verify: TestsRun["verify"];
  readonly whole: boolean;
  readonly leads: boolean;
  /** Its exit status is that of its tests. */
  readonly tells: boolean;
  /** Where it works, the surest first, and the directory a run of tests runs in: `folders` and `ran` of a `Step`. */
  readonly folders: readonly string[];
  readonly dir: string | undefined;
}

/** What a path that is there and may be shown is called; undefined for any other word. */
export type Named = (path: string) => string | undefined;

type Json = Record<string, unknown>;

/** Tools whose use is the agent's own bookkeeping: no step a person follows. */
const HIDDEN: ReadonlySet<string> = new Set(["ToolSearch", "TodoWrite", "TaskCreate", "TaskUpdate", "TaskList", "TaskGet", "SubagentHandback", "StructuredOutput", "ScheduleWakeup", "EnterPlanMode"]);

/** Tools told by what they do; those that take a `description` from the agent say this only without one. */
const PLAIN: Readonly<Record<string, string>> = {
  Agent: "starts a helper",
  Task: "starts a helper",
  Monitor: "watches a process",
  Glob: "looks for files",
  Grep: "searches the files",
  LS: "looks through a folder",
  WebFetch: "reads a web page",
  WebSearch: "searches the web",
  Skill: "opens its instructions",
  SendMessage: "writes to another agent",
  TaskOutput: "waits for a background process",
  BashOutput: "waits for a background process",
  TaskStop: "stops a background process",
  KillShell: "stops a background process",
  KillBash: "stops a background process",
  AskUserQuestion: "asks a question",
  ExitPlanMode: "shows its plan",
  Workflow: "runs several helpers",
  LSP: "looks up code",
};
const DESCRIBED: ReadonlySet<string> = new Set(["Bash", "PowerShell", "Agent", "Task", "Monitor"]);
const FILES: Readonly<Record<string, readonly [verb: string, key: string]>> = {
  Read: ["reads", "file_path"],
  Edit: ["edits", "file_path"],
  MultiEdit: ["edits", "file_path"],
  Write: ["writes", "file_path"],
  NotebookEdit: ["edits", "notebook_path"],
};

/** The words of one use of a tool by an agent that stands in `cwd`; undefined for one that is no step. */
export function stepWords(tool: string, input: Json, cwd?: string, named: Named = () => undefined): StepWords | undefined {
  if (HIDDEN.has(tool) || tool.startsWith("mcp__ccd_")) return undefined;
  const command = input["command"];
  // PowerShell escapes with a backtick: a backslash there stands between the parts of a path.
  const text = typeof command !== "string" ? "" : tool === "Bash" ? command : tool === "PowerShell" ? command.replaceAll("\\", "/") : "";
  const read = placed(text, cwd);
  const file = FILES[tool];
  const path = file === undefined ? undefined : input[file[1]];
  // To change a file is to work where it is; to read one says nothing: an agent reads around.
  const at = tool !== "Read" && typeof path === "string" && paths.isAbsolute(paths.fromOs(path)) ? [paths.dirname(paths.fromOs(path))] : [];
  const ran = { ...testsRunBy(text, read.commands), folders: [...new Set([...foldersOf(read.commands), ...at, ...(cwd === undefined ? [] : [cwd])])] };
  const said = DESCRIBED.has(tool) && typeof input["description"] === "string" ? oneLine(input["description"]) : "";
  if (said !== "") return { text: said, ...ran };
  // The quotes of PowerShell are not the shell's (`` `" `` is an escaped one): what is quoted there is not told from what is run.
  if (tool === "PowerShell" && typeof command === "string" && /["'`]/.test(command)) return { text: "runs a command", ...ran };
  if (tool === "Bash" || tool === "PowerShell") return { text: ran.test && ran.verify === false ? "runs the tests" : wordsOf(read, named), ...ran };
  if (file !== undefined) {
    if (typeof path === "string" && printed(path)) return { text: "reads the output of a command", ...ran };
    const name = typeof path === "string" ? oneLine(path.replaceAll("\\", "/").split("/").pop() ?? "") : "";
    return { text: `${file[0]} ${name === "" ? "a file" : name}`, ...ran };
  }
  if (tool.startsWith("mcp__")) return { text: connected(tool), ...ran };
  return { text: PLAIN[tool] ?? "uses a tool", ...ran };
}

/** A connected tool by its own name, `mcp__<server>__<tool>`, which is no part of what it is given; a server known by an id alone is not named. */
function connected(tool: string): string {
  const [, server, name] = /^mcp__([\w.-]+?)__([\w.-]+)$/.exec(tool) ?? [];
  if (server === undefined || name === undefined) return "uses a connected tool";
  const plain = (x: string): string => oneLine(x.replace(/[_-]+/g, " ").trim());
  const id = /^(?=.*[0-9])[0-9a-f_-]{8,}$/i.test(server);
  return `uses ${id ? "a connected tool" : plain(server)}: ${plain(name)}`;
}

/** Programs that only set the stage for the one that matters, where there is another. */
const STAGING: ReadonlySet<string> = new Set(["mkdir", "sleep"]);

/**
 * The programs that are called by their name. A word is shown because it is one of these and for no other reason: where a command is
 * misread, what stands first may be a value, and a value may be a secret.
 */
const PROGRAMS: ReadonlySet<string> = new Set(
  (
    "awk aws bash bat brew bun bundle bunx cargo cat chmod cmake composer cp curl cut date deno diff docker docker-compose dotnet du ffmpeg fd file find gh git " +
    "glab go gradle gradlew grep gunzip gzip head helm java javac jest jq kill kubectl less ln ls lsof make mkdir mv mvn mvnw mysql nginx node npm npx " +
    "open openssl patch perl pest pgrep php phpunit pip pip3 pkill pnpm podman poetry ps psql pytest python python3 rails rake redis-cli rg rm rsync ruby " +
    "scp sed sh shellcheck sleep sort sqlite3 ssh stat swift tail tar terraform touch tr tree tsc unzip uv vitest wc wget which xargs xcodebuild yarn yq zip zsh"
  ).split(" "),
);

/** What a command with no description is called: the first program that does something, if it is a known one, and what it does. */
export const commandWords = (command: string, cwd?: string, named: Named = () => undefined): string => wordsOf(placed(command, cwd), named);

function wordsOf({ commands, sure }: ReturnType<typeof placed>, named: Named): string {
  // Where a quoted text ends is not known for certain: what stands first in a command may be a piece of that text.
  if (!sure) return "runs a command";
  const known = commands.filter((c) => c.words[0] !== undefined && (PROGRAMS.has(programName(c.words[0])) || programName(c.words[0]) === "jig"));
  const c = known.find((x) => !STAGING.has(x.words[0] as string)) ?? known[0];
  if (c === undefined) return "runs a command";
  const name = programName(c.words[0] as string);
  const does = name === "jig" ? jigCommand(c.words.slice(1)).slice(4) : explained(name, c, named);
  return `runs ${name}${does === "" ? "" : `: ${does}`}`;
}

/** Programs that say what they do whatever they are given. */
const DOES: Readonly<Record<string, string>> = {
  ps: "looks at the processes",
  pgrep: "looks at the processes",
  lsof: "looks at the processes",
  kill: "stops a process",
  pkill: "stops a process",
  sleep: "waits",
  curl: "asks a web address",
  wget: "asks a web address",
  gh: "asks GitHub",
  glab: "asks GitLab",
  sqlite3: "asks a database",
  psql: "asks a database",
  mysql: "asks a database",
  tsc: "checks the types",
};
/** Programs that do one thing to the files and folders they are given: the verb, and what it says where no name may be shown. */
const TO: Readonly<Record<string, readonly [verb: string, unnamed: string]>> = {
  cat: ["reads", "a file"],
  bat: ["reads", "a file"],
  head: ["reads", "a file"],
  tail: ["reads", "a file"],
  less: ["reads", "a file"],
  sort: ["reads", "a file"],
  cut: ["reads", "a file"],
  awk: ["reads", "a file"],
  jq: ["reads", "a file"],
  yq: ["reads", "a file"],
  sed: ["reads", "a file"],
  perl: ["edits", "a file"],
  grep: ["searches", "the files"],
  rg: ["searches", "the files"],
  wc: ["counts lines of", "a file"],
  ls: ["looks through", "a folder"],
  find: ["looks through", "a folder"],
  fd: ["looks through", "a folder"],
  tree: ["looks through", "a folder"],
  du: ["looks through", "a folder"],
  diff: ["compares", "files"],
  cp: ["copies", "files"],
  mv: ["moves", "files"],
  rm: ["removes", "files"],
  mkdir: ["makes", "a folder"],
};
/** Those whose first word is no file but what they look for or do. */
const FIRST_IS_A_TEXT: ReadonlySet<string> = new Set(["grep", "rg", "sed", "awk", "jq", "yq", "perl", "fd"]);
/** Those that take the folder they run in when they are given none. */
const HERE: ReadonlySet<string> = new Set(["ls", "find", "fd", "tree", "du"]);
/** Programs that run the script they are given, or a text. */
const SCRIPTS: ReadonlySet<string> = new Set("python python3 node ruby php bash sh zsh deno".split(" "));

const GIT: Readonly<Record<string, string>> = {
  status: "looks at the change",
  diff: "looks at the change",
  log: "looks at the history",
  blame: "looks at the history",
  show: "looks at a commit",
  "rev-parse": "looks up a commit",
  "rev-list": "looks up a commit",
  "merge-base": "looks up a commit",
  branch: "looks at the branches",
  worktree: "looks at the worktrees",
  grep: "searches the files",
  "ls-files": "lists the files",
  "ls-tree": "lists the files",
  fetch: "fetches from the remote",
  pull: "fetches from the remote",
  "ls-remote": "asks the remote",
  push: "pushes",
  add: "stages the change",
  commit: "commits",
  merge: "merges",
  rebase: "rebases",
  checkout: "switches the files",
  switch: "switches the branch",
  restore: "takes files back",
  stash: "sets the change aside",
  apply: "applies a patch",
};

/** What a program does, in words, and to what where that may be shown; "" where there is no telling. */
function explained(name: string, c: Placed, named: Named): string {
  const args = c.words.slice(1);
  if (name === "git") {
    let i = 0;
    while (/^-/.test(args[i] ?? "")) i += args[i] === "-C" || args[i] === "-c" ? 2 : 1;
    return GIT[args[i] ?? ""] ?? "";
  }
  if (DOES[name] !== undefined) return DOES[name];
  const shown = (w: string): string | undefined => {
    if (w === "" || /[$`*?]/.test(w)) return undefined;
    const path = paths.fromOs(w);
    if (paths.isAbsolute(path)) return named(paths.resolve(path));
    return c.dir === undefined ? undefined : named(paths.resolve(c.dir, path));
  };
  if (SCRIPTS.has(name)) {
    const script = args.find((w) => !w.startsWith("-"));
    // From its input, or as a text among its words; `--version` and `-m <module>` are neither.
    const text = args.length === 0 || args.some((w) => /^(?:-|-[a-z]*[cer])$/.test(w));
    const its = text || script === undefined ? undefined : shown(script);
    return its !== undefined ? `the script ${its}` : text || (script !== undefined && args[0] !== "-m") ? "a script of its own" : "";
  }
  const to = TO[name];
  if (to === undefined) return "";
  let [verb] = to;
  let given = args.filter((w) => w !== "" && !w.startsWith("-"));
  // The folders of `find` stand before its tests.
  if (name === "find") given = args.slice(0, args.some((w) => /^[-(!]/.test(w)) ? args.findIndex((w) => /^[-(!]/.test(w)) : undefined);
  if (name === "cp" || name === "mv") given = given.slice(0, -1);
  if (FIRST_IS_A_TEXT.has(name) && !args.some((w) => /^-(?:e|f|-regexp|-file|-expression)$/.test(w))) given = given.slice(1);
  if (name === "sed" || name === "perl") {
    if (args.some((w) => /^-(?:[a-zA-Z0-9]*i|-in-place)/.test(w))) verb = "edits";
    else if (name === "perl") return "a script of its own";
  }
  if (given.length === 0) {
    const here = HERE.has(name) && c.dir !== undefined ? named(c.dir) : undefined;
    if (HERE.has(name)) return `${verb} ${here ?? to[1]}`;
    if (name === "cat" && c.writes) return "writes a file";
    // What comes through a pipe has no name, and is no file.
    return name === "rg" || args.some((w) => /^-[a-zA-Z]*[rR]/.test(w)) ? `${verb} ${to[1]}` : "";
  }
  if (given.some(printed)) return `${verb} the output of a command`;
  const names = given.flatMap((w) => shown(w) ?? []);
  return names.length === 0 ? `${verb} ${to[1]}` : `${verb} ${names[0]}${names.length > 1 ? ` and ${names.length - 1} more` : ""}`;
}

/** A file the runtime keeps the output of a command in: its name is made up and says nothing. */
const printed = (path: string): boolean => /[\\/]tool-results[\\/][^\\/]+$|[\\/]tasks[\\/][A-Za-z0-9_-]+\.output$/.test(path);

/** The groups of Jig's commands whose next word is a subcommand, not an argument. */
const GROUPS: ReadonlySet<string> = new Set(["task", "context", "knowledge", "spec", "queue", "config", "pr", "notify", "domain"]);

/** `jig <command> [<subcommand>]` from the words after `jig`, and nothing of what follows. */
export function jigCommand(words: readonly string[]): string {
  const plain = (w: string | undefined): w is string => w !== undefined && /^[a-z][a-z-]{0,20}$/.test(w);
  const [first, second] = words;
  if (!plain(first)) return "jig";
  return GROUPS.has(first) && plain(second) ? `jig ${first} ${second}` : `jig ${first}`;
}

/**
 * A text of somebody else's made safe to draw: one line, no escape sequence, no control character and none of the marks that
 * reorder, hide or restyle text, so it can neither move the cursor nor pass for another part of the screen.
 */
export function oneLine(text: string): string {
  return text
    .replace(/\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)?|.)/g, "")
    .replace(/[\t\r\n\u0085\u2028\u2029]+/g, " ")
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufe00-\ufe0f\ufeff\u{1f3fb}-\u{1f3ff}]/gu, "")
    .replace(/ {2,}/g, " ")
    .trim();
}
