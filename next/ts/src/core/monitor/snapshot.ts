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

/** What somebody does now: the last thing they began. */
export interface Operation {
  readonly text: string;
  /** How long it lasts. */
  readonly seconds: number;
  /** How many more things they do beside it, and how many more commands of theirs run in the background. */
  readonly more: number;
  readonly background: number;
}

/** Somebody at work, or a process that runs. */
export interface Active {
  readonly who: "jig verify" | "tests/run.sh" | "jig task ship" | "agent" | "reviewer" | "helper" | "main session" | "command";
  /** `runs`, or `left`: a command whoever would end it is no longer there for, or one of Jig's own that was cut off. */
  readonly mark: "runs" | "left";
  /** The task it belongs to; undefined when that is not known. */
  readonly task: string | undefined;
  /** The session it is of: of a session itself, and of whatever is no task's on the screen. */
  readonly session?: SessionName | undefined;
  /** How long it has run, or somebody has worked: an agent since it was given the work, a session since its present turn began. */
  readonly seconds: number;
  /** What a person knows it by: the task a session leads or else its own name, the step of its plan, what an agent was started for in the words of who started it, what a process is about. "" for none. */
  readonly what: string;
  /** Undefined for a process. */
  readonly operation?: Operation | undefined;
  /** The tests that passed and failed so far, and how many test files the run has; only where the test program counts for Jig. */
  readonly tests: (Verdict & { readonly files: number | undefined }) | undefined;
}

/** What came of a run of tests: the numbers it printed or recorded, and how it ended. With neither it printed no result. */
export interface Result {
  readonly verdict: Verdict | undefined;
  readonly run?: RunResult | undefined;
}

/** The runs of tests of a task: of whoever worked on it, in the sessions and runs before too, never a reviewer's nor one in a copy elsewhere. */
export interface TestRuns {
  readonly runs: number;
  /** Those of them that were a `jig verify` of the whole task; the rest are of the files at hand. */
  readonly whole: number;
  /** How long tests have run for the task in all, the run that goes on included; runs beside each other count once. */
  readonly seconds: number;
  /** The run that goes on now, and its numbers so far where they are known; undefined when none does. */
  readonly running: { readonly seconds: number; readonly verdict: Verdict | undefined } | undefined;
  /** `at`: when it ended, in milliseconds. */
  readonly last: (Result & { readonly at: number }) | undefined;
  /** Where the last run printed no result, the newest one before it that did. */
  readonly before?: (Result & { readonly at: number }) | undefined;
  /** A file of the task that is no text for people was changed `since` the last run ended, or `meanwhile`: the run may not have read it. */
  readonly changed?: "since" | "meanwhile";
}

export interface LastStep extends Result {
  /** When it began, in milliseconds since the epoch. */
  readonly at: number;
  /** "" for whoever leads the task or the session. */
  readonly who: "" | "reviewer" | "helper";
  readonly text: string;
  readonly test: boolean;
  /** How long it took; undefined while it runs. */
  readonly seconds: number | undefined;
  /** A run of tests in the background stands twice, when it was `sent` there and when it `ended`; `failure` is the first test that failed. */
  readonly event?: "sent" | "ended" | "failure" | undefined;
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
  /** The one of them that was written last, and how long ago in seconds; undefined where none of them is there. */
  readonly lastFile?: { readonly name: string; readonly seconds: number } | undefined;
  readonly stages: readonly StageRow[];
  /** The repairs of all its runs. */
  readonly repairs: number;
  /** All of them count towards the limit of the run that is on. */
  readonly limited: boolean;
  /** Undefined when the agent's record is not known. */
  readonly tests: TestRuns | undefined;
  /** Nothing goes on until the person does something: the run was stopped, or the session that leads the task ended its turn. */
  readonly waiting: "" | "waiting for you" | "stopped, waiting for you" | "paused";
  /** Somebody works on it, or a check or a command runs for it. */
  readonly atWork?: boolean;
  /**
   * Nobody is seen to work on it, for so many seconds; undefined while somebody does, and where that is not known. `silent`: its
   * agent has not ended its turn, it only wrote nothing. `unknown`: nothing at all runs, and the transcripts do not say of the task.
   */
  readonly idle?: { readonly seconds: number; readonly silent: boolean } | "unknown" | undefined;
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
  /** Tasks that were set aside by `jig task pause`. */
  readonly paused?: readonly string[];
}
