// `jig task autopilot <id> start|stage|repair|stop|resume|end|report`: the run's state keys, its journal, the refusals of
// each verb, the repair limit, and the pause request a stage honours before it is entered; `jig task pause --if-requested
// --stage`, which a stage boundary shares with it; `task set` refusing the keys only the run writes. Moved from
// tests/task.t.sh (task bash-tests-to-ts-3). The behaviour rests on adr-20261019-a-pause-request-is-honoured-at-the-stage-boundary
// and the autopilot run's design (adr-0021 family: the journal is the run's record, the repair limit is 2). No test sends a
// Telegram message: no notify.* key is set, so the journal line is all that follows a stop.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { fixedClock } from "../src/core/clock.ts";
import type { JigCtx } from "../src/core/context.ts";
import { takePauseRequest } from "../src/core/task/pause-request.ts";
import { queueFile } from "../src/core/storage/queue.ts";
import { ap, execWith, journal, jigTask, ok, readFile, started, state, stateValue, taskDir, taskProject } from "./task-helpers.ts";
import { linkScene, nestedProject, readonlySkip, startWorktree } from "./task-worktree-helpers.ts";

const T = "\t";
const queue = (dir: string): string => (fs.existsSync(queueFile({ root: dir })) ? fs.readFileSync(queueFile({ root: dir }), "utf8") : "");
const RUN = "autopilot: on\ndepth: full (route.depth)\nautopilot git: none (agent.git)\n";

/** A project with the first task started and the others filed. */
async function one(t: TestContext, ...ids: string[]): Promise<string> {
  const dir = taskProject(t);
  const all = ids.length === 0 ? ["T-1"] : ids;
  await started(dir, all[0] as string);
  // Another task of the clone is filed only: a clone runs one task at a time.
  for (const id of all.slice(1)) await ok(dir, ["task", "new", id]);
  return dir;
}

/** A project with T-1 started and its autopilot run on. */
async function running(t: TestContext): Promise<string> {
  const dir = await one(t);
  await ok(dir, ["task", "autopilot", "T-1", "start"]);
  return dir;
}


/** The `at` of the pause request in the queue. */
const requestAt = (dir: string): string => (queue(dir).split("\n").find((l) => l.startsWith("request")) as string).split(T)[3] as string;

// --- start -----------------------------------------------------------------------------------------------------------------

test("start turns the run on with no repairs, journals it, and writes no phase; a start after the run is done is a fresh run", async (t) => {
  const dir = await one(t);
  const r = await ap(dir, "T-1", "start");
  assert.equal(r.code, 0);
  assert.equal(r.out, RUN);
  assert.equal(stateValue(dir, "T-1", "autopilot"), "on");
  assert.equal(stateValue(dir, "T-1", "autopilot_repairs"), "0");
  assert.ok(journal(dir).includes(`${T}start${T}`));
  assert.ok(!state(dir, "T-1").includes("autopilot_phase"));
  await ok(dir, ["task", "autopilot", "T-1", "repair", "--reason", "r1"]);
  await ok(dir, ["task", "autopilot", "T-1", "end"]);
  const again = await ap(dir, "T-1", "start");
  assert.equal(again.code, 0);
  assert.equal(again.out, RUN);
  assert.equal(stateValue(dir, "T-1", "autopilot_repairs"), "0");
});

test("start --phase records the phase in the state and the journal, task set refuses the key, a malformed phase is refused", async (t) => {
  const dir = await one(t);
  for (const bad of ["autopilot", "4", "autopilot/", "/4", "autopilot/x", "autopilot/4/5", ".bad/4"]) {
    const r = await ap(dir, "T-1", "start", "--phase", bad);
    assert.equal(r.code, 1, `--phase ${bad}`);
    assert.ok(r.err.includes("--phase takes <spec-id>/<n>"), r.err);
  }
  const missing = await ap(dir, "T-1", "start", "--phase");
  assert.equal(missing.code, 1);
  assert.ok(missing.err.includes("--phase requires a value"), missing.err);
  const r = await ap(dir, "T-1", "start", "--phase", "autopilot/4");
  assert.equal(r.code, 0);
  assert.ok(r.out.includes("autopilot: on"));
  assert.ok(r.out.includes("phase: autopilot/4"));
  assert.equal(stateValue(dir, "T-1", "autopilot_phase"), "autopilot/4");
  assert.ok(journal(dir).includes(`${T}start${T}attended phase autopilot/4`));
  const set = await jigTask(dir, ["set", "T-1", "autopilot_phase", "autopilot/5"]);
  assert.equal(set.code, 1);
  assert.ok(set.err.includes("task set: key is not writable: autopilot_phase"), set.err);
});

