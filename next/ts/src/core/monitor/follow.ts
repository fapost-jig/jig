// One transcript of Claude Code followed as it grows: which steps its agent took and which still run, whether the agent works or
// has finished, which stages it marked and which agents it started. Each look reads only the bytes written since the last one.
//
// What is happening is read from the order of events in the agent's own transcript, never from a notice about it: an agent is
// started again after it handed its report over or was interrupted, and a notice of its end, or a stored copy of one, stays in the
// transcript of whoever started it. So an agent has finished when the last thing in its own transcript says so, and works again as
// soon as anything it did, or was told, comes after.
//
// A line that does not parse, and one of a kind this does not know, says nothing. No text of the conversation and no output of a
// command is kept: of an output, only what a run of tests says of its tests.

import { fileSize, readFrom } from "../storage/monitor-files.ts";
import { validTaskId } from "../storage/state-read.ts";
import { isObj, parse } from "../metrics/transcripts.ts";
import { paths } from "../os/paths.ts";
import { isShell, placed, programName } from "./commands.ts";
import { Plan, isPlanCall } from "./plan.ts";
import { showsFailure, summaryOf, waitOf } from "./tests.ts";
import type { RunResult, Summary, TestsRun, Verdict, Wait } from "./tests.ts";
import { oneLine, stepWords } from "./words.ts";

type Json = Record<string, unknown>;

export interface Step {
  /** When it began, in milliseconds since the epoch. */
  readonly at: number;
  readonly text: string;
  readonly test: boolean;
  /** When it ended; undefined while it runs. */
  readonly end: number | undefined;
  /** It runs on beside the agent, which goes on with something else. */
  readonly background: boolean;
  /** It runs `jig verify`, whose own record says how it ended, alone or beside other runs of tests. */
  readonly verify: TestsRun["verify"];
  /** As in `TestsRun`. */
  readonly whole: boolean;
  /** As in `TestsRun`. */
  readonly leads: boolean;
  /** Of one that ended and ran `jig verify`: what it printed of the wait for its turn. */
  readonly wait?: Wait | undefined;
  /** What a run of tests said of itself; undefined when nothing was seen. */
  readonly verdict: Verdict | undefined;
  /**
   * How a run of tests ended: `failed` where its output shows a failure, else by the exit status of its command where that is the
   * tests' own, or says that the command was cut off, else `passed` where its output shows the summary of its tests and no
   * failure; undefined when that is not known.
   */
  readonly run: RunResult | undefined;
  /** The directories that say what it works on, the surest first: where its command goes or its edit is, then where the agent stands. */
  readonly folders: readonly string[];
  /** The directory a run of tests runs in; undefined where the command does not say it. */
  readonly ran: string | undefined;
  /** It is a question to the person. */
  readonly asks: boolean;
  /** The runtime's id of what it left in the background, and the file that one prints to. */
  readonly process: string | undefined;
  readonly output: string | undefined;
}

/** A stretch in which an agent worked, or something it started ran, without a break, at one place. */
export interface Stretch {
  readonly at: number;
  readonly end: number;
  /** As in `Step`. */
  readonly folders: readonly string[];
}

/** A stage of a task an agent marked. */
export interface Mark {
  readonly task: string;
  /** `run`: a stage of an autopilot run (`jig task autopilot <id> stage`). `resolve`: `jig context resolve --task <id> --stage`. */
  readonly kind: "run" | "resolve";
  readonly at: number;
}

/**
 * A step as it is followed; `command`: it is a command of the shell; `tells`: the exit status of its command is that of its tests;
 * `failed`: what it had printed before it went to the background shows a failure.
 */
type Open = { -readonly [K in keyof Step]: Step[K] } & { readonly command: boolean; readonly tells: boolean; failed?: boolean };

/** How many finished steps of one agent are kept: well over the most a person may ask for (`MOST_STEPS`). */
const KEPT = 200;
/** How much is read at once. */
const PIECE = 1 << 22;
/**
 * An agent that wrote nothing for this long, and waited for no step, did not work in between, in milliseconds. A long answer comes in one
 * piece when it is done: a big file was seen to take over five minutes.
 */
