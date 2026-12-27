// Text measured in the columns of a terminal. A line of the screen is a list of runs of text, each with a look; it is measured, cut
// and filled before it is painted, so colour never counts as width and never decides where a line ends.

/** How a run of text looks. `now` is the one accent: what is current. */
export type Look = "plain" | "strong" | "faint" | "now";

export interface Run {
  readonly text: string;
  readonly look: Look;
}

export type Line = readonly Run[];

export const run = (text: string, look: Look = "plain"): Run => ({ text, look });

/** The blocks of East Asian wide characters: two columns each. Emoji shown as pictures are told by their Unicode property. */
const WIDE: ReadonlyArray<readonly [number, number]> = [
  [0x1100, 0x115f],
  [0x2e80, 0x303e],
  [0x3041, 0x33ff],
  [0x3400, 0x4dbf],
  [0x4e00, 0xa4cf],
  [0xa960, 0xa97f],
  [0xac00, 0xd7a3],
  [0xf900, 0xfaff],
  [0xfe30, 0xfe6f],
  [0xff01, 0xff60],
  [0xffe0, 0xffe6],
  [0x20000, 0x3fffd],
];

/** The widths found so far: a picture asks for the same few characters thousands of times. */
const widths = new Map<string, number>();

/** The columns of one character: 0 for a mark that sits on the one before it, 2 for a wide one. */
export function charWidth(c: string): number {
  const p = c.codePointAt(0) as number;
  if (p < 0x300) return 1;
  const width = widths.get(c) ?? widthAt(c, p);
  widths.set(c, width);
  return width;
}

function widthAt(c: string, p: number): number {
  if (/^[\p{M}\p{Cf}]$/u.test(c)) return 0;
  if (/^\p{Emoji_Presentation}$/u.test(c)) return 2;
  return WIDE.some(([a, b]) => p >= a && p <= b) ? 2 : 1;
}

export function widthOf(text: string): number {
  let n = 0;
  for (const c of text) n += charWidth(c);
  return n;
}

export const lineWidth = (line: Line): number => line.reduce((n, r) => n + widthOf(r.text), 0);

/** The text in at most `width` columns: whole when it fits, else cut with `mark` (one column) at its end. */
export function clip(text: string, width: number, mark: string): string {
  if (width <= 0) return "";
  if (widthOf(text) <= width) return text;
  let out = "";
  let n = 0;
  for (const c of text) {
    const w = charWidth(c);
    if (n + w > width - 1) break;
    out += c;
    n += w;
  }
  return `${out}${mark}`;
}

/** The text in exactly `width` columns: cut when longer, filled with blanks when shorter. */
export function fit(text: string, width: number, mark: string): string {
  const t = clip(text, width, mark);
  return t + " ".repeat(Math.max(0, width - widthOf(t)));
}

/** The line in exactly `width` columns: the run that crosses the edge is cut, the ones after it are dropped. */
export function fitLine(line: Line, width: number, mark: string): Line {
  const out: Run[] = [];
  let left = width;
  for (const [i, r] of line.entries()) {
    const w = widthOf(r.text);
    const rest = line.slice(i + 1).some((x) => x.text !== "");
    if (w < left || (w === left && !rest)) {
      out.push(r);
      left -= w;
      continue;
    }
    const cut = w > left ? clip(r.text, left, mark) : clip(`${r.text} `, left, mark);
    out.push({ text: cut, look: r.look });
    left -= widthOf(cut);
    break;
  }
  if (left > 0) out.push(run(" ".repeat(left)));
  return out;
}

/** The accent: the terminal's own cyan, so that a person's theme colours this screen as it does everything else. */
const ACCENT = "1;36";
const CODES: Readonly<Record<Exclude<Look, "plain">, string>> = { strong: "1", faint: "2", now: ACCENT };

/** The line as it is written to the terminal: with colour, or its text alone. */
export function paint(line: Line, colour: boolean): string {
  return line.map((r) => (r.look === "plain" || !colour || r.text === "" ? r.text : `\u001b[${CODES[r.look]}m${r.text}\u001b[0m`)).join("");
}
