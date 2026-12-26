// What `jig monitor` reads at each look, put together into one snapshot: the tasks in progress, the runtime's transcripts, the
// records other Jig processes leave while they run, the machine. It only reads: no record, no store and no task is written, no
// `jig` is started, and git is asked as seldom as the answer needs. A source that is missing or cannot be read takes only its own
// part of the picture with it, and that part says it is not known.
//
// What it follows it keeps between looks: a transcript is read on from where it was left, the slow facts (how long a stage
// usually takes, the files a task changed) are asked again only after a while.

import type { JigCtx } from "../context.ts";
import { busySeconds } from "../checkout/record.ts";
import { nowUtc } from "../clock.ts";
import { git } from "../exec.ts";
import { currentBranch } from "../git/read.ts";
import { taskWorktrees, worktreeRoot } from "../housekeeping/worktree.ts";
import { allRuns, stageInProgress } from "../metrics/autopilot-journal.ts";
import type { RunEvent } from "../metrics/autopilot-journal.ts";
import { hasCodexSessions } from "../metrics/codex.ts";
import { marksAfterRun, readMarks } from "../metrics/marks.ts";
import { STORE_REL } from "../metrics/store.ts";
import { configDir, discover, isObj, parse } from "../metrics/transcripts.ts";
import type { CpuTimes } from "../os/machine.ts";
import { cpuTimes } from "../os/machine.ts";
import { paths } from "../os/paths.ts";
import { cfg } from "../storage/config.ts";
import { recordValue, runtimeDir, takenRecordsOf, takenRecordsOfTask } from "../storage/checkout.ts";
import { mtimeMs, readText } from "../storage/monitor-files.ts";
import { cloneRoot } from "../storage/revision.ts";
import { validTaskId } from "../storage/state-read.ts";
import { readAutopilotJournal } from "../storage/taskfiles.ts";
import { taskIdsWithState } from "../storage/tasks.ts";
import { shippingSince } from "../task/actions.ts";
import { repairsOf } from "../task/autopilot.ts";
import { candidatesForBranch, taskBase } from "../task/current.ts";
import { routeDepth, stateGet } from "../task/read.ts";
import { routeStages } from "../task/route.ts";
import { busyHolder, busyTtl, busyValue, realBusyIo } from "../verify/busy.ts";
import type { BusyIo } from "../verify/busy.ts";
import { countsIn } from "../verify/counts.ts";
import { Transcript } from "./follow.ts";
import type { Step } from "./follow.ts";
import { Family, briefedFor, callOf, isReviewer, rolesOf, tasksNamed, workersOf } from "./owner.ts";
import type { Party, Roles } from "./owner.ts";
import { fromStore, readUsual, stageRows } from "./route.ts";
import { Sessions } from "./sessions.ts";
import type { Active, LastStep, SessionName, SessionView, Snapshot, TaskView, TestRuns } from "./snapshot.ts";
import type { RunResult } from "./tests.ts";
import { jigCommand } from "./words.ts";

/** How long git's word on the files a task changed is good for, in seconds. */
const FILES_SECONDS = 30;
/** How long the usual length of a stage is, in seconds: it moves with a finished stage, not with a look. */
const USUAL_SECONDS = 600;
/** An agent whose transcript has had no new line for this long, and that waits for no step, is told by that. */
const SILENT_SECONDS = 300;
/** A session with no task on the screen works while it, or an agent of its, wrote something within this many seconds. */
const LATELY_SECONDS = 3600;
/** A session that ended its turn is shown for this long after. */
const WAITING_SECONDS = 600;
/** How many sessions without a task have a place of their own. */
const SESSIONS = 3;
/** How far the times of a step and of the record of the `jig verify` it ran may lie apart, in milliseconds: a record knows seconds. */
const APART_MS = 2000;
/** How many things one agent does at once are listed. */
const AT_ONCE = 3;

/** One transcript with what its agent's meta file says of it. */
class Follower implements Party {
  readonly t: Transcript;
  readonly session: string;
  /** The runtime's id of the agent, which the notices about it name; "" for a session itself. */
  readonly id: string;
  /** Who started it was told, after the last thing it did, that it ended with nothing left running: one that died says so nowhere itself. */
  over = false;
  readonly startedBy: string | undefined;
  readonly kind: string;
  readonly description: string;
  readonly briefed = new Set<string>();