export const QUIET_MS = 600_000;
/** A run of tests shorter than this that said nothing of its tests was no run: a command that failed to start, or was misread. */
const TEST_MS = 3000;

export class Transcript {
  readonly file: string;
  /** The transcript of a session itself, not of an agent it started: its lines of a side chain are another agent's. */
  readonly main: boolean;
  /** When its last event was, in milliseconds; 0 before the first. */
  lastAt = 0;
  /** When its first event was, in milliseconds; 0 before it. */
  firstAt = 0;
  /** What the session is called in the runtime's list of sessions, by the person or by the runtime; "" while it has no name. */
  title = "";
  /** Whether the agent works: false once the last thing in the transcript ended its turn. */
  working = false;
  /** When the agent began to work after it had not, oldest first: when it was started, and each time a word woke it since. */
  readonly turns: number[] = [];
  /** When it was given the work it is at, or was at last: a turn it was only woken to by a command of its own begins none. 0 before the first. */
  givenAt = 0;
  /** It ended its turn to wait for what it has in the background. */
  private waits = false;
  /** It handed its report over and was told nothing since: whatever it left running is nobody's any more. */
  handedBack = false;
  /** When it was first told, in the words of `body`, that an agent it started ended with nothing of its own left running; by the agent's id. */
  readonly agentsOver = new Map<string, { readonly at: number; readonly body: string }>();
  readonly marks: Mark[] = [];
  /** The tool uses in it by their id, with when each was made: what an agent it started names in its meta file. */
  readonly uses = new Map<string, number>();
  /** The finished runs of tests, oldest first. */
  readonly testRuns: Step[] = [];
  /** When it worked, oldest first; what runs in the background stands by itself, once it ended. */
  readonly work: Stretch[] = [];
  /** The one of them it is in, or was in last. */
  stretch: { at: number; end: number; folders: readonly string[] } | undefined;
  /** What it sent to the background, whether it still runs or not. */
  readonly sent: Step[] = [];
  /** The plan it keeps of its own work. */
  plan = new Plan();
  /** The step that ended last; what the agent thinks after. */
  lastDone: Step | undefined;

  /** Given the first text the agent was told, once: what it was started to do. */
  private readonly onBrief: ((text: string) => void) | undefined;
  /** What a path in a command may be called on the screen; undefined for one that may not be shown. */
  private readonly nameOf: ((path: string) => string | undefined) | undefined;
  private briefed = false;
  /** The name in `title` is the person's: one the runtime makes up later does not replace it. */
  private named = false;
  private offset = 0;
  private carry: Buffer = Buffer.alloc(0);
  private readonly done: Open[] = [];
  /** The steps the agent waits for, by the id of their tool use. */
  private readonly open = new Map<string, Open>();
  /** The calls of the plan that were not answered yet, by the id of their tool use. */
  private readonly planned = new Map<string, Json>();
  /** The processes sent to the background, by their id. */
  private readonly background = new Map<string, Open>();

  constructor(file: string, main: boolean, onBrief?: (text: string) => void, nameOf?: (path: string) => string | undefined) {
    this.file = file;
    this.main = main;
    this.onBrief = onBrief;
    this.nameOf = nameOf;
  }

  /** Reads what was written since the last look; false when the file cannot be read. */
  read(): boolean {
    const size = fileSize(this.file);
    if (size === undefined) return false;
    // A shorter file is another one under the same name: what was read of the first says nothing of it.
    if (size < this.offset) this.reset();
    while (this.offset < size) {
      const piece = readFrom(this.file, this.offset, Math.min(PIECE, size - this.offset));
      if (piece === undefined) return false;
      if (piece.length === 0) break;
      this.offset += piece.length;
      this.take(piece);
    }
    return true;
  }

  /** The finished steps it still knows and the ones that run, oldest first. */
  steps(): Step[] {
    return [...this.done, ...this.running()].sort((a, b) => a.at - b.at);
  }

  /** When its present turn began, or its last one; 0 before the first. */
  get turnAt(): number {
    return this.turns.at(-1) ?? 0;
  }

  /** The steps that run now, the ones in the background included. */
  running(): Step[] {
    return [...this.open.values(), ...this.background.values()].sort((a, b) => a.at - b.at);
  }

