// The screen of `jig monitor`: one snapshot drawn in one of three views, as lines of exactly the width asked for. A pure function of
// the snapshot, the view and the size; nothing is read here and nothing is decided about the facts.
//
// What is said is said by the same few functions in every view (`stageRowsOf`, `activeText`, `stepLine`, `verdictText`); a view only
// places it. The rules they keep: a step's text is shortened before the result of its tests; tests are marked `test:` and take no
// colour; the one accent is for what is current; what is not known is said to be unknown.
//
// In a low window the last steps go first, one by one, then the stages that are not current; what happens now, the current stage
// and the buttons stay.

import { clip, fit, fitLine, lineWidth, run, widthOf } from "./cells.ts";
import type { Line, Look, Run } from "./cells.ts";
import type { Active, LastStep, SessionName, SessionView, Snapshot, TaskView } from "./snapshot.ts";
import type { RunResult, Verdict } from "./tests.ts";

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
  readonly bar: readonly [full: string, empty: string];
  readonly track: { readonly done: string; readonly now: string; readonly next: string; readonly past: string; readonly ahead: string };
  readonly rail: string;
}
/** `unsure`: tests whose result is not known for certain, whatever numbers were printed. */
type Mark = "done" | "now" | "next" | "unrecorded" | "failed" | "unsure";

const UTF8: Glyphs = {
  more: "…",
  sep: " · ",
  box: { tl: "╭", tr: "╮", bl: "╰", br: "╯", h: "─", v: "│" },
  table: { top: "┌┬┐", mid: "├┼┤", end: "└┴┘" },
  mark: { done: "✓", now: "▶", next: "○", unrecorded: "·", failed: "✗", unsure: "?" },
  active: "●",
  bar: ["█", "░"],
  track: { done: "●", now: "◉", next: "○", past: "━", ahead: "─" },
  rail: "▌",
};
const ASCII: Glyphs = {
  more: "~",
  sep: " | ",
  box: { tl: "+", tr: "+", bl: "+", br: "+", h: "-", v: "|" },
  table: { top: "+++", mid: "+++", end: "+++" },
  mark: { done: "+", now: ">", next: ".", unrecorded: "?", failed: "!", unsure: "?" },
  active: "*",
  bar: ["#", "."],
  track: { done: "*", now: "@", next: "o", past: "=", ahead: "-" },
  rail: "|",
};

/** Narrower than this no view says anything; the lines are then wider than asked. */
const NARROWEST = 20;

/** How much of the picture there is room for. */
interface Room {
  /** How many of each task's last steps. */
  readonly steps: number;
  /** Only the stage that is current. */
  readonly brief: boolean;
  /** Not even the heading of what runs now. */
  readonly bare?: boolean;
}

export function picture(s: Snapshot, shape: Shape): Picture {
  const g = shape.utf8 ? UTF8 : ASCII;
  const width = Math.max(NARROWEST, shape.width);
  const body = (room: Room): Line[] => VIEW[shape.view]({ s, g, w: width, room }).map((l) => fitLine(l, width, g.more));
  // That there is no record of the steps, or none yet, takes a line too.
  const all = Math.max(0, ...[...s.tasks, ...s.sessions].map((t) => Math.max(1, t.steps?.length ?? 0)));
  if (shape.height === undefined) return { lines: body({ steps: all, brief: false }), hits: [] };

  const foot = wrap(FOOTER, width).map((l): Line => [run(l, "faint")]);
  const row = { view: shape.view, width, colour: shape.colour, g };
  const boxes = boxedButtons(row) ?? plainButtons(row);
  const plain = plainButtons(row);
  const blank: Line = [];
  // The buttons are always there; their boxes, the words above them and the air around both only where the present leaves room.
  const forms: Array<readonly [above: Line[], buttons: Buttons]> = [[[blank, ...foot, blank], boxes], [foot, boxes], [foot, plain]];
  const [above, buttons] = forms.find(([a, b]) => a.length + b.lines.length <= (shape.height as number) / 3) ?? [[], plain];
  const under = [...above, ...buttons.lines];
  const room = Math.max(1, shape.height - under.length);
  // The most steps that fit, looked for by halves: the lines only grow with the steps, and no more fit than there are lines.
  let lines = body({ steps: 0, brief: false });
  if (lines.length > room) {
    lines = body({ steps: 0, brief: true });
    if (lines.length > room) lines = body({ steps: 0, brief: true, bare: true });
  } else {
    let fits = 0;
    let most = Math.min(all, room);
    while (fits < most) {
      const steps = Math.ceil((fits + most) / 2);
      const tried = body({ steps, brief: false });
      if (tried.length <= room) [fits, lines] = [steps, tried];
      else most = steps - 1;
    }
  }
  lines = [...lines.slice(0, room), ...under.map((l) => fitLine(l, width, g.more))];
  const before = lines.length - buttons.lines.length;
  return { lines, hits: buttons.hits.map((h) => ({ ...h, top: h.top + before, bottom: h.bottom + before })) };
}