  /** `named`: the tasks a brief names, asked when the agent's is read. */
  constructor(file: string, session: string, meta: string | undefined, named: (brief: string) => ReadonlySet<string>) {
    this.t = new Transcript(file, meta === undefined, meta === undefined ? undefined : (brief) => named(brief).forEach((id) => this.briefed.add(id)));
    this.session = session;
    this.id = meta === undefined ? "" : paths.basename(file).replace(/^agent-|\.jsonl$/g, "");
    const m = meta === undefined ? undefined : parse(readText(meta) ?? "");
    const word = (key: string): string => (isObj(m) && typeof m[key] === "string" ? m[key] : "");
    this.startedBy = word("toolUseId") === "" ? undefined : word("toolUseId");
    this.kind = word("agentType");
    this.description = word("description");
  }

  get marks(): Party["marks"] {
    return this.t.marks;
  }

  get uses(): Party["uses"] {
    return this.t.uses;
  }
}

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

/** What `jig verify` recorded of one run of a task. */
interface VerifyRun {
  /** When it began and when it ended, in milliseconds. */
  readonly at: number;
  readonly end: number;
  readonly run: RunResult | undefined;
  readonly passed: number | undefined;
  readonly failed: number;
}

/** The sessions beside the tasks; `named`: what each session at work is called, by its id. */
interface Beside {
  readonly sessions: readonly SessionView[];
  readonly more: number;
  readonly named: ReadonlyMap<string, SessionName>;
}
const NOBODY: Beside = { sessions: [], more: 0, named: new Map() };

interface Kept<T> {
  readonly at: number;
  readonly value: T;
}

export interface MonitorOpts {
  /** The one task to show, whatever its state; every task in progress without it. */
  readonly task?: string | undefined;
  /** How many of a task's last steps to give. */
  readonly steps: number;
  /** Seams for tests: the record of a running `jig verify`, and the machine's cores. */
  readonly busyIo?: BusyIo;
  readonly cpu?: () => CpuTimes | undefined;
}

export class Collector {
  private readonly ctx: JigCtx;
  private readonly opts: MonitorOpts;
  private readonly followers = new Map<string, Follower>();
  private cpu: CpuTimes | undefined;
  private usual: Kept<Map<string, number>> | undefined;
  private trees: Kept<Map<string, string>> | undefined;
  private readonly files = new Map<string, Kept<number | undefined>>();
  /** The recorded runs of `jig verify` by task, as of the state of the store in `stamp`. */
  private readonly verified = new Map<string, { readonly stamp: string; readonly value: readonly VerifyRun[] }>();
  /** The steps that ran `jig verify`, of everybody who is followed at this look. */
  private verifies: readonly Step[] = [];
  private readonly known = new Sessions();
  /** The sessions that had a place at the last look. */
  private placed: ReadonlySet<string> = new Set();
  /** The run of the checks that was seen last, and the task it was found to be of. */
  private checking: { readonly run: string; readonly task: string | undefined } | undefined;

  /** `ctx.root` is the main checkout of the clone: the tasks and the records of every worktree are there. */
  constructor(ctx: JigCtx, opts: MonitorOpts) {
    this.ctx = ctx;
    this.opts = opts;
    this.cpu = this.cores();
  }

  private cores(): CpuTimes | undefined {
    return (this.opts.cpu ?? cpuTimes)();
  }

