// The decisions of a spec that differ from what was asked for (schemas/spec.md): an item of spec.md that opens with
// `Differs from the request:`. A finished epic's spec is gone from the checkout, so whoever writes the pull request's text
// reads it from git: `jig spec ship`, `jig task ship` of the finishing task and `jig task promote` add each marked
// decision the text does not hold yet. `jig spec epic --finish` prints them.

import type { JigCtx } from "../context.ts";
import { git, text } from "../exec.ts";
import { isAncestor, showPath } from "./git.ts";
import { textOf } from "./out.ts";
import { AI_DIR } from "./project.ts";
import { HEADING_LINE } from "./roadmap.ts";

export const DIFFERS_HEADING = "Decisions that differ from the request:";

const ITEM = /^[ \t]*(?:[-*+]|\d+[.)])(?:[ \t]+|$)/;
const MARK = /^[ \t]*[-*][ \t]+(\*\*)?differs from the request(:\*\*|\*\*:|:)[ \t]*/i;

/** The marked decisions of a spec.md, each one line of text without its marker. */
export function differing(spec: string): string[] {
  const lines = spec.split("\n").map((l) => l.replace(/\r+$/, ""));
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = MARK.exec(lines[i] as string);
    if (m === null) continue;
    const parts = [(lines[i] as string).slice(m[0].length)];
    while (i + 1 < lines.length) {
      const next = lines[i + 1] as string;
      if (next.trim() === "" || HEADING_LINE.test(next.trimStart()) || ITEM.test(next)) break;
      parts.push(next);
      i++;
    }
    let item = parts.map((p) => p.trim()).filter((p) => p !== "").join(" ");
    // Bold opened before the marker and closed only at the item's end.
    if (m[1] !== undefined && m[2] === ":") item = item.replace(/\*\*$/, "");
    // The template's own line is not a decision.
    if (item !== "" && !item.startsWith("<decision>")) out.push(item);
  }
  return out;
}

/** The block that adds to <body> each of <lines> it does not hold as a line of its own yet; "" when it holds all. */
export function differsTail(lines: readonly string[], body: string): string {
  const held = new Set(body.split("\n").map((l) => l.trimEnd()));
  const missing = [...new Set(lines)].map((l) => `- ${l}`).filter((l) => !held.has(l.trimEnd()));
  return missing.length === 0 ? "" : `${body === "" || body.endsWith("\n") ? "" : "\n"}\n${DIFFERS_HEADING}\n${missing.map((l) => `${l}\n`).join("")}`;
}

/** The number of decisions a `differsTail` block names. */
export function differsNamed(tail: string): number {
  return tail.split("\n").filter((l) => l.startsWith("- ")).length;
}

/**
 * Where the spec <id> is read from, seen from the commit <from>: <from> itself while it has the spec, else the parent of
 * the commit that removed it; "" where git's history has neither (a shallow clone).
 */
export async function removedRef(ctx: JigCtx, id: string, from: string): Promise<string> {
  const roadmap = `${AI_DIR}/specs/${id}/roadmap.md`;
  if ((await git(ctx, ctx.root, ["cat-file", "-e", `${from}:${roadmap}`])).code === 0) return from;
  const deleted = async (how: readonly string[]): Promise<string> => {
    const r = await git(ctx, ctx.root, ["log", "-1", ...how, "--diff-filter=D", "--format=%H", from, "--", roadmap]);
    return r.code === 0 ? (text(r.stdout).split("\n")[0] ?? "") : "";
  };
  // With merges compared to their first parent, a removal made inside a merge commit is seen too.
  const merged = await deleted(["--diff-merges=first-parent", "-s"]);
  const own = await deleted([]);
  if (merged === "") return own === "" ? "" : `${own}^`;
  // A removal a merge brought in from a side branch: the commit that made it holds that branch's last word.
  if (own !== "" && own !== merged && (await isAncestor(ctx, own, merged)) && !(await isAncestor(ctx, own, `${merged}^`))) return `${own}^`;
  return `${merged}^`;
}

/** The marked decisions of the spec <id> as the commit <ref> has it; [] without a spec.md. */
export async function differingAt(ctx: JigCtx, ref: string, id: string): Promise<string[]> {
  const t = await showPath(ctx, ref, `${AI_DIR}/specs/${id}/spec.md`);
  return t === undefined ? [] : differing(textOf(t));
}

/** The marked decisions of the spec <id>, removed or not, seen from <from>; undefined where git has no such spec. */
export async function removedDiffering(ctx: JigCtx, id: string, from: string): Promise<string[] | undefined> {
  const ref = await removedRef(ctx, id, from);
  return ref === "" ? undefined : differingAt(ctx, ref, id);
}
