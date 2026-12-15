// The roadmap as arrays, for the line arithmetic of `jig spec item` and `jig spec drop --revision` (scripts/lib/spec.sh:
// _spec_map_load, _spec_map_find, _spec_map_phase, _spec_map_place, _spec_map_splice, _spec_text_id). Every text is a byte
// string; every line number counts from 1, as awk's NR does.

import { JigError } from "../errors.ts";
import { itemHandles, phaseCounts } from "./roadmap.ts";

export interface MapItem {
  /** Its handle, `i-<12 hex>`. */
  readonly id: string;
  readonly first: number;
  readonly last: number;
  /** The index of its section. */
  readonly sec: number;
  readonly checked: boolean;
  readonly task: string;
  readonly fog: boolean;
  readonly text: string;
}

export interface MapSection {
  /** The phase number as written, or "-". */
  readonly phase: string;
  readonly head: number;
  readonly last: number;
}

export interface RoadmapMap {
  readonly items: readonly MapItem[];
  readonly sections: readonly MapSection[];
}

/** `_spec_map_load`: the items and sections of a roadmap, from the one reader of the grammar. */
export function mapLoad(text: string): RoadmapMap {
  const rows = phaseCounts(text, new Set(), true);
  const handles = itemHandles(rows);
  const items: MapItem[] = [];
  const sections: MapSection[] = [];
  let k = 0;
  let head = 0;
  let last = 0;
  for (const r of rows) {
    if (r.kind === "item") {
      items.push({ id: handles[k++] as string, first: r.first, last: r.last, sec: sections.length, checked: r.checked, task: r.task, fog: r.fog, text: r.text });
    } else if (r.kind === "section") {
      head = r.head;
      last = r.last;
    } else {
      sections.push({ phase: r.phase, head, last });
    }
  }
  return { items, sections };
}

/** `_spec_text_id`: the handle a text would have, as the first of its text. */
export function textId(text: string): string {
  return itemHandles([{ kind: "item", checked: false, done: false, task: "", fog: false, first: 0, last: 0, text }])[0] as string;
}

/** `_spec_map_find <handle>`: its index, or refused (`not-found`). */
export function mapFind(m: RoadmapMap, handle: string, spec: string, branch: string): number {
  const i = m.items.findIndex((it) => it.id === handle);
  if (i < 0) throw new JigError("not-found", `spec item: no item ${handle} in the roadmap of ${spec} on ${branch}; read it again`);
  return i;
}

/** `_spec_map_phase <phase>`: the index of that phase's section, or refused (`not-found`). */
export function mapPhase(m: RoadmapMap, phase: string, spec: string): number {
  const i = m.sections.findIndex((s) => s.phase === phase);
  if (i < 0) throw new JigError("not-found", `spec item: the roadmap of ${spec} has no phase ${phase}`);
  return i;
}

export interface Place {
  /** The line the block goes after (0: at the top of the file). */
  readonly at: number;
  readonly pre: boolean;
  readonly post: boolean;
}

const RE_NONBLANK = new RegExp(`[^ \\t\\n\\v\\f\\r]`);

/**
 * `_spec_map_place <section> <top|bottom> <skip-index> <file>`: where a block goes. A section with no other item takes it
 * after its last line that is not blank, with a blank line before and, when a line follows, after; the one item of its
 * own section stays where it stands, so a move that changes nothing writes nothing.
 */
export function mapPlace(m: RoadmapMap, sec: number, how: "top" | "bottom", skip: number, lines: readonly string[]): Place {
  let first = -1;
  let last = -1;
  m.items.forEach((it, i) => {
    if (it.sec === sec && i !== skip) {
      if (first < 0) first = i;
      last = i;
    }
  });
  if (first >= 0) {
    const at = how === "top" ? (m.items[first] as MapItem).first - 1 : (m.items[last] as MapItem).last;
    return { at, pre: false, post: false };
  }
  if (skip >= 0 && (m.items[skip] as MapItem).sec === sec) return { at: (m.items[skip] as MapItem).first - 1, pre: false, post: false };
  const s = m.sections[sec] as MapSection;
  let at = 0;
  for (let nr = 1; nr <= lines.length; nr++) {
    if (nr >= s.head && nr <= s.last && RE_NONBLANK.test(lines[nr - 1] as string)) at = nr;
  }
  const next = lines[at] ?? "";
  return { at, pre: true, post: RE_NONBLANK.test(next) };
}

/**
 * `_spec_map_splice <file> <at> <pre> <post> <first> <last> <block>`: the lines with <first>..<last> taken out (0 0 for
 * none) and <block> put after line <at>, by the old numbering.
 */
export function mapSplice(lines: readonly string[], at: number, pre: boolean, post: boolean, first: number, last: number, block: string): string {
  const out: string[] = [];
  const put = (): void => {
    if (pre) out.push("");
    out.push(block);
    if (post) out.push("");
  };
  if (at === 0) put();
  lines.forEach((line, i) => {
    const nr = i + 1;
    if (first === 0 || nr < first || nr > last) out.push(line);
    if (nr === at) put();
  });
  return out.length === 0 ? "" : `${out.join("\n")}\n`;
}
