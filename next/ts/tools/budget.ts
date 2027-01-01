// The time budget of a test file (convention-test-layers): a test file the change adds or modifies may not take longer
// than a budget (two seconds) when it runs on its own, as three copies side by side.
//
//   node tools/budget.ts --durations <tsv> --history <dir> [--changed-since <rev>] [--trio-budget <seconds>]
//                        [--budget <seconds>] [--ratchet <tsv>]
//
// A shared runner is noisy, and a file measured among the other files of its share carries its neighbours' noise: the same
// file took half the time, with almost no spread, when it was timed apart. So the verdict is given on what the change
// writes and by a measurement of its own. `--changed-since <rev>` names the files the change touches (`git diff
// --name-only --diff-filter=d <rev> HEAD`): those under test/ that are test files of this share and not in the list
// (test/ratchet.tsv) are judged. Each is run after the share as three copies at once (`node tools/test.ts --durations`),
// once untimed to warm up and then twice; its time is the median of the six timed values, and it is over when that median is more than the trio budget. A file
// whose copies do not pass, or whose table has no line for it, is no measurement: the step fails with exit 2, never green.
// Without `--changed-since` nothing is judged and nothing is measured: CI passes it on a pull request only, so a file is
// judged on its pull request, and a push, the nightly run and a dispatch only report.
//
// The other files of the share are only reported. The history is a directory of what recent green runs of main kept: any
// `*.tsv` found under it, each file one share of one run, the run being the subdirectory of the directory they sit in
// (`<dir>/<run id>/<artifact>/ts-durations.tsv`); a run's shares make its table, and a file's mean is taken over the runs
// that have it. A missing, empty or unreadable history is no history, never a failure. The seconds a file took in the share
// are divided by the speed of this run: the median, over the files that matter (a mean of half a second or more in the
// history), of how long a file took now against how long it took on average, never below 1, and 1 when fewer than five
// files give an answer. A file over the share's budget (two seconds, normalised) is reported on stdout and as a GitHub
// warning; it fails nothing. The speed of the share is not applied to the trio times: they are taken after the share,
// without its crowding.
//
// The calibration line: up to three files of the share that are neither judged nor listed and took at most the share's
// budget are timed as a trio too, and the line gives the ratio of the trio time to the share time of each and their median.
// It shows how trio time compares with share time on this runner: the budget was restated from it (about 1 on GitHub's runners). It never changes the
// exit status. Tables written with one decimal (old artifacts, test/durations.tsv) and with two are both read.
// Exit status: 0 nothing judged is over, 1 a judged file is over, 2 a command line, table, diff or measurement that
// cannot be had.

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { budgetExempt, parseRatchet } from "./test-layers.ts";

/** Seconds per file, files relative to next/ts with forward slashes. */
export type Durations = ReadonlyMap<string, number>;

/** The budget of a file among the files of its share: only reported. */
export const DEFAULT_BUDGET = 2;
/** The budget of a judged file, in seconds of its own measurement as three copies side by side. */
export const TRIO_BUDGET = 2;
/** How many copies of a file run at once in one round of the measurement. */
export const COPIES = 3;
/** How many timed rounds of copies a measurement has: `COPIES * ROUNDS` values per file. */
export const ROUNDS = 2;
/**
 * Rounds of copies run before the timed ones and not counted. The first run of a file pays for a cold start (its modules read
 * and compiled, its repository's files read the first time): measured three times in a Linux container, the first round of
 * `upgrade-whole-ignored` took up to 1.7× its second without a warm-up (medians 1.42, 1.27, 1.21 s) and 1.06, 1.05, 1.10 s
 * with one. A file on the line can still come out either side (`land-gates`: 0.91, 1.04, 0.94 s).
 */
export const WARMUP_ROUNDS = 1;
/** The most files of the share timed as a trio only for the calibration line. */
export const MAX_REFERENCES = 3;
/** A file with a mean under this in the history says nothing about the runner's speed (a tenth of a second is noise). */
export const MIN_MEAN = 0.5;
/** Fewer files than this with a mean of `MIN_MEAN` or more, and the run's speed is not estimated. */
export const MIN_FILES = 5;

/** A file the share reported over its budget: not judged. */
export interface Over {
  readonly file: string;
  readonly seconds: number;
  /** `seconds` divided by the run's speed. */
  readonly normalised: number;
}

/** A judged file and its time, which the verdict and both reports read from here. */
export interface Judged {
  readonly file: string;
  /** The median of the trio values. */
  readonly trio: number;
  /** What the file took in the share. */
  readonly share: number;
}

export interface Verdict {
  /** The run's speed against the history: 1 without a history. */
  readonly coefficient: number;
  /** Every judged file with its median trio time, in the order of `gate`. */
  readonly judged: Judged[];
  /** The judged files whose median trio time is over the trio budget, the slowest first. */
  readonly over: Judged[];
  /** The other files of test/ not in the list that are over the share's budget once normalised: only reported. */
  readonly reported: Over[];
}

