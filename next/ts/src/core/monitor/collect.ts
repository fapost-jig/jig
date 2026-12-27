// What `jig monitor` reads at each look, put together into one snapshot: the tasks in progress, the runtime's transcripts, the
// records other Jig processes leave while they run, the machine. It only reads: no record, no store and no task is written, no
// `jig` is started, and git and the machine are asked as seldom as the answer needs. A source that is missing or cannot be read takes
// only its own part of the picture with it, and that part says it is not known.
//
// What it follows it keeps between looks: a transcript is read on from where it was left, the slow facts (how long a stage
// usually takes, the files a task changed) are asked again only after a while.

import type { JigCtx } from "../context.ts";
import { busySeconds } from "../checkout/record.ts";
import { currentBranch } from "../git/read.ts";
import { taskWorktrees, worktreeRoot } from "../housekeeping/worktree.ts";
import { allRuns, stageInProgress } from "../metrics/autopilot-journal.ts";
import type { RunEvent } from "../metrics/autopilot-journal.ts";
import { hasCodexSessions } from "../metrics/codex.ts";
import { marksAfterRun, readMarks } from "../metrics/marks.ts";
import { configDir } from "../metrics/transcripts.ts";
import type { CpuTimes } from "../os/machine.ts";
import { cpuTimes } from "../os/machine.ts";
import { paths } from "../os/paths.ts";
import { readSteps } from "../runsteps.ts";
import type { SeenStep } from "../runsteps.ts";
import { cfg } from "../storage/config.ts";
import { recordValue, runtimeDir, takenRecordsOf, takenRecordsOfTask } from "../storage/checkout.ts";
import { isFile, mtimeMs, readText } from "../storage/monitor-files.ts";
import { cloneRoot } from "../storage/revision.ts";
import { taskDir } from "../storage/state-read.ts";
import { readAutopilotJournal } from "../storage/taskfiles.ts";
import { taskIdsWithState } from "../storage/tasks.ts";
import { shippingSince } from "../task/actions.ts";
import { repairsOf } from "../task/autopilot.ts";
import { candidatesForBranch } from "../task/current.ts";
import { executorSetting, routeDepth, stateGet } from "../task/read.ts";
import { routeStages } from "../task/route.ts";
import { busyHolder, busyTtl, busyValue, realBusyIo } from "../verify/busy.ts";
import type { BusyIo } from "../verify/busy.ts";
import { countsIn } from "../verify/counts.ts";
import { LeftBehind } from "./behind.ts";
import { doing, isWork, left, wordsOf, workOf } from "./doing.ts";
import type { Doing } from "./doing.ts";
import { ChangedFiles, FILES_SECONDS } from "./files.ts";
import type { Step } from "./follow.ts";
import { Followers } from "./follower.ts";
import type { Follower } from "./follower.ts";
import { Family, briefedFor, callOf, isReviewer, rolesOf, tasksNamed, workersOf } from "./owner.ts";
import type { Placing, Roles } from "./owner.ts";
import { Places } from "./places.ts";
import { readUsual, stageRows, without } from "./route.ts";
import type { Span, StageFacts } from "./route.ts";
import { VerifyRuns, failure, lastStep, ofWhole, outcome, ownRuns, testRuns } from "./runs.ts";
import type { Check, Present, Ran, VerifyRun } from "./runs.ts";
import { Sessions } from "./sessions.ts";
import type { Active, LastStep, SessionName, SessionView, Snapshot, TaskView, TestRuns } from "./snapshot.ts";
import { jigCommand, oneLine } from "./words.ts";

/** How long the usual length of a stage is, in seconds: it moves with a finished stage, not with a look. */
const USUAL_SECONDS = 600;
/** A session with no task on the screen works while it, or an agent of its, wrote something within this many seconds. */
const LATELY_SECONDS = 3600;
/** A session that ended its turn is shown for this long after. */
const WAITING_SECONDS = 600;
/** Between two things that go on nobody is at work for a moment: it is said after so many seconds. */
const IDLE_SECONDS = 60;
/** Two looks of an open screen are a few seconds apart: so many between them and the machine slept, or the screen was stopped. */
const SLEPT_SECONDS = 120;
/** Who writes something that long before the look may have written it when the machine was awake again. */
const WOKEN_SECONDS = 30;
/** How many sessions without a task have a place of their own. */
const SESSIONS = 3;
/** The document a stage ends with. */
const WRITES: Readonly<Record<string, string>> = { analyze: "discovery", discover: "discovery", specify: "spec", alternatives: "alternatives", design: "design", plan: "plan" };

/** A session that took a task, by the clone's record of it. */
interface Session {
  readonly id: string;
  /** When the session last ran a Jig command for the task, in seconds. */
  readonly at: number;
  readonly ended: boolean;
}

/** What is known of one task before it is known who works for whom. */
interface Heard {
  readonly id: string;
  /** Its stages are marked by an autopilot run. */
  readonly byRun: boolean;
  /** When its first run began, where its stages are marked by runs: who marked the newest one is its agent. */
  readonly runFrom: number | undefined;
  readonly events: readonly RunEvent[];
  /** When the record of its stages begins, in milliseconds. */
  readonly from: number;
  readonly sessions: readonly Session[];
  readonly followers: readonly Follower[];
}

/** What somebody's doing says of a task: `work` goes on, `asks` waits for the person, `silent` has written nothing for long. */
type State = "work" | "asks" | "silent";

/** The people at work. */
interface Now {
  /** One row for each of them; `leads`: they have no part in a task on the screen. */
  readonly rows: ReadonlyArray<{ readonly row: Active; readonly leads: boolean }>;
  /** What all they do says of each task; one who does something for two tasks stands in the row of one. */
  readonly states: ReadonlyMap<string, ReadonlySet<State>>;
}

/** What is known of everybody at one look. */
interface Known {
  readonly now: number;
  readonly family: Family<Follower>;
  /** Those who may still work: of the others nothing goes on. */
  readonly live: ReadonlySet<Follower>;
  /** The runs of the checks that go on, those that wait for their turn too. */
  readonly checks: readonly Check[];
  /** When the run that holds the clone took it, in milliseconds. */
  readonly held: number | undefined;
  /** A `jig verify` waits where another run holds the clone. */
  readonly waits: boolean;
  /** The ships that go on, by their task. */
  readonly ships: ReadonlyMap<string, Ship>;
}

