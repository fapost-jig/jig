// Whose transcript is the task's agent, and who works for it (src/core/monitor/owner.ts).

import assert from "node:assert/strict";
import { test } from "node:test";
import type { Mark } from "../src/core/monitor/follow.ts";
import { Family, rolesOf, tasksNamed } from "../src/core/monitor/owner.ts";
import type { Party } from "../src/core/monitor/owner.ts";
import { Places } from "../src/core/monitor/places.ts";
import { stepWords } from "../src/core/monitor/words.ts";
import { paths } from "../src/core/os/paths.ts";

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

test("a reviewer is told by its type, and by its name only where the type says nothing: who mends what a review found is none", () => {
  const called = (kind: string, description: string): string | undefined => roles(RUN, [party("agent", undefined, ["u1"], [stage(min(1))]), party("it", "u1", [], [], kind, description)]).helpers["it"];
  for (const d of ["Behaviour review of T-1", "Narrow re-review of fixes", "Review release-review-fixes diff", "Повторное ревью исправлений", "Ревью третьей починки", "jig-review Behaviour axis", "jig-review Standards axis", "jig-architecture-review of T-1", "jig-review narrow re-review", "harness-review evaluator on T-1", "toolkit code-reviewer on T-1", "Correctness review of T-1", "Label fix review", "Начинает ревью", "Fixture review", "Re-review merge-promotion fixes", "Fourth architecture review of fixes", "Independent review: applied migrations"]) assert.equal(called("general-purpose", d), "reviewer", d);
  for (const d of ["Fix release review findings", "Mends F1 of the re-review", "Чинит замечания ревью", "Исправления после ревью", "Works on ship-rerequests-review", "Autopilot: ship-rerequests-review (T1)", "Autopilot: pr-review-into-ledger (T2)", "Narrow fix of review findings", "Fixes what jig-review found", "Corrects the review findings", "Applies review notes", "Addressing review comments"]) assert.equal(called("general-purpose", d), "helper", d);
  assert.equal(called("jig-reviewer", "Fix the review of T-1"), "reviewer");
  assert.equal(called("pr-review-toolkit:code-simplifier", "Simplifies the code"), "helper");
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

test("a step is of the task whose worktree its command runs in, or its edit lies in, whatever its agent marked last", () => {
  // As git and the runtime spell them: `/x` is a drive to the shell of Windows.
  const [root, treeRoot] = [paths.fromOs("/x/jig"), paths.fromOs("/x/jig.worktrees")];
  const clone = { root, treeRoot, trees: new Map([["task/T-1", `${treeRoot}/T-1`], ["fix/two", "/elsewhere/second"], ["main", root], ["spec/one", `${treeRoot}/a-spec`]]) };
  const places = new Places({ ...clone, taskOf: (branch) => new Map([["task/T-1", "T-1"], ["fix/two", "T-2"]]).get(branch) });
  const session = party("session", undefined, [], [resolve(min(1)), resolve(min(30), "T-2")]);
  const family = new Family([session], (folder) => places.taskOf(folder));
  const of = (tool: string, input: Record<string, unknown>, cwd = "/x/jig", at = 40): string | undefined => family.taskOfStep(session, { at: min(at), folders: stepWords(tool, input, paths.fromOs(cwd))?.folders ?? [] });
  const bash = (command: string, cwd?: string): string | undefined => of("Bash", { command }, cwd);
  // It marked T-2 last, and goes on in the tree of T-1 beside it.
  assert.equal(bash("cd /x/jig.worktrees/T-1/next/ts && npm test"), "T-1");
  assert.equal(bash("(cd ../jig.worktrees/T-1 && npm test)"), "T-1");
  assert.equal(bash("W=/x/jig.worktrees/T-1; cd $W/next/ts; npm test"), "T-1");
  assert.equal(bash('R=/x/jig.worktrees\nexport W="${R}/T-1"\ncd "$W" && make'), "T-1");
  assert.equal(bash("git -C /x/jig.worktrees/T-1 status"), "T-1");
  assert.equal(bash("make", "/x/jig.worktrees/T-1/docs"), "T-1");
  assert.equal(of("Edit", { file_path: "/x/jig.worktrees/T-1/a.ts" }), "T-1");
  // The first of two; and before the mark of T-2 a tree on a branch with a name of its own says T-2.
  assert.equal(bash("cd /x/jig.worktrees/T-1 && make; cd /elsewhere/second && make"), "T-1");
  assert.equal(of("Bash", { command: "cd /elsewhere/second/docs && make" }, "/x/jig", 5), "T-2");
  // A tree that was removed is its task's still, and the work in it nobody else's.
  assert.equal(bash("cd /x/jig.worktrees/gone && make"), "gone");
  // What names no task leaves the step to the mark: reading, the main checkout, a tree of no task, a copy elsewhere, a variable of elsewhere.
  for (const c of ["make", "cd /x/jig && make", "cd /x/jig.worktrees/a-spec && make", "cd /tmp/copy && make", "cd $W && make", "W=$(cat where); cd $W && make", "echo cd /x/jig.worktrees/T-1"]) assert.equal(bash(c), "T-2", c);
  assert.equal(of("Read", { file_path: "/x/jig.worktrees/T-1/a.ts" }), "T-2");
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
