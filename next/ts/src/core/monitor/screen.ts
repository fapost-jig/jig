// The screen of `jig monitor`: one snapshot drawn in one of three views, as lines of exactly the width asked for. A pure function of
// the snapshot, the view and the size; nothing is read here and nothing is decided about the facts.
//
// What is said is said by the same few functions in every view (`stageRowsOf`, `presentLines`, `stepLine`, `verdictText`); a view only
// places it. The rules they keep: a step's text is shortened before the result of its tests; tests are marked `test:` and take no
// colour; the one accent is for what goes on; what is not known is said to be unknown.
//
// What happens now is what a person finds their way by: everybody at work has a place in it, and in a low window it goes last (`rooms`). Whatever
// does not fit is counted, and a task named: nothing that goes on is left out without a word.

import { clip, fit, fitLine, lineWidth, run, widthOf } from "./cells.ts";
import type { Line, Look, Run } from "./cells.ts";
import type { StageRow } from "./route.ts";
import type { Active, LastStep, Operation, Result, SessionName, SessionView, Snapshot, TaskView } from "./snapshot.ts";

export const VIEWS = ["panels", "track", "columns"] as const;
export type View = (typeof VIEWS)[number];
/** What a button, or its key, does: opens a view, or closes the screen. */
export type Press = View | "quit";

const BUTTONS: ReadonlyArray<{ readonly key: string; readonly label: string; readonly press: Press }> = [
  { key: "1", label: "Panels", press: "panels" },
  { key: "2", label: "Track", press: "track" },
  { key: "3", label: "Columns", press: "columns" },
  { key: "q", label: "Quit", press: "quit" },
];

/** What a click at a line and a column does; undefined beside every button. */
export const pressAt = (hits: readonly Hit[], line: number, column: number): Press | undefined =>
  hits.find((h) => line >= h.top && line <= h.bottom && column >= h.from && column <= h.to)?.press;

/** The button of a key; undefined for any other. */
export const pressOf = (key: string): Press | undefined => BUTTONS.find((b) => b.key === key.toLowerCase())?.press;

export const FOOTER = "Updates every 5 s. Closing this screen does not stop the work. Close: q or Ctrl-C.";

export interface Shape {
  readonly view: View;
  readonly width: number;
  /** The lines there are; undefined for a print, which takes as many as it needs and has no footer and no buttons. */
  readonly height: number | undefined;
  /** Colour can be shown: the button of the open view needs no other mark. */
  readonly colour: boolean;
  /** Line-drawing characters and marks beyond ASCII can be shown. */
  readonly utf8: boolean;
}

/** Where a button stands, for a mouse: its lines and its columns, both counted from 1, the last one included. */
export interface Hit {
  readonly top: number;
  readonly bottom: number;
  readonly from: number;
  readonly to: number;
  readonly press: Press;
}

export interface Picture {
  readonly lines: readonly Line[];
  readonly hits: readonly Hit[];
}

interface Glyphs {
  readonly more: string;
  readonly sep: string;
  /** The corners and edges of a panel, and those of the columns' table. */
  readonly box: { readonly tl: string; readonly tr: string; readonly bl: string; readonly br: string; readonly h: string; readonly v: string };
  readonly table: { readonly top: string; readonly mid: string; readonly end: string };
  readonly mark: Readonly<Record<Mark, string>>;
  readonly active: string;
  /** Before a row of what runs now that nobody will end. */
  readonly left: string;
  readonly track: { readonly now: string; readonly next: string; readonly past: string; readonly ahead: string };
  readonly rail: string;
}
/** `held`: the current stage while nobody works in it; `unsure`: tests with no result to tell, or a stage of which nobody knows whether anybody works in it. */
type Mark = "done" | "now" | "held" | "next" | "unrecorded" | "failed" | "unsure";

const UTF8: Glyphs = {
  more: "…",
  sep: " · ",
  box: { tl: "╭", tr: "╮", bl: "╰", br: "╯", h: "─", v: "│" },
  table: { top: "┌┬┐", mid: "├┼┤", end: "└┴┘" },
  mark: { done: "✓", now: "▶", held: "‖", next: "○", unrecorded: "·", failed: "✗", unsure: "?" },
  active: "●",
  left: "!",
  track: { now: "◉", next: "○", past: "━", ahead: "─" },
  rail: "▌",
};
const ASCII: Glyphs = {
  more: "~",
  sep: " | ",
  box: { tl: "+", tr: "+", bl: "+", br: "+", h: "-", v: "|" },
  table: { top: "+++", mid: "+++", end: "+++" },
  mark: { done: "+", now: ">", held: "=", next: ".", unrecorded: "?", failed: "!", unsure: "?" },
  active: "*",
  left: "!",
  track: { now: "@", next: "o", past: "=", ahead: "-" },
  rail: "|",
};

/** Narrower than this no view says anything; the lines are then wider than asked. */
const NARROWEST = 20;

/** How much of the picture there is room for. */
interface Room {
  /** How many of each task's last steps. */
  readonly steps: number;
  /** Only the current stage: of the tasks nobody works on, or of all. */
  readonly brief: "" | "idle" | "all";
  /** How many of the tasks, and of the sessions without one. */
  readonly tasks: number;
  readonly sessions: number;
  /** How many of those at work; `short`: each in one line. */
  readonly active: number;
  readonly short: boolean;
}

/** So many of the last steps stay as long as there is a stage to take away. */
const LAST = 3;

/** What is drawn, from all there is to the least, each with a little less than the one before: the order in which things give way. */
function rooms(s: Snapshot): Room[] {
  // That there is no record of the steps, or none yet, takes a line too.
  const all = Math.max(0, ...[...s.tasks, ...s.sessions].map((t) => Math.max(1, t.steps?.length ?? 0)));
  const down = (from: number, to: number): number[] => Array.from({ length: Math.max(0, from - to + 1) }, (_, i) => from - i);
  const few = Math.min(LAST, all);
  const whole: Room = { steps: all, brief: "", tasks: s.tasks.length, sessions: s.sessions.length, active: s.active.length, short: false };
  const least: Room = { ...whole, steps: 0, brief: "all" };
  const alone: Room = { ...least, sessions: 0, tasks: 0 };
  return [
    whole,
    ...down(all, few).map((steps): Room => ({ ...whole, brief: "idle", steps })),
    ...down(few, 0).map((steps): Room => ({ ...least, steps })),
    ...down(s.sessions.length - 1, 0).map((sessions): Room => ({ ...least, sessions })),
    ...down(s.tasks.length - 1, 0).map((tasks): Room => ({ ...least, sessions: 0, tasks })),
    ...down(s.active.length, 0).map((active): Room => ({ ...alone, short: true, active })),
  ];
}

