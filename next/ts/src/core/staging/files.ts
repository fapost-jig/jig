// Which of the files a task is about to change the staging branch already changed, and the base does not have.

import type { JigCtx } from "../context.ts";
import { git, text } from "../exec.ts";
import type { ExecOpts, ExecResult } from "../exec.ts";
import { outputLines } from "../os/lines.ts";
import { paths } from "../os/paths.ts";
import { byteCompare } from "../storage/bytes.ts";
import { cfg } from "../storage/config.ts";
import { readStateValue } from "../storage/state-read.ts";
import { isAdopted } from "../task/adopted.ts";
import { taskBase } from "../task/current.ts";
import { cut, oneLine, printable } from "../text.ts";
import { commitsOf, landings, lineOf, settled } from "./content.ts";
import { stagingInUse } from "./parked.ts";

/** A merge, squash or direct commit that brought work onto staging. */
export interface Landing {
  readonly sha: string;
  /** `YYYY-MM-DD`, UTC. */
  readonly date: string;
  readonly subject: string;
}

export interface Changed {
  readonly path: string;
  /** Newest first. */
  readonly names: readonly Landing[];
}

export type StagingFiles =
  | { readonly kind: "cannot"; readonly reason: string }
  | { readonly kind: "found"; readonly staging: string; readonly base: string; readonly tip: string; readonly files: readonly Changed[]; readonly unchecked: boolean };

/** How much the content check is asked to judge: past either number the files are named unfiltered, and that is said. */
export interface Bounds {
  /** Commits on the longest line the check has to follow. */
  readonly line: number;
  /** Commits to judge. */
  readonly judged: number;
}

// `resolve` is waited for, so the check is bounded. `settled` takes a cumulative diff at every commit of the line it follows,
// so its cost grows with the square of that line: 1000 squashes on staging's own line took 0.9 s and 0.6 GB, 2000 took 3.9 s,
// 4000 failed to read. Only the lines followed are measured: work that came by a merge has its task branch's short one,
// however many landings staging holds. 50 commits to judge: no more than 30 names are ever printed.
const BOUNDS: Bounds = { line: 200, judged: 50 };

/** The most files named, and names for one file; the longest subject, the ellipsis of a cut one included. */
const MAX_FILES = 10;
const MAX_NAMES = 3;
const SUBJECT_CHARS = 100;

const LABEL = "staging:".padEnd(11);

/** A subject as it stands inside the double quotes of its line, which nothing in it can close. */
function subjectText(s: string): string {
  return cut(oneLine(s).replaceAll('"', "'"), SUBJECT_CHARS);
}

export function stagingFileText(found: StagingFiles): string {
  if (found.kind === "cannot") return `${LABEL}cannot tell whether staging changed these files: ${found.reason}\n`;
  const { staging, base } = found;
  let text = "";
  for (const f of found.files.slice(0, MAX_FILES)) {
    const names = f.names.slice(0, MAX_NAMES).map((n) => `${n.sha.slice(0, 7)} ${n.date} "${subjectText(n.subject)}"`);
    if (f.names.length > MAX_NAMES) names.push(`${f.names.length - MAX_NAMES} more`);
    text += `${LABEL}${printable(f.path)}  changed on ${staging}, not in ${base}: ${names.join("; ")}\n`;
  }
  if (found.files.length > MAX_FILES) text += `${LABEL}${found.files.length - MAX_FILES} more file(s) not shown\n`;
  if (found.unchecked) text += `${LABEL}not checked by content: some of this may already be in ${base}\n`;
  return `${text}${LABEL}compared with origin/${staging} as last fetched (${found.tip.slice(0, 7)}); say in the plan, the design or the analysis how each file lives with this: wait until that work is in ${base}, merge that task's clean branch into this one, or write what stays open until then; never cut the branch from staging or merge staging into it\n`;
}

/** The paths of `changed` that the call names: the file itself or one under a directory given. */
function touching(changed: readonly string[], files: readonly string[]): string[] {
  return changed.filter((p) => files.some((f) => paths.inside(f, p)));
}

/** The groups of `diff-tree --stdin -z --name-only`: a header (the commit asked) and then its paths, each ending in NUL. */
function diffGroups(out: Buffer, header: string): Set<string>[] {
  const groups: Set<string>[] = [];
  for (const token of out.toString("utf8").split("\0")) {
    if (token === header) groups.push(new Set());
    else if (token !== "") groups[groups.length - 1]?.add(token);
  }
  return groups;
}

