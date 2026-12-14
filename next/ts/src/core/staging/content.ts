// Whether a task's work is on a branch or in the base, told by content where ancestry does not answer: a squash merge or a
// rebase merge makes new commits, so the commits of a task are no ancestors of where its work went (task staging-squash).
//
// A *change* is the diff from commit `from` to commit `to` ("" is the root: only valid when `to` is a root commit). Changes
// are read through `git diff-tree --stdin`, batched, so the processes do not grow with the tasks or the commits. Two changes
// are equal when their raw lines are, or when they touch the same paths in the same way, their patches are equal but for the
// hunk headers and the blob ids, and each hunk that moved can only be in one place of its file. Whitespace counts (unlike
// `git patch-id`): an indentation-only fix made after the test is not tested.

import type { JigCtx } from "../context.ts";
import { git } from "../exec.ts";

export interface Commit {
  readonly sha: string;
  /** The first parent, "" for a root. */
  readonly parent: string;
}

export interface Change {
  readonly from: string;
  readonly to: string;
}

/** Whether the commit <sha> of a history may stand for work that ends at <to>; what came before that work cannot hold it. */
export type Stands = (sha: string, to: string) => boolean;

const key = (c: Change): string => `${c.from}\u0000${c.to}`;

const HEADER = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

function linesOf(s: string): string[] {
  return s.split("\n").filter((l) => l !== "");
}

/** One file of a raw change: the mode and blob it was found with and left with (`<mode> <oid>`, zeros when absent). */
interface FileChange {
  readonly path: string;
  readonly old: string;
  readonly neu: string;
}

interface Raw {
  /** The raw lines as git orders them, by path, ids included. */
  readonly full: string;
  /** The raw lines without the two ids: modes, status, path. "" for an empty change, which matches nothing. */
  readonly shape: string;
  readonly files: readonly FileChange[];
}

function parseRaw(lines: readonly string[]): Raw {
  const raw = lines.filter((l) => l.startsWith(":"));
  const shape: string[] = [];
  const files: FileChange[] = [];
  for (const l of raw) {
    const tab = l.indexOf("\t");
    const [m1 = "", m2 = "", o1 = "", o2 = "", st = ""] = (tab < 0 ? l : l.slice(0, tab)).split(" ");
    const path = tab < 0 ? "" : l.slice(tab + 1);
    shape.push(`${m1} ${m2} ${st}\t${path}`);
    files.push({ path, old: `${m1.slice(1)} ${o1}`, neu: `${m2} ${o2}` });
  }
  return { full: raw.join("\n"), shape: shape.join("\n"), files };
}

/** The patch of a change with what differs between two equal changes made at different places taken out. */
function normalize(lines: readonly string[]): string {
  const out: string[] = [];
  let block: string[] = [];
  const flush = (): void => {
    // A binary file's index line is all there is to tell its content by: it stays.
    const binary = block.some((l) => l.startsWith("Binary files ") || l === "GIT binary patch");
    for (const l of block) {
      if (l.startsWith("@@ ")) out.push("@@");
      else if (!binary && /^index [0-9a-f]+\.\.[0-9a-f]+/.test(l)) continue;
      else out.push(l);
    }
    block = [];
  };
  for (const l of lines) {
    if (l.startsWith("diff --git ")) flush();
    block.push(l);
  }
  flush();
  return out.join("\n");
}

interface Hunk {
  readonly path: string;
  readonly at: string;
  /** The lines it replaces, context included. */
  readonly old: readonly string[];
  /** The lines it leaves, context included. */
  readonly neu: readonly string[];
}