export function picture(s: Snapshot, shape: Shape): Picture {
  const g = shape.utf8 ? UTF8 : ASCII;
  const width = Math.max(NARROWEST, shape.width);
  const body = (room: Room): Line[] => VIEW[shape.view]({ s, g, w: width, room }).map((l) => fitLine(l, width, g.more));
  const forms = rooms(s);
  if (shape.height === undefined) return { lines: body(forms[0] as Room), hits: [] };

  const foot = wrap(FOOTER, width).map((l): Line => [run(l, "faint")]);
  const row = { view: shape.view, width, colour: shape.colour, g };
  const boxes = boxedButtons(row) ?? plainButtons(row);
  const plain = plainButtons(row);
  const blank: Line = [];
  // The buttons are always there; their boxes, the words above them and the air around both only where the present leaves room.
  const feet: Array<readonly [above: Line[], buttons: Buttons]> = [[[blank, ...foot, blank], boxes], [foot, boxes], [foot, plain]];
  const [above, buttons] = feet.find(([a, b]) => a.length + b.lines.length <= (shape.height as number) / 3) ?? [[], plain];
  const under = [...above, ...buttons.lines];
  const room = Math.max(1, shape.height - under.length);
  // The first that fits, looked for by halves: each takes no more lines than the one before it.
  let from = 0;
  let to = forms.length - 1;
  while (from < to) {
    const middle = Math.floor((from + to) / 2);
    if (body(forms[middle] as Room).length <= room) to = middle;
    else from = middle + 1;
  }
  const lines = [...body(forms[from] as Room).slice(0, room), ...under.map((l) => fitLine(l, width, g.more))];
  const before = lines.length - buttons.lines.length;
  return { lines, hits: buttons.hits.map((h) => ({ ...h, top: h.top + before, bottom: h.bottom + before })) };
}

// --- what is said, the same in every view --------------------------------------------------------------------------------------

/** A length of time: `41s`, `6m`, `1h 05m`. */
export function span(seconds: number): string {
  if (seconds < 60) return `${Math.floor(seconds)}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  return `${Math.floor(seconds / 3600)}h ${String(Math.floor((seconds % 3600) / 60)).padStart(2, "0")}m`;
}

/** The time of day here: `08:41:10`. */
function clock(seconds: number): string {
  const d = new Date(seconds * 1000);
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, "0")).join(":");
}
const minute = (ms: number): string => clock(ms / 1000).slice(0, 5);

/** When something was, in milliseconds: the time of day, `23:57`, and for what is a day old or older `2026-12-23 22:00`. `now` in seconds. */
function when(ms: number, now: number): string {
  const d = new Date(ms);
  return now * 1000 - ms < 86_400_000 ? minute(ms) : `${[d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, "0")).join("-")} ${minute(ms)}`;
}

/** The same without the year, for a short line. */
const withoutYear = (at: string): string => at.replace(/^[0-9]+-(?=[0-9]+-)/, "");

/** In a line of so many columns or fewer the date of a step has no year. */
const NO_YEAR = 80;

const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? "" : "s"}`;

const NO_RESULT = "printed no result";

const CUT_SHORT = "stopped before it finished";

/** What came of a run of tests: its numbers, and how it ended where they do not say it. `at`: when that was, as ` at 16:02`. */
function verdictText({ verdict: v, run }: Result, at = ""): string {
  if (v === undefined) return run === "not finished" ? `${CUT_SHORT}${at.replace(" at", ",")}` : `${run ?? NO_RESULT}${at}`;
  const tests = `${v.passed} passed${v.failed > 0 ? `, ${v.failed} failed` : ""}${at}`;
  // Every test passed and the run did not: something else it checks is red.
  if (run === "failed" && v.failed === 0) return `${tests}, but the command failed`;
  return run === "not finished" ? `${tests}, ${CUT_SHORT}` : tests;
}

const nameOf = (n: SessionName): string => (n.title === "" ? `session ${minute(n.began)}` : n.title);

const coresText = (s: Snapshot): string => (s.cores === undefined ? "cores busy: unknown" : `${s.cores.busy.toFixed(1)} of ${s.cores.of} cores busy`);

/** The files a task changed, the longest form first; none where it changed none. */
function filesTexts(t: TaskView): string[] {
  if (!t.started) return ["not started"];
  if (t.files === undefined) return ["files: unknown"];
  if (t.files === 0) return [];
  const count = `${plural(t.files, "file")} changed`;
  return t.lastFile === undefined ? [count] : [`${plural(t.files, "file")}, last file change: ${t.lastFile.name}, ${span(t.lastFile.seconds)} ago`, count];
}

const kindText = (t: TaskView): string[] => [t.cls === "" ? "class unknown" : t.cls, t.depth, t.autopilot ? "autopilot" : ""].filter((x) => x !== "");

/** One stage, or the tests that stand beside `implement`, as the views show it. */
interface Row {
  readonly name: string;
  readonly mark: Mark;
  /** The stage the task is in, and a run of tests or checks that goes on. */
  readonly current: boolean;
  /** How long it took, takes or usually takes: the longest form first; none where that is not known. */
  readonly time: readonly string[];
  /** What else there is to say of it, the longest form first; none for nothing. */
  readonly notes: readonly string[];
  readonly tests: boolean;
  /** Of the tests: how many runs there were of each kind, none for a single one. It stands last and goes first. */
  readonly runs?: readonly string[];
}

/** Why the current stage stands still; "" while somebody works in it, or where that is not known. */
function heldText({ waiting, idle }: TaskView): string {
  if (waiting !== "" || idle === undefined) return waiting;
  if (idle === "unknown") return "not known whether anybody works";
  return `${idle.silent ? "no agent step" : "nobody at work"} for ${span(idle.seconds)}`;
}

/** Why a review stands still. */
const awayText = ({ silent, finished }: NonNullable<StageRow["away"]>): string => (silent !== undefined ? `no agent step for ${span(silent)}` : finished ? "reviewers finished" : "no reviewer yet");

