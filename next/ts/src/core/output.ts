// The blocks of a report read at a terminal or by a pipe (scripts/lib/output.sh, adr-20261005-output-is-decorated-only-on-
// a-terminal): the plain form prints exactly the bytes a pipe always got; the terminal form may group and reorder (the
// command's own decision, asked through `terminal`) and adds colour unless NO_COLOR is set or TERM is dumb. Only the blocks
// `jig doctor` draws are here: a status line, its detail, a group, a gap and the summary.

import type { Env } from "./clock.ts";

const RESET = "\x1b[0m";
const BOLD = "\x1b[1m";
const LEVEL_COLOR: Readonly<Record<string, string>> = { ok: "\x1b[32m", warn: "\x1b[33m", fail: "\x1b[1;31m", ask: "\x1b[36m" };
/** The width the level word is padded to: the widest word plus one space. */
const PAD = "      ";

export class Out {
  /** `out_terminal`: the report is read at a terminal. */
  readonly terminal: boolean;
  private readonly color: boolean;

  /**
   * `out_init`: JIG_TERMINAL=1 treats stdout as a terminal, 0 never does, anything else asks whether it is one
   * (`stdoutTerminal`).
   */
  constructor(env: Env, stdoutTerminal: boolean) {
    const forced = env["JIG_TERMINAL"] ?? "";
    this.terminal = forced === "1" ? true : forced === "0" ? false : stdoutTerminal;
    this.color = this.terminal && (env["NO_COLOR"] ?? "") === "" && (env["TERM"] ?? "") !== "dumb";
  }

  /** `out_status <level> <text>`: the level word padded to six columns, then the text. */
  status(level: string, text: string): string {
    if (this.color) return `${LEVEL_COLOR[level] ?? ""}${level}${RESET}${PAD.slice(level.length)}${text}\n`;
    return `${level.padEnd(6)}${text}\n`;
  }

  /** `out_detail <label> <text>`: a line under the status line above it: "      fix: <what to do>". */
  detail(label: string, text: string): string {
    if (this.color) return `${PAD}${BOLD}${label}:${RESET} ${text}\n`;
    return `${PAD}${label}: ${text}\n`;
  }

  /** `out_group <level> <summary> <name>...`: many items of one level said once; nothing for no names. */
  group(level: string, summary: string, names: readonly string[]): string {
    return names.length === 0 ? "" : this.status(level, `${summary}: ${names.join(", ")}`);
  }

  /** `out_gap`. */
  gap(): string {
    return "\n";
  }

  /** `out_summary <text>`: the closing line of a report. */
  summary(text: string): string {
    return this.color ? `${BOLD}${text}${RESET}\n` : `${text}\n`;
  }
}
