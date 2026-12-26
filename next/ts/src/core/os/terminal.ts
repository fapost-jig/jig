// The terminal. Standard input as one (`notify setup`): whether it is one, and one line read from it, shown or hidden; a hidden
// read turns the terminal's echo off (raw mode) and always puts it back. And a screen of its own on the terminal (`jig monitor`),
// which is drawn over and over and leaves the terminal as it found it. The only importer of node:tty.

import tty from "node:tty";

import { moved } from "./generation.ts";

export type Answer = { readonly kind: "line"; readonly text: string } | { readonly kind: "end"; readonly text: string } | { readonly kind: "timeout" };

export interface Terminal {
  /** One line from the terminal, without its line break; `end` when input ended (a last line without one counts). */
  readLine(hidden: boolean, seconds: number): Promise<Answer>;
}

/** The process's stdin as a terminal, or undefined when it is not one (`[ -t 0 ]`). */
export function stdinTerminal(): Terminal | undefined {
  if (!tty.isatty(0)) return undefined;
  // While a person types, their own git may change a repository: no remembered answer outlives the wait (core/exec.ts).
  return { readLine: (hidden, seconds) => readFromStdin(hidden, seconds).finally(moved) };
}

function readFromStdin(hidden: boolean, seconds: number): Promise<Answer> {
  const input = process.stdin as tty.ReadStream;
  return new Promise<Answer>((resolve) => {
    let buf = "";
    let done = false;
    const raw = hidden && typeof input.setRawMode === "function";
    const finish = (a: Answer): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      input.off("data", onData);
      input.off("end", onEnd);
      if (raw) {
        try {
          input.setRawMode(false);
        } catch {
          // the terminal is gone
        }
      }
      input.pause();
      resolve(a);
    };
    const onData = (chunk: Buffer | string): void => {
      for (const ch of chunk.toString()) {
        if (ch === "\n" || (raw && ch === "\r")) return finish({ kind: "line", text: buf });
        // Ctrl-C and Ctrl-D in raw mode: what the terminal would have done.
        if (raw && ch === "\u0003") {
          finish({ kind: "end", text: "" });
          process.kill(process.pid, "SIGINT");
          return;
        }
        if (raw && ch === "\u0004") return finish({ kind: "end", text: buf });
        if (raw && (ch === "\u007f" || ch === "\b")) {
          buf = [...buf].slice(0, -1).join("");
          continue;
        }
        buf += ch;
      }
    };
    const onEnd = (): void => finish({ kind: "end", text: buf });
    const timer = setTimeout(() => finish({ kind: "timeout" }), seconds * 1000);
    if (raw) input.setRawMode(true);
    input.setEncoding("utf8");
    input.on("data", onData);
    input.on("end", onEnd);
    input.resume();
  });
}

/** What ended a wait of a screen: its time, a new size of the window, a key, or a click at a line and a column counted from 1. */
export type ScreenEvent =
  | { readonly kind: "time" }
  | { readonly kind: "resize" }
  | { readonly kind: "key"; readonly key: string }
  | { readonly kind: "click"; readonly line: number; readonly column: number };

export interface Screen {
  size(): { readonly columns: number; readonly rows: number };
  /** Draws the lines from the top, in one write; what was there before is overwritten in place, never cleared first. */
  draw(lines: readonly string[]): void;
  /** Waits for `seconds`, or for less when something happens first. What happened while nobody waited is given at once. */
  wait(seconds: number): Promise<ScreenEvent>;
  /** Gives the terminal back as it was: its own screen, its cursor, its mouse and its keys. A second call does nothing. */
  close(): void;
}

/** The parts of a terminal a screen uses; the process's own, or a test's. */
export interface ScreenStreams {
  readonly output: { readonly columns?: number; readonly rows?: number; write(text: string): unknown; on(event: "resize", f: () => void): unknown; off(event: "resize", f: () => void): unknown };
  /** Undefined when standard input is no terminal: then there are no keys and no mouse, and Ctrl-C is the shell's. */
  readonly input: { setRawMode(on: boolean): unknown; on(event: "data", f: (chunk: Buffer | string) => void): unknown; off(event: "data", f: (chunk: Buffer | string) => void): unknown; resume(): unknown; pause(): unknown } | undefined;
}