/** The repairs of a review: how many there were, or the one that is on or was last, and how many the run may take. */
function repairsText({ repairs, limited }: TaskView, s: StageRow): string {
  if (s.state !== "now") return plural(repairs, "repair");
  return `${s.mending === true ? "" : "after "}repair ${repairs}${limited ? ", at most 2" : ""}`;
}

function stageRowsOf(t: TaskView, now: number): Row[] {
  const out: Row[] = [];
  const reviews = t.repairs === 0 ? [] : t.stages.filter((s) => s.name.includes("review") && s.state !== "next");
  const repaired = reviews.find((s) => s.mending === true) ?? reviews[0];
  for (const s of t.stages) {
    out.push(s.check === undefined ? stageRow(s, t, s === repaired) : checkedRow(s, s.check, t, now));
    if (s.name === "implement") out.push(testsRow(t, s.state === "next", now));
  }
  return out;
}

const joined = (parts: readonly string[]): string => parts.filter((x) => x !== "").join(", ");
const said = (...forms: readonly string[]): string[] => [...new Set(forms)].filter((x) => x !== "");

function stageRow(s: StageRow, t: TaskView, repaired: boolean): Row {
  const current = s.state === "now";
  const held = current ? heldText(t) || (s.away === undefined ? "" : awayText(s.away)) : "";
  const words = s.state === "unrecorded" ? "not recorded" : s.written === true ? "written" : held !== "" ? held : s.mending === true ? "fixes what it found" : "";
  const usual = s.usual === undefined ? "" : `~${span(s.usual)}`;
  const took = s.seconds === undefined ? "" : span(s.seconds);
  // Against the usual only a stage that goes on: no forecast for one that stands. It is the usual length of one round.
  const measured = (time: string): string => (current && held === "" && s.mending !== true && time !== "" && usual !== "" ? `${time} of ${usual}` : time);
  const rounds = (s.rounds ?? 1) === 1 ? "" : !current ? `in ${s.rounds} rounds` : (s.round ?? 0) === 0 || s.mending === true ? "" : `round ${s.rounds}: ${measured(span(s.round ?? 0))}`;
  const note = joined([words, repaired ? repairsText(t, s) : ""]);
  return {
    name: s.name,
    mark: held === "" ? s.state : t.idle === "unknown" && t.waiting === "" ? "unsure" : "held",
    current,
    time: s.state === "next" ? said(usual) : said(s.round === undefined ? measured(took) : took, took),
    notes: said(joined([rounds, note]), note, words, rounds),
    tests: false,
  };
}

/** The stage `verify` by the run of the checks it is about. */
function checkedRow(s: StageRow, check: NonNullable<StageRow["check"]>, t: TaskView, now: number): Row {
  const row = { name: s.name, time: [span(check.seconds)], tests: false };
  // Its tests are counted in the row of tests.
  if (check.result === "runs") return { ...row, mark: "now", current: true, notes: ["running"] };
  // The wait is no time of the check.
  if (check.result === "waits") return { ...row, mark: "now", current: true, time: [], notes: ["waits its turn"] };
  const mark = ({ passed: "done", failed: "failed", "not finished": "unsure" } as const)[check.result];
  const how = verdictText({ verdict: undefined, run: check.result }, ` at ${when(check.at, now)}`);
  return { ...row, mark, current: s.state === "now", notes: said(joined([how, s.state === "now" ? heldText(t) : ""]), how) };
}

/** The tests: what came of them first, how many runs there were last. A tick is what the word "passed" means; `unsure` is one with no result to tell. */
function testsRow(t: TaskView, ahead: boolean, now: number): Row {
  const row = (mark: Mark, notes: readonly string[], more: Partial<Row> = {}): Row => ({ name: "tests", mark, current: mark === "now", time: [], notes, tests: true, ...more });
  if (ahead) return row("next", []);
  if (t.tests === undefined) return row("unsure", ["unknown"]);
  const { runs, whole, seconds, running, last, before: known, changed } = t.tests;
  const told = last !== undefined && (last.verdict !== undefined || last.run !== undefined) ? last : known;
  if (runs === 0) return row("next", ["not run yet"]);
  // The time is of all the runs, as that of a stage is of all its rounds.
  const kinds = [whole === 0 ? "" : `jig verify ${whole}`, runs === whole ? "" : `development ${runs - whole}`].filter((k) => k !== "");
  const nth = { time: [span(seconds)], runs: runs === 1 ? [] : kinds };
  if (running !== undefined) {
    const now = `this run ${span(running.seconds)}`;
    return row("now", running.verdict !== undefined ? [`${now}: ${verdictText(running)}`, now] : said(told === undefined ? "" : `${now}, previous run: ${verdictText(told)}`, now), nth);
  }
  if (last === undefined) return row("unsure", [NO_RESULT], nth);
  const at = ` at ${when(last.at, now)}`;
  if (told !== last) {
    // What came of the one before it says more than when the last one was.
    const before = told === undefined ? "" : `previous run: ${verdictText(told)}`;
    const both = before === "" ? [] : [`${NO_RESULT}${at}`, NO_RESULT, "no result"].map((x) => `${x}, ${before}`);
    return row("unsure", said(...both, `${NO_RESULT}${at}`, NO_RESULT), nth);
  }
  const failed = (last.verdict?.failed ?? 0) > 0 || last.run === "failed";
  const hidden = !failed && last.run === undefined ? "failures not shown" : "";
  const since = changed === undefined ? "" : changed === "since" ? "files changed since" : "files changed while it ran";
  return row(failed ? "failed" : last.run === "passed" ? "done" : "unsure", said(joined([verdictText(last, at), hidden, since]), joined([verdictText(last), hidden, since]), joined([verdictText(last), hidden]), verdictText(last)), nth);
}

/** The first of the forms that is no wider than `width`; "" when none is. */
const fitting = (forms: readonly string[], width: number): string => forms.find((f) => widthOf(f) <= width) ?? "";

const WHO: Readonly<Record<Active["who"], string>> = { "jig verify": "jig verify", "tests/run.sh": "tests/run.sh", "jig task ship": "jig task ship", agent: "agent", reviewer: "reviewer", helper: "helper", "main session": "main", command: "command" };

