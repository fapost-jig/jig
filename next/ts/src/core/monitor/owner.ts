// Whose transcript is whose: which of a session's transcripts is the agent of a task, and which belong to agents that agent
// started, directly or not.
//
// - A session goes from one task to the next, and so may an agent. What a transcript holds belongs to the task it marked last
//   before that; what an agent that marked nothing did, to the task of who started it, as it was at that moment.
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
}

export interface Roles<T> {
  readonly agent: T | undefined;
  /** The agents the task's agent started, directly or not, with what each is called. */
  readonly helpers: ReadonlyMap<T, "reviewer" | "helper">;
}

/** Marks are written to the second in the journal, and a command is asked for a moment before it writes. */
const SLACK_MS = 120_000;

/** The transcripts that are looked at together, and who started whom among them. */
export class Family<T extends Party> {
  readonly all: readonly T[];
  private readonly starters = new Map<string, readonly [by: T, at: number]>();

  constructor(all: readonly T[]) {
    this.all = all;
    for (const p of all) for (const [id, at] of p.uses) this.starters.set(id, [p, at]);
  }

  /** Who started an agent, who started that one, and so on, nearest first. */
  ancestors(p: T): T[] {
    const out: T[] = [];
    for (let a = this.starter(p)?.[0]; a !== undefined && a !== p && !out.includes(a); a = this.starter(a)?.[0]) out.push(a);
    return out;
  }

  /** The task a transcript was at at a moment, `Infinity` for now; undefined when nothing says so. */
  taskAt(p: T, at: number): string | undefined {
    let who = p;
    let when = at;
    // As many steps as there are transcripts: two that name each other as their starter have no first one.
    for (let i = 0; i < this.all.length; i++) {
      // Before its first mark an agent reads its way into the task it then marks.
      if (who.marks.length > 0) return (who.marks.findLast((m) => m.at <= when) ?? (who.marks[0] as Mark)).task;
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
  if (agent === undefined) return { agent, helpers };
  for (const p of all) {
    if (p === agent || !family.ancestors(p).includes(agent)) continue;
    // The agent of another task, started by the session that leads this one, is that task's, and so is whoever it started.
    if (p.marks.length > 0 ? !p.marks.some((m) => m.task === task) : family.taskAt(p, Infinity) !== task) continue;
    helpers.set(p, isReviewer(p) ? "reviewer" : "helper");
  }
  return { agent, helpers };
}

/**
 * Everybody who worked on a task, now or in a session or a run before: who marked a stage of it, by a run where its stages are a
 * run's, and whoever they started. A reviewer, and whoever works for one, is not among them.
 */
export function workersOf<T extends Party>(task: string, byRun: boolean, family: Family<T>): Set<T> {
  const marked = (p: T): boolean => !isReviewer(p) && p.marks.some((m) => m.task === task && m.kind === (byRun ? "run" : "resolve"));
  const out = new Set<T>();
  for (const p of family.all) {
    const line = [p, ...family.ancestors(p)];
    const by = line.findIndex(marked);
    if (by >= 0 && !line.slice(0, by).some(isReviewer)) out.add(p);
  }
  return out;
}

/** What to call an agent that has no part in a task on the screen: by its own marks, else by what it was started as. */
export const callOf = (p: Party): "agent" | "reviewer" | "helper" => (p.marks.some((m) => m.kind === "run") ? "agent" : isReviewer(p) ? "reviewer" : "helper");

const isReviewer = (p: Party): boolean => /review/i.test(p.kind) || /\breview/i.test(p.description) || /ревью/i.test(p.description);