/** The terminal's other screen without a cursor, and its mouse told as `ESC [ < button ; column ; line M`, with `m` for a release; then both as they were. */
const OPEN = "\u001b[?1049h\u001b[?25l\u001b[2J";
const MOUSE_ON = "\u001b[?1000h\u001b[?1006h";
const SHUT = "\u001b[?1006l\u001b[?1000l\u001b[0m\u001b[?25h\u001b[?1049l";

/** Opens a screen on the process's terminal, or undefined when standard output is none. */
export function stdoutScreen(): Screen | undefined {
  if (process.stdout.isTTY !== true) return undefined;
  const screen = openScreen({ output: process.stdout, input: tty.isatty(0) ? (process.stdin as tty.ReadStream) : undefined });
  // However the process ends, an error nobody caught included, the terminal is given back.
  process.once("exit", () => screen.close());
  return screen;
}

export function openScreen({ output, input }: ScreenStreams): Screen {
  const waiting: ScreenEvent[] = [];
  let wake: (() => void) | undefined;
  let rest = "";
  let shut = false;
  let clear = false;
  const happened = (e: ScreenEvent): void => {
    waiting.push(e);
    wake?.();
  };
  const onResize = (): void => {
    clear = true;
    happened({ kind: "resize" });
  };
  const onData = (chunk: Buffer | string): void => {
    const got = readKeys(rest + chunk.toString());
    rest = got.rest;
    got.events.forEach(happened);
  };
  output.on("resize", onResize);
  output.write(OPEN);
  if (input !== undefined) {
    input.setRawMode(true);
    input.on("data", onData);
    input.resume();
    output.write(MOUSE_ON);
  }
  return {
    size: () => ({ columns: output.columns ?? 80, rows: output.rows ?? 24 }),
    draw: (lines) => {
      if (shut) return;
      // Lines drawn for another width leave their ends behind: after a new size the window is emptied once.
      output.write(`${clear ? "\u001b[2J" : ""}\u001b[H${lines.map((l) => `${l}\u001b[K`).join("\r\n")}\u001b[J`);
      clear = false;
    },
    wait: async (seconds) => {
      if (waiting.length === 0) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, seconds * 1000);
          wake = () => {
            clearTimeout(timer);
            resolve();
          };
        });
        wake = undefined;
      }
      // While this process waited, somebody's git may have changed a repository: no remembered answer outlives the wait (core/exec.ts).
      moved();
      return waiting.shift() ?? { kind: "time" };
    },
    close: () => {
      if (shut) return;
      shut = true;
      output.off("resize", onResize);
      if (input !== undefined) {
        input.off("data", onData);
        try {
          input.setRawMode(false);
        } catch {
          // the terminal is gone
        }
        input.pause();
      }
      output.write(SHUT);
    },
  };
}

/** The keys and clicks in what a terminal in raw mode sent; `rest` is a sequence whose end has not come yet. */
export function readKeys(text: string): { events: ScreenEvent[]; rest: string } {
  const events: ScreenEvent[] = [];
  let i = 0;
  while (i < text.length) {
    if (text[i] !== "\u001b") {
      const key = String.fromCodePoint(text.codePointAt(i) as number);
      events.push({ kind: "key", key });
      i += key.length;
      continue;
    }
    const from = text.slice(i);
    // A click is the release of the left button, the last thing the mouse sends of it: a screen that closed on the press would leave the
    // release to the shell, which prints it. The press, the other buttons and the wheel are nothing to a screen.
    const mouse = /^\u001b\[<([0-9]+);([0-9]+);([0-9]+)([Mm])/.exec(from);
    if (mouse !== null) {
      if (mouse[1] === "0" && mouse[4] === "m") events.push({ kind: "click", line: Number(mouse[3]), column: Number(mouse[2]) });
      i += mouse[0].length;
      continue;
    }
    // The old form of a mouse report: three bytes after its head. Any other sequence (an arrow, a function key) is passed over.
    const other = /^\u001b(?:\[M[\s\S]{3}|\[(?!M)[0-?]*[ -/]*[@-~]|O[\s\S])/.exec(from);
    if (other !== null) {
      i += other[0].length;
      continue;
    }
    if (/^\u001b(?:$|O$|\[M[\s\S]{0,2}$|\[[0-?]*[ -/]*$)/.test(from)) return { events, rest: from };
    // Escape and then a key: the key alone.
    i += 1;
  }
  return { events, rest: "" };
}