/** Room for `test: 1000 passed, 10 failed`. */
const BESIDE = 28;

/** So many columns of a step's words still say something. */
const FEW = 8;
/** So many columns of a session's name tell it from another. */
const NAME = 20;

/** Whose a thing that runs is; "" where that goes without saying: the screen shows one task or session, and it is that one's. */
function whoseText(a: Active, s: Snapshot, g: Glyphs): string {
  const one = s.tasks.length + s.sessions.length + s.moreSessions === 1;
  // It is called by its task already.
  if (a.task !== undefined) return a.what === a.task || (one && s.tasks[0]?.id === a.task) ? "" : `${a.task}: `;
  // A session itself is known by its name already.
  return a.session === undefined || one || (a.what !== "" && a.session.title === a.what) ? "" : `${clip(nameOf(a.session), NAME, g.more)}: `;
}

/** Which session it is that leads a task, beside what it goes by, in at most `width` columns; "" where there is no room to tell one from another. */
function sessionText(a: Active, width: number, g: Glyphs): string {
  const title = a.task === undefined || (a.who !== "agent" && a.who !== "main session") ? "" : (a.session?.title ?? "");
  const before = "   session: ";
  const left = width - before.length;
  return title === "" || left < Math.min(NAME, widthOf(title)) ? "" : `${before}${clip(title, left, g.more)}`;
}

/** The columns a time takes before what lasted so long. */
const TIME = 8;

/**
 * What happens now, in every view: who, for how long in all, and what they are known by; under it the last thing they do, its time under the
 * other. Where fewer than BESIDE columns are left for the words, these stand under the name. `edge` is put before every line of a row.
 */
function presentLines({ s, g, room }: In, width: number, edge?: Run): Line[] {
  if (s.active.length === 0) return wrap(idle(s), width).map((l) => [run(l)]);
  const name = Math.max(width < 60 ? 0 : 10, ...s.active.map((a) => widthOf(WHO[a.who]))) + 1;
  const under = width - 2 - name - TIME < BESIDE;
  const wide = under ? width - 2 : width - 2 - name - TIME;
  const named = (text: string, a: Active): Line => [run(text), run(sessionText(a, wide - widthOf(text), g), "faint")];
  const out = s.active.slice(0, room.active).flatMap((a): Line[] => {
    const mark = a.mark === "left" ? run(g.left, "strong") : (edge ?? run(g.active, "now"));
    const of = whoseText(a, s, g);
    const { operation: o, what } = a;
    // One that is known by nothing, and everybody in a low window, has a single line: what they do.
    const one = o !== undefined && (what === "" || room.short);
    const head = (seconds: number): Line => [mark, run(` ${fit(WHO[a.who], name, g.more)}`, "strong"), run(fit(span(seconds), TIME, g.more))];
    const words = a.tests !== undefined ? checkLine(a.tests, of, what, wide, g) : one ? operationLine(o, of, wide, g) : named(clip(what === "" ? of.replace(/: $/, "") : `${of}${what}`, wide, g.more), a);
    const before = edge === undefined || a.mark === "left" ? run(" ") : edge;
    const first: Line[] = !under ? [[...head(one ? o.seconds : a.seconds), ...words]] : [head(one ? o.seconds : a.seconds), ...(lineWidth(words) === 0 ? [] : [[before, run(" "), ...words]])];
    if (o === undefined || one) return first;
    const time = run(fit(span(o.seconds), TIME, g.more));
    return [...first, under ? [before, run(" "), time, ...operationLine(o, "", wide - TIME, g)] : [before, run(" ".repeat(name + 1)), time, ...operationLine(o, "", wide, g)]];
  });
  const more = s.active.length - room.active;
  return more > 0 ? [...out, [run(`and ${more} more running`)]] : out;
}

/** What somebody does, in at most `width` columns: that there is more beside it stays, then the marks; the step's own words give way first, then whose it is. */
function operationLine(o: Operation, of: string, width: number, g: Glyphs): Line {
  const beside = joined([o.more > 0 ? `+${o.more} more` : "", o.background > 0 ? `+${o.background} in background` : ""]);
  // Where the words would be cut to nothing, what runs beside them is told in short: all of it in one number.
  const short = widthOf(beside) + 2 + Math.min(NAME, widthOf(o.text)) > width;
  const tail = beside === "" ? "" : `  ${!short ? beside : o.more === 0 ? `+${o.background} bg` : `+${o.more + o.background} more`}`;
  const left = width - widthOf(tail);
  const marks = /^(?:in background: )?(?:test: )?/.exec(o.text)?.[0] ?? "";
  const whose = widthOf(of) + widthOf(marks) + Math.min(FEW, widthOf(o.text) - widthOf(marks)) <= left ? of : "";
  return [run(clip(`${whose}${o.text}`, left, g.more)), run(tail, "faint")];
}

/** The tests a run of the checks counted so far. The numbers stay whole as long as they can: out of how many files goes first, then whose they are. */
function checkLine(tests: NonNullable<Active["tests"]>, of: string, text: string, width: number, g: Glyphs): Line {
  const where = text === "" ? "" : `${text}  `;
  const passed = `tests: ${tests.passed} passed${tests.failed > 0 ? ", " : ""}`;
  const failed = tests.failed > 0 ? `${tests.failed} failed` : "";
  const files = tests.files === undefined ? "" : `, of ${plural(tests.files, "file")}`;
  const forms = [[`${of}${where}`, files], [`${of}${where}`, ""], [where, ""], ["", ""]] as const;
  const [before, after] = forms.find(([b, e]) => widthOf(b) + widthOf(passed) + widthOf(failed) + widthOf(e) <= width) ?? ["", ""];
  return fitLine([run(`${before}${passed}`), run(failed, "strong"), run(after)], width, g.more);
}