  private reset(): void {
    this.offset = 0;
    this.carry = Buffer.alloc(0);
    this.lastAt = 0;
    this.firstAt = 0;
    this.title = "";
    this.briefed = false;
    this.named = false;
    this.working = false;
    this.turns.length = 0;
    this.givenAt = 0;
    this.waits = false;
    this.handedBack = false;
    this.agentsOver.clear();
    this.marks.length = 0;
    this.uses.clear();
    this.testRuns.length = 0;
    this.work.length = 0;
    this.sent.length = 0;
    this.stretch = undefined;
    this.plan = new Plan();
    this.planned.clear();
    this.lastDone = undefined;
    this.done.length = 0;
    this.open.clear();
    this.background.clear();
  }

  /** The whole lines of what was read; a line still being written waits for its end. */
  private take(piece: Buffer): void {
    const last = piece.lastIndexOf(10);
    if (last < 0) {
      this.carry = Buffer.concat([this.carry, piece]);
      return;
    }
    const text = Buffer.concat([this.carry, piece.subarray(0, last)]).toString("utf8");
    this.carry = Buffer.from(piece.subarray(last + 1));
    for (const raw of text.split("\n")) this.line(raw);
  }

  private line(raw: string): void {
    // The kinds of line that say something, told before the parse: the others are not worth one.
    if (!/"type":\s*"(?:assistant|user|queue-operation|attachment|custom-title|ai-title)"/.test(raw)) return;
    const line = parse(raw);
    if (line === undefined) return;
    if (this.main && line["isSidechain"] === true) return;
    // The runtime's own summary of a conversation it cut short: nobody's word, and written with the time of long ago.
    if (line["isCompactSummary"] === true) return;
    // A name has no time of its own.
    if (line["type"] === "custom-title" || line["type"] === "ai-title") return this.name(line);
    const at = typeof line["timestamp"] === "string" ? Date.parse(line["timestamp"]) : NaN;
    if (!Number.isFinite(at)) return;
    if (this.firstAt === 0) this.firstAt = at;
    switch (line["type"]) {
      case "assistant":
        this.worked(at);
        this.assistant(line, at);
        break;
      case "user":
        this.worked(at);
        if (byPerson(line)) this.plan.told();
        this.user(line, at);
        break;
      case "queue-operation":
        // Only the arrival of a notice is news; its removal from the queue repeats the same text.
        if (line["operation"] === "enqueue" && typeof line["content"] === "string") this.notices(line["content"], at);
        break;
      case "attachment": {
        // Something that came while the agent was at work.
        const a = line["attachment"];
        if (!isObj(a) || a["type"] !== "queued_command") break;
        if (typeof a["prompt"] === "string") this.notices(a["prompt"], at);
        if (originOf(a) === "human") this.plan.told();
        break;
      }
    }
  }

  /** Something was written at `at`. What was written before it, and how long ago, says whether the time between was work. */
  private worked(at: number): void {
    this.lastAt = Math.max(this.lastAt, at);
    const { stretch } = this;
    const waited = [...this.open.values()].some((s) => !s.asks);
    if (stretch === undefined || (at - stretch.end >= QUIET_MS && !waited)) this.moved(at, stretch?.folders ?? []);
    else stretch.end = Math.max(stretch.end, at);
  }

  /** The work goes on at another place from `at` on, or anew. */
  private moved(at: number, folders: readonly string[]): void {
    this.stretch = { at, end: at, folders };
    this.work.push(this.stretch);
  }

  private name(line: Json): void {
    const own = line["type"] === "custom-title";
    const title = line[own ? "customTitle" : "aiTitle"];
    if (typeof title !== "string" || (this.named && !own)) return;
    this.title = oneLine(title);
    this.named = own && this.title !== "";
  }

  private assistant(line: Json, at: number): void {
    const message = line["message"];
    if (!isObj(message)) return;
    const content = Array.isArray(message["content"]) ? message["content"].filter(isObj) : [];
    this.begin(at);
    const cwd = typeof line["cwd"] === "string" ? paths.fromOs(line["cwd"]) : undefined;
    for (const b of content) if (b["type"] === "tool_use") this.use(b, at, cwd);
    const stop = message["stop_reason"];
    if (stop === "end_turn" || stop === "stop_sequence" || stop === "refusal") this.endTurn(at);
  }

