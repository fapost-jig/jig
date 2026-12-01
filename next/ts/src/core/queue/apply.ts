// The queue's one writer's rendering, `_queue_apply` of scripts/lib/queue.sh: the queue text with one change applied, in
// canonical order (items by level, the top first, and position; then dependencies, then requests, then the lines of
// other kinds as they were). The refusals the awk names by its exit status are typed results here (3..9).

import { byteCompare } from "../storage/bytes.ts";

/** The version of the format this port reads and writes (`_JIG_QUEUE_FORMAT`). */
export const QUEUE_FORMAT = "1";

/** The distance between two positions the writer leaves (`QUEUE_STEP`). */
export const QUEUE_STEP = 100;

/** awk's `$n + 0`: the leading number of the text, or 0. */
export function awkNumber(s: string): number {
  const m = /^[ \t]*[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/.exec(s);
  return m === null ? 0 : Number(m[0]);
}

/** awk's `printf "%.0f"`: halves go to the even neighbour, and a negative that rounds to nothing keeps its sign. */
export function awkRound(n: number): string {
  let r = Math.round(n);
  if (Math.abs(n % 1) === 0.5) r = 2 * Math.round(n / 2);
  if (r === 0 && (n < 0 || Object.is(n, -0))) return "-0";
  return r.toFixed(0);
}

/** `pnum`: the number a priority sorts by; `-` (none) after every `0`..`5`. */
function priorityNumber(p: string): number {
  return p === "-" ? 6 : awkNumber(p);
}

interface Item {
  ref: string;
  level: string;
  pos: number;
  pri: string;
  alive: boolean;
}

interface Dep {
  sub: string;
  on: string;
  reason: string;
  alive: boolean;
}

interface Request {
  sub: string;
  kind: string;
  at: string;
  reason: string;
  alive: boolean;
}

/** The queue as `_queue_apply` holds it: every item, dependency and request in the order the file had them. */
export interface Queue {
  readonly items: Item[];
  readonly deps: Dep[];
  readonly requests: Request[];
  /** Lines of a kind this writer does not know, kept as they were. */
  readonly other: string[];
}

/** What a change can be (`Q_OP` and the variables that go with it). */
export type QueueOp =
  | { readonly op: "read" }
  | { readonly op: "set"; readonly ref: string; readonly level: string; readonly priority: string }
  | {
      readonly op: "move";
      readonly ref: string;
      readonly level: string;
      readonly place: "top" | "bottom" | "before" | "after";
      readonly anchor: string;
    }
  | { readonly op: "depend"; readonly ref: string; readonly level: string; readonly on: string; readonly reason: string }
  | { readonly op: "undepend"; readonly ref: string; readonly on: string }
  | { readonly op: "remove"; readonly ref: string }
  | { readonly op: "request"; readonly ref: string; readonly kind: string; readonly at: string; readonly reason: string }
  | { readonly op: "cancel"; readonly ref: string; readonly kind: string }
  | { readonly op: "absorb"; readonly ref: string; readonly on: string }
  | { readonly op: "prune"; readonly drop: readonly string[]; readonly met: readonly string[] };

/**
 * Why a change was refused, by the awk's exit status: 3 the anchor is not in the queue, 4 the anchor is on another
 * level, 5 a reference to itself, 6 another format version, 7 a dependency cycle, 8 the item, dependency or request
 * is not in the queue, 9 the request is already there.
 */
export type QueueRefusal = 3 | 4 | 5 | 6 | 7 | 8 | 9;

export type ApplyResult =
  | { readonly kind: "ok"; readonly text: string }
  | { readonly kind: "refused"; readonly status: QueueRefusal };

/** The awk's reading: a queue of another format version is refused (6), everything else is kept. */
export function parseQueue(text: string): Queue | 6 {
  const rows = text === "" ? [] : text.split("\n");
  if (rows[rows.length - 1] === "") rows.pop();
  const items: Item[] = [];
  const deps: Dep[] = [];
  const requests: Request[] = [];
  const other: string[] = [];
  const seenItems = new Set<string>();
  const seenDeps = new Set<string>();
  const seenRequests = new Set<string>();
  for (let n = 0; n < rows.length; n++) {
    const line = rows[n] as string;
    if (n === 0 && line.startsWith("# jig queue ")) {
      const words = line.split(/[ \t\n]+/).filter((w) => w !== "");
      if (words[3] !== QUEUE_FORMAT) return 6;
      continue;
    }
    if (line.startsWith("#") || /^[ \t]*$/.test(line)) continue;
    const f = line.split("\t");
    if (f[0] === "item" && f.length >= 5) {
      if (seenItems.has(f[1] as string)) continue;
      seenItems.add(f[1] as string);
      items.push({ ref: f[1] as string, level: f[2] as string, pos: awkNumber(f[3] as string), pri: f[4] as string, alive: true });
    } else if (f[0] === "dep" && f.length >= 4) {
      const key = `${f[1] as string}\u0000${f[2] as string}`;
      if (seenDeps.has(key)) continue;
      seenDeps.add(key);
      deps.push({ sub: f[1] as string, on: f[2] as string, reason: f[3] as string, alive: true });
    } else if (f[0] === "request" && f.length >= 4) {
      const key = `${f[1] as string}\u0000${f[2] as string}`;
      if (seenRequests.has(key)) continue;
      seenRequests.add(key);
      requests.push({ sub: f[1] as string, kind: f[2] as string, at: f[3] as string, reason: f[4] ?? "", alive: true });
    } else {
      other.push(line);
    }
  }
  return { items, deps, requests, other };
}

/** `before(a, b)`: the top level first, then by level, position and reference. */
function compareItems(a: Item, b: Item): number {
  if (a.level !== b.level) {
    if (a.level === "-") return -1;
    if (b.level === "-") return 1;
    return byteCompare(a.level, b.level);
  }
  if (a.pos !== b.pos) return a.pos < b.pos ? -1 : 1;
  return byteCompare(a.ref, b.ref);
}

function find(q: Queue, ref: string): Item | undefined {
  return q.items.find((i) => i.ref === ref);
}

function maxPos(q: Queue, level: string): number {
  let m = 0;
  for (const i of q.items) if (i.alive && i.level === level && i.pos > m) m = i.pos;
  return m;
}

function add(q: Queue, ref: string, level: string): Item {
  const item: Item = { ref, level, pos: 0, pri: "-", alive: true };
  q.items.push(item);
  item.pos = maxPos(q, level) + QUEUE_STEP;
  return item;
}

/**
 * `place`: item `i` into its level at the place asked, between its neighbours when there is room, otherwise the
 * whole level respaced in this one write.
 */
function place(q: Queue, i: Item, how: "top" | "bottom" | "before" | "after", anchor: string): void {
  const s = q.items.filter((j) => j.alive && j !== i && j.level === i.level).sort(compareItems);
  const m = s.length;
  let k: number;
  if (how === "top") k = 0;
  else if (how === "bottom") k = m;
  else {
    let at = 0;
    const a = find(q, anchor);
    for (at = 1; at <= m; at++) if (s[at - 1] === a) break;
    k = how === "before" ? at - 1 : at;
  }
  const lo = k > 0 ? (s[k - 1] as Item).pos : 0;
  if (k === m) {
    i.pos = lo + QUEUE_STEP;
    return;
  }
  const hi = (s[k] as Item).pos;
  if (hi - lo >= 2) {
    i.pos = lo + Math.trunc((hi - lo) / 2);
    return;
  }
  let t = 0;
  for (let j = 1; j <= m; j++) {
    if (j === k + 1) i.pos = ++t * QUEUE_STEP;
    (s[j - 1] as Item).pos = ++t * QUEUE_STEP;
  }
}

/** `reaches`: whether `to` is reachable from `from` over the live dependencies (`from` itself counts). */
function reaches(q: Queue, from: string, to: string): boolean {
  const stack = [from];
  const seen = new Set<string>();
  while (stack.length > 0) {
    const cur = stack.pop() as string;
    if (cur === to) return true;
    if (seen.has(cur)) continue;
    seen.add(cur);
    for (const d of q.deps) if (d.alive && d.sub === cur) stack.push(d.on);
  }
  return false;
}

/** The last dependency of the pair: the one `didx` points at when a pair was added again after it was dropped. */
function findDep(q: Queue, sub: string, on: string): Dep | undefined {
  return q.deps.findLast((d) => d.sub === sub && d.on === on);
}

function findRequest(q: Queue, sub: string, kind: string): Request | undefined {
  return q.requests.find((r) => r.sub === sub && r.kind === kind);
}

/** Applies one change to the parsed queue in place; the refusal when there is one (the queue is then not to be written). */
export function applyOp(q: Queue, change: QueueOp): QueueRefusal | undefined {
  switch (change.op) {
    case "read":
      return undefined;
    case "set":
    case "move":
    case "depend": {
      const r = change.ref;
      let i = find(q, r);
      let fresh = false;
      if (i !== undefined) {
        if (i.level !== change.level) {
          i.level = change.level;
          i.pos = maxPos(q, change.level) + QUEUE_STEP;
          fresh = change.op === "set";
        }
      } else {
        i = add(q, r, change.level);
        fresh = true;
      }
      if (change.op === "set") {
        // A new item, one that changed its level, or one whose priority changes is placed on its level by priority:
        // right after the last other item whose number is not above its own (`-` is 6), else at the top.
        const oldp = i.pri;
        i.pri = change.priority;
        if (fresh || oldp !== i.pri) {
          let anc: Item | undefined;
          for (const j of q.items) {
            if (j.alive && j !== i && j.level === i.level && priorityNumber(j.pri) <= priorityNumber(i.pri) && (anc === undefined || compareItems(anc, j) < 0)) {
              anc = j;
            }
          }
          if (anc !== undefined) place(q, i, "after", anc.ref);
          else place(q, i, "top", "");
        }
      } else if (change.op === "move") {
        const how = change.place;
        if (how === "before" || how === "after") {
          if (change.anchor === r) return 5;
          const a = find(q, change.anchor);
          if (a === undefined) return 3;
          if (a.level !== i.level) return 4;
        }
        place(q, i, how, change.anchor);
      } else {
        if (change.on === r) return 5;
        if (reaches(q, change.on, r)) return 7;
        const d = findDep(q, r, change.on);
        if (d !== undefined) d.reason = change.reason;
        else q.deps.push({ sub: r, on: change.on, reason: change.reason, alive: true });
      }
      return undefined;
    }
    case "undepend": {
      const d = findDep(q, change.ref, change.on);
      if (d === undefined) return 8;
      d.alive = false;
      return undefined;
    }
    case "request": {
      if (findRequest(q, change.ref, change.kind) !== undefined) return 9;
      q.requests.push({ sub: change.ref, kind: change.kind, at: change.at, reason: change.reason, alive: true });
      return undefined;
    }
    case "cancel": {
      const r = findRequest(q, change.ref, change.kind);
      if (r === undefined) return 8;
      r.alive = false;
      return undefined;
    }
    case "absorb": {
      // A task merged into another (`jig task merge`): what waited for the absorbed task now waits for the one that took
      // its work, and what the absorbed task waited for, that one now waits for. A wait between the two disappears; one
      // that would close a cycle refuses the whole write.
      const r = change.ref;
      const o = change.on;
      for (let j = 0; j < q.deps.length; j++) {
        const d = q.deps[j] as Dep;
        if (!d.alive) continue;
        if (d.on === r) {
          d.alive = false;
          if (d.sub === o) continue;
          const have = findDep(q, d.sub, o);
          if (have?.alive === true) continue;
          if (reaches(q, o, d.sub)) return 7;
          q.deps.push({ sub: d.sub, on: o, reason: d.reason, alive: true });
        } else if (d.sub === r) {
          d.alive = false;
          if (d.on === o) continue;
          const have = findDep(q, o, d.on);
          if (have?.alive === true) continue;
          if (reaches(q, d.on, o)) return 7;
          q.deps.push({ sub: o, on: d.on, reason: d.reason, alive: true });
        }
      }
      return undefined;
    }
    case "prune": {
      // Finished tasks leave the queue: each ref of `drop` goes with what it waits for and what it asked, and every
      // wait on a ref of `met` goes, being met.
      const drop = new Set(change.drop);
      const met = new Set(change.met);
      for (const i of q.items) if (drop.has(i.ref)) i.alive = false;
      for (const d of q.deps) if (drop.has(d.sub) || met.has(d.on)) d.alive = false;
      for (const r of q.requests) if (drop.has(r.sub)) r.alive = false;
      return undefined;
    }
    case "remove": {
      const i = find(q, change.ref);
      if (i === undefined) return 8;
      i.alive = false;
      for (const d of q.deps) if (d.sub === change.ref) d.alive = false;
      return undefined;
    }
  }
}

/** The canonical text of a queue: the header, items, dependencies, requests, then the lines of other kinds. */
export function renderQueue(q: Queue): string {
  let out = `# jig queue ${QUEUE_FORMAT} — written by \`jig queue\` only; do not edit by hand\n`;
  for (const i of q.items.filter((x) => x.alive).sort(compareItems)) out += `item\t${i.ref}\t${i.level}\t${awkRound(i.pos)}\t${i.pri}\n`;
  const deps = q.deps.filter((d) => d.alive).sort((a, b) => byteCompare(a.sub, b.sub) || byteCompare(a.on, b.on));
  for (const d of deps) out += `dep\t${d.sub}\t${d.on}\t${d.reason}\n`;
  const requests = q.requests.filter((r) => r.alive).sort((a, b) => byteCompare(a.sub, b.sub) || byteCompare(a.kind, b.kind));
  for (const r of requests) out += `request\t${r.sub}\t${r.kind}\t${r.at}\t${r.reason}\n`;
  for (const o of q.other) out += `${o}\n`;
  return out;
}

/** `_queue_apply`: the queue text (`""` for none) with one change applied, or why it is refused. */
export function queueApply(text: string, change: QueueOp): ApplyResult {
  const q = parseQueue(text);
  if (q === 6) return { kind: "refused", status: 6 };
  const refused = applyOp(q, change);
  if (refused !== undefined) return { kind: "refused", status: refused };
  return { kind: "ok", text: renderQueue(q) };
}