/** One of the last steps in exactly `width` columns: its text gives way first, then how long it took; the result of tests stays. */
function stepText(u: LastStep, width: number, g: Glyphs): string {
  const marks = { sent: "test: ", ended: "ended: ", failure: "first failed test: " };
  const head = `${u.who === "" ? "" : `${u.who}: `}${u.event === undefined ? (u.test ? "test: " : "") : marks[u.event]}`;
  const verdict = `  ${verdictText(u)}`;
  const time = u.seconds === undefined ? "" : `  ${span(u.seconds)}`;
  const tails = u.event === "sent" ? [" in background"] : !u.test || u.seconds === undefined ? [] : [`${time}${verdict}`, verdict];
  const tail = tails.find((x) => width - widthOf(x) >= widthOf(head) + 12) ?? tails.at(-1) ?? "";
  const left = width - widthOf(tail);
  if (left < 6) return fit(tail.trim(), width, g.more);
  if (u.event === "sent") return fit(`${clip(`${head}${u.text}`, left, g.more)}${tail}`, width, g.more);
  return `${fit(`${head}${u.text}`, left, g.more)}${tail}`;
}

/** `at`: when it was, as wide as in the lines beside it. */
const stepLine = (u: LastStep, at: string, width: number, g: Glyphs): Line => [run(at, "faint"), run(`  ${stepText(u, width - widthOf(at) - 2, g)}`)];

/** Over the last steps: how many of them are shown, which in a low window or a young task is fewer than was asked for. */
function stepsHeading(t: Pick<TaskView, "steps">, room: Room): string {
  const shown = Math.min(room.steps, t.steps?.length ?? 0);
  return shown === 0 ? "LAST STEPS" : shown === 1 ? "LAST STEP" : `LAST ${shown} STEPS`;
}

/** The last steps there is room for, or the line that says why there are none. */
function stepLines(t: TaskView, width: number, { s, room, g }: In): Line[] {
  if (room.steps === 0) return [];
  if (t.steps === undefined) return [[run(`agent steps: ${t.noSteps}`)]];
  return pastLines(t.steps, width, s.at, room, g);
}

/** The last of the steps, as many as there is room for. */
function pastLines(steps: readonly LastStep[], width: number, now: number, room: Room, g: Glyphs): Line[] {
  if (room.steps === 0) return [];
  if (steps.length === 0) return [[run("no step recorded yet")]];
  const shown = steps.slice(-room.steps);
  const times = shown.map((u) => (width <= NO_YEAR ? withoutYear(when(u.at, now)) : when(u.at, now)));
  const wide = Math.max(...times.map(widthOf));
  return shown.map((u, i) => stepLine(u, (times[i] ?? "").padStart(wide), width, g));
}

/** That nothing runs; of tasks that only Codex leads it is not known. */
function idle(s: Snapshot): string {
  const codex = s.tasks.filter((t) => t.noSteps.includes("Codex")).length;
  const unseen = codex > 0 ? "Agent steps are not available for Codex." : "";
  const nothing = codex > 0 && s.sessions.length === 0 && codex === s.tasks.length ? unseen : `Nothing is running${s.asked === undefined ? "" : ` for ${s.asked}`}.${unseen === "" ? "" : ` ${unseen}`}`;
  return `${nothing}${s.last === undefined ? " Last activity: unknown." : ` Last activity ${span(s.last.seconds)} ago: ${s.last.text}.`}`;
}

/** What is said of the whole project under what runs now: the parts that could not be read. */
const unknownLines = (s: Snapshot): Line[] => s.unknown.map((u) => [run(u)]);

/** The sessions and tasks that are not drawn, or that there are none; the tasks there was no room for last. */
function elsewhere({ s, room }: In): Line[] {
  // With no room for its steps a session has no place of its own: it is counted, unless a row of NOW is of it.
  const unseen = s.sessions.slice(0, room.sessions).filter((v) => room.steps === 0 && !v.waiting && !s.active.some((a) => a.session?.began === v.began && a.session.title === v.title));
  const sessions = s.moreSessions + unseen.length + s.sessions.length - Math.min(room.sessions, s.sessions.length);
  const hidden = s.tasks.slice(room.tasks).map((t) => t.id);
  const out: string[] = sessions > 0 ? [`and ${plural(sessions, "more session")}`] : [];
  if (hidden.length > 0) out.push(`and ${plural(hidden.length + s.quiet.length, "more task")}: ${[...hidden, ...s.quiet].join(", ")}`);
  else if (s.quiet.length > 0) out.push(`In progress, nothing recorded lately: ${s.quiet.join(", ")}`);
  else if (s.tasks.length === 0 && (s.paused ?? []).length > 0) out.push(`Paused: ${s.paused?.join(", ")}`);
  else if (s.tasks.length === 0 && s.sessions.length === 0) out.push("No task is in progress.");
  return out.map((l) => [run(l, "faint")]);
}

/** The rows of a task there is room for: in a low window its current stage, or the last one behind it. */
function shownRows(t: TaskView, { s, room }: In): Row[] {
  const rows = stageRowsOf(t, s.at);
  if (room.brief === "" || (room.brief === "idle" && t.atWork === true)) return rows;
  const current = rows.filter((r) => r.current);
  return current.length > 0 ? current : rows.filter((r) => r.mark !== "next" && !r.tests).slice(-1);
}

const NO_TASK = "no task";
const waitingLines = (v: SessionView): Line[] => (v.waiting ? [[run(WAITS)]] : []);
const WAITS: TaskView["waiting"] = "waiting for you";

/** What stands beside a session's name: `no task`, `last 4 steps`. */
function sessionFacts(v: SessionView, room: Room): string[] {
  const shown = Math.min(room.steps, v.steps.length);
  return [NO_TASK, ...(shown === 0 ? [] : [stepsHeading(v, room).toLowerCase()])];
}

// --- the views ----------------------------------------------------------------------------------------------------------------

interface In {
  readonly s: Snapshot;
  readonly g: Glyphs;
  readonly w: number;
  readonly room: Room;
}

const VIEW: Readonly<Record<View, (x: In) => Line[]>> = { panels, track, columns };

/** A box of exactly `w` columns with its name, and a few facts, in its top edge. */
function panel(name: string, facts: readonly string[], inside: readonly Line[], x: In): Line[] {
  const { g, w } = x;
  const { box } = g;
  // The facts give way from the last one, then the name.
  let shown = facts;
  const taken = (): number => 5 + widthOf(name) + (shown.length === 0 ? 0 : widthOf(shown.join(g.sep)) + 3);
  while (shown.length > 0 && taken() >= w) shown = shown.slice(0, -1);
  const title = clip(name, w - 6, g.more);
  const right = shown.length === 0 ? "" : ` ${shown.join(g.sep)} `;
  const rule = w - 5 - widthOf(title) - widthOf(right);
  return [
    [run(`${box.tl}${box.h} `, "faint"), run(title, "strong"), run(` ${box.h.repeat(Math.max(0, rule))}${right}${box.tr}`, "faint")],
    ...inside.map((l): Line => [run(`${box.v} `, "faint"), ...fitLine(l, w - 4, g.more), run(` ${box.v}`, "faint")]),
    [run(`${box.bl}${box.h.repeat(w - 2)}${box.br}`, "faint")],
  ];
}

