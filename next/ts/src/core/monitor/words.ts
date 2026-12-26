// What a step of an agent is called on the screen. A step says what the agent said it is doing (the `description` it gives a
// command), and without one it is told in plain words: never the technical name of a tool, never the arguments of a command,
// which can hold a secret, and never a word of the conversation or of what a command printed.

import { bare, programName, readShell } from "./commands.ts";
import { testsRunBy } from "./tests.ts";
import type { TestsRun } from "./tests.ts";

export interface StepWords {
  readonly text: string;
  /** The step runs tests. */
  readonly test: boolean;
  /** It runs `jig verify`, which keeps a record of how it ended. */
  readonly verify: TestsRun["verify"];
  /** Its exit status is that of its tests. */
  readonly tells: boolean;
}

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

/** The words of one use of a tool; undefined for one that is no step. */
export function stepWords(tool: string, input: Json): StepWords | undefined {
  if (HIDDEN.has(tool) || tool.startsWith("mcp__ccd_")) return undefined;
  const command = input["command"];
  const ran = testsRunBy((tool === "Bash" || tool === "PowerShell") && typeof command === "string" ? command : "");
  const said = DESCRIBED.has(tool) && typeof input["description"] === "string" ? oneLine(input["description"]) : "";
  if (said !== "") return { text: said, ...ran };
  // The quotes of PowerShell are not the shell's (`` `" `` is an escaped one): what is quoted there is not told from what is run.
  if (tool === "PowerShell" && typeof command === "string" && /["'`]/.test(command)) return { text: "runs a command", ...ran };
  if (tool === "Bash" || tool === "PowerShell") return { text: typeof command === "string" ? commandWords(command) : "runs a command", ...ran };
  const file = FILES[tool];
  if (file !== undefined) {
    const path = input[file[1]];
    const name = typeof path === "string" ? oneLine(path.replaceAll("\\", "/").split("/").pop() ?? "") : "";
    return { text: `${file[0]} ${name === "" ? "a file" : name}`, ...ran };
  }
  if (tool.startsWith("mcp__")) return { text: "uses a connected tool", ...ran };
  return { text: PLAIN[tool] ?? "uses a tool", ...ran };
}

/** Commands that only set the stage for the one that matters. */
const STAGING: ReadonlySet<string> = new Set(["cd", "export", "set", "source", ".", "pushd", "popd", "unset", "shopt", "true", ":", "mkdir", "sleep", "echo", "printf"]);

/** Words of the shell's own grammar that stand first in a command, with words of others after them. */
const GRAMMAR: ReadonlySet<string> = new Set(["for", "case", "select", "function", "in", "done", "fi", "esac", "[", "[[", "test"]);

/**
 * The programs that are called by their name. A word is shown because it is one of these and for no other reason: where a command is
 * misread, what stands first may be a value, and a value may be a secret.
 */
const PROGRAMS: ReadonlySet<string> = new Set(
  (
    "awk aws bash bat brew bun bundle bunx cargo cat chmod cmake composer cp curl date deno diff docker docker-compose dotnet du ffmpeg fd file find gh git " +
    "glab go gradle gradlew grep gunzip gzip head helm java javac jest jq kill kubectl less ln ls lsof make mv mvn mvnw mysql nginx node npm npx " +
    "open openssl patch perl pest pgrep php phpunit pip pip3 pkill pnpm podman poetry ps psql pytest python python3 rails rake redis-cli rg rm rsync ruby " +
    "scp sed sh shellcheck sort sqlite3 ssh stat swift tail tar terraform touch tr tree tsc unzip uv vitest wc wget which xargs xcodebuild yarn yq zip zsh"
  ).split(" "),
);

/** What a command with no description is called: the first program that does something, if it is a known one, and no argument. */
export function commandWords(command: string): string {
  const { commands, sure } = readShell(command);
  // Where a quoted text ends is not known for certain: what stands first in a command may be a piece of that text.
  if (!sure) return "runs a command";
  const programs = commands
    .map((c) => bare(c))
    .filter((c) => c.length > 0);
  const words = programs.find((c) => !STAGING.has(c[0] as string) && !GRAMMAR.has(c[0] as string));
  if (words === undefined) return "runs a command";
  const name = programName(words[0] as string);
  if (name === "jig") return `runs ${jigCommand(words.slice(1))}`;
  return PROGRAMS.has(name) ? `runs ${name}` : "runs a command";
}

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