test("start --runner journals a runner line after the start line, with and without --phase; no flag, no line", async (t) => {
  const dir = await one(t);
  const plain = await ap(dir, "T-1", "start");
  assert.equal(plain.code, 0);
  assert.ok(!journal(dir).includes(`${T}runner${T}`), journal(dir));
  await ok(dir, ["task", "autopilot", "T-1", "end"]);
  const r = await ap(dir, "T-1", "start", "--runner", "session");
  assert.equal(r.code, 0);
  assert.equal(r.out, RUN);
  const lines = journal(dir).trimEnd().split("\n");
  assert.deepEqual(lines.slice(-2).map((l) => l.split(T).slice(1)), [["start", "attended"], ["runner", "session"]]);
  await ok(dir, ["task", "autopilot", "T-1", "end"]);
  const phased = await ap(dir, "T-1", "start", "--phase", "autopilot/4", "--runner", "subagent");
  assert.equal(phased.code, 0);
  assert.deepEqual(journal(dir).trimEnd().split("\n").slice(-2).map((l) => l.split(T).slice(1)), [["start", "attended phase autopilot/4"], ["runner", "subagent"]]);
});

test("start --runner refuses a missing value and any word but subagent or session, and starts nothing", async (t) => {
  const dir = await one(t);
  const missing = await ap(dir, "T-1", "start", "--runner");
  assert.equal(missing.code, 1);
  assert.ok(missing.err.includes("task autopilot start: --runner requires a value"), missing.err);
  for (const bad of ["Session", "agent", ""]) {
    const r = await ap(dir, "T-1", "start", "--runner", bad);
    assert.equal(r.code, 1, bad);
    assert.ok(r.err.includes(`task autopilot start: --runner takes subagent or session: ${bad}`), r.err);
  }
  assert.ok(!state(dir, "T-1").includes("autopilot"), state(dir, "T-1"));
});

test("start is refused for a run already on, a stopped run (it points to resume), an unknown task, a bad id and an unknown argument", async (t) => {
  const dir = await one(t);
  await ok(dir, ["task", "autopilot", "T-1", "start"]);
  const on = await ap(dir, "T-1", "start");
  assert.equal(on.code, 1);
  assert.ok(on.err.includes("already running: T-1"), on.err);
  await ok(dir, ["task", "autopilot", "T-1", "stop", "--reason", "human gate"]);
  const stopped = await ap(dir, "T-1", "start");
  assert.equal(stopped.code, 1);
  assert.ok(stopped.err.includes("is stopped; run: jig task autopilot T-1 resume"), stopped.err);
  const unknown = await ap(dir, "NOPE", "start");
  assert.equal(unknown.code, 1);
  assert.ok(unknown.err.includes("unknown task: NOPE"), unknown.err);
  const bad = await ap(dir, "../nope", "start");
  assert.equal(bad.code, 1);
  assert.ok(bad.err.includes("invalid task id"), bad.err);
  const dir2 = await one(t);
  const arg = await ap(dir2, "T-1", "start", "--bogus");
  assert.equal(arg.code, 1);
  assert.ok(arg.err.includes("unknown argument: --bogus"), arg.err);
});

test("the command alone, an unknown action and a missing stage name print the usage; --help prints it on stdout", async (t) => {
  const dir = await one(t);
  for (const argv of [[], ["T-1", "bogus"]]) {
    const r = await ap(dir, ...argv);
    assert.equal(r.code, 1);
    assert.ok(r.err.includes("usage: jig task autopilot"), r.err);
  }
  await ok(dir, ["task", "autopilot", "T-1", "start"]);
  const noName = await ap(dir, "T-1", "stage");
  assert.equal(noName.code, 1);
  assert.ok(noName.err.includes("usage: jig task autopilot"), noName.err);
  const help = await ap(dir, "--help");
  assert.equal(help.code, 0);
  for (const line of ["usage: jig task autopilot <id> start", "jig task autopilot <id> stage <name>", "jig task autopilot <id> repair --reason <text>", "jig task autopilot <id> report"]) {
    assert.ok(help.out.includes(line), `${line}\n${help.out}`);
  }
  assert.equal(help.err, "");
});