  async look(): Promise<Snapshot> {
    const { ctx } = this;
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

    const active: Active[] = [];
    await part("jig verify", undefined, async () => {
      const run = await this.verifying(now);
      if (typeof run === "string") unknown.push(run);
      else if (run !== undefined) active.push(run);
    });
    const checked = active[0]?.task;
    // Whoever else works in the clone is shown beside the tasks. A screen that was asked for one task speaks of that one only: of the
    // others it takes the agents that were started for it, not the session that started them.
    const all = await part("sessions", [], () => this.others(now));
    const line = new Family(all);
    const others = this.opts.task === undefined ? all : all.filter((f) => [f, ...line.ancestors(f)].some((a) => briefedFor(a) === this.opts.task));
    settle(all);
    const briefed = new Set(others.filter((f) => doing(f, now).length > 0).flatMap((f) => briefedFor(f) ?? []));
    const { shown, quiet } = await part("tasks", { shown: this.opts.task === undefined ? [] : [this.opts.task], quiet: [] }, () => this.choose(now, checked, briefed));
    const heard: Heard[] = [];
    for (const id of shown) {
      const h = await part(id, undefined, () => this.hear(id));
      if (h !== undefined) heard.push(h);
    }
    // One session may lead several of them, one after another: who works for whom is asked over all of them at once.
    const family = new Family([...new Set([...heard.flatMap((h) => h.followers), ...others])]);
    this.verifies = family.all.flatMap((f) => [...f.t.testRuns, ...f.t.running()].filter((s) => s.verify));
    // Also by the session that is left out above: it is the one told of the end of an agent it started.
    settle([...new Set([...all, ...family.all])]);
    const roles = new Map(heard.map((h) => [h.id, rolesOf(h.id, h.runFrom, family)]));
    const floor = now - busySeconds(ctx);
    const live = new Set(heard.flatMap((h) => h.followers.filter((f) => h.sessions.some((s) => s.id === f.session && !s.ended && Math.max(s.at, Math.floor(f.t.lastAt / 1000)) >= floor))));
    for (const f of others) live.add(f);
    const taskOf = this.opts.task === undefined ? this.taskOnScreen(family, new Set(roles.keys())) : (f: Follower, at: number) => family.taskAt(f, at);
    const { sessions, more, named } = await part("sessions", NOBODY, () => (this.opts.task !== undefined ? NOBODY : this.beside(others, roles, taskOf, now)));
    const { working, leading } = activeOf(taskOf, roles, live, now, this.opts.task, named);
    const tasks: TaskView[] = [];
    for (const h of heard) {
      await part("jig task ship", undefined, () => {
        const since = Date.parse(shippingSince(ctx, h.id));
        if (Number.isFinite(since)) active.push({ who: "jig task ship", task: h.id, seconds: Math.max(0, now - Math.floor(since / 1000)), text: "waits for CI", background: false, test: false, tests: undefined, more: 0 });
      });
      active.push(...working.filter((a) => a.task === h.id));
      const view = await part(h.id, undefined, () => this.task(h, family, roles.get(h.id) as Roles<Follower>, live, now, [...active, ...leading]));
      if (view !== undefined) tasks.push(view);
    }
    active.push(...leading);
    const last = active.length > 0 ? undefined : await part("last activity", undefined, () => this.lastActivity(now, this.opts.task === undefined ? [...this.followers.values()] : family.all));
    return { asked: this.opts.task, at: now, cores, active, unknown, last, tasks, sessions, moreSessions: more, quiet };
  }