const FIELDS = /^\u0001([0-9a-f]{40,64})\t(.*)$/s;

/** `log -z --format=%x01%H%x09%s`, with `--name-only` the paths after each commit. */
function logRecords(out: Buffer): { sha: string; subject: string; files: string[] }[] {
  const res: { sha: string; subject: string; files: string[] }[] = [];
  for (const token of out.toString("utf8").split("\0")) {
    const m = FIELDS.exec(token);
    if (m !== null) res.push({ sha: m[1] as string, subject: m[2] as string, files: [] });
    else if (token !== "" && token !== "\n") res[res.length - 1]?.files.push(token.replace(/^\n/, ""));
  }
  return res;
}

const LOG = ["log", "--encoding=UTF-8", "--no-color", "--no-show-signature", "-z", "--format=%x01%H%x09%s"];

/** The answer for the files, once the flow is staging and the question stands; undefined when there is nothing to say. */
async function compare(ctx: JigCtx, staging: string, task: string, files: readonly string[], bounds: Bounds): Promise<StagingFiles | undefined> {
  const run = (args: readonly string[], opts?: ExecOpts): Promise<ExecResult> => git(ctx, ctx.root, args, { ...opts, env: { ...opts?.env, GIT_NO_LAZY_FETCH: "1" } });
  const unanswered: StagingFiles = { kind: "cannot", reason: "git did not answer" };
  const base = cfg(ctx, ctx.keys, "git.base_branch", "main");
  const branch = readStateValue(ctx, task, "branch") ?? "";

  // One listing for staging, the base (origin's, else this clone's) and the task's own branch.
  const stagingRef = `refs/remotes/origin/${staging}`;
  const baseRefs = [`refs/remotes/origin/${base}`, `refs/heads/${base}`];
  const branchRef = branch === "" ? [] : [`refs/heads/${branch}`];
  const listed = await run(["for-each-ref", "--format=%(objectname) %(refname)", stagingRef, ...baseRefs, ...branchRef]);
  if (listed.code !== 0) return unanswered;
  const refs = new Map(outputLines(listed.stdout).map((l) => [l.slice(l.indexOf(" ") + 1), l.slice(0, l.indexOf(" "))]));
  const tip = refs.get(stagingRef);
  if (tip === undefined) {
    return { kind: "cannot", reason: `origin/${staging} is not here (git fetch origin +refs/heads/${staging}:refs/remotes/origin/${staging})` };
  }
  const baseSha = baseRefs.map((r) => refs.get(r)).find((s) => s !== undefined);
  if (baseSha === undefined) return { kind: "cannot", reason: `the base branch ${base} is not here` };

  const own = refs.get(`refs/heads/${branch}`);

  const shallow: StagingFiles = { kind: "cannot", reason: "this clone is shallow (git fetch --unshallow)" };
  const isShallow = async (): Promise<boolean> => text((await run(["rev-parse", "--is-shallow-repository"])).stdout).trim() === "true";
  const merged = await run(["merge-base", tip, baseSha]);
  const fork = text(merged.stdout).trim();
  if (merged.code !== 0 || fork === "") {
    return (await isShallow()) ? shallow : { kind: "cannot", reason: `origin/${staging} and ${base} have no common ancestor` };
  }

  // Against the base and against the common ancestor: a file that differs from the base only because the base moved on was
  // not changed by staging, and one staging changed to what the base has is not its divergence.
  const diffed = await run(["diff-tree", "--stdin", "--always", "-r", "-z", "--no-renames", "--name-only"], { input: `${tip} ${baseSha}\n${tip} ${fork}\n` });
  if (diffed.code !== 0) return unanswered;
  const groups = diffGroups(diffed.stdout, tip);
  if (groups.length !== 2) return unanswered;
  const [fromBase, fromFork] = groups as [Set<string>, Set<string>];
  const wantedFiles = touching([...fromBase].filter((p) => fromFork.has(p)), files);
  if (wantedFiles.length === 0) return undefined;
  if (await isShallow()) return shallow;

  const logged = await run(["-c", "core.quotepath=off", ...LOG, "--no-merges", "--full-history", "--name-only", "--no-renames", "--no-follow", "--stdin"], {
    // Not what the task's own branch holds: that is the task's work, not another's.
    input: `${tip}\n^${baseSha}\n${own === undefined ? "" : `^${own}\n`}--\n${wantedFiles.join("\n")}\n`,
    env: { GIT_LITERAL_PATHSPECS: "1" },
  });
  if (logged.code !== 0) return unanswered;
  const commits = logRecords(logged.stdout);
  // A change that lives only in a merge of staging has no commit to name.
  if (commits.length === 0) return undefined;

  const graph = new Map<string, string[]>();
  const times = new Map<string, number>();
  for (const l of await commitsOf(ctx, [tip], baseSha)) {
    const [time, c, ...ps] = l.split(" ");
    times.set(c as string, Number(time));
    graph.set(c as string, ps);
  }
  const landOf = landings(graph, tip);
  if (commits.some((c) => !landOf.has(c.sha))) return unanswered;
  const order = new Map<string, number>();
  for (const m of landOf.values()) if (!order.has(m)) order.set(m, order.size);

  let done = new Set<string>();
  let unchecked = commits.length > bounds.judged;
  if (!unchecked) {
    // The tips `settled` follows: each commit judged, and the branches its landing merged.
    const tips = new Set(commits.flatMap((c) => [c.sha, ...(graph.get(landOf.get(c.sha) as string) as string[]).slice(1)]));
    unchecked = [...tips].some((t) => lineOf(graph, t).xs.length > bounds.line);
  }
  // A partial clone has no contents at hand, and git downloads them for a patch: nothing here may reach the network.
  if (!unchecked) unchecked = (await run(["config", "--get-regexp", "^(remote\\..*\\.promisor|extensions\\.partialclone)$"])).code === 0;
  if (!unchecked) {
    try {
      done = await settled(ctx, baseSha, tip, commits.map((c) => c.sha));
    } catch {
      unchecked = true;
    }
  }
  const byFile = new Map<string, Set<string>>();
  for (const c of commits.filter((c) => !done.has(c.sha))) {
    const m = landOf.get(c.sha) as string;
    for (const f of c.files) (byFile.get(f) ?? byFile.set(f, new Set()).get(f) as Set<string>).add(m);
  }
  const landed = [...new Set([...byFile.values()].flatMap((s) => [...s]))];
  if (landed.length === 0) return undefined;
  const subjects = await run([...LOG, "--no-walk", "--stdin"], { input: landed.map((m) => `${m}\n`).join("") });
  if (subjects.code !== 0) return unanswered;
  const subjectOf = new Map(logRecords(subjects.stdout).map((r) => [r.sha, r.subject]));
  const landing = (m: string): Landing => ({ sha: m, date: new Date((times.get(m) as number) * 1000).toISOString().slice(0, 10), subject: subjectOf.get(m) ?? "" });
  const changed = [...byFile.keys()].sort(byteCompare).map((path) => ({
    path,
    names: [...(byFile.get(path) as Set<string>)].sort((a, b) => (order.get(b) as number) - (order.get(a) as number)).map(landing),
  }));
  return { kind: "found", staging, base, tip, files: changed, unchecked };
}