// --- stage -----------------------------------------------------------------------------------------------------------------

test("stage enters a stage and journals it; a bad name, no run and an unknown task are refused", async (t) => {
  const dir = await running(t);
  const r = await ap(dir, "T-1", "stage", "analyze");
  assert.equal(r.code, 0);
  assert.equal(r.out, "stage: analyze\n");
  assert.ok(journal(dir).includes(`${T}stage${T}analyze`));
  const bad = await ap(dir, "T-1", "stage", "Bad Name");
  assert.equal(bad.code, 1);
  assert.ok(bad.err.includes("invalid name: Bad Name"), bad.err);
  const unknown = await ap(dir, "NOPE", "stage", "analyze");
  assert.equal(unknown.code, 1);
  assert.ok(unknown.err.includes("unknown task: NOPE"), unknown.err);
  const idle = await one(t);
  const none = await ap(idle, "T-1", "stage", "analyze");
  assert.equal(none.code, 1);
  assert.ok(none.err.includes("no active autopilot run: T-1"), none.err);
});

test("a stage honours a pause request: the task is paused with the request's time and reason, the request leaves the queue, nothing is entered", async (t) => {
  const dir = await running(t);
  await ok(dir, ["task", "autopilot", "T-1", "stage", "analyze"]);
  await ok(dir, ["queue", "request", "T-1", "pause", "--reason", "need the laptop"]);
  const at = requestAt(dir);
  const rev = async (): Promise<number> => Number(/^\{"schema":1,"revision":(\d+),/.exec((await ok(dir, ["task", "list", "--json"])) as string)?.[1]);
  const before = await rev();
  const r = await ap(dir, "T-1", "stage", "implement");
  assert.equal(r.code, 4, r.out + r.err);
  assert.equal(r.out, `paused: T-1 (pause requested at ${at}: need the laptop); stage implement not entered\n`);
  assert.equal(stateValue(dir, "T-1", "paused"), "true");
  assert.equal(stateValue(dir, "T-1", "paused_reason"), `pause requested at ${at}: need the laptop`);
  assert.equal(stateValue(dir, "T-1", "autopilot"), "on");
  assert.ok(!queue(dir).includes("request"));
  assert.ok(journal(dir).includes(`${T}pause${T}implement not entered: pause requested at ${at}: need the laptop`));
  assert.ok(!journal(dir).includes(`${T}stage${T}implement`));
  assert.ok((await rev()) > before);
  // Paused, the run enters no stage until the task is resumed.
  const again = await ap(dir, "T-1", "stage", "implement");
  assert.equal(again.code, 4);
  assert.ok(again.err.includes("T-1 is paused; resume it with jig task resume T-1"), again.err);
  await ok(dir, ["task", "resume", "T-1"]);
  const after = await ap(dir, "T-1", "stage", "implement");
  assert.equal(after.code, 0, after.err);
  assert.equal(after.out, "stage: implement\n");
});

test("a request made before the run is honoured at its first stage, and another task's request stays in the queue", async (t) => {
  const dir = await one(t, "T-1", "T-2");
  await ok(dir, ["queue", "request", "T-1", "pause"]);
  await ok(dir, ["task", "autopilot", "T-1", "start"]);
  const r = await ap(dir, "T-1", "stage", "analyze");
  assert.equal(r.code, 4);
  assert.ok(r.out.includes("stage analyze not entered"), r.out);
  assert.equal(stateValue(dir, "T-1", "paused"), "true");
  // T-2's request is not T-1's: a stage of T-1 is entered and the request stays.
  const dir2 = await one(t, "T-1", "T-2");
  await ok(dir2, ["queue", "request", "T-2", "pause"]);
  await ok(dir2, ["task", "autopilot", "T-1", "start"]);
  const own = await ap(dir2, "T-1", "stage", "analyze");
  assert.equal(own.code, 0, own.err);
  assert.equal(own.out, "stage: analyze\n");
  assert.ok(queue(dir2).includes(`request${T}task:T-2${T}pause`));
});

test("a queue in another format is read for no request: the stage is entered", async (t) => {
  const dir = await one(t);
  fs.mkdirSync(path.join(dir, ".ai", "runtime"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".ai", "runtime", "queue"), `# jig queue 2\nrequest${T}task:T-1${T}pause${T}2026-10-19T10:00:00Z${T}\n`);
  await ok(dir, ["task", "autopilot", "T-1", "start"]);
  const r = await ap(dir, "T-1", "stage", "analyze");
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, "stage: analyze\n");
  assert.ok((await ok(dir, ["task", "list", "--json"])).includes('"pause_request":null'));
});