/** 1: panels one under another. */
function panels(x: In): Line[] {
  const { s, g, w, room } = x;
  const inner = w - 4;
  const out: Line[] = [];
  out.push(...panel("NOW", [coresText(s), clock(s.at)], [...presentLines(x, inner), ...unknownLines(s)], x));
  for (const t of s.tasks.slice(0, room.tasks)) {
    const rows = shownRows(t, x);
    const col = Math.min(inner - 12, Math.max(11, ...rows.map((r) => widthOf(r.name))) + 2);
    const beside = inner - 2 - col;
    const times = Math.max(0, ...rows.map((r) => widthOf(fitting(r.time, beside)))) + 3;
    const writes = rows.findLast((r) => r.name === "implement" || (r.current && r.notes[0]?.startsWith("fixes") === true));
    const inside = rows.map((r): Line => {
      const look: Look = r.mark === "next" ? "faint" : "plain";
      // The files stand at the stage they are written in, and go before what is said of the stage itself.
      const files = r === writes && r.mark !== "next" && t.started ? filesTexts(t) : [];
      const forms = said(...files.map((f) => joined([r.notes[0] ?? "", f])), ...r.notes);
      const note = fitting(forms, beside - times);
      const head: Line = [run(g.mark[r.mark], r.current && r.mark !== "held" ? "now" : look), run(` ${fit(r.name, col, g.more)}`, r.current ? "strong" : look)];
      if (r.tests) {
        const line = testsLine(r, beside, times, look, g.sep);
        // In the narrowest window the result needs the room between the name and the time.
        const close = `${r.name} ${r.time[0] ?? ""}  ${r.notes.at(-1) ?? ""}`;
        return line !== undefined ? [...head, ...line] : widthOf(close) + 2 <= inner ? [head[0] as Run, run(` ${close}`, look)] : [...head, run(r.time[0] ?? "", look)];
      }
      // Why a task stands is worth more than the time.
      const core = note === "" && r.mark === "held" ? (r.notes.at(-1) ?? "") : "";
      return core !== "" ? [...head, run(core, look)] : [...head, run(fit(fitting(r.time, beside), Math.min(times, beside), g.more), look), run(note, r.mark === "held" ? look : "faint")];
    });
    if (t.waiting !== "" && !rows.some((r) => r.current)) inside.push([run(t.waiting)]);
    if (rows.length === 0 && t.waiting === "") inside.push([run("no stage recorded yet")]);
    out.push(...panel(t.id, [...kindText(t), ...(t.started ? [] : filesTexts(t))], inside, x));
    const steps = stepLines(t, inner, x);
    if (steps.length > 0) out.push(...panel(stepsHeading(t, room), s.tasks.length + s.sessions.length > 1 ? [t.id] : [], steps, x));
  }
  for (const v of s.sessions.slice(0, room.sessions)) {
    const inside = [...pastLines(v.steps, inner, s.at, room, g), ...waitingLines(v)];
    // With no room for its steps, what it does stands in NOW.
    if (inside.length > 0) out.push(...panel(nameOf(v), sessionFacts(v, room), inside, x));
  }
  return [...out, ...elsewhere(x)];
}

/** The tests beside their name: how long they ran in all, the result, and how many runs there were where that has room; undefined where the result has none. */
function testsLine(r: Row, width: number, times: number, look: Look, sep: string): Line | undefined {
  const time = r.time[0] ?? "";
  if (time === "") return [run(r.notes.at(-1) ?? "", look)];
  // Where the result has no room in its column, it stands right after the time.
  const left = [Math.min(times, width), widthOf(time) + 2].find((n) => fitting(r.notes, width - n) !== "");
  if (left === undefined) return undefined;
  const note = fitting(r.notes, width - left);
  // In a narrower window the checks of the whole task stay, and the rest of the runs go.
  const { runs = [] } = r;
  const many = fitting(runs.length === 0 ? [] : [`   ${runs.join(sep)}`, `   ${runs[0]}`], width - left - widthOf(note));
  return [run(fit(time, left, ""), look), run(note, look), ...(many === "" ? [] : [run(many, "faint")])];
}

/** The name of a stage in the few columns it has on a track: whole, or the same words cut short, the last of them the longest. */
function shortName(name: string, width: number): string {
  if (widthOf(name) <= width) return name;
  const cut = (word: string, to: number): string => (word.length <= to ? word : `${word.slice(0, Math.max(1, to - 1))}.`);
  const space = name.indexOf(" ");
  const rest = name.slice(space + 1);
  if (space < 0 || width - rest.length < 4) return cut(space < 0 ? name : rest, width);
  return `${cut(name.slice(0, space), width - rest.length - 1)} ${rest}`;
}