/** The hunks of a patch, the paths in the order of the raw lines. */
function hunksOf(lines: readonly string[], files: readonly FileChange[]): Hunk[] {
  const res: { path: string; at: string; old: string[]; neu: string[] }[] = [];
  let file = -1;
  for (const l of lines) {
    if (l.startsWith("diff --git ")) file++;
    else if (l.startsWith("@@ ")) res.push({ path: files[file]?.path ?? "", at: /^@@ [^@]* @@/.exec(l)?.[0] ?? l, old: [], neu: [] });
    else {
      // A removed line may read `-- …`, printed `--- …` (and an added one `+++ …`): a file's header comes before its first hunk.
      const hunk = res[res.length - 1];
      if (hunk === undefined || hunk.path !== files[file]?.path) continue;
      if (l.startsWith(" ") || l.startsWith("-")) hunk.old.push(l.slice(1));
      if (l.startsWith(" ") || l.startsWith("+")) hunk.neu.push(l.slice(1));
    }
  }
  return res;
}

/** How often the lines <part> stand together in <whole>, counted up to two. */
function occurrences(whole: readonly string[], part: readonly string[]): number {
  let n = 0;
  for (let i = 0; i + part.length <= whole.length && n < 2; i++) if (part.every((l, j) => whole[i + j] === l)) n++;
  return n;
}

/** `git diff-tree --stdin` of the changes: for each, the lines it printed after its header, in order. */
async function diffTree(ctx: JigCtx, changes: readonly Change[], patch: boolean): Promise<string[][]> {
  if (changes.length === 0) return [];
  const input = changes.map((c) => (c.from === "" ? `${c.to}\n` : `${c.to} ${c.from}\n`)).join("");
  const args = ["diff-tree", "--stdin", "--always", "--root", "--no-renames", "-r"];
  if (patch) args.push("-p", "-U3", "--full-index", "--no-ext-diff", "--no-textconv");
  const r = await git(ctx, ctx.root, args, { input });
  const none = changes.map(() => [] as string[]);
  if (r.code !== 0) return none;
  const res: string[][] = [];
  for (const l of r.stdout.toString("latin1").split("\n")) {
    if (HEADER.test(l)) res.push([]);
    else if (res.length > 0 && l !== "") (res[res.length - 1] as string[]).push(l);
  }
  // A header missing for a change: git did not answer for it, so nothing is claimed.
  return res.length === changes.length ? res : none;
}

/**
 * The commits of a history, each as the change against its first parent (a merge too: that is what a landing brought).
 * The raw changes are read once, when first asked; patches only for the commits whose shape equals an asked change's.
 */
export class History {
  private readonly ctx: JigCtx;
  private readonly commits: readonly Commit[];
  private rawOf: Map<string, Raw> | undefined;
  private readonly byShape = new Map<string, string[]>();
  private readonly asked = new Map<string, Raw>();
  private readonly patches = new Map<string, { text: string; lines: readonly string[] }>();
  private readonly blobs = new Map<string, readonly string[]>();
  readonly stands: Stands;

  constructor(ctx: JigCtx, commits: readonly Commit[], stands: Stands) {
    this.ctx = ctx;
    this.stands = stands;
    this.commits = commits;
  }

  /** The raw change of each commit, in one process. */
  private async raws(): Promise<Map<string, Raw>> {
    if (this.rawOf !== undefined) return this.rawOf;
    const answers = await diffTree(this.ctx, this.commits.map((c) => ({ from: c.parent, to: c.sha })), false);
    const map = new Map<string, Raw>();
    this.commits.forEach((c, i) => {
      const raw = parseRaw(answers[i] ?? []);
      map.set(c.sha, raw);
      if (raw.shape === "") return;
      const same = this.byShape.get(raw.shape);
      if (same === undefined) this.byShape.set(raw.shape, [c.sha]);
      else same.push(c.sha);
    });
    this.rawOf = map;
    return map;
  }

  /** The files of each asked change (read once). */
  async files(changes: readonly Change[]): Promise<Map<string, readonly FileChange[]>> {
    await this.ask(changes);
    return new Map(changes.map((c) => [key(c), (this.asked.get(key(c)) as Raw).files]));
  }

