// The time budget of a test file (convention-test-layers): no file of the TypeScript suite that is not in the list
// (test/ratchet.tsv) may take longer than a budget (two seconds), judged by the numbers a run of `ts` keeps
// (`--durations`, the `<seconds>\t<file>` lines tools/durations.ts writes) and normalised for the speed of the runner.
//
//   node tools/budget.ts --durations <tsv> --history <dir> [--budget <seconds>] [--ratchet <tsv>]
//
// The history is a directory of what recent green runs of main kept: any `*.tsv` found under it, each file one share of one
// run, the run being the subdirectory of the directory they sit in (`<dir>/<run id>/<artifact>/ts-durations.tsv`); a run's
// shares make its table, and a file's mean is taken over the runs that have it. A missing, empty or unreadable history is no
// history, never a failure: the verdict is then given against the budget as it stands.
//
// A shared runner is sometimes twice as slow as the day before, and a budget of seconds would turn a slow runner into a red
// main. So the seconds a file took are divided by the speed of this run: the median, over the files that matter (a mean of
// half a second or more in the history), of how long a file took now against how long it took on average, never below 1
// (a fast runner earns no extra time) and 1 when fewer than five files give an answer (a median of two files is a guess). A
// file that really became slower than the rest of its own run is over the budget; a whole run that was slow is not.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { budgetExempt, parseRatchet } from "./test-layers.ts";

/** Seconds per file, files relative to next/ts with forward slashes. */
export type Durations = ReadonlyMap<string, number>;

export const DEFAULT_BUDGET = 2;
/** A file with a mean under this in the history says nothing about the runner's speed (a tenth of a second is noise). */
export const MIN_MEAN = 0.5;
/** Fewer files than this with a mean of `MIN_MEAN` or more, and the run's speed is not estimated. */
export const MIN_FILES = 5;

export interface Over {
  readonly file: string;
  readonly seconds: number;
  /** `seconds` divided by the run's speed. */
  readonly normalised: number;
}

export interface Verdict {
  /** The run's speed against the history: 1 without a history. */
  readonly coefficient: number;
  readonly over: Over[];
}

export interface Input {
  /** What this share of this run took. */
  readonly current: Durations;
  /** One table per earlier run. */
  readonly history: readonly Durations[];
  /** The files of the list: not judged. */
  readonly listed: ReadonlySet<string>;
  readonly budget: number;
}

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 === 1 ? (s[mid] as number) : ((s[mid - 1] as number) + (s[mid] as number)) / 2;
};

/** The mean seconds of each file over the runs of the history that have it. */
export function means(history: readonly Durations[]): Map<string, number> {
  const sum = new Map<string, { total: number; n: number }>();
  for (const run of history) {
    for (const [file, s] of run) {
      const e = sum.get(file) ?? { total: 0, n: 0 };
      e.total += s;
      e.n++;
      sum.set(file, e);
    }
  }
  return new Map([...sum].map(([f, e]) => [f, e.total / e.n]));
}

/** How slow this run was against the history: the median of now/mean over the files that count, at least 1; 1 without enough of them. */
export function coefficient(current: Durations, history: readonly Durations[]): number {
  const mean = means(history);
  const ratios: number[] = [];
  for (const [file, s] of current) {
    const m = mean.get(file);
    if (m !== undefined && m >= MIN_MEAN) ratios.push(s / m);
  }
  return ratios.length < MIN_FILES ? 1 : Math.max(1, median(ratios));
}

/** The files not in the list that took more than the budget, once normalised by the run's speed, slowest first. */
export function verdict(input: Input): Verdict {
  const k = coefficient(input.current, input.history);
  const over: Over[] = [];
  for (const [file, seconds] of input.current) {
    if (input.listed.has(file) || !file.startsWith("test/")) continue;
    const normalised = seconds / k;
    if (normalised > input.budget) over.push({ file, seconds, normalised });
  }
  over.sort((a, b) => b.normalised - a.normalised || (a.file < b.file ? -1 : 1));
  return { coefficient: k, over };
}

