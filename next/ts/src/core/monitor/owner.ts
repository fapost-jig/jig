// Whose transcript is whose: which of a session's transcripts is the agent of a task, and which belong to agents that agent
// started, directly or not.
//
// - A step is of the task whose worktree it is done in, whoever takes it (places.ts): one session leads two tasks at once. What names
//   no worktree goes by who took the step, as follows.
// - A session goes from one task to the next, and so may an agent. What a transcript holds belongs to the task it marked last
//   before that; what an agent that marked nothing did, to the one task its brief names, else to the task of who started it, as it
//   was at that moment.
// - A task with an autopilot run: the agent is the transcript that marked a stage of the run last (`jig task autopilot <id> stage`).
//   A session may have marked the task before the run began, and it may be the one that started the agent; it is not the agent.
//   That holds after the run's end too: the stages are the run's, and who marked them may still work.
// - A task with no run, or whose run a person took over: the transcript that entered a stage of the task last
//   (`jig context resolve --task <id> --stage`), unless another one that did so started it.
// - One that is still at the task goes before one that has gone on to another.
// - A reviewer enters its stage with `context resolve` too. It is started by the agent, so it is never taken for it.
// - Nobody marked anything: the agent is not known, and nobody is guessed.

import type { Mark } from "./follow.ts";

/** What tells transcripts apart: all but the marks and the tool uses comes from an agent's meta file. */
export interface Party {
  readonly marks: readonly Mark[];
  /** Its tool uses by their id, with when each was made, in milliseconds. */
  readonly uses: ReadonlyMap<string, number>;
  /** The tool use that started the agent; undefined for a session's own transcript. */
  readonly startedBy: string | undefined;
  readonly kind: string;
  readonly description: string;
  /** The tasks an agent's brief names. */
  readonly briefed?: ReadonlySet<string>;
}

export interface Roles<T> {
  readonly agent: T | undefined;
  /** Who else works for the task, with what each is called: whoever its agent started, directly or not, and whoever a brief sent to it. */
  readonly helpers: ReadonlyMap<T, "reviewer" | "helper">;
}

/** What tells whose a step is: when it began, in milliseconds, and the directories it names, the surest first. */
export interface Placing {
  readonly at: number;
  readonly folders: readonly string[];
}

/** Marks are written to the second in the journal, and a command is asked for a moment before it writes. */
const SLACK_MS = 120_000;

/** The transcripts that are looked at together, and who started whom among them. */
export class Family<T extends Party> {
  readonly all: readonly T[];
  private readonly starters = new Map<string, readonly [by: T, at: number]>();
  private readonly ofFolder: (folder: string) => string | undefined;

  /** `ofFolder`: the task whose worktree a folder lies in (places.ts). */
  constructor(all: readonly T[], ofFolder: (folder: string) => string | undefined = () => undefined) {
    this.all = all;
    this.ofFolder = ofFolder;
    for (const p of all) for (const [id, at] of p.uses) this.starters.set(id, [p, at]);
  }

  /** Who started an agent, who started that one, and so on, nearest first. */
  ancestors(p: T): T[] {
    const out: T[] = [];
    for (let a = this.starter(p)?.[0]; a !== undefined && a !== p && !out.includes(a); a = this.starter(a)?.[0]) out.push(a);
    return out;
  }

  /** Whether what somebody does is of a review: a reviewer, or whoever one started. */
  forReview(p: T): boolean {
    return [p, ...this.ancestors(p)].some(isReviewer);
  }

  /** The task a step, or a stretch of work, is of; undefined when nothing says so. */
  taskOfStep(p: T, s: Placing): string | undefined {
    return this.ofFolders(s) ?? this.taskAt(p, s.at);
  }

  /** The task whose worktree a step is done in; undefined for one that is done in none. */
  ofFolders(s: Placing): string | undefined {
    for (const folder of s.folders) {
      const task = this.ofFolder(folder);
      if (task !== undefined) return task;
    }
    return undefined;
  }

  /** The task a transcript was at at a moment, `Infinity` for now; undefined when nothing says so. */
  taskAt(p: T, at: number): string | undefined {
    let who = p;
    let when = at;
    // As many steps as there are transcripts: two that name each other as their starter have no first one.
    for (let i = 0; i < this.all.length; i++) {
      // Before its first mark an agent reads its way into the task it then marks.
      if (who.marks.length > 0) return (who.marks.findLast((m) => m.at <= when) ?? (who.marks[0] as Mark)).task;
      // A session hands out work on another task than the one it is at. Of two that are named neither is taken: one may be an example.
      const own = briefedFor(who);
      if (own !== undefined) return own;
      const by = this.starter(who);
      if (by === undefined) return undefined;
      [who, when] = by;
    }
    return undefined;
  }

  private starter(p: T): readonly [by: T, at: number] | undefined {
    return p.startedBy === undefined ? undefined : this.starters.get(p.startedBy);
  }
}

/** The one task an agent was started for, by its brief. */
export const briefedFor = (p: Party): string | undefined => (p.briefed?.size === 1 ? [...p.briefed][0] : undefined);

/**
 * The roles in the transcripts of the sessions that took a task. `runFrom` is when the task's autopilot run began, in milliseconds;
 * undefined when its stages are not marked by a run.
 */