/** The stages that come after the plan could still answer a line. */
const LATE_STAGES: ReadonlySet<string> = new Set(["review", "architecture-review", "verify", "consolidate"]);

/**
 * Whether the question does not stand for the task, told without git: a late stage, a task already sent (its own work on
 * staging would name it to itself), an epic's task or a taken branch (neither is cut from the base branch alone).
 */
function notAsked(ctx: JigCtx, task: string, stage: string): boolean {
  if (LATE_STAGES.has(stage)) return true;
  if ((readStateValue(ctx, task, "shipped_head") ?? "") !== "" || (readStateValue(ctx, task, "pr_url") ?? "") !== "") return true;
  return isAdopted(ctx, task) || taskBase(ctx, task) !== cfg(ctx, ctx.keys, "git.base_branch", "main");
}

/**
 * The `staging:` lines of `jig context resolve` for the task's <files>, "" when there is nothing to say. Never throws, never
 * fetches, and asks git nothing about staging until every reason to be silent has been checked.
 */
export async function stagingFileLines(ctx: JigCtx, task: string, files: readonly string[], stage: string, bounds: Bounds = BOUNDS): Promise<string> {
  let staging: string | undefined;
  try {
    const wanted = files.map((f) => paths.cleanRel(f).replace(/\/+$/, "")).filter((f) => f !== "" && f !== ".");
    if (task === "" || wanted.length === 0 || notAsked(ctx, task, stage)) return "";
    staging = await stagingInUse(ctx);
    if (staging === undefined) return "";
    const found = await compare(ctx, staging, task, wanted, bounds);
    return found === undefined ? "" : stagingFileText(found);
  } catch {
    return staging === undefined ? "" : stagingFileText({ kind: "cannot", reason: "git did not answer" });
  }
}