  /** The files of each commit of the history, the changes that landed on the base. */
  async commitFiles(sha: string): Promise<readonly FileChange[]> {
    return (await this.raws()).get(sha)?.files ?? [];
  }

  private async ask(changes: readonly Change[]): Promise<void> {
    const fresh = [...new Map(changes.filter((c) => !this.asked.has(key(c))).map((c) => [key(c), c] as const)).values()];
    const answers = await diffTree(this.ctx, fresh, false);
    fresh.forEach((c, i) => this.asked.set(key(c), parseRaw(answers[i] ?? [])));
  }

  /** For each asked change (by its key), the commits of the history that are equal to it and may stand for it. */
  async find(changes: readonly Change[]): Promise<Map<string, string[]>> {
    const raws = await this.raws();
    await this.ask(changes);
    const out = new Map<string, string[]>();
    const need: { c: Change; shas: string[] }[] = [];
    for (const c of changes) {
      if (out.has(key(c))) continue;
      const raw = this.asked.get(key(c)) as Raw;
      if (raw.shape === "") {
        out.set(key(c), []);
        continue;
      }
      const same = (this.byShape.get(raw.shape) ?? []).filter((h) => this.stands(h, c.to));
      const exact = same.filter((s) => (raws.get(s) as Raw).full === raw.full);
      out.set(key(c), exact);
      // Equal in the paths and not in the blobs: the base may have another version of the file, so by the patch.
      if (exact.length === 0 && same.length > 0) need.push({ c, shas: same });
    }
    if (need.length === 0) return out;
    const missing: Change[] = [];
    const seen = new Set<string>();
    const want = (c: Change, id: string): void => {
      if (!this.patches.has(id) && !seen.has(id)) {
        seen.add(id);
        missing.push(c);
      }
    };
    for (const { c, shas } of need) {
      want(c, `c\u0000${key(c)}`);
      for (const s of shas) want({ from: this.parentOf(s), to: s }, `s\u0000${s}`);
    }
    const answers = await diffTree(this.ctx, missing, true);
    const ids = [...seen];
    missing.forEach((_, i) => this.patches.set(ids[i] as string, { text: normalize(answers[i] ?? []), lines: answers[i] ?? [] }));
    const patch = (id: string): { text: string; lines: readonly string[] } => this.patches.get(id) as { text: string; lines: readonly string[] };
    const alike: { c: Change; s: string; moved: { hunk: Hunk; blobs: string[] }[] }[] = [];
    for (const { c, shas } of need) {
      const mine = patch(`c\u0000${key(c)}`);
      if (mine.text === "") continue;
      const files = (this.asked.get(key(c)) as Raw).files;
      const here = hunksOf(mine.lines, files);
      for (const s of shas) {
        const other = patch(`s\u0000${s}`);
        if (other.text !== mine.text) continue;
        const theirs = (raws.get(s) as Raw).files;
        const there = hunksOf(other.lines, theirs);
        const moved = here.flatMap((hunk, i) => {
          if (there[i]?.at === hunk.at) return [];
          const oid = (fs: readonly FileChange[]): string => fs.find((f) => f.path === hunk.path)?.old.split(" ")[1] ?? "";
          return [{ hunk, blobs: [oid(files), oid(theirs)] }];
        });
        alike.push({ c, s, moved });
      }
    }
    // The same lines may stand in a file twice: a hunk found at another line is the same edit only where it can be no other.
    await this.readBlobs(alike.flatMap((a) => a.moved.flatMap((m) => m.blobs)));
    for (const { c, s, moved } of alike) {
      if (moved.every((m) => m.blobs.every((b) => occurrences(this.blobs.get(b) ?? [], m.hunk.old) === 1))) (out.get(key(c)) as string[]).push(s);
    }
    return out;
  }