/** A `jig task ship` that goes on: for how long, and what it does. */
interface Ship {
  readonly seconds: number;
  readonly what: string;
}

/** The sessions beside the tasks; `named`: what each session at work is called, by its id. */
interface Beside {
  readonly sessions: readonly SessionView[];
  readonly more: number;
  readonly named: ReadonlyMap<string, SessionName>;
}
const NOBODY: Beside = { sessions: [], more: 0, named: new Map() };

/** What there is of the runs of the checks: all of them, and when the one that holds the clone took it, in milliseconds. */
interface Checks {
  readonly all: readonly Check[];
  readonly held: number | undefined;
}

interface Kept<T> {
  readonly at: number;
  readonly value: T;
}

export interface MonitorOpts {
  /** The one task to show, whatever its state; every task in progress without it. */
  readonly task?: string | undefined;
  /** How many of a task's last steps to give. */
  readonly steps: number;
  /** Seams for tests: the record of a running `jig verify`, the machine's cores, and the files its processes write to. */
  readonly busyIo?: BusyIo;
  readonly cpu?: () => CpuTimes | undefined;
  readonly written?: () => readonly string[] | undefined;
}

export class Collector {
  private readonly ctx: JigCtx;
  private readonly opts: MonitorOpts;
  private readonly followers: Followers;
  private readonly behind: LeftBehind;
  private readonly files: ChangedFiles;
  private readonly runs: VerifyRuns;
  private cpu: CpuTimes | undefined;
  private usual: Kept<Map<string, number>> | undefined;
  private clone: Kept<{ readonly trees: ReadonlyMap<string, string>; readonly places: Places }> | undefined;
  private readonly known = new Sessions();
  /** When the last look was, in seconds, and when the machine slept since the first one. */
  private lookedAt: number | undefined;
  private readonly slept: Span[] = [];
  /** The sessions that had a place at the last look. */
  private placed: ReadonlySet<string> = new Set();
  /** The runs of the checks that were seen at the last look, and the task each was found to be of. */
  private checking: ReadonlyMap<string, string | undefined> = new Map();

  /** `ctx.root` is the main checkout of the clone: the tasks and the records of every worktree are there. */
  constructor(ctx: JigCtx, opts: MonitorOpts) {
    this.ctx = ctx;
    this.opts = opts;
    this.followers = new Followers(configDir(ctx.env), (brief) => tasksNamed(brief, this.open(), paths.basename(worktreeRoot(ctx))), (path) => this.clone?.value.places.nameOf(path));
    this.behind = new LeftBehind(ctx.exec, this.followers, opts.written);
    this.files = new ChangedFiles(ctx);
    this.runs = new VerifyRuns(ctx);
    this.cpu = this.cores();
  }

  private cores(): CpuTimes | undefined {
    return (this.opts.cpu ?? cpuTimes)();
  }

