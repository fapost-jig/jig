// Standard input as a terminal (`notify setup`): whether it is one, and one line read from it, shown or hidden. The only
// importer of node:tty. A hidden read turns the terminal's echo off (raw mode) and always puts it back.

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