  /**
   * Whether the work of <work> still stands after <later>, which starts where it ends: each file of it was left alone, or
   * every place it changed is there as it left it, once before and once after.
   */
  async stillStands(work: Change, later: Change): Promise<boolean> {
    const files = await this.files([work, later]);
    const mine = files.get(key(work)) as readonly FileChange[];
    const after = new Map((files.get(key(later)) as readonly FileChange[]).map((f) => [f.path, f] as const));
    const touched = mine.filter((f) => after.has(f.path));
    if (mine.length === 0) return false;
    if (touched.length === 0) return true;
    const hunks = hunksOf((await diffTree(this.ctx, [work], true))[0] ?? [], mine);
    const ends = new Map(touched.map((f) => [f.path, [f.neu, (after.get(f.path) as FileChange).neu].map((e) => e.split(" ")[1] as string)] as const));
    await this.readBlobs([...ends.values()].flat());
    return touched.every((f) => {
      const places = hunks.filter((h) => h.path === f.path);
      return places.length > 0 && places.every((h) => (ends.get(f.path) as string[]).every((o) => occurrences(this.blobs.get(o) ?? [], h.neu) === 1));
    });
  }

  /** The lines of each blob, in one process. */
  private async readBlobs(oids: readonly string[]): Promise<void> {
    const fresh = [...new Set(oids)].filter((o) => /[1-9a-f]/.test(o) && !this.blobs.has(o));
    if (fresh.length === 0) return;
    const r = await git(this.ctx, this.ctx.root, ["cat-file", "--batch"], { input: fresh.map((o) => `${o}\n`).join("") });
    let at = 0;
    for (const o of fresh) {
      const end = r.stdout.indexOf(10, at);
      const size = Number(r.stdout.toString("latin1", at, end < 0 ? at : end).split(" ")[2]);
      if (r.code !== 0 || end < 0 || !Number.isInteger(size)) return;
      this.blobs.set(o, r.stdout.toString("latin1", end + 1, end + 1 + size).split("\n"));
      at = end + 1 + size + 1;
    }
  }

  private parentOf(sha: string): string {
    return this.parents().get(sha) ?? "";
  }

  private parentMap: Map<string, string> | undefined;

  /** Each commit's first parent. */
  parents(): ReadonlyMap<string, string> {
    this.parentMap ??= new Map(this.commits.map((c) => [c.sha, c.parent]));
    return this.parentMap;
  }
}

/** The line of a tip: its first-parent chain while it is in the graph, oldest first, with what each step is judged against. */
export interface Line {
  /** X1..Xn. */
  readonly xs: readonly string[];
  /** The first parent of X1 outside the graph, "" for a root. */
  readonly first: string;
  /** Xi is a merge whose other parents are all outside the graph (in the base): no work of its own. */
  readonly free: readonly boolean[];
  /** The commit the work of X1..Xi is judged from: `first`, or the side parent of the latest free merge. */
  readonly points: readonly string[];
}

/** `graph` holds only commits outside the base, each with its parents. */
export function lineOf(graph: ReadonlyMap<string, readonly string[]>, tip: string): Line {
  const xs: string[] = [];
  for (let c: string | undefined = tip; c !== undefined && graph.has(c); c = (graph.get(c) as readonly string[])[0]) xs.push(c);
  xs.reverse();
  const first = xs.length === 0 ? "" : ((graph.get(xs[0] as string) as readonly string[])[0] ?? "");
  const free: boolean[] = [];
  const points: string[] = [];
  let point = first;
  for (const x of xs) {
    const ps = graph.get(x) as readonly string[];
    const f = ps.length > 1 && ps.slice(1).every((p) => !graph.has(p));
    if (f) point = ps[1] as string;
    free.push(f);
    points.push(point);
  }
  return { xs, first, free, points };
}

export interface Cover {
  /** The greatest i (1-based, 0 for none) whose work is in the history. */
  readonly pos: number;
  /** The commits of the history equal to a change asked for the line, reached or not. */
  readonly matched: Set<string>;
  /** Every graph commit reachable from Xpos, when something beyond the start really matched; else empty. */
  readonly covered: Set<string>;
}