  async look(): Promise<Snapshot> {
    const { ctx } = this;
    const { task: asked } = this.opts;
    const now = ctx.clock.epoch();
    const unknown: string[] = [];
    /** One part of the picture: what it gives, or `none` with a line saying which part is not known. */
    const part = async <T>(name: string, none: T, f: () => T | Promise<T>): Promise<T> => {
      try {
        return await f();
      } catch {
        unknown.push(`${name}: unknown`);
        return none;
      }
    };

    const before = this.cpu;
    this.cpu = await part("cores", undefined, () => this.cores());
    const cores = busyCores(before, this.cpu);

    if (this.usual === undefined || now - this.usual.at >= USUAL_SECONDS) this.usual = { at: now, value: readUsual(ctx) };

    const said = await part<readonly SeenStep[]>("steps of Jig's commands", [], () => readSteps(ctx.root, this.busyIo));
    const ttl = busyTtl(cfg(ctx, ctx.keys, "verify.busy_ttl", "30m"));
    const { all: runs, held } = await part<Checks>("jig verify", { all: [], held: undefined }, () => this.verifying(said, ttl, now));
    const checks = runs.filter((c) => c.state !== "stopped");
    const places = await part("worktrees", undefined, async () => (await this.checkouts(now)).places);
    const ofFolder = (folder: string): string | undefined => places?.taskOf(folder);
    // Whoever else works in the clone is shown beside the tasks. A screen that was asked for one task speaks of that one only: of the
    // others it takes the agents that were started for it and whoever did something in its worktree.
    const all = await part("sessions", [], () => this.others(now));
    const line = new Family(all, ofFolder);
    const others = asked === undefined ? all : all.filter((f) => [f, ...line.ancestors(f)].some((a) => briefedFor(a) === asked) || f.t.steps().some((s) => line.ofFolders(s) === asked));
    settle(all);
    const worked = new Set(others.flatMap((f) => doing(f, now).flatMap((d) => line.ofFolders(placingOf(d)) ?? briefedFor(f) ?? [])));
    for (const c of checks) if (c.task !== undefined) worked.add(c.task);
    for (const s of said) if (!s.stopped && s.task !== "") worked.add(s.task);
    const { shown, quiet, paused } = await part("tasks", { shown: asked === undefined ? [] : [asked], quiet: [], paused: [] }, () => this.choose(now, worked));
    const heard: Heard[] = [];
    for (const id of shown) {
      const h = await part(id, undefined, () => this.hear(id));
      if (h !== undefined) heard.push(h);
    }
    // One session may lead several of them, one after another: who works for whom is asked over all of them at once.
    const family = new Family([...new Set([...heard.flatMap((h) => h.followers), ...others])], ofFolder);
    // Also by the session that is left out above: it is the one told of the end of an agent it started.
    settle([...new Set([...all, ...family.all])]);
    this.noteSleep(now, family.all);
    const floor = now - busySeconds(ctx);
    const live = new Set(heard.flatMap((h) => h.followers.filter((f) => h.sessions.some((s) => s.id === f.session && !s.ended && Math.max(s.at, Math.floor(f.t.lastAt / 1000)) >= floor))));
    for (const f of others) live.add(f);
    const ships = new Map<string, Ship>();
    for (const { id } of heard) {
      await part("jig task ship", undefined, () => {
        const ship = this.shipping(id, said, now);
        if (ship !== undefined) ships.set(id, ship);
      });
    }
    const known: Known = { now, family, live, checks, held, waits: ttl > 0, ships };
    const roles = new Map(heard.map((h) => [h.id, rolesOf(h.id, h.runFrom, family)]));
    const taskOf = this.taskOnScreen(family, new Set([...roles.keys()].filter((id) => this.isOpen(id))));
    const { sessions, more, named } = await part("sessions", NOBODY, () => (asked !== undefined ? NOBODY : this.beside(others, roles, taskOf, now)));

    const { rows, states } = nowOf(taskOf, roles, known, asked, named);
    // Those that somebody works on stand first; within either half by name, so that the picture does not jump.
    const goesOn = ({ id }: Heard): boolean => checks.some((c) => c.task === id) || ships.has(id) || states.get(id)?.has("work") === true;
    const order = [...heard.filter(goesOn), ...heard.filter((h) => !goesOn(h))];
    const nothing = checks.length + ships.size + rows.length === 0;
    const tasks: TaskView[] = [];
    for (const h of order) {
      const view = await part(h.id, undefined, () => this.task(h, roles.get(h.id) as Roles<Follower>, known, taskOf, goesOn(h), states.get(h.id) ?? new Set(), nothing));
      if (view !== undefined) tasks.push(view);
    }
    const behind = await part("commands left behind", [], () => this.leftBehind(known, named));
    const shipRow = (task: string): Active[] => [ships.get(task)].flatMap((s) => (s === undefined ? [] : [{ who: "jig task ship", mark: "runs", task, ...s, tests: undefined }]));
    const cut = [
      ...runs.filter((c) => c.state === "stopped").map(checkRow),
      ...said.filter((s) => s.stopped && s.command === "jig task ship").map((s): Active => ({ who: s.command, mark: "left", task: s.task, seconds: s.seconds, what: cutText(s.step), tests: undefined })),
    ];
    // Of the checks the one that runs is the clone's; of what is said of the others a screen of one task has its own.
    const ofThis = (a: Active): boolean => asked === undefined || a.task === asked;
    const active = [
      ...checks.filter((c) => c.state === "runs" || asked === undefined || c.task === asked).map(checkRow),
      ...order.flatMap(({ id }) => [...shipRow(id), ...rows.filter((r) => !r.leads && r.row.task === id).map((r) => r.row)]),
      ...rows.filter((r) => r.leads).map((r) => r.row),
      ...cut.filter(ofThis),
      ...behind,
    ];
    const last = active.length > 0 ? undefined : await part("last activity", undefined, () => this.lastActivity(known, taskOf));
    return { asked, at: now, cores, active, unknown, last, tasks, sessions, moreSessions: more, quiet, paused };
  }

  /** Notes that the machine slept since the last look: much time has passed, and nobody wrote anything in it. */
  private noteSleep(now: number, all: readonly Follower[]): void {
    const at = (this.lookedAt ?? now) * 1000;
    this.lookedAt = now;
    if (now * 1000 - at < SLEPT_SECONDS * 1000) return;
    const within = (x: number | undefined): boolean => x !== undefined && x > at && x < (now - WOKEN_SECONDS) * 1000;
    if (!all.some((f) => within(f.t.lastAt) || f.t.turns.some(within) || f.t.steps().some((s) => within(s.at) || within(s.end)))) this.slept.push({ at, end: now * 1000 });
  }

  /**
   * The tasks to show, the ones in progress of which nothing was recorded within the busy window, and those set aside. `worked` are those a
   * `jig verify` runs for now, or somebody at work does something for: who was started for one, or works in its worktree.
   */
  private choose(now: number, worked: ReadonlySet<string>): { shown: string[]; quiet: string[]; paused: string[] } {
    const { ctx } = this;
    if (this.opts.task !== undefined) return { shown: [this.opts.task], quiet: [], paused: [] };
    const shown: string[] = [];
    const quiet: string[] = [];
    const paused: string[] = [];
    const floor = now - busySeconds(ctx);
    for (const id of this.open()) {
      const g = (key: string): string => stateGet(ctx, id, key);
      if (g("paused") === "true") {
        paused.push(id);
        continue;
      }
      // Somebody does something for it, whether or not anybody entered a stage of it.
      const running = shippingSince(ctx, id) !== "" || worked.has(id);
      const point = this.events(id).at(-1);
      // Filed for later: nobody entered a stage of it.
      if (g("branch") === "" && point === undefined && !running) continue;
      // The run is over and nothing goes on for the task: what is left is a person's step, and `jig status` names it.
      if (point?.event === "end" && !running) continue;
      const heard = Math.max(0, ...this.sessions(id).filter((s) => !s.ended).map((s) => s.at), point === undefined ? 0 : Math.floor(Date.parse(point.at) / 1000));
      if (running || heard >= floor) shown.push(id);
      // One that was only looked at once and is still filed for later is not in progress.
      else if (g("branch") !== "") quiet.push(id);
    }
    return { shown, quiet, paused };
  }

  /** The tasks that are not over. */
  private open(): string[] {
    return taskIdsWithState(this.ctx).filter((id) => this.isOpen(id));
  }

  private isOpen(id: string): boolean {
    return ["active", "ready"].includes(stateGet(this.ctx, id, "status"));
  }

  /**
   * The record of the task's stages: the journal of its autopilot runs, or the marks where no run, or none any more, keeps them. All
   * its runs: a task that was taken up again went through the stages of the run before too.
   */
  private events(id: string): RunEvent[] {
    const runs = allRuns(readAutopilotJournal(this.ctx, id));
    if (runs.length === 0) return readMarks(this.ctx, id);
    return [...runs, ...marksAfterRun(this.ctx, id)];
  }