  private use(b: Json, at: number, cwd: string | undefined): void {
    const id = b["id"];
    const tool = b["name"];
    if (typeof id !== "string" || typeof tool !== "string") return;
    const input = isObj(b["input"]) ? b["input"] : {};
    // A line may stand in a transcript more than once.
    if (isPlanCall(tool) && !this.uses.has(id)) this.planned.set(id, input);
    this.uses.set(id, at);
    // The agent's last act: it handed its report to whoever started it.
    if (tool === "SubagentHandback") {
      this.handedBack = true;
      return this.endTurn(at);
    }
    const marked = typeof input["command"] === "string" ? marksOf(input["command"], at) : [];
    this.marks.push(...marked);
    if (tool === "TaskStop" || tool === "KillShell" || tool === "KillBash") {
      const target = input["task_id"] ?? input["shell_id"];
      if (typeof target === "string") this.endBackground(target, at, { run: "not finished" });
    }
    const words = stepWords(tool, input, cwd, this.nameOf);
    if (words === undefined) return;
    const { text, test, verify, whole, leads, tells, folders, dir } = words;
    if (marked.length > 0 || folders.join("\n") !== this.stretch?.folders.join("\n")) this.moved(at, folders);
    this.open.set(id, { at, text, test, verify, whole, leads, end: undefined, background: false, verdict: undefined, run: undefined, folders, ran: dir, asks: tool === "AskUserQuestion", process: undefined, output: undefined, command: tool === "Bash", tells });
  }

  private user(line: Json, at: number): void {
    const message = line["message"];
    const content = isObj(message) ? message["content"] : undefined;
    if (typeof content === "string") return this.told(content, at);
    if (!Array.isArray(content)) return;
    for (const b of content) {
      if (!isObj(b)) continue;
      if (b["type"] === "tool_result") this.result(b, line["toolUseResult"], at);
      else if (b["type"] === "text" && typeof b["text"] === "string") this.told(b["text"], at);
    }
  }

  /** A text the agent was given: a request, a notice, an answer — or the note that it was interrupted. */
  private told(text: string, at: number): void {
    if (!this.briefed) {
      this.briefed = true;
      this.onBrief?.(text);
    }
    if (text.startsWith("[Request interrupted")) return this.endTurn(at);
    // A command the person ran in the runtime itself, and what it printed: the agent is not asked anything.
    if (/^\s*<(?:local-command-|command-name>)/.test(text)) return;
    const notice = text.includes("<task-notification>");
    if (notice) this.notices(text, at);
    this.begin(at, notice);
  }

  private begin(at: number, notice = false): void {
    if (!this.working) this.turns.push(at);
    if (this.givenAt === 0 || (!this.working && (this.handedBack || !(this.waits || notice)))) this.givenAt = at;
    this.working = true;
    this.handedBack = false;
  }

  private result(b: Json, facts: unknown, at: number): void {
    const id = b["tool_use_id"];
    if (typeof id !== "string") return;
    const plan = this.planned.get(id);
    if (plan !== undefined && b["is_error"] !== true) this.plan.call(plan);
    this.planned.delete(id);
    const step = this.open.get(id);
    if (step === undefined) return;
    this.open.delete(id);
    const text = textOf(b["content"]);
    // The runtime refused the call before it ran (a message came first, a file not read yet): nothing was done.
    if (b["is_error"] === true && text.startsWith("<tool_use_error>")) return;
    // A command that ran and failed names its exit status first; any other error of it is a refusal: by the person, a hook, a rule.
    const code = b["is_error"] === true ? /^Exit code ([0-9]+)/.exec(text)?.[1] : "0";
    if (step.command && code === undefined) return;
    const sent = sentTo(facts, text);
    if (sent !== undefined) {
      // The command returned; what it started goes on.
      step.background = true;
      step.process = sent.process;
      if (sent.output !== undefined) step.output = paths.fromOs(sent.output);
      if (step.test) step.failed = showsFailure(text) || (summaryOf(text)?.failed ?? 0) > 0;
      this.background.set(sent.process, step);
      this.sent.push(step);
      return;
    }
    if (step.test) cameOf(step, text, ended(step, code));
    this.finish(step, at);
  }