// --- what is said, the same in every view --------------------------------------------------------------------------------------

/** A length of time: `41s`, `6m`, `1h05m`. */
export function span(seconds: number): string {
  if (seconds < 60) return `${Math.floor(seconds)}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  return `${Math.floor(seconds / 3600)}h${String(Math.floor((seconds % 3600) / 60)).padStart(2, "0")}m`;
}

/** The time of day here: `08:41:10`. */
function clock(seconds: number): string {
  const d = new Date(seconds * 1000);
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, "0")).join(":");
}
const minute = (ms: number): string => clock(ms / 1000).slice(0, 5);

const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? "" : "s"}`;

/** What came of a run of tests: its numbers, and how it ended where they do not say it. */
function verdictText({ verdict: v, run }: { readonly verdict: Verdict | undefined; readonly run?: RunResult | undefined }): string {
  if (v === undefined) return run ?? "result not seen";
  const tests = `${v.passed} passed${v.failed > 0 ? `, ${v.failed} failed` : ""}`;
  // Every test passed and the run did not: something else it checks is red.
  if (run === "failed" && v.failed === 0) return `${tests}, the run failed`;
  return run === "not finished" ? `${tests}, not finished` : tests;
}


const nameOf = (n: SessionName): string => (n.title === "" ? `session ${minute(n.began)}` : n.title);

const coresText = (s: Snapshot): string => (s.cores === undefined ? "cores busy: unknown" : `${s.cores.busy.toFixed(1)} of ${s.cores.of} cores busy`);

/** The files a task changed, `known` putting their number into the view's own words; `what` names them where it is not known. */
const filesText = (t: TaskView, known = (n: number): string => plural(n, "file"), what = "files"): string => (!t.started ? "not started" : t.files === undefined ? `${what}: unknown` : known(t.files));

const kindText = (t: TaskView): string[] => [t.cls === "" ? "class unknown" : t.cls, t.depth, t.autopilot ? "autopilot" : ""].filter((x) => x !== "");

/** One stage, or the tests that stand beside `implement`, as the views show it. */
interface Row {
  readonly name: string;
  readonly mark: Mark;
  readonly current: boolean;
  /** How long it took or takes. */
  readonly seconds: number | undefined;
  readonly usual: number | undefined;
  /** What else there is to say of it, and the part of that to keep where there is no room for all. */
  readonly note: string;
  readonly core: string;
  /** `in 2 rounds` for a passed stage that was entered more than once; it goes before the time does. */
  readonly rounds: string;
  readonly tests: boolean;
}

function stageRowsOf(t: TaskView): Row[] {
  const out: Row[] = [];
  let repaired = t.repairs === 0;
  for (const s of t.stages) {
    const current = s.state === "now";
    let note = s.state === "unrecorded" ? "not recorded" : current ? t.waiting : "";
    if (!repaired && s.name.includes("review") && s.state !== "next") {
      note = [note, repairsText(t)].filter((x) => x !== "").join(", ");
      repaired = true;
    }
    out.push({ name: s.name, mark: s.state, current, seconds: s.seconds, usual: s.usual, note, core: note, rounds: (s.rounds ?? 1) > 1 ? `in ${s.rounds} rounds` : "", tests: false });
    if (s.name === "implement") out.push(testsRow(t, s.state === "next"));
  }
  return out;
}

const repairsText = (t: TaskView): string => `${plural(t.repairs, "repair")}${t.limited ? " of 2" : ""}`;

function testsRow(t: TaskView, ahead: boolean): Row {
  const row = (mark: Mark, note: string, seconds?: number, core = note): Row => ({ name: "tests", mark, current: mark === "now", seconds, usual: undefined, note, core, rounds: "", tests: true });
  if (ahead) return row("next", "");
  if (t.tests === undefined) return row("unsure", "unknown");
  const { runs, running, last } = t.tests;
  if (running !== undefined) return row("now", `run ${runs}`, running);
  if (last === undefined) return row("next", "not run yet");
  const failed = (last.verdict?.failed ?? 0) > 0 || last.run === "failed";
  // The mark says what is known, the words what was printed: numbers alone, whatever was cut from the output, promise nothing.
  return row(failed ? "failed" : last.run === "passed" ? "done" : "unsure", `${plural(runs, "run")}, last ${minute(last.at)}: ${verdictText(last)}`, undefined, verdictText(last));
}

/** The stage the task is in, and what the bar shows of it: how long it has taken against how long it usually takes. No forecast. */
const measured = (r: Row): r is Row & { seconds: number; usual: number } => r.current && !r.tests && r.usual !== undefined && r.seconds !== undefined && r.note === "";

const againstUsual = (r: { seconds: number; usual: number }): string => `${span(r.seconds)} of usual ${span(r.usual)}`;

function bar(g: Glyphs, r: { seconds: number; usual: number }, width: number): Run[] {
  const full = Math.min(width, Math.max(r.seconds > 0 ? 1 : 0, Math.round((r.seconds / r.usual) * width)));
  return [run(g.bar[0].repeat(full), "now"), run(g.bar[1].repeat(width - full), "faint")];
}

function rowText(r: Row, width: number): string {
  if (r.mark === "next") return r.usual === undefined ? r.note : `usually ${span(r.usual)}`;
  const time = r.seconds === undefined || (r.current && r.note.includes("waiting")) ? "" : span(r.seconds);
  const beside = (words: string): string => [words, r.note].filter((x) => x !== "").join("   ");
  const whole = beside(`${time} ${r.rounds}`.trim());
  if (widthOf(whole) <= width) return whole;
  const all = beside(time);
  return widthOf(all) <= width ? all : r.core === "" ? all : r.core;
}

const WHO: Readonly<Record<Active["who"], string>> = { "jig verify": "jig verify", "tests/run.sh": "tests/run.sh", "jig task ship": "jig task ship", agent: "agent", reviewer: "reviewer", helper: "helper", "main session": "main" };

/** So many columns of a step's words still say something. */
const FEW = 8;
/** So many columns of a session's name tell it from another. */
const NAME = 20;

/** Whose a thing that runs is; "" where that goes without saying: the screen shows one task or session, and it is that one's. */
function whoseText(a: Active, s: Snapshot, g: Glyphs): string {
  const one = s.tasks.length + s.sessions.length + s.moreSessions === 1;
  if (a.task !== undefined) return one && s.tasks[0]?.id === a.task ? "" : `${a.task}: `;
  return a.session === undefined || one ? "" : `${clip(nameOf(a.session), NAME, g.more)}: `;
}

/** What somebody does now, in at most `width` columns. */
function activeText(a: Active, s: Snapshot, width: number, g: Glyphs): string {
  const of = whoseText(a, s, g);
  const more = a.more > 0 ? ` (+${a.more} more)` : "";
  if (a.tests !== undefined) {
    const where = a.text === "" ? "" : `${a.text}  `;
    const count = `test: ${a.tests.passed} passed, ${a.tests.failed} failed`;
    const files = a.tests.files === undefined ? "" : `, of ${plural(a.tests.files, "file")}`;
    // The numbers stay whole as long as they can: whose they are, and out of how many files, goes before them.
    const forms = [`${of}${where}${count}${files}`, `${where}${count}${files}`, `${count}${files}`, count];
    return forms.find((f) => widthOf(f) <= width) ?? clip(count, width, g.more);
  }
  // The marks stay as long as they can; the step's own words give way first, then whose task it is.
  const marks = `${a.background ? "in background: " : ""}${a.test ? "test: " : ""}`;
  const room = width - widthOf(more);
  const whose = widthOf(of) + widthOf(marks) + Math.min(FEW, widthOf(a.text)) <= room ? of : "";
  return clip(`${whose}${marks}${a.text}`, room, g.more) + more;
}

/** One of the last steps in exactly `width` columns: its text gives way first, then how long it took; the result of tests stays. */
function stepText(u: LastStep, width: number, g: Glyphs): string {
  const head = `${u.who === "" ? "" : `${u.who}: `}${u.test ? "test: " : ""}`;
  if (!u.test || u.seconds === undefined) return fit(`${head}${u.text}`, width, g.more);
  const verdict = `  ${verdictText(u)}`;
  const long = `  ${span(u.seconds)}${verdict}`;
  const tail = width - widthOf(long) >= widthOf(head) + 12 ? long : verdict;
  const left = width - widthOf(tail);
  if (left < 6) return fit(tail.trim(), width, g.more);
  return `${fit(`${head}${u.text}`, left, g.more)}${tail}`;
}

const stepLine = (u: LastStep, width: number, g: Glyphs): Line => [run(minute(u.at), "faint"), run(`  ${stepText(u, width - 7, g)}`)];

/** Over the last steps: how many of them are shown, which in a low window or a young task is fewer than was asked for. */
function stepsHeading(t: Pick<TaskView, "steps">, room: Room): string {
  const shown = Math.min(room.steps, t.steps?.length ?? 0);
  return shown === 0 ? "LAST STEPS" : shown === 1 ? "LAST STEP" : `LAST ${shown} STEPS`;
}

/** The last steps there is room for, or the line that says why there are none. */
function stepLines(t: TaskView, width: number, room: Room, g: Glyphs): Line[] {
  if (room.steps === 0) return [];
  if (t.steps === undefined) return [[run(`agent steps: ${t.noSteps}`)]];
  return pastLines(t.steps, width, room, g);
}

/** The last of the steps, as many as there is room for. */
function pastLines(steps: readonly LastStep[], width: number, room: Room, g: Glyphs): Line[] {
  if (room.steps === 0) return [];
  return steps.length === 0 ? [[run("no step recorded yet")]] : steps.slice(-room.steps).map((u) => stepLine(u, width, g));
}

const idle = (s: Snapshot): string => `Nothing is running${s.asked === undefined ? "" : ` for ${s.asked}`}.${s.last === undefined ? " Last activity: unknown." : ` Last activity ${span(s.last.seconds)} ago: ${s.last.text}.`}`;

/** What is said of the whole project under what runs now: the parts that could not be read. */
const unknownLines = (s: Snapshot): Line[] => s.unknown.map((u) => [run(u)]);

/** The sessions and tasks that are not drawn, and that there are none. */
function elsewhere(s: Snapshot): Line[] {
  const more: Line[] = s.moreSessions > 0 ? [[run(`and ${plural(s.moreSessions, "more session")}`, "faint")]] : [];
  if (s.quiet.length > 0) return [...more, [run(`In progress, nothing recorded lately: ${s.quiet.join(", ")}`, "faint")]];
  if (s.sessions.length > 0) return more;
  return s.tasks.length === 0 ? [[run("No task is in progress.", "faint")]] : [];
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

/** Room for `test: 1000 passed, 10 failed`. */
const BESIDE = 28;

/** 1: panels one under another. */
function panels(x: In): Line[] {
  const { s, g, w, room } = x;
  const inner = w - 4;
  const out: Line[] = [];
  const name = Math.max(10, ...s.active.map((a) => widthOf(WHO[a.who]))) + 1;
  const beside = inner - name - 9;
  const now: Line[] = s.active.flatMap((a): Line[] => {
    const head: Line = [run(g.active, "now"), run(` ${fit(WHO[a.who], name, g.more)}`, "strong"), run(fit(span(a.seconds), 7, g.more))];
    // Where there is no room beside the name for the result of tests, what is done stands under it.
    return beside >= BESIDE ? [[...head, run(activeText(a, s, beside, g))]] : [head, ...(a.text === "" && a.tests === undefined ? [] : [[run(`  ${activeText(a, s, inner - 2, g)}`)]])];
  });
  if (now.length === 0) now.push([run(idle(s))]);
  out.push(...panel("NOW", [coresText(s), clock(s.at)], [...now, ...unknownLines(s)], x));
  for (const t of s.tasks) {
    const rows = stageRowsOf(t).filter((r) => !room.brief || r.current);
    const col = Math.min(inner - 12, Math.max(11, ...rows.map((r) => widthOf(r.name))) + 2);
    const inside = rows.map((r): Line => {
      const look: Look = r.mark === "next" ? "faint" : "plain";
      const head: Line = [run(g.mark[r.mark], r.current ? "now" : look), run(` ${fit(r.name, col, g.more)}`, r.current ? "strong" : look)];
      if (!measured(r)) return [...head, run(rowText(r, inner - 2 - col), look)];
      const tail = againstUsual(r);
      const long = inner - 2 - col - widthOf(tail) - 2;
      return long < 4 ? [...head, run(tail)] : [...head, ...bar(g, r, long), run(`  ${tail}`)];
    });
    if (t.waiting !== "" && !rows.some((r) => r.current)) inside.push([run(t.waiting)]);
    if (rows.length === 0 && t.waiting === "") inside.push([run("no stage recorded yet")]);
    out.push(...panel(t.id, [...kindText(t), filesText(t)], inside, x));
    const steps = stepLines(t, inner, room, g);
    if (steps.length > 0) out.push(...panel(stepsHeading(t, room), s.tasks.length + s.sessions.length > 1 ? [t.id] : [], steps, x));
  }
  for (const v of s.sessions) {
    const inside = [...pastLines(v.steps, inner, room, g), ...waitingLines(v)];
    // With no room for its steps, what it does stands in NOW.
    if (inside.length > 0) out.push(...panel(nameOf(v), sessionFacts(v, room), inside, x));
  }
  return [...out, ...elsewhere(s)];
}

/** Shorter names for a track, where every stage has a few columns. */
const SHORT: Readonly<Record<string, string>> = { alternatives: "options", implement: "code", "human gate": "gate", "architecture review": "review", "independent review": "review", consolidate: "finish" };

/** 2: the route as a track, what happens now under it, the past as a log. */
function track(x: In): Line[] {
  const { s, g, w, room } = x;
  const out: Line[] = [];
  const present: Line[] = s.active.flatMap((a): Line[] => [
    [run(g.rail, "now"), run(` ${WHO[a.who]}`, "strong"), run(`  ${span(a.seconds)}`, "faint")],
    ...(a.text === "" && a.tests === undefined ? [] : [[run(g.rail, "now"), run(` ${activeText(a, s, w - 2, g)}`)]]),
  ]);
  if (present.length === 0) present.push([run(idle(s))]);
  present.push(...unknownLines(s));
  const heading = (left: string, right: string): Line => {
    const r = clip(right, Math.max(0, w - Math.min(widthOf(left), w - 10) - 1), g.more);
    const l = clip(left, w - widthOf(r) - 1, g.more);
    return [run(l, "strong"), run(" ".repeat(w - widthOf(l) - widthOf(r))), run(r, "faint")];
  };
  if (s.tasks.length === 0) out.push(heading("NOW", clock(s.at)), [run(coresText(s), "faint")], [], ...present, []);
  s.tasks.forEach((t, k) => {
    const rows = stageRowsOf(t);
    out.push(heading(t.id, [...kindText(t), ...(k === 0 ? [clock(s.at)] : [])].join(g.sep)));
    if (!room.brief && rows.length > 0) out.push([], ...rail(rows, x), []);
    const now = rows.find((r) => r.current && !r.tests);
    if (now !== undefined && measured(now)) {
      const tail = `  ${now.name}  ${againstUsual(now)}`;
      out.push([...bar(g, now, Math.max(4, w - widthOf(tail))), run(tail)]);
    } else if (now !== undefined) out.push([run(`${now.name}  ${rowText(now, w - widthOf(now.name) - 2)}`)]);
    else if (t.waiting !== "") out.push([run(t.waiting)]);
    const tests = rows.find((r) => r.tests && r.mark !== "next");
    const repairs = t.repairs > 0 ? repairsText(t) : "";
    // The track has no room for the time of a stage; one that was gone through more than once says it here.
    const again = rows.filter((r) => r.rounds !== "").map((r) => `${r.name}: ${rowText({ ...r, note: "" }, w - widthOf(r.name) - 2)}`);
    const facts = [...again, tests === undefined ? "" : `${g.mark[tests.mark]} tests: ${rowText(tests, w - 9).replace(/ {3}/, ", ")}`, repairs, filesText(t, (n) => `${plural(n, "file")} changed`, "files changed"), k === 0 ? coresText(s) : ""];
    out.push(...packed(facts.filter((f) => f !== ""), g.sep, w).map((l): Line => [run(l, "faint")]), []);
    // What runs is the clone's, not one task's: it stands under the first.
    if (k === 0) out.push(...(room.bare === true ? [] : [[run("NOW", "strong")]]), ...present, []);
    const steps = stepLines(t, w, room, g);
    if (steps.length > 0) out.push([run(stepsHeading(t, room), "strong")], ...steps, []);
  });
  for (const v of s.sessions) {
    const inside = [...pastLines(v.steps, w, room, g), ...waitingLines(v)];
    if (inside.length > 0) out.push(heading(nameOf(v), sessionFacts(v, room).join(g.sep)), ...inside, []);
  }
  out.push(...elsewhere(s));
  while (out.length > 0 && lineWidth(out.at(-1) as Line) === 0) out.pop();
  return out;
}

/** The track of a route: a line of marks joined by a rail, and the names under it. */
function rail(rows: readonly Row[], { g, w }: In): Line[] {
  const each = Math.max(2, Math.floor(w / rows.length));
  const marks: Run[] = [];
  const names: Run[] = [];
  rows.forEach((r, i) => {
    const ahead = r.mark === "next";
    marks.push(run(ahead ? g.track.next : r.current ? g.track.now : r.mark === "done" ? g.track.done : g.mark[r.mark], ahead ? "faint" : r.mark === "unsure" ? "plain" : "now"));
    const next = rows[i + 1];
    if (next !== undefined) marks.push(next.mark === "next" ? run(g.track.ahead.repeat(each - 1), "faint") : run(g.track.past.repeat(each - 1), "now"));
    // A name cut by its column needs no mark that it was cut: the line under the track says the current one whole.
    names.push(run(fit([...(SHORT[r.name] ?? r.name)].slice(0, each - 1).join(""), each, ""), r.current ? "strong" : "faint"));
  });
  return [marks, names];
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
  const present: Line[] = s.active.flatMap((a): Line[] => [
    [run(g.active, "now"), run(` ${WHO[a.who]}`, "strong"), run(`  ${span(a.seconds)}`)],
    ...(a.text === "" && a.tests === undefined ? [] : [[run(`  ${activeText(a, s, right - 2, g)}`)]]),
  ]);
  if (present.length === 0) present.push(...wrap(idle(s), right).map((l): Line => [run(l)]));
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
  const machine = packed([s.cores === undefined ? "cores: unknown" : `${s.cores.busy.toFixed(1)} of ${s.cores.of} cores`], "", left).map((l): Line => [run(l, "faint")]);
  if (s.tasks.length === 0) both([...elsewhere(s).flatMap((l) => wrap(l.map((r) => r.text).join(""), left)).map((l): Line => [run(l, "faint")]), ...machine], [heading("NOW", clock(s.at)), ...present]);
  s.tasks.forEach((t, k) => {
    if (k > 0) out.push(edge(g.table.mid));
    const rows = stageRowsOf(t).filter((r) => !room.brief || r.current);
    const l: Line[] = [[run(t.id, "strong")], [run(kindText(t).join(g.sep), "faint")], ...(room.brief ? [] : [[]])];
    for (const r of rows) {
      const runs = r.tests && !r.current && t.tests !== undefined && t.tests.runs > 0 ? plural(t.tests.runs, "run") : undefined;
      const said = r.mark === "next" ? (r.usual === undefined ? "" : `~${span(r.usual)}`) : (runs ?? (r.seconds === undefined || (r.current && t.waiting !== "" && !r.tests) ? "" : span(r.seconds)));
      l.push([run(`${g.mark[r.mark]} ${fit(r.name, left - 2 - widthOf(said), g.more)}${said}`, r.current ? "now" : r.mark === "next" ? "faint" : "plain")]);
      // What the narrow column has no room for beside the name stands under it.
      if (measured(r)) l.push([run("  "), ...bar(g, r, left - 2)]);
      const under = r.tests ? (t.tests?.last !== undefined && !r.current ? verdictText(t.tests.last) : r.current ? "" : r.note) : r.note;
      if (r.rounds !== "" && widthOf(r.rounds) <= left - 2) l.push([run(`  ${r.rounds}`)]);
      if (under !== "") l.push([run(`  ${under}`)]);
    }
    if (t.waiting !== "" && !rows.some((r) => r.current && !r.tests)) l.push([run(t.waiting)]);
    if (!room.brief) l.push([], [run(filesText(t, (n) => `files changed: ${n}`), "faint")], ...(k === 0 ? machine : []));
    const now: Line[] = k === 0 ? [heading("NOW", clock(s.at)), ...present] : [];
    const steps = stepLines(t, right, room, g);
    const past = steps.length === 0 ? [] : [heading(stepsHeading(t, room)), ...steps];
    // One under another, the present comes first: what does not fit is cut from the end.
    if (one) both([...now, ...(k === 0 ? [[]] : []), ...l], past);
    else both(l, [...now, ...(k === 0 && past.length > 0 ? [[]] : []), ...past]);
  });
  for (const v of s.sessions) {
    const steps = pastLines(v.steps, right, room, g);
    if (steps.length === 0 && !v.waiting) continue;
    out.push(edge(g.table.mid));
    both([[run(nameOf(v), "strong")], [run(NO_TASK, "faint")], ...waitingLines(v)], steps.length === 0 ? [] : [heading(stepsHeading(v, room)), ...steps]);
  }
  out.push(edge(g.table.end));
  return s.tasks.length === 0 ? out : [...out, ...elsewhere(s)];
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

/** The words of a text in lines of at most `width` columns; a word longer than that stands alone and is cut where it is drawn. */
const wrap = (text: string, width: number): string[] => packed(text.split(" "), " ", width);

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