test("a stage run from the task's worktree takes the request out of the owner's queue, not a queue of its own", linkScene, async (t) => {
  const dir = nestedProject(t);
  const { wt } = await startWorktree(dir, "T-1");
  await ok(dir, ["queue", "request", "T-1", "pause"]);
  await ok(wt, ["task", "autopilot", "T-1", "start"]);
  const r = await jigTask(wt, ["autopilot", "T-1", "stage", "analyze"]);
  assert.equal(r.code, 4, r.out + r.err);
  assert.ok(r.out.includes("stage analyze not entered"), r.out);
  assert.ok(!queue(dir).includes("request"));
  assert.ok(!fs.existsSync(path.join(wt, ".ai", "runtime", "queue")));
  assert.equal(stateValue(dir, "T-1", "paused"), "true");
});

// --- task pause --if-requested ---------------------------------------------------------------------------------------------

test("pause --if-requested honours a pending request (exit 4), and once paused does nothing; an autopilot journal is not made for a task with no run", async (t) => {
  const dir = await one(t);
  await ok(dir, ["queue", "request", "T-1", "pause", "--reason", "need the laptop"]);
  const at = requestAt(dir);
  const r = await jigTask(dir, ["pause", "T-1", "--if-requested", "--stage", "verify"]);
  assert.equal(r.code, 4, r.out + r.err);
  assert.equal(r.out, `paused: T-1 (pause requested at ${at}: need the laptop); stage verify not entered\n`);
  assert.equal(stateValue(dir, "T-1", "paused"), "true");
  assert.equal(stateValue(dir, "T-1", "paused_reason"), `pause requested at ${at}: need the laptop`);
  assert.ok(!queue(dir).includes("request"));
  assert.ok(!fs.existsSync(path.join(taskDir(dir, "T-1"), "autopilot")));
  const again = await jigTask(dir, ["pause", "T-1", "--if-requested", "--stage", "verify"]);
  assert.equal(again.code, 0);
  assert.equal(again.out, "");
});

test("pause --if-requested without a request of the task's own does nothing, and a running autopilot's journal is told of a pause", async (t) => {
  const dir = await one(t, "T-1", "T-2");
  await ok(dir, ["queue", "request", "T-2", "pause"]);
  const none = await jigTask(dir, ["pause", "T-1", "--if-requested", "--stage", "implement"]);
  assert.equal(none.code, 0);
  assert.equal(none.out, "");
  assert.equal(stateValue(dir, "T-1", "paused"), undefined);
  assert.ok(queue(dir).includes(`request${T}task:T-2${T}pause`));
  await ok(dir, ["task", "autopilot", "T-1", "start"]);
  await ok(dir, ["queue", "request", "T-1", "pause"]);
  const r = await jigTask(dir, ["pause", "T-1", "--if-requested", "--stage", "review"]);
  assert.equal(r.code, 4);
  assert.ok(journal(dir).includes(`${T}pause${T}review not entered: pause requested at `));
  assert.equal(stateValue(dir, "T-1", "autopilot"), "on");
});

test("pause --if-requested refuses what is not its own: a reason, --stash, no --stage, a stage without it, a bad stage name", async (t) => {
  const dir = await one(t);
  const cases: [string[], string][] = [
    [["--if-requested", "--stage", "implement", "--reason", "mine"], "takes the reason from the request"],
    [["--if-requested", "--stage", "implement", "--stash"], "does not stash"],
    [["--if-requested"], "requires --stage"],
    [["--stage", "implement"], "--stage needs --if-requested"],
    [["--if-requested", "--stage", "Bad Name"], "invalid stage: Bad Name"],
  ];
  for (const [args, msg] of cases) {
    const r = await jigTask(dir, ["pause", "T-1", ...args]);
    assert.equal(r.code, 1, args.join(" "));
    assert.ok(r.err.includes(msg), `${args.join(" ")}: ${r.err}`);
  }
  assert.equal(stateValue(dir, "T-1", "paused"), undefined);
});