  /** The end of a background process, as the runtime tells it: the first notice after its start counts, a repeat finds nothing to end. */
  private notices(text: string, at: number): void {
    for (const m of text.matchAll(/<task-notification>([\s\S]*?)<\/task-notification>/g)) {
      const body = m[1] as string;
      const id = /<task-id>([^<]+)<\/task-id>/.exec(body)?.[1];
      // A notice with no status is news of a process that goes on.
      const status = /<status>([^<]+)<\/status>/.exec(body)?.[1];
      if (id === undefined || status === undefined) continue;
      const said = /<summary>([\s\S]*?)<\/summary>/.exec(body)?.[1] ?? "";
      // Whatever ended it, `Agent "…" finished`, `… failed: …`, `… was stopped by …`, it is over, but for `Agent "…" is waiting on its
      // own background work`. The same notice comes again later, as a stored copy, when the agent may have been started anew.
      if (!said.endsWith('" is waiting on its own background work') && this.agentsOver.get(id.trim())?.body !== body) this.agentsOver.set(id.trim(), { at, body });
      this.endBackground(id.trim(), at, { ...endOf(status, said), output: /<output-file>([^<\n]+)<\/output-file>/.exec(body)?.[1] });
    }
  }

  private endBackground(process: string, at: number, how: { readonly code?: string | undefined; readonly run?: RunResult | undefined; readonly output?: string | undefined }): void {
    const step = this.background.get(process);
    if (step === undefined || at < step.at) return;
    this.background.delete(process);
    if (step.test) cameOf(step, how.output === undefined ? "" : tailOf(paths.fromOs(how.output.trim())), how.run ?? ended(step, how.code));
    this.finish(step, at);
  }

  /** The agent's turn is over: nothing it waited for runs on, what it sent to the background does. */
  private endTurn(at: number): void {
    this.working = false;
    this.waits = this.background.size > 0;
    for (const step of this.open.values()) this.finish(step, at);
    this.open.clear();
  }

  private finish(step: Open, at: number): void {
    step.end = Math.max(at, step.at);
    if (step.background) this.work.push({ at: step.at, end: step.end, folders: step.folders });
    if (step.test && step.verdict === undefined && step.end - step.at < TEST_MS) step.test = false;
    this.done.push(step);
    if (this.done.length > KEPT) this.done.shift();
    if (step.test) this.testRuns.push(step);
    if (this.lastDone?.end === undefined || step.end >= this.lastDone.end) this.lastDone = step;
  }
}

/** Who a text comes from, by the runtime's word; undefined where it does not say. */
const originOf = (line: Json): unknown => (isObj(line["origin"]) ? line["origin"]["kind"] : undefined);

/** Whether a line is what the person said. Where the runtime does not tell, it is what neither the runtime added nor stands in marks of its own. */
function byPerson(line: Json): boolean {
  const origin = originOf(line);
  if (origin !== undefined) return origin === "human";
  if (line["isMeta"] === true || !isObj(line["message"])) return false;
  const content = line["message"]["content"];
  const texts = typeof content === "string" ? [content] : Array.isArray(content) ? content.flatMap((b) => (isObj(b) && b["type"] === "text" && typeof b["text"] === "string" ? [b["text"]] : [])) : [];
  return texts.some((x) => !/^\s*(?:<[a-z-]+>|\[Request interrupted)/.test(x));
}

/**
 * How a background command ended, by the end of the runtime's sentence about it: `completed (exit code 0)`, `completed (exit code 1: No
 * matches found)`, `failed with exit code 1`, `was stopped`; `stopped` is one that ended with the session before.
 */
function endOf(status: string, said: string): { readonly code?: string | undefined; readonly run?: RunResult | undefined } {
  if (status === "killed" || status === "stopped") return { run: "not finished" };
  const m = /(?:completed \(exit code ([0-9]+)(?:: [^)]*)?\)|failed with exit code ([0-9]+))\s*$/.exec(said);
  return { code: m?.[1] ?? m?.[2] };
}