  private sessions(id: string): Session[] {
    return (takenRecordsOfTask(this.ctx, id) ?? []).map((r) => ({
      id: r.name,
      at: r.mtime,
      ended: (recordValue(r.file, "ended") ?? "") !== "",
    }));
  }

  /**
   * The transcripts of the sessions that work in the clone now, whatever they work on. One that was closed is told by the clone's
   * record of it, unless it went on after that.
   */
  private async others(now: number): Promise<Follower[]> {
    const { ctx } = this;
    const base = configDir(ctx.env);
    if (base === undefined) return [];
    const from = (now - LATELY_SECONDS) * 1000;
    const ids = this.known.since(base, [ctx.root, ...(await this.checkouts(now)).trees.values()], from, now * 1000);
    const closed = (id: string): number => Math.max(0, ...takenRecordsOf(ctx, id).map((f) => Date.parse(recordValue(f, "ended") ?? "") || 0));
    const all = ids.map((id) => this.followers.of([id], from)).filter((of) => {
      const last = Math.max(0, ...of.map((f) => f.t.lastAt));
      return last >= from && last > closed(of[0]?.session ?? "") + 5000;
    });
    return all.flat();
  }

  // --- a run of the checks ---------------------------------------------------------------------------------------------------

  private get busyIo(): BusyIo {
    return this.opts.busyIo ?? realBusyIo;
  }

  /**
   * The runs of the checks in the clone, whoever holds it first. The record of its step says of a `jig verify` at which part it is and
   * whom it waits for; the record of the clone, for how long it has checked and what its tests came to. One that leaves no step, of an
   * older Jig or by `tests/run.sh`, is known by the clone's record alone.
   */
  private async verifying(said: readonly SeenStep[], ttl: number, now: number): Promise<Checks> {
    const { ctx } = this;
    const dir = paths.join(cloneRoot(ctx.root), ".ai", "runtime", "verify");
    const file = paths.join(dir, "busy", "run");
    const holder = ttl <= 0 ? undefined : busyHolder(this.busyIo, dir, ttl);
    const pid = holder === undefined ? undefined : busyValue(file, "pid");
    const direct = holder !== undefined && busyValue(file, "by") === "tests/run.sh";
    const checking = new Map<string, string | undefined>();
    /** The task of a checkout, asked once for a run, of git as it is then: the branch may change, whose run it is does not. */
    const taskOf = async (run: string, checkout: string): Promise<string | undefined> => {
      if (this.checking.has(run)) checking.set(run, this.checking.get(run));
      else if (!checking.has(run)) {
        this.clone = undefined;
        const branch = [...(await this.checkouts(now)).trees].find(([, path]) => paths.same(path, checkout))?.[0];
        const of = branch === undefined ? [] : await candidatesForBranch(ctx, branch);
        checking.set(run, of.length === 1 ? of[0] : undefined);
      }
      return checking.get(run);
    };
    const steps = said.filter((s) => s.command === "jig verify");
    const holds = steps.find((s) => String(s.pid) === pid);
    const all: Check[] = [];
    if (holder !== undefined) {
      const [seconds, checkout] = holder;
      const run = `${checkout} ${pid} ${busyValue(file, "since")}`;
      const task = await taskOf(run, checkout);
      if (!direct && task !== undefined) this.runs.saw(`${checkout} ${pid}`, task, (now - seconds) * 1000, now * 1000);
      const waits = holds !== undefined && holds.waits !== "";
      if (!waits) all.push({ state: "runs", who: direct ? "tests/run.sh" : "jig verify", task, where: paths.basename(checkout), seconds, counts: countsIn(readText(file) ?? ""), part: holds?.step ?? "" });
    }
    for (const s of steps) {
      if (s === holds && s.waits === "") continue;
      const run = `${s.checkout} ${s.pid} step ${s.began}`;
      const task = await taskOf(run, s.checkout);
      const state = s.stopped ? "stopped" : s.waits !== "" ? "waits" : "runs";
      // One that has not come to its first part may be about to wait. One that was cut off ran up to when it was last alive.
      if (state !== "waits" && s.step !== "" && task !== undefined) this.runs.saw(`${s.checkout} ${s.pid}`, task, s.checks * 1000, (s.began + s.seconds) * 1000, s.stopped);
      const mine = holder?.[1] === s.waits;
      const other = state !== "waits" ? undefined : await taskOf(mine ? `${s.waits} ${pid} ${busyValue(file, "since")}` : `${s.waits} waited for`, s.waits);
      const waitsFor = `${mine && direct ? "tests/run.sh" : "the verify"} ${other === undefined ? `in ${paths.basename(s.waits)}` : `of ${other}`}`;
      all.push({ state, who: "jig verify", task, where: paths.basename(s.checkout), seconds: s.seconds, counts: undefined, part: s.step, ...(state === "waits" ? { waitsFor } : {}) });
    }
    this.checking = checking;
    return { all, held: holder === undefined ? undefined : (now - holder[0]) * 1000 };
  }

  /** The ship of a task that goes on: by the record of its step, or, of one of an older Jig, by the one it leaves while it waits for CI. */
  private shipping(id: string, said: readonly SeenStep[], now: number): Ship | undefined {
    const step = said.find((s) => s.command === "jig task ship" && s.task === id && !s.stopped);
    if (step !== undefined) return { seconds: step.seconds, what: step.step };
    const since = Date.parse(shippingSince(this.ctx, id));
    return Number.isFinite(since) ? { seconds: Math.max(0, now - Math.floor(since / 1000)), what: "waits for CI" } : undefined;
  }

  // --- one task --------------------------------------------------------------------------------------------------------------

  /** What a task's records say of it, its transcripts read up to now. */
  private hear(id: string): Heard {
    const events = this.events(id);
    const autopilot = stateGet(this.ctx, id, "autopilot");
    // The stages are the run's, after its end too, unless a person took the task over.
    const byItsRun = events[0]?.event === "start" && stateGet(this.ctx, id, "autopilot_handover") === "";
    const from = events[0] === undefined ? 0 : Date.parse(events[0].at);
    const sessions = this.sessions(id);
    const byRun = autopilot === "on" || autopilot === "stopped";
    return { id, byRun, runFrom: byItsRun ? from : undefined, events, from, sessions, followers: this.followers.of(sessions.map((s) => s.id), from) };
  }