/**
 * How far the work of each line is in the history. `start` is how many of the line's first commits are known to be there
 * (by ancestry). The work of Xi is there when the work of X(i-1) is and the step X(i-1)->Xi is a commit of the history (a
 * free merge needs none), or the whole of it from the base point is (a squash), or the work of an earlier Xk is there and
 * Xk->Xi is (a squash of the rest). `froms` are further commits the whole may be judged from: a squash into a branch that
 * lacks the newest of the base brings that too, so it starts at what the branch had of the base.
 */
export async function coverage(
  history: History,
  lines: readonly { readonly line: Line; readonly start: number; readonly froms?: readonly string[] }[],
  graph: ReadonlyMap<string, readonly string[]>,
): Promise<Cover[]> {
  const hits = new Map<string, string[]>();
  const keysOf = lines.map(() => new Set<string>());
  const pairsFrom = lines.map(() => new Set<number>());
  const x = (li: number, i: number): string => (lines[li] as { line: Line }).line.xs[i - 1] as string;
  const prefixes = (li: number, i: number): Change[] => {
    const { line: l, froms = [] } = lines[li] as { line: Line; froms?: readonly string[] };
    return [...new Set([l.points[i - 1] as string, ...froms])].filter((from) => from !== "" || i === 1).map((from) => ({ from, to: x(li, i) }));
  };
  const step = (li: number, i: number): Change => ({ from: i === 1 ? (lines[li] as { line: Line }).line.first : x(li, i - 1), to: x(li, i) });
  const pair = (li: number, k: number, i: number): Change => ({ from: x(li, k), to: x(li, i) });
  const hit = (c: Change): boolean => (hits.get(key(c))?.length ?? 0) > 0;
  const ask = async (batch: Change[]): Promise<void> => {
    const fresh = batch.filter((c) => !hits.has(key(c)));
    if (fresh.length === 0) return;
    for (const [k, v] of await history.find(fresh)) hits.set(k, v);
  };

  const state = (li: number): { pos: number; real: boolean } => {
    const { line, start } = lines[li] as { line: Line; start: number };
    const n = line.xs.length;
    const reach: boolean[] = [];
    reach[start] = true;
    let pos = start;
    let real = false;
    for (let i = start + 1; i <= n; i++) {
      let r = false;
      if (reach[i - 1] === true) {
        if (line.free[i - 1] === true) r = true;
        else if (hit(step(li, i))) {
          r = true;
          real = true;
        }
      }
      if (!r && prefixes(li, i).some(hit)) {
        r = true;
        real = true;
      }
      if (!r) {
        for (const k of pairsFrom[li] as Set<number>) {
          if (k + 2 <= i && reach[k] === true && hit(pair(li, k, i))) {
            r = true;
            real = true;
            break;
          }
        }
      }
      reach[i] = r;
      if (r) pos = i;
    }
    return { pos, real };
  };

  const batch: Change[] = [];
  const want = (li: number, c: Change): void => {
    (keysOf[li] as Set<string>).add(key(c));
    batch.push(c);
  };
  lines.forEach(({ line, start }, li) => {
    const n = line.xs.length;
    for (let i = start + 1; i <= n; i++) {
      for (const c of prefixes(li, i)) want(li, c);
      want(li, step(li, i));
    }
    if (start > 0) {
      (pairsFrom[li] as Set<number>).add(start);
      for (let j = start + 2; j <= n; j++) want(li, pair(li, start, j));
    }
  });
  await ask(batch);

  // Where a line got to, the rest of its work may have been squashed as one: ask for what follows from there.
  const was = lines.map((l) => l.start);
  for (let moved = true; moved; ) {
    moved = false;
    batch.length = 0;
    lines.forEach(({ line }, li) => {
      const { pos } = state(li);
      if (pos <= (was[li] as number)) return;
      was[li] = pos;
      moved = true;
      (pairsFrom[li] as Set<number>).add(pos);
      for (let j = pos + 2; j <= line.xs.length; j++) want(li, pair(li, pos, j));
    });
    await ask(batch);
  }

  return lines.map(({ line }, li) => {
    const { pos, real } = state(li);
    const matched = new Set<string>();
    for (const k of keysOf[li] as Set<string>) for (const s of hits.get(k) ?? []) matched.add(s);
    const covered = new Set<string>();
    if (real && pos > 0) {
      const stack = [line.xs[pos - 1] as string];
      while (stack.length > 0) {
        const c = stack.pop() as string;
        if (covered.has(c) || !graph.has(c)) continue;
        covered.add(c);
        stack.push(...(graph.get(c) as readonly string[]));
      }
    }
    return { pos, matched, covered };
  });
}