  /**
   * The tasks to show, and the ones in progress of which nothing was recorded within the busy window. `checked` is the one a `jig verify`
   * runs for now, `briefed` are those an agent at work was started for.
   */
  private choose(now: number, checked: string | undefined, briefed: ReadonlySet<string>): { shown: string[]; quiet: string[] } {
    const { ctx } = this;
    if (this.opts.task !== undefined) return { shown: [this.opts.task], quiet: [] };
    const shown: string[] = [];
    const quiet: string[] = [];
    const floor = now - busySeconds(ctx);
    for (const id of this.open()) {
      const g = (key: string): string => stateGet(ctx, id, key);
      if (g("paused") === "true") continue;
      // An agent that was started for it works, whether or not anybody entered a stage of it.
      const running = shippingSince(ctx, id) !== "" || id === checked || briefed.has(id);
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
    return { shown, quiet };
  }

  /** The tasks that are not over. */
  private open(): string[] {
    return taskIdsWithState(this.ctx).filter((id) => ["active", "ready"].includes(stateGet(this.ctx, id, "status")));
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
    const ids = this.known.since(base, [ctx.root, ...(await this.worktrees(now)).values()], from, now * 1000);
    const closed = (id: string): number => Math.max(0, ...takenRecordsOf(ctx, id).map((f) => Date.parse(recordValue(f, "ended") ?? "") || 0));
    const all = ids.map((id) => this.follow([{ id }], from)).filter((of) => {
      const last = Math.max(0, ...of.map((f) => f.t.lastAt));
      return last >= from && last > closed(of[0]?.session ?? "") + 5000;
    });
    return all.flat();
  }

  // --- a run of the checks ---------------------------------------------------------------------------------------------------

  /** The run of the checks that holds the clone; a line saying why there is no telling; undefined when none does. */
  private async verifying(now: number): Promise<Active | string | undefined> {
    const { ctx } = this;
    const ttl = busyTtl(cfg(ctx, ctx.keys, "verify.busy_ttl", "30m"));
    if (ttl <= 0) return "jig verify: unknown, a run leaves no record here (verify.busy_ttl is 0)";
    const dir = paths.join(cloneRoot(ctx.root), ".ai", "runtime", "verify");
    const holder = busyHolder(this.opts.busyIo ?? realBusyIo, dir, ttl);
    if (holder === undefined) return undefined;
    const [seconds, checkout] = holder;
    const file = paths.join(dir, "busy", "run");
    const direct = busyValue(file, "by") === "tests/run.sh";
    const run = `${checkout} ${busyValue(file, "pid")} ${busyValue(file, "since")}`;
    // Asked once for a run, of git as it is then: the branch may change, whose run it is does not.
    if (this.checking?.run !== run) {
      this.trees = undefined;
      const branch = [...(await this.worktrees(now))].find(([, path]) => paths.same(path, checkout))?.[0];
      const of = branch === undefined ? [] : await candidatesForBranch(ctx, branch);
      this.checking = { run, task: of.length === 1 ? of[0] : undefined };
    }
    const { task } = this.checking;
    const counted = countsIn(readText(file) ?? "");
    return { who: direct ? "tests/run.sh" : "jig verify", task, seconds, text: task === undefined ? `in ${paths.basename(checkout)}` : "", background: false, test: counted !== undefined, tests: counted, more: 0 };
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
    return { id, byRun, runFrom: byItsRun ? from : undefined, events, from, sessions, followers: this.follow(sessions, from) };
  }

  private async task(h: Heard, family: Family<Follower>, roles: Roles<Follower>, live: ReadonlySet<Follower>, now: number, active: readonly Active[]): Promise<TaskView> {
    const { ctx } = this;
    const { id, events, from } = h;
    const cls = stateGet(ctx, id, "class");
    const { depth } = routeDepth(ctx, id);
    const autopilot = stateGet(ctx, id, "autopilot");
    const route = routeStages(cls, depth)
      .split(", ")
      .filter((s) => s !== "");
    const stages = stageRows(route, events, nowUtc(ctx.clock), this.usual?.value ?? new Map(), stateGet(ctx, id, "gate"));

    const { agent } = roles;
    const repairs = events.filter((e) => e.event === "repair").length;
    let waiting: TaskView["waiting"] = "";
    if (stateGet(ctx, id, "paused") === "true") waiting = "paused";
    else if (autopilot === "stopped") waiting = "stopped, waiting for you";
    // The session that leads the task, and has not gone on to another, ended its turn, and nothing goes on for the task: the next word
    // is the person's.
    else if (agent !== undefined && agent.t.main && !agent.t.working && live.has(agent) && family.taskAt(agent, Infinity) === id && !active.some((a) => a.task === id) && stageInProgress(events) !== undefined) waiting = "waiting for you";

    const mine = [...(agent === undefined ? [] : [agent]), ...roles.helpers.keys()];
    const workers = workersOf(id, h.runFrom !== undefined, family);
    // A step is the task's when its agent was at the task as it began.
    const ours = (f: Follower) => (s: Step): boolean => s.at >= from && family.taskAt(f, s.at) === id;
    return {
      id,
      cls,
      depth: depth === "full" ? "" : depth,
      autopilot: h.byRun,
      started: stateGet(ctx, id, "branch") !== "",
      files: await this.changed(id, now),
      stages,
      repairs,
      // A run's limit counts from its start, or from where a person let it go on.
      limited: repairs === repairsOf(ctx, id),
      tests: this.tests(h, workers, family, ours, now),
      waiting,
      steps: mine.length === 0 ? undefined : lastSteps([...new Set([...mine, ...workers])], (f) => roles.helpers.get(f) === "reviewer", ours, this.opts.steps, (s) => this.outcome(id, s)),
      noSteps: mine.length > 0 ? "" : this.noSteps(id, h.followers),
    };
  }

  /**
   * What came of a finished run of tests. For `jig verify` that is what it recorded itself: its output may have gone to a file, or
   * only its end been printed. More failures in the output than in the record are of tests that ran beside it.
   */
  private outcome(id: string, s: Step): Outcome {
    const said = { verdict: s.verdict, run: s.run };
    if (!s.verify || s.end === undefined) return said;
    const mine = this.verifyRuns(id).filter((r) => this.ranBy(r) === s);
    if (mine.length === 0) return said;
    const recorded = (["failed", "not finished", "passed"] as const).find((x) => mine.some((r) => r.run === x));
    // Beside another run of tests in the same command its record says only that this one passed.
    const run = recorded === undefined || (recorded === "passed" && s.verify === "beside") ? s.run : recorded;
    if (mine.some((r) => r.passed === undefined)) return { verdict: s.verdict, run };
    const passed = mine.reduce((n, r) => n + (r.passed ?? 0), 0);
    const failed = mine.reduce((n, r) => n + r.failed, 0);
    return { verdict: s.verdict !== undefined && s.verdict.failed > failed ? s.verdict : { passed, failed }, run };
  }

  /** The step that ran a recorded `jig verify`: of those it began and ended in, the one that began last; undefined when none did. */
  private ranBy(r: VerifyRun): Step | undefined {
    return this.verifies.filter((s) => within(r, s)).reduce<Step | undefined>((a, b) => (a === undefined || b.at > a.at ? b : a), undefined);
  }

  /**
   * The runs of tests of a task: the steps of whoever worked on it that ran them, and the runs `jig verify` recorded for the task
   * beside those, which a script started or somebody whose steps are not known. A reviewer's are its own.
   */
  private tests(h: Heard, workers: ReadonlySet<Follower>, family: Family<Follower>, ours: Ours, now: number): TestRuns | undefined {
    const counted = [...workers].flatMap((f) => [...f.t.testRuns, ...left(f, now).filter((s) => s.test)].filter(ours(f)));
    const alone = this.verifyRuns(h.id).filter((r) => r.end >= h.from && this.ranBy(r) === undefined);
    // "Not run yet" is said only by the transcripts of everybody who took the task since then.
    if (counted.length + alone.length === 0 && (workers.size === 0 || h.sessions.some((s) => s.at * 1000 >= h.from && !family.all.some((f) => f.session === s.id)))) return undefined;
    const running = counted.filter((s) => s.end === undefined).sort((a, b) => a.at - b.at)[0];
    const last = [...counted.filter((s) => s.end !== undefined), ...alone].reduce<Step | VerifyRun | undefined>((a, b) => (a === undefined || (b.end ?? 0) >= (a.end ?? 0) ? b : a), undefined);
    return {
      runs: counted.length + alone.length,
      running: running === undefined ? undefined : Math.max(0, now - Math.floor(running.at / 1000)),
      last: last === undefined ? undefined : { at: last.at, ...("text" in last ? this.outcome(h.id, last) : { verdict: last.passed === undefined ? undefined : { passed: last.passed, failed: last.failed }, run: last.run }) },
    };
  }

  /** The recorded runs of `jig verify` of a task; asked again when the store has changed. */
  private verifyRuns(id: string): readonly VerifyRun[] {
    const store = paths.join(cloneRoot(this.ctx.root), STORE_REL);
    const stamp = `${mtimeMs(store)} ${mtimeMs(`${store}-wal`)}`;
    const kept = this.verified.get(id);
    if (kept?.stamp === stamp) return kept.value;
    const number = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
    const names: Readonly<Record<string, RunResult>> = { pass: "passed", fail: "failed", incomplete: "not finished" };
    const value = fromStore<readonly VerifyRun[]>(this.ctx, [], (db) =>
      (db.prepare("SELECT at, data FROM event WHERE kind = 'verify_run' AND task = ?").all(id) as Array<Record<string, unknown>>).flatMap((r) => {
        const data = parse(String(r["data"])) ?? {};
        // It started no checks: refused before them, nothing to check, or a green run carried over.
        if (data["checked"] === false) return [];
        const end = Date.parse(String(r["at"]));
        return { at: end - (number(data["seconds"]) ?? 0) * 1000, end, run: names[String(data["result"])], passed: number(data["tests_passed"]), failed: number(data["tests_failed"]) ?? 0 };
      }),
    );
    this.verified.set(id, { stamp, value });
    return value;
  }

  /** Why the steps of a task's agent are not known. */
  private noSteps(id: string, all: readonly Follower[]): string {
    const { ctx } = this;
    if (all.length > 0) return "unknown, no session here marked a stage of this task";
    const executor = [stateGet(ctx, id, "executor_implement_runtime"), cfg(ctx, ctx.keys, "executor.implement_runtime", "")];
    if (executor.includes("codex")) return "not available for Codex";
    return `unknown, no Claude Code session of this task was found${hasCodexSessions(ctx.env) ? "; those of Codex are not read" : ""}`;
  }

  /**
   * The task a transcript was at at a moment, for a screen that shows the tasks `shown`. A task that has left it holds nobody after the last
   * thing recorded of it: what a session goes on with then, itself or by those it starts, is no task's.
   */
  private taskOnScreen(family: Family<Follower>, shown: ReadonlySet<string>): TaskOf {
    const ends = new Map<string, number>();
    return (f, at) => {
      const task = family.taskAt(f, at);
      if (task === undefined || shown.has(task)) return task;
      const end = ends.get(task) ?? Date.parse(this.events(task).at(-1)?.at ?? "1970-01-01T00:00:00Z");
      ends.set(task, end);
      return at > end ? undefined : task;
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
      if (taskOf(mains.find((f) => f.marks.length > 0) ?? main, Infinity) !== undefined || of.some((f) => running.has(f))) continue;
      const lastAt = Math.max(...of.map((f) => f.t.lastAt));
      const waiting = !of.some((f) => doing(f, now).length > 0);
      if (waiting && now - lastAt / 1000 > WAITING_SECONDS) continue;
      const own = (f: Follower) => (s: Step): boolean => taskOf(f, s.at) === undefined;
      const steps = lastSteps(of, isReviewer, own, this.opts.steps, ({ verdict, run }) => ({ verdict, run }));
      found.push({ id, lastAt, view: { ...name, waiting, steps } });
    }
    // Who works goes before who waits, and who has a place keeps it: the newest changes with every look, the screen should not.
    const rank = ({ id, view }: (typeof found)[number]): number => (view.waiting ? 2 : 0) + (this.placed.has(id) ? 0 : 1);
    const placed = found.sort((a, b) => rank(a) - rank(b) || b.lastAt - a.lastAt).slice(0, SESSIONS).sort((a, b) => a.view.began - b.view.began);
    this.placed = new Set(placed.map((p) => p.id));
    return { sessions: placed.map((p) => p.view), more: found.length - placed.length, named };
  }

  /** The transcripts of the sessions that took a task, read up to now; an agent's only when it was written to since `from`. */
  private follow(sessions: ReadonlyArray<Pick<Session, "id">>, from: number): Follower[] {
    const base = configDir(this.ctx.env);
    if (base === undefined) return [];
    const out: Follower[] = [];
    for (const s of sessions) {
      if (!validTaskId(s.id)) continue;
      const { mains, subs } = discover(base, s.id);
      const add = (file: string, meta: string | undefined): void => {
        let f = this.followers.get(file);
        if (f === undefined) {
          if (meta !== undefined && (mtimeMs(file) ?? 0) < from) return;
          f = new Follower(file, s.id, meta, (brief) => tasksNamed(brief, this.open(), paths.basename(worktreeRoot(this.ctx))));
          this.followers.set(file, f);
        }
        if (f.t.read()) out.push(f);
      };
      for (const m of mains) add(m, undefined);
      for (const sub of subs) add(sub.file, sub.meta);
    }
    return out;
  }

  /** How many files the task has changed since its branch left its base; undefined when git cannot tell. */
  private async changed(id: string, now: number): Promise<number | undefined> {
    const kept = this.files.get(id);
    if (kept !== undefined && now - kept.at < FILES_SECONDS) return kept.value;
    const value = await this.count(id, now).catch(() => undefined);
    this.files.set(id, { at: now, value });
    return value;
  }

  /** The checkouts of the clone by the branch each is on. */
  private async worktrees(now: number): Promise<ReadonlyMap<string, string>> {
    const { ctx } = this;
    if (this.trees === undefined || now - this.trees.at >= FILES_SECONDS) {
      const trees = new Map(await taskWorktrees(ctx));
      const here = await currentBranch(ctx);
      if (here !== undefined && here !== "") trees.set(here, ctx.root);
      this.trees = { at: now, value: trees };
    }
    return this.trees.value;
  }

  private async count(id: string, now: number): Promise<number | undefined> {
    const { ctx } = this;
    const tree = (await this.worktrees(now)).get(stateGet(ctx, id, "branch"));
    if (tree === undefined) return undefined;
    // What its commits changed, by the trees alone, and what is not committed yet. `git diff` against the working tree would write the
    // index anew, under a lock the agent's own git may want; `git status` keeps from it when told.
    const committed = await git(ctx, tree, ["diff", "--name-only", "--no-renames", "-z", `${taskBase(ctx, id)}...HEAD`, "--"]);
    const open = await git(ctx, tree, ["status", "--porcelain", "--no-renames", "--untracked-files=all", "-z"], { env: { GIT_OPTIONAL_LOCKS: "0" } });
    if (committed.code !== 0 || open.code !== 0) return undefined;
    const names = (out: Buffer): string[] => out.toString("utf8").split("\0").filter((n) => n !== "");
    return new Set([...names(committed.stdout), ...names(open.stdout).map((l) => l.slice(3))]).size;
  }

  /** The last thing recorded, in the clone or of the one task asked for: a Jig command of a checkout or of a session, or an agent's step. */
  private lastActivity(now: number, seen: readonly Follower[]): Snapshot["last"] {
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
    for (const { t } of seen) if (t.lastDone?.end !== undefined) found.push({ at: Math.floor(t.lastDone.end / 1000), text: t.lastDone.text });
    const last = found.reduce<{ at: number; text: string } | undefined>((a, b) => (a === undefined || b.at > a.at ? b : a), undefined);
    return last === undefined || last.at === 0 ? undefined : { seconds: Math.max(0, now - last.at), text: last.text };
  }
}

/** The cores that were busy between two readings of the machine's counters; undefined without two that differ. */
export function busyCores(a: CpuTimes | undefined, b: CpuTimes | undefined): Snapshot["cores"] {
  if (a === undefined || b === undefined || b.total <= a.total || a.cores !== b.cores) return undefined;
  return { busy: Math.min(b.cores, Math.max(0, ((b.busy - a.busy) / (b.total - a.total)) * b.cores)), of: b.cores };
}

type Doing = Pick<Active, "seconds" | "text" | "background" | "test" | "more"> & {
  /** When the step began, in milliseconds; `Infinity` for what the agent does between two steps. */
  readonly at: number;
};

/**
 * The steps of an agent that still run. What it sent to the background goes on after its turn: a session's own, and an agent's that
 * waits for it. Once it handed its report over, or its end was told, what it left behind is nobody's any more.
 */
function left({ t, over }: Pick<Follower, "t" | "over">, now: number): Step[] {
  const gone = over || t.handedBack || (!t.working && now - t.lastAt / 1000 > LATELY_SECONDS);
  return gone && !t.main ? [] : t.running();
}

/** What one agent does now, by its transcript: its running steps, and while its turn lasts what it thinks after. */
export function doing(f: Pick<Follower, "t" | "over">, now: number): Doing[] {
  const { t } = f;
  const since = (ms: number): number => Math.max(0, now - Math.floor(ms / 1000));
  const steps = left(f, now);
  const rows = steps.slice(-AT_ONCE).map((s, i): Doing => ({ at: s.at, seconds: since(s.at), text: s.text, background: s.background, test: s.test, more: i === 0 ? Math.max(0, steps.length - AT_ONCE) : 0 }));
  if (!t.working || f.over || steps.some((s) => !s.background)) return rows;
  const between = { at: Infinity, background: false, test: false, more: 0 };
  const after = t.lastDone;
  const words = after === undefined ? "" : `${after.test ? "test: " : ""}${after.text}`;
  if (since(t.lastAt) > SILENT_SECONDS) return [{ ...between, seconds: since(t.lastAt), text: words === "" ? "no new records" : `no new records after: ${words}` }, ...rows];
  // A new turn that has done nothing yet does not go back to the step the one before it ended with.
  const from = Math.max(after?.end ?? 0, t.turnAt);
  return [{ ...between, seconds: since(from), text: words === "" ? "thinking" : `thinking after: ${words}` }, ...rows];
}

/**
 * What the agents do now, each step under the task its agent was at as it began: `working` for the tasks on the screen, a task's
 * agent first, and `leading` for whoever has no part in one: the sessions themselves, whose work need not be a task's, and the agents
 * they started, each under the task it marked where it marked one. With `asked` only the agents at that task.
 */
function activeOf(taskOf: TaskOf, roles: ReadonlyMap<string, Roles<Follower>>, live: ReadonlySet<Follower>, now: number, asked: string | undefined, named: ReadonlyMap<string, SessionName>): { working: Active[]; leading: Active[] } {
  const working: Active[] = [];
  const leading: Active[] = [];
  for (const f of live) {
    for (const { at, ...what } of doing(f, now)) {
      const task = taskOf(f, at);
      const of = task === undefined ? undefined : roles.get(task);
      const who = f === of?.agent ? "agent" : of?.helpers.get(f);
      if (who !== undefined) working.push({ who, task, tests: undefined, ...what });
      else if (f.t.main) leading.push({ who: "main session", task: undefined, session: named.get(f.session), tests: undefined, ...what });
      else if (asked === undefined || task === asked) leading.push({ who: callOf(f), task, session: named.get(f.session), tests: undefined, ...what });
    }
  }
  const rank = (a: Active): number => ["main session", "agent", "reviewer", "helper"].indexOf(a.who);
  const order = (a: Active, b: Active): number => rank(a) - rank(b);
  return { working: working.sort(order), leading: leading.sort(order) };
}

/** Tells of each agent whether whoever started it was told that it ended. */
function settle(all: readonly Follower[]): void {
  const told = new Map(all.flatMap((f) => [...f.t.agentsOver]));
  for (const f of all) f.over = f.t.lastAt > 0 && (told.get(f.id)?.at ?? 0) >= f.t.lastAt;
}

/** The task a transcript was at at a moment, `Infinity` for now. */
type TaskOf = (f: Follower, at: number) => string | undefined;
type Ours = (f: Follower) => (s: Step) => boolean;
type Outcome = Pick<LastStep, "verdict" | "run">;

/** Whether a recorded run began and ended while a step went on. */
const within = (r: VerifyRun, s: Step): boolean => r.at >= s.at - APART_MS && r.end <= (s.end ?? Infinity) + APART_MS;

function lastSteps(of: readonly Follower[], reviewer: (f: Follower) => boolean, ours: Ours, most: number, outcome: (s: Step) => Outcome): LastStep[] {
  return of
    .flatMap((f) => {
      const who: LastStep["who"] = reviewer(f) ? "reviewer" : "";
      return f.t.steps().filter(ours(f)).map((s) => ({ s, who }));
    })
    .sort((a, b) => a.s.at - b.s.at)
    .slice(-most)
    .map(({ s, who }) => ({ at: s.at, who, text: s.text, test: s.test, seconds: s.end === undefined ? undefined : Math.round((s.end - s.at) / 1000), ...outcome(s) }));
}