/** 2: the route as a track, what happens now under it, the past as a log. */
function track(x: In): Line[] {
  const { s, g, w, room } = x;
  const out: Line[] = [];
  const present = [...presentLines(x, w, run(g.rail, "now")), ...unknownLines(s)];
  const heading = (left: string, right: string): Line => {
    const r = clip(right, Math.max(0, w - Math.min(widthOf(left), w - 10) - 1), g.more);
    const l = clip(left, w - widthOf(r) - 1, g.more);
    return [run(l, "strong"), run(" ".repeat(w - widthOf(l) - widthOf(r))), run(r, "faint")];
  };
  const tasks = s.tasks.slice(0, room.tasks);
  if (tasks.length === 0) out.push(heading("NOW", clock(s.at)), ...(room.short ? present : [[run(coresText(s), "faint")], [], ...present, []]));
  tasks.forEach((t, k) => {
    const rows = stageRowsOf(t, s.at);
    const brief = shownRows(t, x).length < rows.length;
    out.push(heading(t.id, [...kindText(t), ...(k === 0 ? [clock(s.at)] : [])].join(g.sep)));
    const now = rows.find((r) => r.current && !r.tests);
    if (!brief && rows.length > 0) out.push([], ...rail(rows, x), []);
    const about = (r: Row, ...words: readonly string[]): string => (joined(words) === "" ? "" : `${g.mark[r.mark]} ${r.name}: ${joined(words)}`);
    // What is said of a stage has no room under its name. Why the task stands where it does comes first, in the plain look.
    const stands = now === undefined ? t.waiting : about(now, ...(brief ? now.time.slice(0, 1) : []), now.notes[0] ?? "");
    const others = rows.filter((r) => r !== now && r.mark !== "next" && r.mark !== "unrecorded" && (r.notes.length > 0 || r.runs !== undefined));
    const left = (r: Row): number => w - widthOf(about(r, ...r.time.slice(0, 1), " ")) + 1;
    const whole = (r: Row): string => about(r, ...r.time.slice(0, 1), fitting(r.notes, left(r)) || (r.notes.at(-1) ?? ""));
    const { runs = [] } = rows.find((r) => r.tests) ?? {};
    const facts = [stands, ...others.map((r) => (r.tests ? fitting([joined([whole(r), ...runs]), joined([whole(r), ...runs.slice(0, 1)])], w) || whole(r) : whole(r))), filesTexts(t)[0] ?? "", k === 0 ? coresText(s) : ""];
    out.push(...packed(facts.filter((f) => f !== ""), g.sep, w).map((l, i): Line => [run(l, i === 0 && stands !== "" ? "plain" : "faint")]), []);
    // What runs is the clone's, not one task's: it stands under the first.
    if (k === 0) out.push([run("NOW", "strong")], ...present, []);
    const steps = stepLines(t, w, x);
    if (steps.length > 0) out.push([run(stepsHeading(t, room), "strong")], ...steps, []);
  });
  for (const v of s.sessions.slice(0, room.sessions)) {
    const inside = [...pastLines(v.steps, w, s.at, room, g), ...waitingLines(v)];
    if (inside.length > 0) out.push(heading(nameOf(v), sessionFacts(v, room).join(g.sep)), ...inside, []);
  }
  out.push(...elsewhere(x));
  while (out.length > 0 && lineWidth(out.at(-1) as Line) === 0) out.pop();
  return out;
}

/** The track of a route: a line of marks joined by a rail, under it the names, and under those how long each took. */
function rail(rows: readonly Row[], { g, w }: In): Line[] {
  const each = Math.max(2, Math.floor(w / rows.length));
  const marks: Run[] = [];
  const names: Run[] = [];
  const times: Run[] = [];
  rows.forEach((r, i) => {
    const ahead = r.mark === "next";
    const own = r.mark === "next" || r.mark === "now" ? g.track[r.mark] : g.mark[r.mark];
    marks.push(run(own, ahead ? "faint" : r.mark === "unsure" || r.mark === "held" ? "plain" : "now"));
    const next = rows[i + 1];
    if (next !== undefined) marks.push(next.mark === "next" ? run(g.track.ahead.repeat(each - 1), "faint") : run(g.track.past.repeat(each - 1), "now"));
    // The last one has what is left of the line.
    const wide = next === undefined ? w - each * i : each;
    names.push(run(fit(shortName(r.name, next === undefined ? wide : each - 1), wide, ""), r.current ? "strong" : "faint"));
    times.push(run(fit(fitting(r.time, wide - 1), wide, ""), r.current ? "plain" : "faint"));
  });
  return [marks, names, times];
}

/** Narrower than this two columns have no room for the result of tests, and stand one under another. */
const TWO = 60;

/** 3: the route on the left, what happens on the right. */
function columns(x: In): Line[] {
  const { s, g, w, room } = x;
  const one = w < TWO;
  const left = one ? w - 4 : w >= 90 ? 30 : 23;
  const right = one ? left : w - left - 7;
  const { h, v } = g.box;
  const edge = (three: string): Line => [run(one ? `${three[0] ?? ""}${h.repeat(w - 2)}${three[2] ?? ""}` : `${three[0] ?? ""}${h.repeat(left + 2)}${three[1] ?? ""}${h.repeat(right + 2)}${three[2] ?? ""}`, "faint")];
  const heading = (a: string, b = ""): Line => [run(a, "strong"), run(fit(b === "" ? "" : b.padStart(right - widthOf(a)), right - widthOf(a), g.more), "faint")];
  const present: Line[] = presentLines(x, right);
  present.push(...s.unknown.flatMap((u) => wrap(u, right)).map((l): Line => [run(l)]));

  const out: Line[] = [edge(g.table.top)];
  const both = (a: readonly Line[], b: readonly Line[]): void => {
    if (one) {
      const cells = (of: readonly Line[]): void => void out.push(...of.map((l): Line => [run(`${v} `, "faint"), ...fitLine(l, left, g.more), run(` ${v}`, "faint")]));
      cells(a);
      if (a.length > 0 && b.length > 0) out.push(edge(g.table.mid));
      cells(b);
      return;
    }
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      out.push([run(`${v} `, "faint"), ...fitLine(a[i] ?? [], left, g.more), run(` ${v} `, "faint"), ...fitLine(b[i] ?? [], right, g.more), run(` ${v}`, "faint")]);
    }
  };
  const machine = wrap(coresText(s), left).map((l): Line => [run(l, "faint")]);
  const tasks = s.tasks.slice(0, room.tasks);
  if (tasks.length === 0) both([...(s.tasks.length > 0 ? [] : elsewhere(x)).flatMap((l) => wrap(l.map((r) => r.text).join(""), left)).map((l): Line => [run(l, "faint")]), ...machine], [heading("NOW", clock(s.at)), ...present]);
  tasks.forEach((t, k) => {
    if (k > 0) out.push(edge(g.table.mid));
    const rows = shownRows(t, x);
    const brief = rows.length < stageRowsOf(t, s.at).length;
    const l: Line[] = [[run(t.id, "strong")], [run(kindText(t).join(g.sep), "faint")], ...(brief ? [] : [[]])];
    for (const r of rows) {
      const beside = left - 3 - widthOf(r.name);
      const notes = r.mark === "next" ? [] : r.notes.slice(0, 1);
      const alone = r.time.length === 0 && r.runs === undefined ? fitting(notes, beside) : "";
      const time = alone || fitting(r.time, beside) || (r.time.at(-1) ?? "");
      l.push([run(`${g.mark[r.mark]} ${time === "" ? fit(r.name, left - 2, g.more) : `${fit(r.name, left - 3 - widthOf(time), g.more)} ${time}`}`, r.current && r.mark !== "held" ? "now" : r.mark === "next" ? "faint" : "plain")]);
      // What the narrow column has no room for beside the name stands under it.
      const under = alone === "" ? (notes[0] ?? "") : "";
      const below = wrap(under, left - 2).filter((words) => words !== "");
      below.forEach((words) => l.push([run(`  ${words}`)]));
      const { runs = [] } = r;
      const line = runs.join(g.sep);
      for (const words of widthOf(line) <= left - 2 ? [line] : runs) if (words !== "") l.push([run(`  ${words}`, "faint")]);
    }
    if (t.waiting !== "" && !rows.some((r) => r.current && !r.tests)) l.push([run(t.waiting)]);
    if (!brief) l.push([], ...filesTexts(t).slice(0, 1).flatMap((f) => wrap(f, left)).map((f): Line => [run(f, "faint")]), ...(k === 0 ? machine : []));
    const now: Line[] = k === 0 ? [heading("NOW", clock(s.at)), ...present] : [];
    const steps = stepLines(t, right, x);
    const past = steps.length === 0 ? [] : [heading(stepsHeading(t, room)), ...steps];
    // One under another, the present comes first: what does not fit is cut from the end.
    if (one) both([...now, ...(k === 0 ? [[]] : []), ...l], past);
    else both(l, [...now, ...(k === 0 && past.length > 0 ? [[]] : []), ...past]);
  });
  for (const v of s.sessions.slice(0, room.sessions)) {
    const steps = pastLines(v.steps, right, s.at, room, g);
    if (steps.length === 0 && !v.waiting) continue;
    out.push(edge(g.table.mid));
    both([[run(nameOf(v), "strong")], [run(NO_TASK, "faint")], ...waitingLines(v)], steps.length === 0 ? [] : [heading(stepsHeading(v, room)), ...steps]);
  }
  out.push(edge(g.table.end));
  return s.tasks.length === 0 ? out : [...out, ...elsewhere(x)];
}