test("a pause by hand takes a pending request out of the queue with it", async (t) => {
  const dir = await one(t);
  await ok(dir, ["queue", "request", "T-1", "pause"]);
  const r = await jigTask(dir, ["pause", "T-1", "--reason", "by hand"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(!queue(dir).includes("request"));
  assert.equal(stateValue(dir, "T-1", "paused_reason"), "by hand");
});

const canBlock = (dir: string): boolean => {
  fs.chmodSync(dir, 0o555);
  try {
    fs.writeFileSync(path.join(dir, ".probe"), "", { flag: "wx" });
    fs.rmSync(path.join(dir, ".probe"));
    return false;
  } catch {
    return true;
  } finally {
    fs.chmodSync(dir, 0o755);
  }
};

test("a request the queue cannot give up is shown with why, the request stays and the task is not paused", readonlySkip, async (t) => {
  const dir = await one(t);
  await ok(dir, ["queue", "request", "T-1", "pause"]);
  const runtime = path.join(dir, ".ai", "runtime");
  if (!canBlock(runtime)) return t.skip("mode 555 does not stop writing here (root)");
  fs.chmodSync(runtime, 0o555);
  let r;
  try {
    r = await jigTask(dir, ["pause", "T-1", "--if-requested", "--stage", "implement"]);
  } finally {
    fs.chmodSync(runtime, 0o755);
  }
  assert.equal(r.code, 1, r.out + r.err);
  assert.ok(r.err.includes("cannot take the pause request of T-1 out of the queue: exit 1: "), r.err);
  assert.ok(r.err.includes("queue: cannot write the queue file"), r.err);
  assert.ok(queue(dir).includes(`request${T}task:T-1${T}pause`));
  assert.equal(stateValue(dir, "T-1", "paused"), undefined);
});

test("a pause that cannot be written is never reported: the task directory is read-only, the exit is neither 0 nor 4", readonlySkip, async (t) => {
  const dir = await one(t);
  await ok(dir, ["queue", "request", "T-1", "pause"]);
  const tdir = taskDir(dir, "T-1");
  if (!canBlock(tdir)) return t.skip("mode 555 does not stop writing here (root)");
  fs.chmodSync(tdir, 0o555);
  let r;
  try {
    r = await jigTask(dir, ["pause", "T-1", "--if-requested", "--stage", "implement"]);
  } finally {
    fs.chmodSync(tdir, 0o755);
  }
  assert.ok(r.code !== 0 && r.code !== 4, `exit ${r.code}: ${r.out}${r.err}`);
  assert.ok(!r.out.includes("paused:"), r.out);
  assert.equal(stateValue(dir, "T-1", "paused"), undefined);
});

/**
 * A context whose first queue claim finds the pause request gone and its staged queue gone with it: `jig queue cancel`
 * whose write landed (somebody else's) but which failed itself.
 */
async function cancelLandsThenFails(t: TestContext): Promise<{ dir: string; ctx: JigCtx; at: string }> {
  const dir = await one(t);
  await ok(dir, ["queue", "request", "T-1", "pause", "--reason", "need the laptop"]);
  const at = requestAt(dir);
  const original = queue(dir);
  const ctx: JigCtx = {
    root: dir,
    exec: execWith(dir, undefined),
    clock: fixedClock(1795788180),
    env: { HOME: dir },
    keys: { local: new Set(), localOnly: new Set() },
    lib: undefined,
    beforeQueueClaim: () => {
      fs.writeFileSync(queueFile({ root: dir }), original.split("\n").filter((l) => !l.startsWith("request")).join("\n"));
      for (const f of fs.readdirSync(path.dirname(queueFile({ root: dir })))) if (f.includes(".tmp.")) fs.rmSync(path.join(path.dirname(queueFile({ root: dir })), f));
    },
  };
  return { dir, ctx, at };
}

test("a cancel that landed but failed does not stand in the way: the request counts as taken out, with a warning naming the failure", async (t) => {
  const { dir, ctx, at } = await cancelLandsThenFails(t);
  const r = takePauseRequest(ctx, "T-1", "task pause");
  assert.equal(r.kind, "taken");
  if (r.kind !== "taken") return;
  assert.equal(r.at, at);
  assert.equal(r.reason, "need the laptop");
  assert.equal(r.said.length, 1);
  assert.ok((r.said[0] as string).startsWith("jig: warning: task pause: the pause request of T-1 left the queue, but jig queue cancel failed: exit 1: "), r.said[0]);
  assert.ok(!queue(dir).includes("request"));
});

test("a pause by hand made when the cancel landed but failed is made all the same, and the request is gone", async (t) => {
  const { dir, ctx } = await cancelLandsThenFails(t);
  const { taskPause } = await import("../src/core/task/pause.ts");
  let err = "";
  const r = await taskPause(ctx, ["T-1", "--reason", "by hand"], (s: string) => (err += s));
  assert.equal(r.rc, 0, err);
  assert.equal(r.out, "paused T-1\n");
  assert.ok(err.includes("left the queue, but jig queue cancel failed"), err);
  assert.equal(stateValue(dir, "T-1", "paused_reason"), "by hand");
  assert.ok(!queue(dir).includes("request"));
});

// --- repair ----------------------------------------------------------------------------------------------------------------

test("the first and second repair succeed, the third stops the run and exits 3 without counting", async (t) => {
  const dir = await running(t);
  for (const [n, reason] of [["1", "fix lint"], ["2", "fix test"]] as const) {
    const r = await ap(dir, "T-1", "repair", "--reason", reason);
    assert.equal(r.code, 0);
    assert.equal(r.out, `repair ${n}/2\n`);
    assert.equal(stateValue(dir, "T-1", "autopilot_repairs"), n);
  }
  assert.equal(stateValue(dir, "T-1", "autopilot"), "on");
  const r = await ap(dir, "T-1", "repair", "--reason", "r3");
  assert.equal(r.code, 3);
  assert.equal(r.out, "stop: repair limit reached (2)\n");
  assert.equal(stateValue(dir, "T-1", "autopilot"), "stopped");
  assert.equal(stateValue(dir, "T-1", "autopilot_repairs"), "2");
  assert.ok(journal(dir).includes(`${T}stop${T}repair limit reached (2): r3`));
});

test("repair needs a one-line, tab-free reason, an active run and a known task", async (t) => {
  const dir = await running(t);
  const cases: [string[], string][] = [
    [[], "--reason is required"],
    [["--reason"], "--reason requires a value"],
    [["--reason", ""], "--reason must not be empty"],
    [["--reason", "a\tb"], "--reason must be a single line with no tab"],
    [["--reason", "x", "--bogus"], "unknown argument: --bogus"],
  ];
  for (const [args, msg] of cases) {
    const r = await ap(dir, "T-1", "repair", ...args);
    assert.equal(r.code, 1, args.join(" "));
    assert.ok(r.err.includes(msg), `${args.join(" ")}: ${r.err}`);
  }
  const idle = await one(t);
  const none = await ap(idle, "T-1", "repair", "--reason", "x");
  assert.equal(none.code, 1);
  assert.ok(none.err.includes("no active autopilot run: T-1"), none.err);
  const unknown = await ap(dir, "NOPE", "repair", "--reason", "x");
  assert.equal(unknown.code, 1);
  assert.ok(unknown.err.includes("unknown task: NOPE"), unknown.err);
});

// --- stop ------------------------------------------------------------------------------------------------------------------

test("stop sets the run stopped and journals the reason", async (t) => {
  const dir = await running(t);
  const r = await ap(dir, "T-1", "stop", "--reason", "needs a human decision");
  assert.equal(r.code, 0);
  assert.equal(r.out, "autopilot: stopped\n");
  assert.equal(stateValue(dir, "T-1", "autopilot"), "stopped");
  assert.ok(journal(dir).includes(`${T}stop${T}needs a human decision`));
});

test("stop needs a reason (given, non-empty, one line), an active run and a known task", async (t) => {
  const dir = await running(t);
  const cases: [string[], string][] = [
    [[], "--reason is required"],
    [["--reason", ""], "--reason must not be empty"],
    [["--reason", "a\tb"], "--reason must be a single line with no tab"],
  ];
  for (const [args, msg] of cases) {
    const r = await ap(dir, "T-1", "stop", ...args);
    assert.equal(r.code, 1, args.join(" "));
    assert.ok(r.err.includes(msg), `${args.join(" ")}: ${r.err}`);
  }
  const idle = await one(t);
  const none = await ap(idle, "T-1", "stop", "--reason", "x");
  assert.equal(none.code, 1);
  assert.ok(none.err.includes("no active autopilot run: T-1"), none.err);
  const unknown = await ap(dir, "NOPE", "stop", "--reason", "x");
  assert.equal(unknown.code, 1);
  assert.ok(unknown.err.includes("unknown task: NOPE"), unknown.err);
});

// --- resume, end -----------------------------------------------------------------------------------------------------------

test("resume on an answer turns the run on and resets the repairs, so two more repairs do not trip the limit early", async (t) => {
  const dir = await running(t);
  await ok(dir, ["task", "autopilot", "T-1", "repair", "--reason", "r1"]);
  await ok(dir, ["task", "autopilot", "T-1", "stop", "--reason", "gate"]);
  const r = await ap(dir, "T-1", "resume", "--answer", "go on");
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, "autopilot: on\n");
  assert.equal(stateValue(dir, "T-1", "autopilot"), "on");
  assert.equal(stateValue(dir, "T-1", "autopilot_repairs"), "0");
  assert.ok(journal(dir).includes(`${T}resume${T}go on`));
  const rep = await ap(dir, "T-1", "repair", "--reason", "r2");
  assert.equal(rep.code, 0);
  assert.equal(rep.out, "repair 1/2\n");
});

test("resume is refused for a run that is not stopped, a task that never ran and an unknown task", async (t) => {
  const dir = await running(t);
  const on = await ap(dir, "T-1", "resume");
  assert.equal(on.code, 1);
  assert.ok(on.err.includes("not stopped: T-1"), on.err);
  const idle = await one(t);
  const never = await ap(idle, "T-1", "resume");
  assert.equal(never.code, 1);
  assert.ok(never.err.includes("not stopped: T-1"), never.err);
  const unknown = await ap(dir, "NOPE", "resume");
  assert.equal(unknown.code, 1);
  assert.ok(unknown.err.includes("unknown task: NOPE"), unknown.err);
});

test("end sets the run done and journals it; it is refused with no active run and for an unknown task", async (t) => {
  const dir = await running(t);
  const r = await ap(dir, "T-1", "end");
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, "autopilot: done\n");
  assert.equal(stateValue(dir, "T-1", "autopilot"), "done");
  assert.ok(journal(dir).includes(`${T}end${T}`));
  const idle = await one(t);
  const none = await ap(idle, "T-1", "end");
  assert.equal(none.code, 1);
  assert.ok(none.err.includes("no active autopilot run: T-1"), none.err);
  const unknown = await ap(idle, "NOPE", "end");
  assert.equal(unknown.code, 1);
  assert.ok(unknown.err.includes("unknown task: NOPE"), unknown.err);
});

