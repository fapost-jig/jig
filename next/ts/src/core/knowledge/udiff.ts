// `diff -u --label <a> --label <b> <old> <new>`: the unified diff `knowledge sources --diff` prints, written here since
// the port starts no program but git. A shortest edit script (Myers), deletions before insertions within a change, three
// lines of context, hunks closer than twice that merged, `\ No newline at end of file` after a last line without one.

interface Line {
  readonly text: string;
  /** Whether a newline ended it in the file. */
  readonly nl: boolean;
}

function lines(s: string): Line[] {
  if (s === "") return [];
  const parts = s.split("\n");
  const out: Line[] = parts.slice(0, -1).map((text) => ({ text, nl: true }));
  const last = parts[parts.length - 1] as string;
  if (last !== "") out.push({ text: last, nl: false });
  return out;
}

const same = (a: Line, b: Line): boolean => a.text === b.text && a.nl === b.nl;

type Op = "=" | "-" | "+";

/** The edit script from `a` to `b`, one op per line, by Myers' greedy algorithm with its trace walked back. */
function script(a: readonly Line[], b: readonly Line[]): Op[] {
  const n = a.length;
  const m = b.length;
  const max = n + m;
  const off = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= max && found < 0; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (k === -d || (k !== d && (v[off + k - 1] as number) < (v[off + k + 1] as number))) x = v[off + k + 1] as number;
      else x = (v[off + k - 1] as number) + 1;
      let y = x - k;
      while (x < n && y < m && same(a[x] as Line, b[y] as Line)) {
        x++;
        y++;
      }
      v[off + k] = x;
      if (x >= n && y >= m) {
        found = d;
        break;
      }
    }
  }
  const ops: Op[] = [];
  let x = n;
  let y = m;
  for (let d = found; d > 0; d--) {
    const pv = trace[d] as Int32Array;
    const k = x - y;
    const down = k === -d || (k !== d && (pv[off + k - 1] as number) < (pv[off + k + 1] as number));
    const pk = down ? k + 1 : k - 1;
    const px = pv[off + pk] as number;
    const py = px - pk;
    while (x > px + (down ? 0 : 1) && y > py + (down ? 1 : 0)) {
      ops.push("=");
      x--;
      y--;
    }
    if (down) {
      ops.push("+");
      y--;
    } else {
      ops.push("-");
      x--;
    }
  }
  while (x > 0 && y > 0) {
    ops.push("=");
    x--;
    y--;
  }
  ops.reverse();
  // Within each run of changes, deletions first.
  const out: Op[] = [];
  for (let i = 0; i < ops.length; ) {
    if (ops[i] === "=") {
      out.push("=");
      i++;
      continue;
    }
    let del = 0;
    let ins = 0;
    while (i < ops.length && ops[i] !== "=") {
      if (ops[i] === "-") del++;
      else ins++;
      i++;
    }
    for (let j = 0; j < del; j++) out.push("-");
    for (let j = 0; j < ins; j++) out.push("+");
  }
  return out;
}

function range(start: number, count: number): string {
  if (count === 1) return String(start);
  return `${count === 0 ? start - 1 : start},${count}`;
}

/** The unified diff of `oldText` against `newText` under the two labels; empty when they are equal. */
export function unifiedDiff(oldText: string, newText: string, oldLabel: string, newLabel: string, context = 3): string {
  if (oldText === newText) return "";
  if (oldText.includes("\0") || newText.includes("\0")) return `Binary files ${oldLabel} and ${newLabel} differ\n`;
  const a = lines(oldText);
  const b = lines(newText);
  const ops = script(a, b);
  // Positions of each op in a and b.
  const ai: number[] = [];
  const bi: number[] = [];
  let x = 0;
  let y = 0;
  for (const op of ops) {
    ai.push(x);
    bi.push(y);
    if (op !== "+") x++;
    if (op !== "-") y++;
  }
  const changed = ops.map((op, i) => (op === "=" ? -1 : i)).filter((i) => i >= 0);
  let text = `--- ${oldLabel}\n+++ ${newLabel}\n`;
  let h = 0;
  while (h < changed.length) {
    let first = changed[h] as number;
    let last = first;
    h++;
    while (h < changed.length && (changed[h] as number) - last <= 2 * context + 1) {
      last = changed[h] as number;
      h++;
    }
    const from = Math.max(0, first - context);
    const to = Math.min(ops.length - 1, last + context);
    first = from;
    let ac = 0;
    let bc = 0;
    let body = "";
    for (let i = from; i <= to; i++) {
      const op = ops[i] as Op;
      const line = op === "+" ? (b[bi[i] as number] as Line) : (a[ai[i] as number] as Line);
      body += `${op === "=" ? " " : op}${line.text}\n`;
      if (!line.nl) body += "\\ No newline at end of file\n";
      if (op !== "+") ac++;
      if (op !== "-") bc++;
    }
    text += `@@ -${range((ai[first] as number) + 1, ac)} +${range((bi[first] as number) + 1, bc)} @@\n${body}`;
  }
  return text;
}
