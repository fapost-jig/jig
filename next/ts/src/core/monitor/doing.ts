// What one agent does now, and when it worked, by its own transcript (follow.ts): the steps that run, what it thinks after, how long it
// has written nothing. Whose task that is, is told elsewhere (owner.ts), and so is what the screen calls it.

import { QUIET_MS } from "./follow.ts";
import type { Step, Stretch, Transcript } from "./follow.ts";

/** What an agent left in the background is its own for this long after its last word, in seconds. */
const LATELY_SECONDS = 3600;

/** An agent; `over`: whoever started it was told that it ended. */
export interface Agent {
  readonly t: Transcript;
  readonly over: boolean;
}

/** One thing an agent does. */
export interface Doing {
  /** `runs`: a step of it does; `thinks`: it is between two; `silent`: it has written nothing for long, and waits for no step. */
  readonly how: "runs" | "thinks" | "silent";
  /** The step that runs, or the one that ended last; undefined before its first. */
  readonly step: Step | undefined;
  readonly seconds: number;
}

/**
 * The steps of an agent that still run. What it sent to the background goes on after its turn: a session's own, and an agent's that
 * waits for it. Once it handed its report over, or its end was told, what it left behind is nobody's any more.
 */
export function left({ t, over }: Agent, now: number): Step[] {
  const gone = over || t.handedBack || (!t.working && now - t.lastAt / 1000 > LATELY_SECONDS);
  return gone && !t.main ? [] : t.running();
}

/** What an agent does now: its running steps, and while its turn lasts what it thinks after. */
export function doing(f: Agent, now: number): Doing[] {
  const { t } = f;
  const since = (ms: number): number => Math.max(0, now - Math.floor(ms / 1000));
  const steps = left(f, now);
  const rows = steps.map((step): Doing => ({ how: "runs", step, seconds: since(step.at) }));
  if (!t.working || f.over || steps.some((s) => !s.background)) return rows;
  const step = t.lastDone;
  if (since(t.lastAt) * 1000 >= QUIET_MS) return [{ how: "silent", step, seconds: since(t.lastAt) }, ...rows];
  // A new turn that has done nothing yet does not go back to the step the one before it ended with.
  return [{ how: "thinks", step, seconds: since(Math.max(step?.end ?? 0, t.turnAt)) }, ...rows];
}

/** What the screen says of it. */
export function wordsOf({ how, step }: Doing): string {
  const words = step === undefined ? "" : `${step.test ? "test: " : ""}${step.text}`;
  if (how === "runs") return step?.asks === true ? "asks you a question" : `${step?.background === true ? "in background: " : ""}${words}`;
  if (how === "silent") return words === "" ? "no agent step" : `no agent step since: ${words}`;
  return words === "" ? "thinking" : `thinking after: ${words}`;
}

/** Whether it is work: a question waits for the person, and of an agent that says nothing it is not known what it does. */
export const isWork = (d: Doing): boolean => d.how === "thinks" || (d.how === "runs" && d.step?.asks !== true);

/** When an agent worked, up to `now`: its own stretches, the last of which goes on while it works, and what it has in the background. */
export function workOf(f: Agent, now: number): Stretch[] {
  const at = doing(f, now).filter(isWork);
  const until = now * 1000;
  const goesOn = at.some((d) => d.how === "thinks" || d.step?.background === false);
  const background = at.flatMap(({ how, step }) => (how === "runs" && step?.background === true ? [{ at: step.at, end: until, folders: step.folders }] : []));
  return [...f.t.work.map((s) => (goesOn && s === f.t.stretch ? { ...s, end: until } : s)), ...background];
}