  private async task(h: Heard, roles: Roles<Follower>, known: Known, taskOf: TaskOf, atWork: boolean, states: ReadonlySet<State>, nothing: boolean): Promise<TaskView> {
    const { ctx } = this;
    const { id, events, from } = h;
    const { family, now, live } = known;
    const g = (key: string): string => stateGet(ctx, id, key);
    const cls = g("class");
    const { depth } = routeDepth(ctx, id);
    const route = routeStages(cls, depth)
      .split(", ")
      .filter((s) => s !== "");

    const { agent, helpers } = roles;
    const members = new Set<Follower>([...(agent === undefined ? [] : [agent]), ...helpers.keys(), ...workersOf(id, h.runFrom !== undefined, family)]);
    // Of who works for the task all that was done while they were at it; of anybody else what was done in its worktree.
    const its = (f: Follower) => (s: Placing): boolean => taskOf(f, s) === id && (members.has(f) || family.ofFolders(s) === id);
    const ours: Ours = (f) => (s) => s.at >= from && its(f)(s);
    const people = family.all.filter((f) => members.has(f) || f.t.steps().some(ours(f)));

    const [check, turn] = (["runs", "waits"] as const).map((state) => known.checks.find((c) => c.task === id && c.state === state));
    const recorded = this.runs.of(id).filter((r) => r.end >= from);
    const worked = (who: readonly Follower[]): Span[] => without(who.flatMap((f) => (live.has(f) ? workOf(f, now) : f.t.work).filter(its(f))), this.slept);
    const work = this.workOn(id, worked(people), recorded, known);
    const absent = h.sessions.filter((s) => s.at * 1000 >= from && !family.all.some((f) => f.session === s.id));
    const ran = this.ranFor(id, people, known, ours, recorded);
    const whole = (c: Check | undefined): boolean => c !== undefined && ofWhole(c, ran.steps.filter((s) => !ran.lost.has(s)), now);
    const consolidated = g("pr_url") !== "" && g("knowledge_consolidated") === "true";
    const stages = stageRows(route, events, new Date(now * 1000).toISOString(), this.usual?.value ?? new Map(), {
      gate: g("gate"),
      work,
      partly: absent.length > 0,
      checking: whole(check) ? check?.seconds : undefined,
      waits: whole(turn),
      checked: ownRuns(ran).filter((r) => r.narrow === false),
      reviews: people.filter(isReviewer).flatMap((f) => f.t.turns).sort((a, b) => a - b),
      ...this.reviewOf(id, people.filter((f) => family.forReview(f)), worked, work, absent.length > 0, known),
      written: new Set(Object.keys(WRITES).filter((stage) => isFile(paths.join(taskDir(ctx, id), `${WRITES[stage]}.md`)))),
      consolidated,
    });

    let waiting: TaskView["waiting"] = "";
    if (g("paused") === "true") waiting = "paused";
    else if (atWork) waiting = "";
    else if (g("autopilot") === "stopped") waiting = "stopped, waiting for you";
    else if (states.has("asks")) waiting = "waiting for you";
    // The session that leads the task, and has not gone on to another, ended its turn, and nothing goes on for the task: the next word
    // is the person's.
    else if (states.size === 0 && agent?.t.main === true && !agent.t.working && live.has(agent) && family.taskAt(agent, Infinity) === id && stageInProgress(events) !== undefined && !consolidated) waiting = "waiting for you";

    const repairs = events.filter((e) => e.event === "repair").length;
    const changed = await this.files.of(id, (await this.checkouts(now)).trees.get(g("branch")), now);
    const failures = [...recorded.map((r) => r.first), check?.counts?.first].flatMap((f) => (f === undefined ? [] : [failure(f)]));
    const result = (s: Step): ReturnType<typeof outcome> => outcome(s, ran);
    const steps = people.flatMap((f) => f.t.steps().filter(ours(f)).flatMap((s) => lastStep(s, helpers.get(f) ?? (f === agent ? "" : voiceOf(f)), result)));
    return {
      id,
      cls,
      depth: depth === "full" ? "" : depth,
      autopilot: h.byRun,
      started: g("branch") !== "",
      files: changed?.count,
      lastFile: changed?.last === undefined ? undefined : { name: oneLine(paths.basename(changed.last.name)), seconds: Math.max(0, now - Math.floor(changed.last.at / 1000)) },
      stages,
      repairs,
      // A run's limit counts from its start, or from where a person let it go on.
      limited: repairs === repairsOf(ctx, id),
      tests: this.tests(ran, known, { check, whole: whole(check) }, changed?.tested?.at, absent.length === 0 && people.some((f) => !family.forReview(f))),
      waiting,
      atWork,
      idle: atWork || waiting !== "" || this.byCodex(id) ? undefined : idleFor(work, absent, states.has("silent"), now, nothing),
      steps: people.length === 0 ? undefined : newest([...steps, ...failures], this.opts.steps),
      noSteps: people.length > 0 ? "" : this.noSteps(id, h.followers),
    };
  }

  /**
   * When somebody worked on a task, oldest first: its people as their transcripts tell it, and Jig's own commands for it. Undefined
   * where nobody is known, or Codex leads it, whose sessions are not read: then nothing says when nobody did.
   */
  private workOn(id: string, spans: readonly Span[], recorded: readonly VerifyRun[], { now, checks, ships }: Known): Span[] | undefined {
    if (spans.length === 0 || this.byCodex(id)) return undefined;
    const until = now * 1000;
    const commands = [...checks.filter((c) => c.task === id), ...[ships.get(id)].flatMap((s) => s ?? [])].map(({ seconds }) => ({ at: until - seconds * 1000, end: until }));
    return [...spans, ...without([...recorded, ...commands], this.slept)].sort((a, b) => a.at - b.at);
  }