// --- report ----------------------------------------------------------------------------------------------------------------

test("report of a task with no run says so with exit 0, and of an unknown task is refused", async (t) => {
  const dir = await one(t);
  const r = await ap(dir, "T-1", "report");
  assert.equal(r.code, 0);
  assert.equal(r.out, "no autopilot run\n");
  const unknown = await ap(dir, "NOPE", "report");
  assert.equal(unknown.code, 1);
  assert.ok(unknown.err.includes("unknown task: NOPE"), unknown.err);
});

test("report lists the journal and ends with the run's state and repairs: a stage, two repairs and a stop at the limit", async (t) => {
  const dir = await running(t);
  await ok(dir, ["task", "autopilot", "T-1", "stage", "analyze"]);
  await ok(dir, ["task", "autopilot", "T-1", "repair", "--reason", "r1"]);
  await ok(dir, ["task", "autopilot", "T-1", "repair", "--reason", "r2"]);
  await ap(dir, "T-1", "repair", "--reason", "r3");
  const r = await ap(dir, "T-1", "report");
  assert.equal(r.code, 0);
  for (const line of [" start", " stage: analyze", " repair: r1", " repair: r2", " stop: repair limit reached (2): r3", "autopilot: stopped, repairs: 2/2"]) {
    assert.ok(r.out.includes(line), `${line}\n${r.out}`);
  }
});