async function revList(ctx: JigCtx, args: readonly string[]): Promise<string[]> {
  const r = await git(ctx, ctx.root, ["rev-list", ...args]);
  return r.code === 0 ? linesOf(r.stdout.toString("utf8")) : [];
}

/**
 * Which of the commits `wanted` (none in the base) have their work in the base, by content. The graph is what <heads>
 * reach and the base does not. A wanted commit is settled when a line — its own, or a branch merged by the landing that
 * brought it — is covered by the base; and with <alone> when its own change is a commit of the base, or the base went
 * through it file by file (a squash into staging whose branch was rebased into the base). A commit of the base that the
 * judged work already had below it does not count: the work was made again on top of it, after a revert.
 */
export async function settled(ctx: JigCtx, baseSha: string, heads: readonly string[], wanted: readonly string[], alone: boolean): Promise<Set<string>> {
  const done = new Set<string>();
  if (wanted.length === 0 || heads.length === 0) return done;
  const graph = new Map<string, string[]>();
  for (const l of await revList(ctx, ["--parents", ...heads, `^${baseSha}`])) {
    const [c, ...ps] = l.split(" ");
    graph.set(c as string, ps);
  }
  const want = wanted.filter((w) => graph.has(w));
  if (want.length === 0) return done;

  // What each landing on the first-parent line of the first head brought, oldest landing first (as the drift report dates it).
  const fp: string[] = [];
  for (let c: string | undefined = heads[0]; c !== undefined && graph.has(c); c = (graph.get(c) as string[])[0]) fp.push(c);
  const landOf = new Map<string, string>();
  for (let k = fp.length - 1; k >= 0; k--) {
    const m = fp[k] as string;
    landOf.set(m, m);
    const stack = (graph.get(m) as string[]).slice(1);
    while (stack.length > 0) {
      const c = stack.pop() as string;
      if (!graph.has(c) || landOf.has(c)) continue;
      landOf.set(c, m);
      stack.push(...(graph.get(c) as string[]));
    }
  }

  const tips = new Set(want);
  for (const w of want) {
    const m = landOf.get(w);
    if (m !== undefined) for (const p of (graph.get(m) as string[]).slice(1)) if (graph.has(p)) tips.add(p);
  }
  const lines = [...tips].map((t) => lineOf(graph, t));
  const outside = new Set<string>();
  for (const l of lines) for (const c of l.xs) for (const p of graph.get(c) as string[]) if (!graph.has(p)) outside.add(p);
  // Not minus the merge-base of staging and the base: the base is often merged back into staging after a squash promotion,
  // and the squash is then already reachable from staging.
  const mb = outside.size === 0 ? undefined : await git(ctx, ctx.root, ["merge-base", "--octopus", baseSha, ...outside]);
  const stop = mb !== undefined && mb.code === 0 ? linesOf(mb.stdout.toString("utf8"))[0] : undefined;
  const commits: Commit[] = [];
  const baseGraph = new Map<string, string[]>();
  for (const l of await revList(ctx, ["--parents", baseSha, ...(stop === undefined ? [] : [`^${stop}`])])) {
    const [c, ...ps] = l.split(" ");
    commits.push({ sha: c as string, parent: ps[0] ?? "" });
    baseGraph.set(c as string, ps);
  }
  if (commits.length === 0) return done;
  const below = new Map<string, Set<string>>();
  const stands: Stands = (sha, to) => {
    let had = below.get(to);
    if (had === undefined) {
      had = new Set();
      const stack = [to];
      while (stack.length > 0) {
        const c = stack.pop() as string;
        if (had.has(c)) continue;
        had.add(c);
        stack.push(...(graph.get(c) ?? baseGraph.get(c) ?? []));
      }
      below.set(to, had);
    }
    return !had.has(sha);
  };
  const history = new History(ctx, commits, stands);

  const covers = await coverage(history, lines.map((line) => ({ line, start: 0 })), graph);
  if (alone) for (const c of covers) for (const s of c.covered) done.add(s);
  else await settledTips(history, want, lines, covers, done);

  const rest = alone ? want.filter((w) => !done.has(w)) : [];
  if (rest.length === 0) return done;
  const own = new Map<string, Change>(rest.map((w) => [w, { from: (graph.get(w) as string[])[0] ?? "", to: w }]));
  const found = await history.find([...own.values()]);
  const files: string[] = [];
  for (const [w, c] of own) {
    if ((found.get(key(c))?.length ?? 0) > 0) done.add(w);
    else files.push(w);
  }
  if (files.length > 0) await throughFiles(history, baseSha, files, own, done);
  return done;
}

