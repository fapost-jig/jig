// Small pieces of scripts/lib/pr.sh more than one subcommand of `jig pr` calls: the method lines fetch and followup
// print, the fetch options, a hunk header and a marker read, the shapes of a sha and a thread id, the lines a diff adds
// (a follow-up's interdiff), and a follow-up's threads loaded for the comments.

import { die } from "../errors.ts";
import { text } from "../exec.ts";
import { isFile, physicalDir, readText } from "../storage/pr.ts";
import type { PrEnv } from "./common.ts";
import { prGit, project, validNumber } from "./common.ts";

/** `_pr_method_lines`: where the review method and the show-the-document reference are, as lines to print. */
export function methodLines(p: PrEnv): string {
  if (p.lib === undefined) return "";
  const root = physicalDir(`${p.lib}/../..`);
  if (root === undefined) return "";
  if (!isFile(`${root}/skills/jig-review/SKILL.md`)) return "";
  let out = `method: ${root}/skills/jig-review/SKILL.md   (section 2)\n`;
  if (!isFile(`${root}/skills/jig-task/references/show-the-document.md`)) return out;
  out += `show: ${root}/skills/jig-task/references/show-the-document.md\n`;
  return out;
}

/** `_pr_trim_nl <s>`: <s> without its trailing newlines (_PR_S). */
export function trimNl(s: string): string {
  return s.replace(/\n+$/, "");
}

/** `_pr_hunk <header>`: `[os, oc, ns, nc]` of a `@@ -a,b +c,d @@` line; undefined when it is not one. */
export function hunk(h: string): [number, number, number, number] | undefined {
  if (!h.startsWith("@@ -")) return undefined;
  let rest = h.slice(4);
  const sp = rest.indexOf(" ");
  const old = sp < 0 ? rest : rest.slice(0, sp);
  rest = sp < 0 ? rest : rest.slice(sp + 1);
  if (!rest.startsWith("+")) return undefined;
  const sp2 = rest.indexOf(" ");
  const nw = (sp2 < 0 ? rest : rest.slice(0, sp2)).slice(1);
  const part = (s: string): [string, string] => {
    const c = s.indexOf(",");
    return c < 0 ? [s, "1"] : [s.slice(0, c), s.slice(c + 1)];
  };
  const [os, oc] = part(old);
  const [ns, nc] = part(nw);
  for (const v of [os, oc, ns, nc]) if (!/^[0-9]+$/.test(v)) return undefined;
  return [Number(os), Number(oc), Number(ns), Number(nc)];
}

/** What `_pr_marker <line>` reads of a `jig-pr-review id=… head=… part=… verdict=…` marker. */
export interface Marker {
  id: string;
  head: string;
  part: string;
  verdict: string;
}

/** `_pr_marker <line>`: the marker's words, split on white space with no glob (`set -f; set -- $1`). */
export function marker(line: string): Marker {
  const m: Marker = { id: "", head: "", part: "", verdict: "" };
  for (const w of line.split(/[ \t\n]+/)) {
    if (w.startsWith("id=")) m.id = w.slice(3);
    else if (w.startsWith("head=")) m.head = w.slice(5);
    else if (w.startsWith("part=")) m.part = w.slice(5);
    else if (w.startsWith("verdict=")) m.verdict = w.slice(8);
  }
  return m;
}

/** `_pr_valid_sha`: 40 or 64 lowercase hex digits. */
export function validSha(s: string): boolean {
  return /^[0-9a-f]+$/.test(s) && (s.length === 40 || s.length === 64);
}

/** `_pr_valid_thread <id>`: GitHub's comment ids are digits, GitLab's discussion ids hex; at most 64. */
export function validThread(s: string): boolean {
  return /^[0-9a-f]+$/.test(s) && s.length <= 64;
}

/**
 * `_pr_added_ranges <from> <to> <path>`: the lines git's diff of <from>..<to> adds to <path> on the <to> side, as
 * `[first, last]` pairs. Every option that shapes the hunks is pinned, so the person's diff.* settings change nothing.
 */