/** What came of a run of tests: the numbers in its output, and how it ended; a failure in the output outweighs any exit status. */
function cameOf(step: Open, output: string, run: RunResult | undefined): void {
  const sum = summaryOf(output);
  step.verdict = sum === undefined ? undefined : { passed: sum.passed, failed: sum.failed };
  if (step.verify !== false) step.wait = waitOf(output);
  step.run = step.failed === true || showsFailure(output) ? "failed" : (run ?? (sum === undefined ? undefined : saidOf(sum, step)));
}

/** How tests ended by what their output says alone. Of those a `jig verify` ran its own record tells. */
function saidOf(sum: Summary, { verify }: Open): RunResult | undefined {
  if (sum.failed > 0) return "failed";
  if (sum.cancelled) return "not finished";
  return !sum.open && verify !== "alone" ? "passed" : undefined;
}

/** The exit statuses of a command that was cut off: by `timeout`, by the person, by the system, by the runtime when its time was up. */
const CUT: ReadonlySet<string> = new Set(["124", "130", "137", "143", "144"]);

/** How a run of tests ended by the exit status of its command: 3 of `jig verify` asks to be run again. */
function ended(step: Open, code: string | undefined): RunResult | undefined {
  if (code === undefined) return undefined;
  if (CUT.has(code)) return "not finished";
  if (!step.tells) return undefined;
  if (code === "0") return "passed";
  return step.verify && code === "3" ? "not finished" : "failed";
}

/** The end of the file a background process wrote its output to; "" when it is gone. */
function tailOf(file: string): string {
  return readFrom(file, Math.max(0, (fileSize(file) ?? 0) - PIECE), PIECE)?.toString("utf8") ?? "";
}

/**
 * The runtime's sentence about a command that goes on in the background. It stands under what the command had printed so far, and is the
 * last word but for the one on the directory; an output may quote the same words, but not end in them.
 */
const SENT = /^Command [^\n]{1,120}?\bID: ([\w-]+)\b[^\n]*? Output is being written to: ([^\n]*?[\\/]\1\.output)\b[^\n]*(?:\n+Session cwd [^\n]*)?\s*$(?![\s\S])/m;

/** The process a command went on as after it returned, and the file that one prints to; undefined when the command ended. */
function sentTo(facts: unknown, text: string): { readonly process: string; readonly output: string | undefined } | undefined {
  const [, id, file] = SENT.exec(text) ?? [];
  // The runtime's own fields say it for sure; an agent another one started has none.
  if (!isObj(facts)) return id === undefined ? undefined : { process: id, output: file };
  const { backgroundTaskId: process, backgroundOutputPath: output } = facts;
  if (typeof process !== "string" || process === "") return undefined;
  return { process, output: typeof output === "string" && output !== "" ? output : process === id ? file : undefined };
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((c) => (isObj(c) && typeof c["text"] === "string" ? c["text"] : "")).join("\n");
}

/** The stages a command marks. Only a command that is run counts: one named in a quoted text, a document or a search does not. */
export function marksOf(command: string, at: number): Mark[] {
  if (!command.includes("stage")) return [];
  const out: Mark[] = [];
  for (const c of placed(command).commands) {
    const words = isShell(programName(c.words[0] ?? "")) ? c.words.slice(1) : c.words;
    // `jig` by its name, its path, or a variable that holds it.
    if (!/^(?:jig(?:\.mjs|\.cmd)?|\$.*)$/.test(programName(words[0] ?? ""))) continue;
    const w = words.slice(1);
    // A task named by a variable is known only where the same command gave the variable its value.
    if (w[0] === "task" && w[1] === "autopilot" && w[2] !== undefined && validTaskId(w[2]) && w[3] === "stage") out.push({ task: w[2], kind: "run", at });
    else if (w[0] === "context" && w[1] === "resolve") {
      const task = option(w, "--task");
      if (task !== undefined && validTaskId(task) && option(w, "--stage") !== undefined) out.push({ task, kind: "resolve", at });
    }
  }
  return out;
}

function option(words: readonly string[], name: string): string | undefined {
  const i = words.indexOf(name);
  if (i >= 0) return words[i + 1];
  return words.find((w) => w.startsWith(`${name}=`))?.slice(name.length + 1);
}
