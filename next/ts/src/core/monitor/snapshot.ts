// What `jig monitor` knows at one moment: plain values, told apart from how they are drawn (screen.ts) and from where they were read
// (collect.ts). `undefined` is always "not known", never "none" and never "stopped".

import type { StageRow } from "./route.ts";
import type { RunResult, Verdict } from "./tests.ts";

/** What a session is called on the screen. */
export interface SessionName {
  /** Its name in the runtime's list of sessions; "" while it has none. */
  readonly title: string;
  /** When it began, in milliseconds since the epoch. */
  readonly began: number;
}

/** Something that runs now. */
export interface Active {
  readonly who: "jig verify" | "tests/run.sh" | "jig task ship" | "agent" | "reviewer" | "helper" | "main session";
  /** The task it belongs to; undefined when that is not known. */
  readonly task: string | undefined;
  /** The session it is of, where it is no task's on the screen. */
  readonly session?: SessionName | undefined;
  /** How long it has run. */
  readonly seconds: number;
  /** What it does, in words; "" when who it is says it all. */
  readonly text: string;
  /** A process it started and left running, while it goes on with something else. */
  readonly background: boolean;
  readonly test: boolean;
  /** The tests that passed and failed so far, and how many test files the run has; only where the test program counts for Jig. */
  readonly tests: (Verdict & { readonly files: number | undefined }) | undefined;
  /** How many more things it does at the same time than the screen lists. */
  readonly more: number;
}

/** The runs of tests of a task: of whoever worked on it, in the sessions and runs before too, never a reviewer's. */
export interface TestRuns {
  readonly runs: number;
  /** How long the run that goes on now has taken; undefined when none does. */
  readonly running: number | undefined;
  readonly last: { readonly at: number; readonly verdict: Verdict | undefined; readonly run?: RunResult | undefined } | undefined;
}

export interface LastStep {
  /** When it began, in milliseconds since the epoch. */
  readonly at: number;
  readonly who: "" | "reviewer";
  readonly text: string;
  readonly test: boolean;
  /** How long it took; undefined while it runs. */
  readonly seconds: number | undefined;
  readonly verdict: Verdict | undefined;
  /** How a run of tests ended, by the record of `jig verify`, a failed test named in its output or its exit status; undefined where none says it. */
  readonly run?: RunResult | undefined;
}

export interface TaskView {
  readonly id: string;
  readonly cls: string;
  /** The depth of the route, "" for a full one. */
  readonly depth: string;
  readonly autopilot: boolean;
  /** `jig task start` gave it a branch; a task may be worked on before. */
  readonly started: boolean;
  readonly files: number | undefined;
  readonly stages: readonly StageRow[];
  /** The repairs of all its runs. */
  readonly repairs: number;
  /** All of them count towards the limit of the run that is on. */
  readonly limited: boolean;
  /** Undefined when the agent's record is not known. */
  readonly tests: TestRuns | undefined;
  /** Nothing goes on until the person does something: the run was stopped, or the session that leads the task ended its turn. */
  readonly waiting: "" | "waiting for you" | "stopped, waiting for you" | "paused";
  /** The last steps, oldest first; undefined when there is no record of them, and `noSteps` then says why. */
  readonly steps: readonly LastStep[] | undefined;
  readonly noSteps: string;
}

/** A session at work on something no task on the screen stands for. */
export interface SessionView extends SessionName {
  /** Its turn is over and nothing of it runs: the next word is the person's. */
  readonly waiting: boolean;
  /** Its last steps and those of the agents it started, oldest first. */
  readonly steps: readonly LastStep[];
}

export interface Snapshot {
  /** The one task that was asked for; undefined when the screen speaks of the whole project. */
  readonly asked?: string | undefined;
  /** Seconds since the epoch. */
  readonly at: number;
  /** How many cores of the whole machine were busy since the last look. */
  readonly cores: { readonly busy: number; readonly of: number } | undefined;
  readonly active: readonly Active[];
  /** What could not be read, one line each. */
  readonly unknown: readonly string[];
  /** The last thing recorded, when nothing runs. */
  readonly last: { readonly seconds: number; readonly text: string } | undefined;
  readonly tasks: readonly TaskView[];
  /** The sessions beside the tasks, by when they began, and how many more there are. */
  readonly sessions: readonly SessionView[];
  readonly moreSessions: number;
  /** Tasks in progress of which nothing was recorded lately. */
  readonly quiet: readonly string[];
}