/** The table of `<seconds>\t<file>` lines; a line that is not one is skipped, and a file named twice keeps the longer. */
export function parseDurations(text: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const raw of text.split("\n")) {
    const f = raw.replace(/\r$/, "").split("\t");
    if (f.length !== 2 || !/^[0-9]+(\.[0-9]+)?$/.test(f[0] as string) || f[1] === "") continue;
    const file = (f[1] as string).replaceAll("\\", "/");
    out.set(file, Math.max(out.get(file) ?? 0, Number(f[0])));
  }
  return out;
}

/** The tables of the earlier runs under `dir`; nothing at all when `dir` is missing, empty or holds nothing readable. */
export function readHistory(dir: string): Durations[] {
  const runs = new Map<string, Map<string, number>>();
  const walk = (d: string, run: string | undefined): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p, run ?? e.name);
      else if (e.name.endsWith(".tsv")) {
        let text: string;
        try {
          text = fs.readFileSync(p, "utf8");
        } catch {
          continue;
        }
        const table = parseDurations(text);
        if (table.size === 0) continue;
        const key = run ?? e.name;
        const into = runs.get(key) ?? new Map<string, number>();
        for (const [file, s] of table) into.set(file, Math.max(into.get(file) ?? 0, s));
        runs.set(key, into);
      }
    }
  };
  walk(dir, undefined);
  return [...runs.values()];
}

export interface Io {
  out(text: string): void;
  err(text: string): void;
}

/** The command line: 0 within the budget, 1 over it, 2 for a command line or durations file that cannot be read. */
export function budgetMain(argv: readonly string[], io: Io, packageRoot: string): number {
  const opt = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 2) {
    const k = argv[i] as string;
    const v = argv[i + 1];
    if (!["--durations", "--history", "--budget", "--ratchet"].includes(k) || v === undefined) {
      io.err("usage: node tools/budget.ts --durations <tsv> --history <dir> [--budget <seconds>] [--ratchet <tsv>]\n");
      return 2;
    }
    opt.set(k, v);
  }
  const durations = opt.get("--durations");
  if (durations === undefined) {
    io.err("tools/budget.ts: --durations <tsv> is required\n");
    return 2;
  }
  const budget = Number(opt.get("--budget") ?? DEFAULT_BUDGET);
  if (!(budget > 0)) {
    io.err(`tools/budget.ts: --budget must be a number of seconds above 0, not ${JSON.stringify(opt.get("--budget"))}\n`);
    return 2;
  }
  let current: Map<string, number>;
  let listed: Set<string>;
  try {
    current = parseDurations(fs.readFileSync(durations, "utf8"));
    listed = budgetExempt(parseRatchet(fs.readFileSync(opt.get("--ratchet") ?? path.join(packageRoot, "test", "ratchet.tsv"), "utf8")));
  } catch (e) {
    io.err(`tools/budget.ts: ${(e as Error).message}\n`);
    return 2;
  }
  const history = opt.has("--history") ? readHistory(opt.get("--history") as string) : [];
  const v = verdict({ current, history, listed, budget });
  io.out(`budget: ${current.size} file(s), ${history.length} earlier run(s), the run's speed ${v.coefficient.toFixed(2)}x, ${v.over.length} over ${budget} s\n`);
  if (v.over.length === 0) return 0;
  io.err("file\tseconds\tnormalised\tbudget\n");
  for (const o of v.over) io.err(`${o.file}\t${o.seconds.toFixed(1)}\t${o.normalised.toFixed(1)}\t${budget}\n`);
  io.err(
    `tools/budget.ts: ${v.over.length} test file(s) over the budget of ${budget} s (the seconds are divided by the run's speed against the recent green runs of main).\n` +
      "A test file takes that long because it starts too many processes, usually git: split it into files of a shorter life, or move the check down a layer\n" +
      "(a function of the core on a repository built once, test/kit.ts, instead of a command through the CLI; convention test-layers). A file in test/ratchet.tsv is not judged.\n",
  );
  return 1;
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  process.exitCode = budgetMain(process.argv.slice(2), { out: (t) => void process.stdout.write(t), err: (t) => void process.stderr.write(t) }, root);
}