  /**
   * When its reviewers worked on a task, and for how long the last of them has been silent. Undefined where nobody can tell: Codex
   * reviews, or somebody who took the task has no transcript and no reviewer is seen.
   */
  private reviewOf(id: string, reviewers: readonly Follower[], worked: (who: readonly Follower[]) => Span[], work: readonly Span[] | undefined, partly: boolean, { now, live }: Known): Pick<StageFacts, "reviewing" | "silent"> {
    const spans = worked(reviewers).sort((a, b) => a.at - b.at);
    if (work === undefined || executorSetting(this.ctx, id, "review_runtime").value === "codex" || (partly && spans.length === 0)) return {};
    const does = reviewers.filter((f) => live.has(f)).flatMap((f) => doing(f, now));
    const silent = does.some((d) => d.how !== "silent") ? undefined : does.map((d) => d.seconds).sort((a, b) => a - b)[0];
    if (spans.length > 0) return { reviewing: spans, silent };
    // A review that was signed, though no reviewer was seen, was somebody's own, up to then.
    const signed = mtimeMs(paths.join(taskDir(this.ctx, id), "receipt")) ?? 0;
    return { reviewing: work.filter((s) => s.at < signed).map((s) => ({ at: s.at, end: Math.min(s.end, signed) })) };
  }

  /** What there is of the runs of tests of a task by `workers`. */
  private ranFor(id: string, workers: readonly Follower[], { family, now, live }: Known, ours: Ours, recorded: readonly VerifyRun[]): Ran {
    const places = this.clone?.value.places;
    // A copy somewhere else is a place to try things in: what fails there says nothing of the task.
    const here = (s: Step): boolean => s.ran === undefined || places === undefined || places.has(s.ran);
    const lost = new Map<Step, number>();
    const verifies: Step[] = [];
    const stepsOf = (f: Follower): Step[] => {
      const running = live.has(f) ? left(f, now) : [];
      const open = f.t.running().filter((s) => s.test);
      // Of one whose agent is gone the last thing known is what it printed, or what its agent wrote.
      for (const s of open) if (!running.includes(s)) lost.set(s, Math.max(s.at, (s.output === undefined ? undefined : mtimeMs(s.output)) ?? f.t.lastAt));
      const all = [...f.t.testRuns, ...open].filter(ours(f));
      verifies.push(...all.filter((s) => s.verify !== false));
      return all.filter(here);
    };
    const by = (reviewers: boolean): Step[] => workers.filter((f) => family.forReview(f) === reviewers).flatMap(stepsOf);
    const [steps, reviewed] = [by(false), by(true)];
    return { steps, reviewed, recorded: [...recorded, ...this.runs.stopped(id, now * 1000, verifies, lost)], lost, verifies };
  }

  /** The row of tests of a task; undefined when who may have run some is not known. `all`: everybody who took it is. */
  private tests(ran: Ran, { now, held, waits }: Known, present: Pick<Present, "check" | "whole">, changed: number | undefined, all: boolean): TestRuns | undefined {
    const open = ran.verifies.filter((s) => s.end === undefined);
    const theirs = open.length > 0 && !open.some((s) => ran.steps.includes(s));
    const runs = testRuns(ran, { ...present, theirs, waits, held, changed, slept: this.slept, now });
    // "Not run yet" is said only by the transcripts of everybody who took the task since then.
    return runs.runs === 0 && !all ? undefined : runs;
  }

  /** The commands of agents that have finished, or of sessions no longer at work, that are still alive. */
  private async leftBehind({ now, live }: Known, named: ReadonlyMap<string, SessionName>): Promise<Active[]> {
    const mine = new Set([...live].flatMap((f) => left(f, now).flatMap((s) => s.process ?? [])));
    const found = await this.behind.look(now, (process) => mine.has(process));
    if (found.length === 0) return [];
    const family = new Family(this.followers.values(), (folder) => this.clone?.value.places.taskOf(folder));
    return found
      .map(({ by, step, sure }): Active => {
        const who = by.t.main ? "a session no longer at work" : `${callOf(by) === "agent" ? "an" : "a"} ${callOf(by)} that has finished`;
        const text = `${sure ? "left running" : "may still run"}: ${step.test ? "test: " : ""}${step.text}, by ${who}`;
        return { who: "command", mark: "left", task: family.taskOfStep(by, step), session: named.get(by.session), seconds: Math.max(0, now - Math.floor(step.at / 1000)), what: text, tests: undefined };
      })
      .filter((a) => this.opts.task === undefined || a.task === this.opts.task)
      .sort((a, b) => b.seconds - a.seconds);
  }

  /** Why the steps of a task's agent are not known. */
  private noSteps(id: string, all: readonly Follower[]): string {
    const { ctx } = this;
    if (all.length > 0) return "unknown, no session here marked a stage of this task";
    if (this.byCodex(id)) return "not available for Codex";
    return `unknown, no Claude Code session of this task was found${hasCodexSessions(ctx.env) ? "; those of Codex are not read" : ""}`;
  }

  private byCodex(id: string): boolean {
    const { ctx } = this;
    return [stateGet(ctx, id, "executor_implement_runtime"), cfg(ctx, ctx.keys, "executor.implement_runtime", "")].includes("codex");
  }

  /**
   * The task a step is of, for a screen that shows the tasks `shown`, those that are not over. Any other holds nobody after the last
   * thing recorded of it, also when it is asked for: what a session goes on with then, itself or by those it starts, is no task's. One
   * that is not over but whose run ended holds after that only what is done in its worktree, by who was started for it or marked a stage
   * of it since, or in a turn that began before the end.
   */
  private taskOnScreen(family: Family<Follower>, shown: ReadonlySet<string>): TaskOf {
    const ends = new Map<string, number>();
    const endOf = (task: string): number => {
      const last = this.events(task).at(-1);
      return shown.has(task) && last?.event !== "end" ? Infinity : Date.parse(last?.at ?? "1970-01-01T00:00:00Z");
    };
    return (f, s) => {
      const task = family.taskOfStep(f, s);
      if (task === undefined) return undefined;
      const end = ends.get(task) ?? endOf(task);
      ends.set(task, end);
      if (s.at <= end) return task;
      const its = shown.has(task) && (family.ofFolders(s) === task || [f, ...family.ancestors(f)].some((a) => briefedFor(a) === task || takenUp(a, s.at, task, end)) || (f.t.turns.findLast((at) => at <= s.at) ?? 0) <= end);
      return its ? task : undefined;
    };
  }