export async function addedRanges(p: PrEnv, from: string, to: string, path: string): Promise<Array<[number, number]>> {
  let out = "";
  try {
    const r = await prGit(p, project(p), ["diff", "--no-ext-diff", "--no-textconv", "--no-color", "--no-renames", "--diff-algorithm=myers", "--indent-heuristic", "--inter-hunk-context=0", "-U0", from, to, "--", path]);
    out = r.code === 0 ? text(r.stdout) : "";
  } catch {
    out = "";
  }
  const ranges: Array<[number, number]> = [];
  for (const line of out.split("\n")) {
    if (!line.startsWith("@@ -")) continue;
    const h = hunk(line);
    if (h === undefined) continue;
    const [, , c, d] = h;
    if (d > 0) ranges.push([c, c + d - 1]);
  }
  return ranges;
}

/**
 * `_pr_in_interdiff <follows> <merge base> <head> <path> <start> <end>`: whether lines <start>..<end> of <path> at
 * <head> take in a line added both since <follows> and since <merge base>.
 */
export async function inInterdiff(p: PrEnv, follows: string, mb: string, head: string, path: string, start: number, end: number): Promise<boolean> {
  const r1 = await addedRanges(p, follows, head, path);
  const r2 = await addedRanges(p, mb, head, path);
  for (const [s1, e1] of r1) {
    for (const [s2, e2] of r2) {
      let lo = start;
      let hi = end;
      if (s1 > lo) lo = s1;
      if (s2 > lo) lo = s2;
      if (e1 < hi) hi = e1;
      if (e2 < hi) hi = e2;
      if (lo <= hi) return true;
    }
  }
  return false;
}

/** `_pr_fetch_opts`: the options every fetch of `jig pr` takes, `--no-write-fetch-head` where git knows it. */
export async function fetchOpts(p: PrEnv): Promise<string[]> {
  const opts = ["--no-tags", "--no-recurse-submodules", "--refmap="];
  let help = "";
  try {
    // Plain `git fetch -h`, as bash runs it: it exits 129, so its text is caught.
    const r = await p.base.exec("git", ["fetch", "-h"]);
    help = text(r.stderr) + text(r.stdout);
  } catch {
    help = "";
  }
  if (help.includes("write-fetch-head")) opts.push("--no-write-fetch-head");
  return opts;
}

/** A follow-up's threads (_PR_FT_ID, _PR_FT_DESC), by their number k (1-based); `n` the highest. */
export interface FollowupThreads {
  n: number;
  id: Map<number, string>;
  desc: Map<number, string>;
}

/** `_pr_fu_load`: the threads of `<dir>/followup`; refuses when there is no such file or a thread id is unusable. */
export function fuLoad(dir: string, n: string): FollowupThreads {
  const t: FollowupThreads = { n: 0, id: new Map(), desc: new Map() };
  const file = `${dir}/followup`;
  if (!isFile(file)) throw die(`pr comments: the draft follows up, but there is no jig pr followup for pull request ${n}`);
  const lines = (readText(file) ?? "").split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  for (const line of lines) {
    if (!line.startsWith("thread: ")) continue;
    let rest = line.slice("thread: ".length);
    const sp = rest.indexOf(" ");
    const k = sp < 0 ? rest : rest.slice(0, sp);
    rest = sp < 0 ? rest : rest.slice(sp + 1);
    const sp2 = rest.indexOf(" ");
    const id = sp2 < 0 ? rest : rest.slice(0, sp2);
    if (!validNumber(k)) continue;
    if (!validThread(id)) throw die(`pr comments: the followup of pull request ${n} names a thread jig cannot use: ${id}`);
    t.id.set(Number(k), id);
    t.desc.set(Number(k), sp2 < 0 ? rest : rest.slice(sp2 + 1));
    if (Number(k) > t.n) t.n = Number(k);
  }
  return t;
}