export interface Input {
  /** What this share of this run took. */
  readonly current: Durations;
  /** One table per earlier run. */
  readonly history: readonly Durations[];
  /** The files of the list: not judged, not reported. */
  readonly listed: ReadonlySet<string>;
  /** The share's budget, for the reported files. */
  readonly budget: number;
  /** The files judged: the test files of this share the change adds or modifies. */
  readonly gate: readonly string[];
  /** The trio values of each judged file. */
  readonly trio: ReadonlyMap<string, readonly number[]>;
  readonly trioBudget: number;
}

export const median = (xs: number[]): number => {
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

/**
 * The files of `diffNames` (the lines of `git diff --name-only`, repo-relative, perhaps with backslashes or CRLF) that are
 * judged: test files under test/ that are in this share's table and not in the list, relative to next/ts, sorted, once each.
 */
export function changedTests(diffNames: string, share: Durations, listed: ReadonlySet<string>): string[] {
  const out = new Set<string>();
  for (const raw of diffNames.split("\n")) {
    let f = raw.replace(/\r$/, "").replaceAll("\\", "/");
    if (f.startsWith("next/ts/")) f = f.slice("next/ts/".length);
    if (f.startsWith("test/") && f.endsWith(".test.ts") && share.has(f) && !listed.has(f)) out.add(f);
  }
  return [...out].sort();
}

/**
 * The reference files of the calibration line: up to `MAX_REFERENCES` files of the share under test/, not listed and not
 * judged, that took at most the share's budget, the longest first and by name on a tie.
 */
export function references(current: Durations, listed: ReadonlySet<string>, gate: readonly string[], budget: number): string[] {
  return [...current]
    .filter(([f, s]) => f.startsWith("test/") && !listed.has(f) && !gate.includes(f) && s <= budget)
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .slice(0, MAX_REFERENCES)
    .map(([f]) => f);
}

/**
 * The judged files over the trio budget (the median of their trio values, not divided by the run's speed) and the other files
 * of the share over its budget once normalised. A judged file with no trio value, or not in the share's table, is no
 * measurement: it throws.
 */
export function verdict(input: Input): Verdict {
  const k = coefficient(input.current, input.history);
  const judged: Judged[] = [];
  for (const file of input.gate) {
    const values = input.trio.get(file);
    if (values === undefined || values.length === 0) throw new Error(`${file} is judged but has no trio measurement`);
    const share = input.current.get(file);
    if (share === undefined) throw new Error(`${file} is judged but is not in the share's table`);
    judged.push({ file, trio: median([...values]), share });
  }
  const over = judged.filter((j) => j.trio > input.trioBudget).sort((a, b) => b.trio - a.trio || (a.file < b.file ? -1 : 1));
  const reported: Over[] = [];
  for (const [file, seconds] of input.current) {
    if (input.listed.has(file) || !file.startsWith("test/") || input.gate.includes(file)) continue;
    const normalised = seconds / k;
    if (normalised > input.budget) reported.push({ file, seconds, normalised });
  }
  reported.sort((a, b) => b.normalised - a.normalised || (a.file < b.file ? -1 : 1));
  return { coefficient: k, judged, over, reported };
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
  /** The names `git diff --name-only` gives for the change since `rev`; throws, with the reason, when it cannot be had. */
  diff(rev: string): string;
  /** The trio values of a file (`COPIES * ROUNDS` of them); throws, with the reason, when a copy fails or a table lacks the file. */
  trio(file: string): Promise<number[]>;
  /** Where the markdown summary of the step goes, when there is one (GitHub's `$GITHUB_STEP_SUMMARY`). */
  summary?(text: string): void;
}

/**
 * The names of the files `git diff --name-only --diff-filter=d <rev> HEAD` gives, run from `repoRoot`: the files added, modified
 * or renamed since `rev`, repo-relative. Throws with git's words when the diff cannot be had (a `rev` the checkout does not
 * hold, as `HEAD^1` in a checkout of one commit).
 */
export function gitChangedNames(repoRoot: string, rev: string): string {
  const r = spawnSync("git", ["diff", "--name-only", "--diff-filter=d", rev, "HEAD"], { cwd: repoRoot, encoding: "utf8" });
  if (r.error !== undefined) throw new Error(`cannot run git: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`git diff ${rev} HEAD failed (${r.status}): ${r.stderr.trim()}`);
  return r.stdout;
}

/**
 * The measurement of a file by copies side by side: `WARMUP_ROUNDS` rounds not counted, then `ROUNDS` rounds of `COPIES` copies
 * at once, each copy `runCopy(file, out)` (it writes the durations table to `out` and answers the exit code). A copy that does
 * not exit 0, or whose table has no line for the file, is an error that names the file, in a warm-up round too: a file that
 * cannot stand next to itself cannot be timed. The tables go to files under `tmp`, which the caller removes.
 */
export function trioMeasure(runCopy: (file: string, out: string) => Promise<number>, tmp: string): (file: string) => Promise<number[]> {
  let n = 0;
  return async (file) => {
    const values: number[] = [];
    const id = n++;
    for (let round = 1 - WARMUP_ROUNDS; round <= ROUNDS; round++) {
      const outs = Array.from({ length: COPIES }, (_, c) => path.join(tmp, `${id}-${round}-${c + 1}.tsv`));
      const settled = await Promise.allSettled(outs.map((o) => runCopy(file, o)));
      for (const [c, r] of settled.entries()) {
        const where = round < 1 ? `copy ${c + 1} of ${COPIES} in the warm-up` : `copy ${c + 1} of ${COPIES} in round ${round} of ${ROUNDS}`;
        if (r.status === "rejected") throw new Error(`${file}: ${where} could not be run: ${(r.reason as Error).message}`);
        if (r.value !== 0) {
          throw new Error(`${file} failed when run as ${COPIES} copies side by side (${where} exited ${r.value}): a test file that cannot stand next to itself cannot be timed`);
        }
        let text: string;
        try {
          text = fs.readFileSync(outs[c] as string, "utf8");
        } catch {
          throw new Error(`${file}: ${where} left no durations table`);
        }
        const seconds = parseDurations(text).get(file);
        if (seconds === undefined) throw new Error(`${file}: the durations table of ${where} has no line for it`);
        if (round >= 1) values.push(seconds);
      }
    }
    return values;
  };
}

/** One copy of the measurement as a process: `node tools/test.ts --reporter dot --durations <out> <file>` in the package. */
export function runCopyProcess(packageRoot: string): (file: string, out: string) => Promise<number> {
  return (file, out) =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [path.join(packageRoot, "tools", "test.ts"), "--reporter", "dot", "--durations", out, file], {
        cwd: packageRoot,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let tail = "";
      const keep = (b: Buffer): void => void (tail = (tail + b.toString()).slice(-2000));
      child.stdout.on("data", keep);
      child.stderr.on("data", keep);
      child.on("error", reject);
      child.on("close", (code) => {
        if (code !== 0) process.stderr.write(`tools/budget.ts: a copy of ${file} exited ${code}; the end of its output:\n${tail}\n`);
        resolve(code ?? 1);
      });
    });
}

const secs = (x: number): string => x.toFixed(2);

/** The command line: 0 no judged file over, 1 one over, 2 for a command line, table, diff or measurement that cannot be had. */
export async function budgetMain(argv: readonly string[], io: Io, packageRoot: string): Promise<number> {
  const opt = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 2) {
    const k = argv[i] as string;
    const v = argv[i + 1];
    if (!["--durations", "--history", "--budget", "--ratchet", "--changed-since", "--trio-budget"].includes(k) || v === undefined) {
      io.err(
        "usage: node tools/budget.ts --durations <tsv> --history <dir> [--changed-since <rev>] [--trio-budget <seconds>] [--budget <seconds>] [--ratchet <tsv>]\n",
      );
      return 2;
    }
    opt.set(k, v);
  }
  const durations = opt.get("--durations");
  if (durations === undefined) {
    io.err("tools/budget.ts: --durations <tsv> is required\n");
    return 2;
  }
  const seconds = (name: string, fallback: number): number | undefined => {
    const n = Number(opt.get(name) ?? fallback);
    if (n > 0) return n;
    io.err(`tools/budget.ts: ${name} must be a number of seconds above 0, not ${JSON.stringify(opt.get(name))}\n`);
    return undefined;
  };
  const budget = seconds("--budget", DEFAULT_BUDGET);
  const trioBudget = seconds("--trio-budget", TRIO_BUDGET);
  if (budget === undefined || trioBudget === undefined) return 2;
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
  const rev = opt.get("--changed-since");
  let gate: string[] = [];
  if (rev !== undefined) {
    try {
      gate = changedTests(io.diff(rev), current, listed);
    } catch (e) {
      io.err(`tools/budget.ts: the files changed since ${rev} cannot be listed: ${(e as Error).message}\n`);
      return 2;
    }
  }
  const refs = rev === undefined ? [] : references(current, listed, gate, budget);
  const trio = new Map<string, number[]>();
  for (const file of gate) {
    try {
      trio.set(file, await io.trio(file));
    } catch (e) {
      io.err(`tools/budget.ts: ${(e as Error).message}\n`);
      return 2;
    }
  }
  // A reference only informs the calibration line: one that cannot be timed is named there, never a verdict on a file
  // the change did not touch.
  const refFailed = new Map<string, string>();
  for (const file of refs) {
    try {
      trio.set(file, await io.trio(file));
    } catch (e) {
      refFailed.set(file, (e as Error).message);
    }
  }
  let v: Verdict;
  try {
    v = verdict({ current, history, listed, budget, gate, trio, trioBudget });
  } catch (e) {
    io.err(`tools/budget.ts: ${(e as Error).message}\n`);
    return 2;
  }
  io.out(
    `budget: ${current.size} file(s), ${history.length} earlier run(s), the run's speed ${v.coefficient.toFixed(2)}x, ` +
      `${gate.length} judged against ${trioBudget} s as ${COPIES} copies, ${v.over.length} over; ${v.reported.length} other file(s) over ${budget} s in the share (reported)\n`,
  );
  const md: string[] = ["### Time budget of a test file", ""];
  md.push(rev === undefined ? "No `--changed-since`: nothing judged." : `Judged (changed since \`${rev}\`, ${trioBudget} s as ${COPIES} copies): ${gate.length}, over: ${v.over.length}.`);
  for (const j of v.judged) {
    io.out(`judged\t${j.file}\ttrio ${secs(j.trio)} s\tshare ${secs(j.share)} s\n`);
    md.push(`- \`${j.file}\`: trio median ${secs(j.trio)} s (budget ${trioBudget} s), in the share ${secs(j.share)} s`);
  }
  if (v.reported.length > 0) md.push("", `Reported, not judged (over ${budget} s in the share once normalised by ${v.coefficient.toFixed(2)}x):`);
  for (const o of v.reported) {
    const text = `${o.file} took ${secs(o.seconds)} s in the share (${secs(o.normalised)} s normalised), over the budget of ${budget} s; not judged, because this change does not touch it`;
    io.out(`reported\t${o.file}\t${secs(o.seconds)}\t${secs(o.normalised)}\n::warning file=next/ts/${o.file}::${text}\n`);
    md.push(`- \`${o.file}\`: ${secs(o.seconds)} s in the share (${secs(o.normalised)} s normalised)`);
  }
  if (refs.length > 0) {
    const ratios: number[] = [];
    io.out("calibration (not judged)\tfile\tshare\ttrio\tratio\n");
    md.push("", "Calibration (trio time / share time of files not judged):");
    for (const file of refs) {
      const failed = refFailed.get(file);
      if (failed !== undefined) {
        io.out(`calibration\t${file}\tnot timed: ${failed}\n`);
        md.push(`- \`${file}\`: not timed (${failed})`);
        continue;
      }
      const share = current.get(file) as number;
      const t = median([...(trio.get(file) as number[])]);
      const ratio = share > 0 ? t / share : undefined;
      if (ratio !== undefined) ratios.push(ratio);
      io.out(`calibration\t${file}\t${secs(share)}\t${secs(t)}\t${ratio === undefined ? "n/a" : secs(ratio)}\n`);
      md.push(`- \`${file}\`: share ${secs(share)} s, trio ${secs(t)} s, ratio ${ratio === undefined ? "n/a" : secs(ratio)}`);
    }
    const mid = ratios.length === 0 ? "n/a" : secs(median(ratios));
    io.out(`calibration median ratio ${mid} over ${ratios.length} file(s)\n`);
    md.push(`- median ratio ${mid} over ${ratios.length} file(s)`);
  }
  io.summary?.(`${md.join("\n")}\n`);
  if (v.over.length === 0) return 0;
  io.err(`file\ttrio median (s)\tshare (s)\ttrio budget (s)\n`);
  for (const o of v.over) io.err(`${o.file}\t${secs(o.trio)}\t${secs(o.share)}\t${trioBudget}\n`);
  io.err(
    `tools/budget.ts: ${v.over.length} test file(s) this change adds or modifies took over ${trioBudget} s as ${COPIES} copies side by side (the median of ${COPIES * ROUNDS} runs after a warm-up).\n` +
      "A test file takes that long because it starts too many processes, usually git: split it into files of a shorter life, or move the check down a layer\n" +
      "(a function of the core on a repository built once, test/kit.ts, instead of a command through the CLI; convention test-layers). A file in test/ratchet.tsv is not judged.\n",
  );
  return 1;
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jig-budget-"));
  const summaryFile = process.env.GITHUB_STEP_SUMMARY;
  try {
    process.exitCode = await budgetMain(
      process.argv.slice(2),
      {
        out: (t) => void process.stdout.write(t),
        err: (t) => void process.stderr.write(t),
        diff: (rev) => gitChangedNames(path.resolve(root, "..", ".."), rev),
        trio: trioMeasure(runCopyProcess(root), tmp),
        ...(summaryFile === undefined || summaryFile === "" ? {} : { summary: (t: string) => fs.appendFileSync(summaryFile, t) }),
      },
      root,
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