  /**
   * The sessions whose work no task on the screen stands for: not one that leads such a task, itself or as who started the agent of a
   * run that is on.
   */
  private beside(others: readonly Follower[], roles: ReadonlyMap<string, Roles<Follower>>, taskOf: TaskOf, now: number): Beside {
    const { ctx } = this;
    const groups = new Map<string, Follower[]>();
    for (const f of others) groups.set(f.session, [...(groups.get(f.session) ?? []), f]);
    const running = new Set([...roles].filter(([id]) => stateGet(ctx, id, "autopilot") === "on").map(([, r]) => r.agent));
    const named = new Map<string, SessionName>();
    const found: Array<{ readonly id: string; readonly lastAt: number; readonly view: SessionView }> = [];
    for (const [id, of] of groups) {
      // One that was resumed in another folder of the clone has a transcript in each.
      const mains = of.filter((f) => f.t.main).sort((a, b) => b.t.lastAt - a.t.lastAt);
      const main = mains[0];
      if (main === undefined) continue;
      const starts = mains.map((f) => f.t.firstAt).filter((at) => at > 0);
      const name: SessionName = { title: mains.find((f) => f.t.title !== "")?.t.title ?? "", began: starts.length > 0 ? Math.min(...starts) : 0 };
      named.set(id, name);
      // The newest that has a mark tells what the session is at: it marks nothing again when it is resumed.
      const at = mains.find((f) => f.marks.length > 0) ?? main;
      if (taskOf(at, { at: Infinity, folders: at.t.lastDone?.folders ?? [] }) !== undefined || of.some((f) => running.has(f))) continue;
      const lastAt = Math.max(...of.map((f) => f.t.lastAt));
      const waiting = !of.some((f) => doing(f, now).length > 0);
      if (waiting && now - lastAt / 1000 > WAITING_SECONDS) continue;
      const steps = newest(of.flatMap((f) => f.t.steps().filter((s) => taskOf(f, s) === undefined).flatMap((s) => lastStep(s, voiceOf(f), ({ verdict, run }) => ({ verdict, run })))), this.opts.steps);
      found.push({ id, lastAt, view: { ...name, waiting, steps } });
    }
    // Who works goes before who waits, and who has a place keeps it: the newest changes with every look, the screen should not.
    const rank = ({ id, view }: (typeof found)[number]): number => (view.waiting ? 2 : 0) + (this.placed.has(id) ? 0 : 1);
    const placed = found.sort((a, b) => rank(a) - rank(b) || b.lastAt - a.lastAt).slice(0, SESSIONS).sort((a, b) => a.view.began - b.view.began);
    this.placed = new Set(placed.map((p) => p.id));
    return { sessions: placed.map((p) => p.view), more: found.length - placed.length, named };
  }

  /** The checkouts of the clone by the branch each is on, and what they say of a folder. */
  private async checkouts(now: number): Promise<{ readonly trees: ReadonlyMap<string, string>; readonly places: Places }> {
    const { ctx } = this;
    if (this.clone === undefined || now - this.clone.at >= FILES_SECONDS) {
      const [known, here] = await Promise.all([taskWorktrees(ctx), currentBranch(ctx)]);
      const trees = new Map(known);
      if (here !== undefined && here !== "") trees.set(here, ctx.root);
      const open = new Set(this.open());
      const of = new Map<string, string[]>();
      for (const id of taskIdsWithState(ctx)) {
        const branch = stateGet(ctx, id, "branch");
        if (branch !== "") of.set(branch, [...(of.get(branch) ?? []), id]);
      }
      // A branch may have been a finished task's before: the open one has it now.
      const taskOf = (branch: string): string | undefined => {
        const ids = of.get(branch) ?? [];
        const inProgress = ids.filter((id) => open.has(id));
        const candidates = inProgress.length > 0 ? inProgress : ids;
        return candidates.length === 1 ? candidates[0] : undefined;
      };
      this.clone = { at: now, value: { trees, places: new Places({ root: ctx.root, treeRoot: worktreeRoot(ctx), trees, taskOf }) } };
    }
    return this.clone.value;
  }

  /** The last thing recorded, in the clone or of the one task asked for: a Jig command of a checkout or of a session, or an agent's step. */
  private lastActivity({ now, family }: Known, taskOf: TaskOf): Snapshot["last"] {
    const { ctx } = this;
    const found: Array<{ at: number; text: string }> = [];
    const command = (file: string, at: number): void => {
      const words = recordValue(file, "command");
      if (words !== undefined && words !== "") found.push({ at, text: jigCommand(words.split(" ")) });
    };
    const { task } = this.opts;
    const own = paths.join(runtimeDir(ctx), "checkout");
    if (task === undefined) command(own, Math.floor((mtimeMs(own) ?? 0) / 1000));
    for (const id of task === undefined ? taskIdsWithState(ctx) : [task]) for (const r of takenRecordsOfTask(ctx, id) ?? []) command(r.file, r.mtime);
    const seen = task === undefined ? this.followers.values().map((f) => f.t.lastDone) : family.all.flatMap((f) => f.t.steps().filter((s) => taskOf(f, s) === task));
    for (const s of seen) if (s?.end !== undefined) found.push({ at: Math.floor(s.end / 1000), text: s.text });
    const last = found.reduce<{ at: number; text: string } | undefined>((a, b) => (a === undefined || b.at > a.at ? b : a), undefined);
    return last === undefined || last.at === 0 ? undefined : { seconds: Math.max(0, now - last.at), text: last.text };
  }
}

