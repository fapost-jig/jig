// The states of a task's route as `jig task list --json` reports them (core/task/routejson.ts), on data: the route of its class,
// the record of its stages and the facts of its row.

import assert from "node:assert/strict";
import { test } from "node:test";
import { routeStages } from "../src/core/task/route.ts";
import { listedRoute } from "../src/core/task/routejson.ts";
import type { RouteFacts } from "../src/core/task/routejson.ts";
import { iso } from "./metrics-helpers.ts";

/** `a b c`: stages entered; `end`, `stop`, `handover` as written. */
const trail = (words: string): Array<{ at: string; event: string; text: string }> =>
  words
    .split(" ")
    .filter((w) => w !== "")
    .map((w, i) => (["end", "stop", "handover"].includes(w) ? { at: iso(i), event: w, text: "" } : { at: iso(i), event: "stage", text: w }));

const MARK: Readonly<Record<string, string>> = { passed: "+", current: ">", ahead: "-", unknown: "?" };

/** The stages as `+analyze >implement -verify`, then ` = <current>`. */
function seen(cls: string, words: string, facts: Partial<RouteFacts> = {}, depth = "full"): string {
  const r = listedRoute(routeStages(cls, depth).split(", "), trail(words), { status: "active", started: true, knowledge: false, gate: "", ...facts });
  return `${r.stages.map((s) => `${MARK[s.state]}${s.name}`).join(" ")} = ${r.current}`;
}

test("with no record a task not started has everything ahead, and a started one is unknown", () => {
  assert.equal(seen("T1", "", { started: false }), "-analyze -implement -verify -consolidate = null");
  assert.equal(seen("T1", ""), "?analyze ?implement ?verify ?consolidate = null");
  assert.equal(seen("T1", "", { started: false, status: "abandoned" }), "?analyze ?implement ?verify ?consolidate = null");
  assert.equal(seen("T1", "", { status: "ready", started: false }), "?analyze ?implement +verify ?consolidate = null");
  assert.equal(seen("T3", "", { gate: "approved" }), "?discover ?design +human gate ?implement ?architecture review ?verify ?consolidate = null");
});

test("the stages before the one in progress are passed where entered and unknown where not; those after it are ahead", () => {
  assert.equal(seen("T2", "analyze plan implement"), "+analyze +plan >implement -review -verify -consolidate = implement");
  assert.equal(seen("T2", "analyze implement"), "+analyze ?plan >implement -review -verify -consolidate = implement");
  assert.equal(seen("T2", "analyze plan implement stop"), "+analyze +plan >implement -review -verify -consolidate = implement");
});

test("after a repair sent the task back, the review is ahead again", () => {
  assert.equal(seen("T2", "analyze plan implement review implement"), "+analyze +plan >implement -review -verify -consolidate = implement");
});

test("a stage a handover or an end cut off is unknown, not passed, and nothing is current", () => {
  assert.equal(seen("T2", "analyze plan implement handover"), "+analyze +plan ?implement -review -verify -consolidate = null");
  assert.equal(seen("T2", "analyze plan implement end"), "+analyze +plan ?implement -review -verify -consolidate = null");
  assert.equal(seen("T2", "analyze plan implement review implement handover"), "+analyze +plan ?implement -review -verify -consolidate = null");
  assert.equal(seen("T2", "analyze plan implement handover review"), "+analyze +plan +implement >review -verify -consolidate = review");
});

test("a closed task has nothing current and nothing ahead, whatever was marked after the end", () => {
  const closed = { status: "consolidated", knowledge: true };
  assert.equal(seen("T1", "analyze implement verify end consolidate", closed), "+analyze +implement +verify +consolidate = null");
  assert.equal(seen("T1", "", closed), "?analyze ?implement ?verify +consolidate = null");
  assert.equal(seen("T3", "implement", { ...closed, gate: "approved" }), "?discover ?design +human gate +implement ?architecture review ?verify +consolidate = null");
  assert.equal(seen("T3", "implement", { ...closed, gate: "changed" }), "?discover ?design ?human gate +implement ?architecture review ?verify +consolidate = null");
});

test("consolidate is current once the knowledge decision is recorded and no other stage goes on", () => {
  assert.equal(seen("T1", "analyze implement verify consolidate"), "+analyze +implement +verify >consolidate = consolidate");
  assert.equal(seen("T1", "analyze implement verify end", { knowledge: true }), "+analyze +implement +verify >consolidate = consolidate");
  assert.equal(seen("T2", "analyze implement verify end", { knowledge: true }), "+analyze ?plan +implement ?review +verify >consolidate = consolidate");
  // Back from consolidate to implement while the pull request is open.
  assert.equal(seen("T1", "analyze implement verify consolidate implement", { knowledge: true }), "+analyze >implement -verify -consolidate = implement");
  assert.equal(seen("T1", "analyze implement verify consolidate end"), "+analyze +implement +verify ?consolidate = null");
});

test("a gate that waits for the person is current until implement; a design changed after approval is not passed", () => {
  for (const gate of ["waiting", "answered", "changed"]) {
    assert.equal(seen("T3", "discover design", { gate }), "+discover +design >human gate -implement -architecture review -verify -consolidate = human gate");
  }
  assert.equal(seen("T3", "discover human-gate", { gate: "waiting" }), "+discover ?design >human gate -implement -architecture review -verify -consolidate = human gate");
  assert.equal(seen("T3", "discover design implement", { gate: "changed" }), "+discover +design ?human gate >implement -architecture review -verify -consolidate = implement");
  assert.equal(seen("T3", "discover design implement"), "+discover +design ?human gate >implement -architecture review -verify -consolidate = implement");
});

test("an approved gate is passed before implement is started, and nothing before it is current", () => {
  assert.equal(seen("T3", "discover design", { gate: "approved" }), "+discover +design +human gate -implement -architecture review -verify -consolidate = null");
  assert.equal(seen("T3", "discover", { gate: "approved" }), "+discover ?design +human gate -implement -architecture review -verify -consolidate = null");
});

test("an abandoned or archived task keeps where it stood and has nothing current", () => {
  for (const status of ["abandoned", "archived"]) {
    assert.equal(seen("T1", "analyze implement", { status }), "+analyze ?implement -verify -consolidate = null");
    assert.equal(seen("T3", "discover design", { status, gate: "waiting" }), "+discover +design ?human gate -implement -architecture review -verify -consolidate = null");
  }
});

test("a stage that is not on the route is never listed: the class changed on the way", () => {
  assert.equal(seen("T1", "analyze plan"), "+analyze -implement -verify -consolidate = plan");
  assert.equal(seen("T1", "analyze plan end"), "+analyze -implement -verify -consolidate = null");
  assert.equal(seen("T1", "analyze implement review"), "+analyze +implement -verify -consolidate = review");
  // It stands after the last stage of the route entered before it, not after the furthest one.
  assert.equal(seen("T2", "analyze plan implement review implement design"), "+analyze +plan +implement -review -verify -consolidate = design");
});

test("a journal that says review is the architecture review of a T3, named as the route names it", () => {
  assert.equal(seen("T3", "implement review", { gate: "approved" }), "?discover ?design +human gate +implement >architecture review -verify -consolidate = architecture review");
});