// --- the foot -----------------------------------------------------------------------------------------------------------------

/** The row of buttons: its lines, and the place of each button in them. The two functions below alone know how a button looks. */
interface Buttons {
  readonly lines: readonly Line[];
  readonly hits: readonly Hit[];
}
interface ButtonRow {
  readonly view: View;
  readonly width: number;
  readonly colour: boolean;
  readonly g: Glyphs;
}

/** The faces of the buttons side by side, `gap` apart, Quit at the right edge; undefined where the width does not hold them. */
function sideBySide(faces: ReadonlyArray<readonly string[]>, looks: (i: number, row: number) => readonly Run[], gap: number, width: number): Buttons | undefined {
  const wide = faces.map((f) => widthOf(f[0] ?? ""));
  if (wide.reduce((n, w) => n + w, 0) + gap * (faces.length - 1) > width) return undefined;
  const high = faces[0]?.length ?? 0;
  const lines: Run[][] = Array.from({ length: high }, () => []);
  let at = 1;
  const hits = BUTTONS.map(({ press }, i): Hit => {
    const own = wide[i] as number;
    const space = i === 0 ? 0 : press === "quit" ? width - own - at + 1 : gap;
    lines.forEach((l, row) => l.push(run(" ".repeat(space)), ...looks(i, row)));
    const from = at + space;
    at = from + own;
    return { top: 1, bottom: high, from, to: at - 1, press };
  });
  return { lines, hits };
}

/** A small box per button, the one of the open view in the accent, and with a star where there is no colour. */
function boxedButtons({ view, width, colour, g }: ButtonRow): Buttons | undefined {
  const { box } = g;
  const faces = BUTTONS.map((b) => {
    const rule = box.h.repeat(widthOf(b.label) + 4);
    return [`${box.tl}${rule}${box.tr}`, `${!colour && b.press === view ? "*" : " "}${b.key} ${b.label} `, `${box.bl}${rule}${box.br}`];
  });
  const looks = (i: number, row: number): Run[] => {
    const on = BUTTONS[i]?.press === view;
    const text = faces[i]?.[row] as string;
    const edge: Look = on ? "now" : "faint";
    return row === 1 ? [run(box.v, edge), run(text, on ? "now" : "plain"), run(box.v, edge)] : [run(text, edge)];
  };
  return sideBySide(faces, looks, 1, width);
}

/** The buttons as words on one line, the one of the open view in the accent, or in brackets where there is no colour. */
function plainButtons({ view, width, colour }: ButtonRow): Buttons {
  const words = (short: boolean): Buttons | undefined => {
    const faces = BUTTONS.map((b) => {
      const text = short ? b.key : `${b.key} ${b.label}`;
      return [!colour && b.press === view ? `[${text}]` : text];
    });
    return sideBySide(faces, (i) => [run(faces[i]?.[0] ?? "", BUTTONS[i]?.press === view ? "now" : "plain")], 2, width);
  };
  return words(false) ?? words(true) ?? { lines: [[]], hits: [] };
}

/**
 * The words of a text in lines of at most `width` columns; a word longer than that stands alone and is cut where it is drawn. The numbers of
 * a run of tests, and a time, stay on one line where that holds them.
 */
function wrap(text: string, width: number): string[] {
  const kept = text.replace(/[0-9]+ passed(?:, [0-9]+ failed)?|at (?:[-0-9]+ )?[0-9]+:[0-9]+|[0-9]+h [0-9]+m/g, (m) => (widthOf(m) <= width ? m.replaceAll(" ", "\u00a0") : m));
  return packed(kept.split(" "), " ", width).map((l) => l.replaceAll("\u00a0", " "));
}

/** The parts joined by `sep`, a new line begun where the next part does not fit. */
function packed(parts: readonly string[], sep: string, width: number): string[] {
  const out: string[] = [];
  for (const p of parts) {
    const last = out.at(-1);
    if (last !== undefined && widthOf(last) + widthOf(sep) + widthOf(p) <= width) out[out.length - 1] = `${last}${sep}${p}`;
    else out.push(p);
  }
  return out;
}
