// Whose transcript is the task's agent, and who works for it (src/core/monitor/owner.ts).

import assert from "node:assert/strict";
import { test } from "node:test";
import type { Mark } from "../src/core/monitor/follow.ts";
import { Family, rolesOf } from "../src/core/monitor/owner.ts";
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