/** The cores that were busy between two readings of the machine's counters; undefined without two that differ. */
export function busyCores(a: CpuTimes | undefined, b: CpuTimes | undefined): Snapshot["cores"] {
  if (a === undefined || b === undefined || b.total <= a.total || a.cores !== b.cores) return undefined;
  return { busy: Math.min(b.cores, Math.max(0, ((b.busy - a.busy) / (b.total - a.total)) * b.cores)), of: b.cores };
}

/** Whether the last stage somebody marked before `at` is of the task and came after its run ended: they took it up again. */
function takenUp(f: Follower, at: number, task: string, ended: number): boolean {
  const mark = f.marks.findLast((m) => m.at <= at);
  return mark?.task === task && mark.at > ended;
}

/** What tells whose a thing somebody does is; what an agent thinks after a step is of the same place. */
const placingOf = ({ how, step }: Doing): Placing => ({ at: how === "runs" && step !== undefined ? step.at : Infinity, folders: step?.folders ?? [] });

/**
 * Who works now: those of the tasks on the screen, a task's agent first, and, with `leads`, whoever has no part in one: the sessions
 * themselves, whose work need not be a task's, and the agents they started, each under the task it marked where it marked one. With `asked`
 * only what is done for that task.
 */
function nowOf(taskOf: TaskOf, roles: ReadonlyMap<string, Roles<Follower>>, { live, now, family }: Known, asked: string | undefined, named: ReadonlyMap<string, SessionName>): Now {
  const rows: Array<Now["rows"][number]> = [];
  const states = new Map<string, Set<State>>();
  for (const f of live) {
    const own = doing(f, now)
      .map((d) => ({ ...d, task: taskOf(f, placingOf(d)) }))
      .filter((d) => asked === undefined || d.task === asked);
    // What it does itself, the last it began; while it only waits for what it has in the background, that.
    const last = own.findLast((d) => !inBackground(d)) ?? own.at(-1);
    if (last === undefined) continue;
    const { task } = last;
    const of = task === undefined ? undefined : roles.get(task);
    const role = f === of?.agent ? "agent" : of?.helpers.get(f);
    // Whoever does it in the task's worktree works on the task, though another one leads it.
    const here = of !== undefined && family.ofFolders(placingOf(last)) === task;
    const leads = role === undefined && !here;
    for (const d of own) if (d.task !== undefined && !(leads && f.t.main)) states.set(d.task, (states.get(d.task) ?? new Set()).add(isWork(d) ? "work" : d.how === "silent" ? "silent" : "asks"));
    const others = own.filter((d) => d !== last);
    const background = others.filter(inBackground).length;
    const session = named.get(f.session) ?? { title: f.t.title, began: f.t.firstAt };
    rows.push({
      leads,
      row: {
        who: role ?? (!f.t.main ? callOf(f) : here && of.agent === undefined ? "agent" : "main session"),
        mark: "runs",
        task: leads && f.t.main ? undefined : task,
        session: leads || f.t.main ? session : undefined,
        // A command a session only waits for may be older than its present turn: it has been at that all along.
        seconds: Math.max(last.seconds, now - Math.floor((f.t.main ? f.t.turnAt : f.t.givenAt) / 1000)),
        // A session keeps the name of what it began with, whatever task it has gone on to: at a task it goes by the task first.
        what: f.t.plan.now !== "" ? f.t.plan.now : f.t.main ? ((leads ? undefined : task) ?? session.title) : oneLine(f.description),
        operation: { text: wordsOf(last), seconds: last.seconds, more: others.length - background, background },
        tests: undefined,
      },
    });
  }
  const rank = ({ leads, row: { who } }: (typeof rows)[number]): number => (who === "main session" && leads ? 0 : ["agent", "main session", "reviewer", "helper"].indexOf(who) + 1);
  return { rows: rows.sort((a, b) => rank(a) - rank(b)), states };
}

const inBackground = (d: Doing): boolean => d.how === "runs" && d.step?.background === true;

/** What is said of a command of Jig's that was cut off at `step`. */
const cutText = (step: string): string => `stopped before it finished${step === "" ? "" : `, at: ${step}`}`;

/** A run of the checks as a row of NOW. That it is at the tests goes without saying beside their count. */
function checkRow({ state, who, task, where, seconds, counts, part = "", waitsFor = "" }: Check): Active {
  const does = state === "stopped" ? cutText(part) : state === "waits" ? `waits for ${waitsFor}` : part === "tests" && counts !== undefined ? "" : part;
  return { who, mark: state === "stopped" ? "left" : "runs", task, seconds, what: [task === undefined ? `in ${where}` : "", does].filter((x) => x !== "").join(": "), tests: counts };
}

/** Whose a step in the list of the last ones is said to be; "" for whoever leads. */
const voiceOf = (f: Follower): LastStep["who"] => {
  const who = f.t.main ? "agent" : callOf(f);
  return who === "agent" ? "" : who;
};

/**
 * How long nobody has worked on a task; not known where somebody took it since of whom there is no transcript. `nothing`: nothing runs
 * at all, which the screen says in so many words, so the stage does not say otherwise.
 */
function idleFor(work: readonly Span[] | undefined, absent: readonly Session[], silent: boolean, now: number, nothing: boolean): TaskView["idle"] {
  const until = (work ?? []).reduce((n, s) => Math.max(n, s.end), 0);
  if (work === undefined || absent.some((s) => s.at * 1000 > until)) return nothing ? "unknown" : undefined;
  const seconds = Math.max(0, now - Math.floor(until / 1000));
  return seconds < IDLE_SECONDS && !nothing ? undefined : { seconds, silent };
}

/** Tells of each agent whether whoever started it was told that it ended. */
function settle(all: readonly Follower[]): void {
  const told = new Map(all.flatMap((f) => [...f.t.agentsOver]));
  for (const f of all) f.over = f.t.lastAt > 0 && (told.get(f.id)?.at ?? 0) >= f.t.lastAt;
}

/** The task a thing somebody did is of. */
type TaskOf = (f: Follower, s: Placing) => string | undefined;
type Ours = (f: Follower) => (s: Step) => boolean;

/** The last of the steps, oldest first. */
const newest = (steps: readonly LastStep[], most: number): LastStep[] => steps.toSorted((a, b) => a.at - b.at).slice(-most);
