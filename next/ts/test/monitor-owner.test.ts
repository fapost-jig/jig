// Whose transcript is the task's agent, and who works for it (src/core/monitor/owner.ts).

import assert from "node:assert/strict";
import { test } from "node:test";
import type { Mark } from "../src/core/monitor/follow.ts";
import { Family, rolesOf, tasksNamed } from "../src/core/monitor/owner.ts";
import type { Party } from "../src/core/monitor/owner.ts";

const RUN = 1_000_000;
const min = (n: number): number => RUN + n * 60_000;

interface Named extends Party {
  readonly name: string;
}
const party = (name: string, startedBy: string | undefined, uses: string[], marks: Mark[], kind = "general-purpose", description = "", usedAt = min(2)): Named => ({ name, startedBy, uses: new Map(uses.map((u) => [u, usedAt])), marks, kind, description });
const stage = (at: number, task = "T-1"): Mark => ({ task, kind: "run", at });
const resolve = (at: number, task = "T-1"): Mark => ({ task, kind: "resolve", at });

function roles(run: number | undefined, all: Named[], task = "T-1"): { agent: string | undefined; helpers: Record<string, string> } {
  const r = rolesOf(task, run, new Family(all));
  return { agent: r.agent?.name, helpers: Object.fromEntries([...r.helpers].map(([p, w]) => [p.name, w])) };
}

test("a reviewer that marks its stage stays a reviewer, with a run and without one", () => {
  const all = [party("agent", undefined, ["u1", "u2"], [resolve(min(1)), stage(min(1)), stage(min(30))]), party("reader", "u1", [], [resolve(min(31))], "jig-reviewer"), party("finder", "u2", [], [])];
  assert.deepEqual(roles(RUN, all), { agent: "agent", helpers: { reader: "reviewer", finder: "helper" } });
  assert.deepEqual(roles(undefined, all), { agent: "agent", helpers: { reader: "reviewer", finder: "helper" } });
});

test("with a run, the agent is who marked the run's stage, not the session that marked the task before and started it", () => {
  const lead = party("lead", undefined, ["u1"], [resolve(min(-60))]);
  const agent = party("agent", "u1", ["u2"], [stage(min(1)), stage(min(20))]);
  const reader = party("reader", "u2", [], [resolve(min(21))], "jig-reviewer");
  assert.deepEqual(roles(RUN, [lead, agent, reader]), { agent: "agent", helpers: { reader: "reviewer" } });
  // The session may have led an earlier run of the task too.
  const again = party("lead", undefined, ["u1"], [stage(min(-60)), resolve(min(-60))]);
  assert.deepEqual(roles(RUN, [again, agent, reader]), { agent: "agent", helpers: { reader: "reviewer" } });
});

test("a run taken over by another agent is the newest one's", () => {
  const all = [party("lead", undefined, ["u1", "u2"], []), party("first", "u1", [], [stage(min(1))]), party("second", "u2", [], [stage(min(40))])];
  assert.deepEqual(roles(RUN, all), { agent: "second", helpers: {} });
});

test("the agent of another task, and whoever it started, belong to that task", () => {
  const all = [party("lead", undefined, ["u1", "u2"], [resolve(min(1))]), party("other", "u1", ["u3"], [stage(min(2), "T-2")]), party("its-helper", "u3", [], []), party("own", "u2", [], [])];
  assert.deepEqual(roles(undefined, all), { agent: "lead", helpers: { own: "helper" } });
});

test("a session that went on to another task is that one's agent, and who it started before stays with the first", () => {
  const session = party("session", undefined, ["u1"], [resolve(min(1)), resolve(min(30), "T-2")], "", "", min(5));
  const all = [session, party("own", "u1", [], []), party("reader", "u1", [], [resolve(min(6))], "jig-reviewer")];
  assert.deepEqual(roles(undefined, all), { agent: "session", helpers: { own: "helper", reader: "reviewer" } });
  assert.deepEqual(roles(undefined, all, "T-2"), { agent: "session", helpers: {} });
  const f = new Family(all);
  assert.deepEqual([0, 10, 40, Infinity].map((n) => f.taskAt(session, min(n))), ["T-1", "T-1", "T-2", "T-2"]);
  assert.equal(f.taskAt(all[1] as Named, Infinity), "T-1");
  // Another session that is still at the first task leads it now, though it marked it earlier.
  const other = party("other", undefined, [], [resolve(min(0.5))]);
  assert.deepEqual(roles(undefined, [session, other]).agent, "other");
});

test("where nobody marked the task, nobody is taken for its agent", () => {
  assert.deepEqual(roles(undefined, [party("a", undefined, ["u1"], []), party("b", "u1", [], [resolve(min(1), "T-2")])]), { agent: undefined, helpers: {} });
});

test("a helper whose brief names one task is at that one, not at the task of who started it; two names, or none, say nothing", () => {
  const lead = party("lead", undefined, ["u1"], [resolve(min(1))]);
  const helper = (...ids: string[]): Named => ({ ...party("helper", "u1", [], []), briefed: new Set(ids) });
  const at = (h: Named): string | undefined => new Family([lead, h]).taskAt(h, Infinity);
  assert.deepEqual([helper("T-2"), helper("T-2", "T-3"), helper(), helper("T-1")].map(at), ["T-2", "T-1", "T-1", "T-1"]);
  // Whoever it started is at its task too, and its own mark outweighs its brief.
  const under = party("under", "u2", [], []);
  const starts = { ...helper("T-2"), uses: new Map([["u2", min(3)]]) };
  assert.equal(new Family([lead, starts, under]).taskAt(under, Infinity), "T-2");
  assert.equal(at({ ...helper("T-2"), marks: [resolve(min(4), "T-3")] }), "T-3");
});

test("a brief names a task by its id, and one that is a plain word only by a path of the task's", () => {
  const ids = ["monitor", "fix-login", "T-1", "T-10"];
  const named = (brief: string, trees = "jig.worktrees"): string[] => [...tasksNamed(brief, ids, trees)];
  assert.deepEqual(named("Read the task fix-login. Then report."), ["fix-login"]);
  assert.deepEqual(named("Look at the monitor and how it draws"), []);
  assert.deepEqual(named("Read .ai/workspace/tasks/monitor/task.md"), ["monitor"]);
  assert.deepEqual(named("Work in /x/jig.worktrees/monitor."), ["monitor"]);
  // Where the project keeps its worktrees is its own setting.
  assert.deepEqual(named("Work in /x/jig/.claude/worktrees/monitor.", "worktrees"), ["monitor"]);
  assert.deepEqual(named("Work in C:\\x\\jig.worktrees\\monitor"), ["monitor"]);
  assert.deepEqual(named("Read /x/other-jig.worktrees/monitor/a and subtasks/monitor/"), []);
  assert.deepEqual(named("task T-10, not another"), ["T-10"]);
  assert.deepEqual(named("re-fix-login-page, adr-20261226-fix-login"), []);
  // The folder of a task says more than the worktree to read in, and that more than a word of the text.
  assert.deepEqual(named("Repository: /x/jig.worktrees/monitor. The task is at /x/tasks/fix-login/task.md, as T-1 was."), ["fix-login"]);
  assert.deepEqual(named("Work in /x/jig.worktrees/fix-login; T-1 did it so"), ["fix-login"]);
  assert.deepEqual(named("Compare tasks/fix-login/ with tasks/monitor/"), ["monitor", "fix-login"]);
});