test("report after a resume on an answer and an end names the answer for the person to check, and the run done", async (t) => {
  const dir = await running(t);
  await ok(dir, ["task", "autopilot", "T-1", "stop", "--reason", "gate"]);
  await ok(dir, ["task", "autopilot", "T-1", "resume", "--answer", "approved as shown"]);
  await ok(dir, ["task", "autopilot", "T-1", "end"]);
  const r = await ap(dir, "T-1", "report");
  assert.equal(r.code, 0);
  assert.ok(r.out.includes(" resume: approved as shown"), r.out);
  assert.ok(r.out.includes("Resumed on an answer (check it was yours):\n- approved as shown"), r.out);
  assert.ok(r.out.includes(" end"));
  assert.ok(r.out.includes("autopilot: done, repairs: 0/2"), r.out);
});

// --- pickup ----------------------------------------------------------------------------------------------------------------

test("pickup journals what the run left undone on a run that is on or done, writes no state and prints the reason", async (t) => {
  const dir = await running(t);
  const before = state(dir, "T-1");
  const r = await ap(dir, "T-1", "pickup", "--reason", "the agent handed back before the merge");
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, "pickup: the agent handed back before the merge\n");
  assert.ok(journal(dir).includes(`${T}pickup${T}the agent handed back before the merge`));
  assert.equal(state(dir, "T-1"), before);
  await ok(dir, ["task", "autopilot", "T-1", "end"]);
  const done = await ap(dir, "T-1", "pickup", "--reason", "shipped it myself");
  assert.equal(done.code, 0, done.err);
  assert.equal(stateValue(dir, "T-1", "autopilot"), "done");
});

