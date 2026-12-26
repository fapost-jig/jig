// The blocks of a report read at a terminal or by a pipe (scripts/lib/output.sh, adr-20261005-output-is-decorated-only-on-
// a-terminal): the plain form prints exactly the bytes a pipe always got; the terminal form may group and reorder (the
// command's own decision, asked through `terminal`) and adds colour unless NO_COLOR is set or TERM is dumb. The blocks
// `jig doctor` draws (a status line, its detail, a group, a gap and the summary) and the sections a report too long to
// read as one list is drawn in (`jig status`): a heading, a titled rule, rows of aligned columns within WIDTH columns.

import type { Env } from "./clock.ts";

const RESET = "\x1b[0m";
const BOLD = "\x1b[1m";
const DIM = "\x1b[2m";
const CYAN_BOLD = "\x1b[1;36m";
const LEVEL_COLOR: Readonly<Record<string, string>> = { ok: "\x1b[32m", warn: "\x1b[33m", fail: "\x1b[1;31m", ask: "\x1b[36m" };
/** The width the level word is padded to: the widest word plus one space. */
const PAD = "      ";

/**
 * `OUT_WIDTH`: the width a section is drawn to, the terminal every report is read in at its narrowest. Fixed, not
 * measured, as bash has it.
 */
export const WIDTH = 80;

export class Out {
  /** `out_terminal`: the report is read at a terminal. */
  readonly terminal: boolean;
  /** Colour can be used: a terminal, no NO_COLOR, and TERM is not dumb. */
  readonly color: boolean;
  /** A UTF-8 locale at a terminal: the marks are UTF-8, and a width counts characters rather than bytes. */
  readonly utf8: boolean;
  /** The rule under a section's title (private, `section` draws it). */
  private readonly rule: string;
  /** `OUT_SEP`: the separator between the items of one row. */
  readonly sep: string;
  /** `OUT_MARK`: the mark of a row that is a remark rather than an item. */
  readonly mark: string;
  /** `OUT_MORE`: "more". */
  readonly more: string;
  /** `OUT_TREE` and `OUT_TREE_LAST`: the branches of a tree. */
  readonly tree: string;
  readonly treeLast: string;

  /**
   * `out_init`: JIG_TERMINAL=1 treats stdout as a terminal, 0 never does, anything else asks whether it is one
   * (`stdoutTerminal`).
   */
  constructor(env: Env, stdoutTerminal: boolean) {
    const forced = env["JIG_TERMINAL"] ?? "";
    this.terminal = forced === "1" ? true : forced === "0" ? false : stdoutTerminal;
    this.color = this.terminal && (env["NO_COLOR"] ?? "") === "" && (env["TERM"] ?? "") !== "dumb";
    // The locale decides the marks, as the C library reads it: the first of LC_ALL, LC_CTYPE and LANG that is set. Only
    // a terminal gets anything but ASCII. Bash also asks whether its shell could take that locale; the port cannot,
    // and draws UTF-8 for a UTF-8 locale the system lacks (future: such a locale on a terminal).
    const locale = nonEmpty(env["LC_ALL"]) ?? nonEmpty(env["LC_CTYPE"]) ?? env["LANG"] ?? "";
    this.utf8 = this.terminal && /utf-?8/i.test(locale);
    if (this.utf8) {
      this.rule = "\u2500";
      this.sep = " \u00b7 ";
      this.mark = "\u00b7";
      this.more = "\u2026";
      this.tree = "\u251c\u2500";
      this.treeLast = "\u2514\u2500";
    } else {
      this.rule = "-";
      this.sep = " | ";
      this.mark = ".";
      this.more = "...";
      this.tree = "|-";
      this.treeLast = "`-";
    }
  }

  /** `out_status <level> <text>`: the level word padded to six columns, then the text. */
  status(level: string, text: string): string {
    if (this.color) return `${LEVEL_COLOR[level] ?? ""}${level}${RESET}${PAD.slice(level.length)}${text}\n`;
    return `${level.padEnd(6)}${text}\n`;
  }

  /** `out_detail <label> <text>`: a line under the status line above it: "      fix: <what to do>", the colon bold too. */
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

  // --- sections (a report read by section: jig status) --------------------------------------------------------------

  /**
   * `_out_len`: the number of characters in `text` as the locale counts them (bash's `${#var}`): characters in a UTF-8
   * locale, bytes otherwise.
   */
  len(text: string): number {
    return this.utf8 ? [...text].length : Buffer.byteLength(text, "utf8");
  }

  /** `_out_style`: the SGR prefix of a cell style, empty for plain or without colour. */
  private style(style: string): string {
    if (!this.color) return "";
    switch (style) {
      case "bold":
        return BOLD;
      case "dim":
        return DIM;
      case "title":
        return CYAN_BOLD;
      default:
        return LEVEL_COLOR[style] ?? "";
    }
  }

  /** `out_join <item>...`: the items in one line, separated by the section separator. */
  join(...items: readonly string[]): string {
    return items.join(this.sep);
  }

  /**
   * `out_heading <text> <level> <verdict>`: the first line of a sectioned report, `verdict` coloured by `level` on the
   * right edge of the section width, or two spaces after a `text` too long for that.
   */
  heading(text: string, level: string, verdict: string): string {
    let pad = WIDTH - this.len(text + verdict);
    if (pad < 2) pad = 2;
    const sgr = this.style(level);
    return `${text}${" ".repeat(pad)}${sgr}${verdict}${sgr !== "" ? RESET : ""}\n`;
  }

  /** `out_section <title> [<counts>]`: a blank line, then the title on a rule drawn to the section width. */
  section(title: string, counts = ""): string {
    let text = `${this.rule}${this.rule} ${title}`;
    if (counts !== "") text += `  (${counts})`;
    let n = WIDTH - this.len(`${text} `);
    if (n < 3) n = 3;
    const fill = this.rule.repeat(n);
    const [t, d, r] = this.color ? [CYAN_BOLD, DIM, RESET] : ["", "", ""];
    let s = `\n${d}${this.rule}${this.rule}${r} ${t}${title}${r}`;
    if (counts !== "") s += `  (${counts})`;
    return `${s} ${d}${fill}${r}\n`;
  }

  /**
   * `out_row <style> <width> <text> ...`: one row of a section, indented by two spaces, each cell in its style and padded
   * to its width, the last never padded. A text as wide as its cell or wider is followed by one space; nothing trails
   * the last text.
   */
  row(...cells: ReadonlyArray<readonly [style: string, width: number, text: string]>): string {
    let line = "  ";
    let owed = "";
    for (let i = 0; i < cells.length; i++) {
      const [style, width, text] = cells[i] as readonly [string, number, string];
      if (text !== "") {
        const sgr = this.style(style);
        line += `${owed}${sgr}${text}${sgr !== "" ? RESET : ""}`;
        owed = "";
      }
      if (i === cells.length - 1) break;
      let pad = width - this.len(text);
      if (text !== "" && pad < 1) pad = 1;
      if (pad > 0) owed += " ".repeat(pad);
    }
    return `${line}\n`;
  }
}

function nonEmpty(v: string | undefined): string | undefined {
  return v === undefined || v === "" ? undefined : v;
}