export function rolesOf<T extends Party>(task: string, runFrom: number | undefined, family: Family<T>): Roles<T> {
  const { all } = family;
  const kind = runFrom === undefined ? "resolve" : "run";
  const lastMark = (p: T): number => p.marks.reduce((at, m) => (m.task === task && m.kind === kind && m.at >= (runFrom ?? 0) - SLACK_MS ? Math.max(at, m.at) : at), 0);
  let marked = all.filter((p) => lastMark(p) > 0);
  if (runFrom === undefined) {
    const set = new Set(marked);
    marked = marked.filter((p) => !family.ancestors(p).some((a) => set.has(a)));
  }
  const still = marked.filter((p) => family.taskAt(p, Infinity) === task);
  if (still.length > 0) marked = still;
  const agent = marked.reduce<T | undefined>((best, p) => (best === undefined || lastMark(p) > lastMark(best) ? p : best), undefined);
  const helpers = new Map<T, "reviewer" | "helper">();
  for (const p of all) {
    // An agent started for the task by a session that is at another one, or that has marked none, works for the task all the same.
    const line = [p, ...family.ancestors(p)];
    if (p === agent || !line.some((a) => (a === agent && a !== p) || briefedFor(a) === task)) continue;
    // The agent of another task, started by the session that leads this one, is that task's, and so is whoever it started.
    if (p.marks.length > 0 ? !p.marks.some((m) => m.task === task) : family.taskAt(p, Infinity) !== task) continue;
    helpers.set(p, isReviewer(p) ? "reviewer" : "helper");
  }
  return { agent, helpers };
}

/**
 * Everybody who worked on a task, now or in a session or a run before: who marked a stage of it, by a run where its stages are a
 * run's, who marked none and was sent to it by a brief, and whoever they started. A reviewer, and whoever works for one, is not among them.
 */
export function workersOf<T extends Party>(task: string, byRun: boolean, family: Family<T>): Set<T> {
  const marked = (p: T): boolean => !isReviewer(p) && (p.marks.some((m) => m.task === task && m.kind === (byRun ? "run" : "resolve")) || (p.marks.length === 0 && briefedFor(p) === task));
  const out = new Set<T>();
  for (const p of family.all) {
    const line = [p, ...family.ancestors(p)];
    const by = line.findIndex(marked);
    if (by >= 0 && !line.slice(0, by).some(isReviewer)) out.add(p);
  }
  return out;
}

/**
 * The tasks a brief names, by the surest way it names any: the folder of a task, then the worktree of one, which may be only where to
 * read, then an id in the text. An id that is a plain word, as `monitor`, is none there: a sentence may use the word for something else.
 * `trees`: the name of the folder task worktrees are made in.
 */
export function tasksNamed(brief: string, ids: readonly string[], trees: string): Set<string> {
  const trim = (w: string): string => w.replace(/^[.-]+|[.-]+$/g, "");
  const under = (folder: string): Set<string> => {
    const name = folder.replace(/[^A-Za-z0-9_]/g, "\\$&");
    return new Set([...brief.matchAll(new RegExp(`(?<![A-Za-z0-9._-])${name}[\\\\/]+([A-Za-z0-9._-]+)`, "g"))].map((m) => trim(m[1] as string)));
  };
  const words = new Set(brief.split(/[^A-Za-z0-9._-]+/).map(trim));
  const ways = [
    ids.filter((id) => under("tasks").has(id)),
    ids.filter((id) => under(trees).has(id)),
    ids.filter((id) => !/^[A-Za-z]+$/.test(id) && words.has(id)),
  ];
  return new Set(ways.find((w) => w.length > 0));
}

/** What to call an agent that has no part in a task on the screen: by its own marks, else by what it was started as. */
export const callOf = (p: Party): "agent" | "reviewer" | "helper" => (p.marks.some((m) => m.kind === "run") ? "agent" : isReviewer(p) ? "reviewer" : "helper");

/** The types of agents that may be started for anything; any other says itself what its agent is for. */
const GENERAL: ReadonlySet<string> = new Set(["", "general-purpose", "claude", "fork"]);
/** The word, also with one before it as in `re-review` and `jig-review`, but not a part of an id such as `ship-rerequests-review` or `pr-review-into-ledger`. */
const REVIEW = /(?<![\w-])(?:\w+-|jig-architecture-)?review(?!\w*-\w)|ревью/i;
/** Who mends what a review found is started with a word for that before it. Right before it, but for the first word, it says what is reviewed: `Label fix review`. */
const MENDS = /(?<![\w-])(?:fix(?:e[sd]|ing)?|mend(?:s|ing)?|repair(?:s|ing)?|address(?:es|ing)?|appl(?:y|ies|ying)|correct(?:s|ing)?)(?![\w-])(?:(?<=^\w+|: \w+)|(?!\s*$))|(?<!\p{L})(?:исправ|чин|почин|устран|дораб|правк|правит)/iu;

/** Whether an agent was started to review: by its type, and by what it was started for where the type says nothing. */
export function isReviewer(p: Party): boolean {
  // A plugin's name before the type is not the type.
  const kind = p.kind.slice(p.kind.lastIndexOf(":") + 1);
  if (/review/i.test(kind)) return true;
  const at = GENERAL.has(kind) ? p.description.search(REVIEW) : -1;
  return at >= 0 && !MENDS.test(p.description.slice(0, at));
}
