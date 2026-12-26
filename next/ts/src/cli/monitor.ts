// `jig monitor`: the command line of it, and the loop that keeps its screen. What it reads is core/monitor/collect.ts, what it draws
// core/monitor/screen.ts.

import { MOST_STEPS, steps as validSteps } from "../core/config/validate.ts";
import type { JigCtx } from "../core/context.ts";
import { die } from "../core/errors.ts";
import { onStop, waitSeconds } from "../core/exec.ts";
import { paint } from "../core/monitor/cells.ts";
import { Collector } from "../core/monitor/collect.ts";
import type { MonitorOpts } from "../core/monitor/collect.ts";
import { VIEWS, picture, pressAt, pressOf } from "../core/monitor/screen.ts";
import type { Hit, Press, View } from "../core/monitor/screen.ts";
import { Out } from "../core/output.ts";
import type { Screen, ScreenEvent } from "../core/os/terminal.ts";
import { cfg } from "../core/storage/config.ts";
import { requireTask } from "../core/task/read.ts";
import type { Io } from "./run.ts";

/** How often the screen is drawn anew, in seconds. */
const EVERY = 5;
/** The cores' counters say something only between two looks: how long a print waits for the second. */
const FIRST = 0.1;
/** Wider than this nothing gets easier to read. */
const WIDEST = 110;
/** The width of a print that goes to no terminal. */
const PRINT = 80;

interface Args {
  readonly task: string | undefined;
  readonly steps: string | undefined;
  readonly view: View;
}

function parseArgs(args: readonly string[]): Args {
  let task: string | undefined;
  let steps: string | undefined;
  let view: View = "panels";
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    const value = (): string => {
      const v = args[++i];
      if (v === undefined || v === "") throw die(`monitor: ${a} requires a value`);
      return v;
    };
    if (a === "--steps") {
      steps = value();
      if (!validSteps(steps)) throw die(`monitor: --steps must be a whole number from 1 to ${MOST_STEPS}, got: ${steps}`);
    } else if (a === "--view") {
      const v = value();
      const known = VIEWS.find((x) => x === v);
      if (known === undefined) throw die(`monitor: unknown view: ${v} (expected ${VIEWS.join("|")})`);
      view = known;
    } else if (a.startsWith("-")) throw die(`monitor: unknown option: ${a}`);
    else if (task !== undefined) throw die(`monitor: unexpected argument: ${a}`);
    else task = a;
  }
  return { task, steps, view };
}

export interface MonitorRun {
  readonly args: readonly string[];
  /** The project, its root the main checkout of the clone; asked for once the arguments are known to be right. */
  readonly project: () => Promise<JigCtx>;
  readonly io: Io;
  readonly stdoutTerminal: boolean;
  /** Opens the terminal's other screen; undefined where standard output is no terminal. */
  readonly screen: (() => Screen | undefined) | undefined;
  /** Seams for tests: what the collector asks of the machine. */
  readonly seams?: Pick<MonitorOpts, "busyIo" | "cpu">;
}

export async function runMonitor(r: MonitorRun): Promise<number> {
  const args = parseArgs(r.args);
  const ctx = await r.project();
  if (args.task !== undefined) requireTask(ctx, args.task, "monitor");
  const out = new Out(ctx.env, r.stdoutTerminal);
  // A setting that is no such number of steps reads as the default, as other settings of this kind do.
  const set = cfg(ctx, ctx.keys, "monitor.steps", "10");
  const steps = Number(args.steps ?? (validSteps(set) ? set : "10"));
  const collector = new Collector(ctx, { task: args.task, steps, ...r.seams });
  await waitSeconds(FIRST);
  // The first look comes before the screen: what cannot be shown at all is said on the terminal itself.
  let shot = await collector.look();

  // A dumb terminal has no other screen, and JIG_TERMINAL=0 asks for what a pipe gets.
  const screen = out.terminal && (ctx.env["TERM"] ?? "") !== "dumb" ? r.screen?.() : undefined;
  if (screen === undefined) {
    const { lines } = picture(shot, { view: args.view, width: PRINT, height: undefined, colour: out.color, utf8: out.utf8 });
    r.io.out(lines.map((l) => `${paint(l, out.color)}\n`).join(""));
    return 0;
  }

  let view = args.view;
  let hits: readonly Hit[] = [];
  const draw = (): void => {
    const { columns, rows } = screen.size();
    // The last column stays empty: a character in it leaves some terminals about to begin a new line.
    const p = picture(shot, { view, width: Math.min(WIDEST, columns - 1), height: rows, colour: out.color, utf8: out.utf8 });
    hits = p.hits;
    screen.draw(p.lines.map((l) => paint(l, out.color)));
  };
  const undoStop = onStop(() => {
    screen.close();
    return Promise.resolve();
  });
  try {
    let due = Date.now() + EVERY * 1000;
    for (;;) {
      draw();
      const press = pressed(await screen.wait(Math.max(0, (due - Date.now()) / 1000)), hits);
      if (press === "quit") return 0;
      if (press !== undefined) view = press;
      // A key or a new size draws what is known; only the time asks for more.
      if (Date.now() < due) continue;
      shot = await collector.look();
      due = Date.now() + EVERY * 1000;
    }
  } finally {
    screen.close();
    undoStop();
  }
}

/** What an event of the screen asks for: Ctrl-C and `q` close it, a key or a click on a button does what the button says. */
function pressed(e: ScreenEvent, hits: readonly Hit[]): Press | undefined {
  if (e.kind === "key") return e.key === "\u0003" ? "quit" : pressOf(e.key);
  if (e.kind === "click") return pressAt(hits, e.line, e.column);
  return undefined;
}