/**
 * The branches <want>, each judged whole: the base covers its own line, or the line of a branch that holds it and left its
 * work standing. A branch that took another in and undid its work does not bring that work to the base.
 */
async function settledTips(history: History, want: readonly string[], lines: readonly Line[], covers: readonly Cover[], done: Set<string>): Promise<void> {
  const last = (l: Line): string => l.xs[l.xs.length - 1] as string;
  for (const w of want) {
    const own = lines.findIndex((l) => last(l) === w);
    if ((covers[own] as Cover).covered.has(w)) {
      done.add(w);
      continue;
    }
    const line = lines[own] as Line;
    const work: Change = { from: line.points[line.points.length - 1] as string, to: w };
    // A change from the root to a later commit cannot be read: nothing is claimed.
    if (work.from === "") continue;
    const ends = covers.flatMap((c, i) => (c.covered.has(w) ? [(lines[i] as Line).xs[c.pos - 1] as string] : []));
    for (const to of ends) {
      if (done.has(w) || !(await history.stillStands(work, { from: w, to }))) continue;
      done.add(w);
    }
  }
}

/** The base's first-parent line went through each file the commit changed: from what it found to what it left. */
async function throughFiles(
  history: History,
  baseSha: string,
  ids: readonly string[],
  own: ReadonlyMap<string, Change>,
  done: Set<string>,
): Promise<void> {
  const parent = history.parents();
  const line: string[] = [];
  for (let c: string | undefined = baseSha; c !== undefined && parent.has(c); c = parent.get(c)) line.push(c);
  line.reverse();
  const byPath = new Map<string, { sha: string; f: FileChange }[]>();
  for (const c of line) {
    for (const f of await history.commitFiles(c)) {
      const list = byPath.get(f.path);
      if (list === undefined) byPath.set(f.path, [{ sha: c, f }]);
      else list.push({ sha: c, f });
    }
  }
  const mine = await history.files(ids.map((w) => own.get(w) as Change));
  for (const w of ids) {
    const fs = mine.get(key(own.get(w) as Change)) ?? [];
    if (fs.length === 0) continue;
    const ok = fs.every((f) => {
      const seq = (byPath.get(f.path) ?? []).filter((s) => history.stands(s.sha, w)).map((s) => s.f);
      const from = seq.findIndex((s) => s.old === f.old);
      return from >= 0 && seq.slice(from).some((s) => s.neu === f.neu);
    });
    if (ok) done.add(w);
  }
}