test("pickup needs a one-line, tab-free reason", async (t) => {
  const dir = await running(t);
  const cases: [string[], string][] = [
    [[], "--reason is required"],
    [["--reason", ""], "--reason must not be empty"],
    [["--reason", "a\tb"], "--reason must be a single line with no tab"],
    [["--what", "x"], "unknown argument: --what"],
  ];
  for (const [args, msg] of cases) {
    const r = await ap(dir, "T-1", "pickup", ...args);
    assert.equal(r.code, 1, args.join(" "));
    assert.ok(r.err.includes(`task autopilot pickup: ${msg}`), `${args.join(" ")}: ${r.err}`);
  }
});

test("pickup is refused with no run, on a stopped run (pointing at resume and handover) and after a handover", async (t) => {
  const idle = await one(t);
  const none = await ap(idle, "T-1", "pickup", "--reason", "x");
  assert.equal(none.code, 1);
  assert.ok(none.err.includes("task autopilot pickup: no autopilot run: T-1"), none.err);
  const dir = await running(t);
  await ok(dir, ["task", "autopilot", "T-1", "stop", "--reason", "needs a person"]);
  const stopped = await ap(dir, "T-1", "pickup", "--reason", "x");
  assert.equal(stopped.code, 1);
  assert.ok(stopped.err.includes("task autopilot pickup: T-1 is stopped"), stopped.err);
  assert.ok(stopped.err.includes("resume") && stopped.err.includes("handover"), stopped.err);
  await ok(dir, ["task", "autopilot", "T-1", "handover", "--by", "human", "--answer", "I take it"]);
  const handed = await ap(dir, "T-1", "pickup", "--reason", "x");
  assert.equal(handed.code, 1);
  assert.ok(handed.err.includes("task autopilot pickup: T-1's run ended when a person took it over"), handed.err);
  assert.ok(!journal(dir).includes(`${T}pickup${T}`));
});

test("report names what the coordinator finished in its own block, which a run without a pickup does not have", async (t) => {
  const dir = await running(t);
  const plain = await ap(dir, "T-1", "report");
  assert.ok(!plain.out.includes("Finished by the coordinator:"), plain.out);
  await ok(dir, ["task", "autopilot", "T-1", "pickup", "--reason", "ship and the merge were left"]);
  const r = await ap(dir, "T-1", "report");
  assert.ok(r.out.includes(" pickup: ship and the merge were left"), r.out);
  assert.ok(r.out.includes("\nFinished by the coordinator:\n- ship and the merge were left\n"), r.out);
});

// --- task set --------------------------------------------------------------------------------------------------------------

test("task set refuses the keys only the run writes, and a running autopilot does not lift an open P1 finding's refusal of ready", async (t) => {
  const dir = await running(t);
  for (const [key, value] of [["autopilot", "on"], ["autopilot_repairs", "0"]]) {
    const r = await jigTask(dir, ["set", "T-1", key as string, value as string]);
    assert.equal(r.code, 1);
    assert.ok(r.err.includes("not writable"), r.err);
  }
  await ok(dir, ["task", "finding", "add", "T-1", "--severity", "P1", "--where", "a.sh:1", "--summary", "bug"]);
  await ok(dir, ["task", "set", "T-1", "class", "T0"]);
  const r = await jigTask(dir, ["set", "T-1", "status", "ready"]);
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("blocking finding"), r.err);
  assert.equal(stateValue(dir, "T-1", "autopilot"), "on");
  assert.ok(!state(dir, "T-1").includes("status: ready"));
});
