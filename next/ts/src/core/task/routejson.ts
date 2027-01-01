// The `route` of a task in `jig task list --json`: the stages `jig task route` names, each with its state by what the task's
// records say (schemas/json.md defines the states). It shares its facts with the screen of `jig monitor` (core/metrics/stages.ts),
// which shows tasks in progress only; a list shows finished ones too, so its rules are its own.

import type { JigCtx } from "../context.ts";
import { jsonQuote } from "../json.ts";
import { stageInProgress } from "../metrics/autopilot-journal.ts";
import type { RunEvent } from "../metrics/autopilot-journal.ts";
import { stageTrail } from "../metrics/marks.ts";
import { sameStage, stageEntries, stageKey } from "../metrics/stages.ts";
import { routeDepth, stateGet, validClass } from "./read.ts";
import { routeStages } from "./route.ts";

export interface RouteFacts {
  readonly status: string;
  /** The task has a branch or a base commit. */
  readonly started: boolean;
  /** The knowledge decision is recorded. */
  readonly knowledge: boolean;
  /** The row's `gate.state`; empty where the row has no gate. */
  readonly gate: string;
}

export interface ListedRoute {
  readonly stages: ReadonlyArray<{ readonly name: string; readonly state: "passed" | "current" | "ahead" | "unknown" }>;
  readonly current: string | null;
}

type State = ListedRoute["stages"][number]["state"];

/**
 * Where a task stands on its route. `route` is the names `jig task route` prints; `written` the record of its stages. A stage
 * that is not on the route is never listed, though `current` names it while it goes on. `unknown` is what no record says.
 */
export function listedRoute(route: readonly string[], written: readonly RunEvent[], facts: RouteFacts): ListedRoute {
  // A stage line with no name is of a damaged file, since both writers refuse one: it is no stage.
  const trail = written.filter((e) => e.event !== "stage" || e.text !== "");
  const names = route.map(stageKey);
  const entries = stageEntries(trail);
  const entered = (name: string): boolean => entries.some((e) => sameStage(e, name));
  const recorded = (name: string): State => (entered(name) ? "passed" : "unknown");
  const approved = facts.gate === "approved";
  const answer = (states: readonly State[], current: string | null): ListedRoute => ({ stages: route.map((name, i) => ({ name, state: states[i] as State })), current });

  if (facts.status === "consolidated") {
    return answer(names.map((n) => (n === "consolidate" || (n === "human-gate" && approved) ? "passed" : recorded(n))), null);
  }
  const last = entries.at(-1);
  if (last === undefined) {
    if (facts.status === "active" && !facts.started) return answer(names.map(() => "ahead"), null);
    const known = (n: string): boolean => (n === "human-gate" && approved) || (n === "verify" && facts.status === "ready");
    return answer(names.map((n) => (known(n) ? "passed" : "unknown")), null);
  }

  // Where the task stands: the stage that goes on, else the one it entered last.
  const running = stageInProgress(trail);
  const place = running ?? last;
  const at = names.findIndex((n) => sameStage(n, place));
  // A stage off the route stands after the last stage of the route entered before it.
  const anchor = entries.map((e) => names.findIndex((n) => sameStage(n, e))).findLast((i) => i >= 0) ?? -1;
  const position = at >= 0 ? at : anchor + 0.5;
  // What closed a stage that no longer goes on: an `end` after the knowledge decision is the stage done, else it was cut off.
  const closer = trail.slice(trail.findLastIndex((e) => e.event === "stage") + 1).find((e) => e.event === "end" || e.event === "handover");
  const states: State[] = names.map((n, i) => {
    if (i < position) return recorded(n);
    if (i > position) return "ahead";
    if (running !== undefined) return "current";
    return closer?.event === "end" && facts.knowledge ? "passed" : "unknown";
  });
  let current = running === undefined ? null : (route[at] ?? running.replaceAll("-", " "));

  const gate = names.indexOf("human-gate");
  const beforeImplement = position < names.indexOf("implement");
  let asked = false;
  if (gate >= 0) {
    if (approved) {
      for (let i = 0; i < gate; i++) states[i] = recorded(names[i] as string);
      states[gate] = "passed";
      if (beforeImplement) current = null;
    } else if (facts.gate !== "" && beforeImplement) {
      asked = true;
      for (let i = 0; i < names.length; i++) states[i] = i < gate ? recorded(names[i] as string) : "ahead";
      states[gate] = "current";
      current = route[gate] as string;
    } else if (!beforeImplement) states[gate] = "unknown";
  }

  const done = names.indexOf("consolidate");
  if (facts.knowledge && !asked && (running === undefined || running === "consolidate")) {
    for (let i = 0; i < done; i++) if (states[i] === "ahead") states[i] = recorded(names[i] as string);
    states[done] = "current";
    current = route[done] as string;
  }

  if (facts.status === "abandoned" || facts.status === "archived") {
    return answer(states.map((s) => (s === "current" ? "unknown" : s)), null);
  }
  return answer(states, current);
}

/** The `route` value of a task's row, `null` for a task with no class. <gate>: the row's `gate.state`, empty without a gate. */
export function routeJson(ctx: JigCtx, id: string, gate: string): string {
  const g = (key: string): string => stateGet(ctx, id, key);
  const cls = g("class");
  if (!validClass(cls)) return "null";
  const route = routeStages(cls, routeDepth(ctx, id).depth).split(", ");
  const facts = { status: g("status"), started: g("branch") !== "" || g("base_commit") !== "", knowledge: g("knowledge_consolidated") === "true", gate };
  const r = listedRoute(route, stageTrail(ctx, id), facts);
  const stages = r.stages.map((s) => `{"name":${jsonQuote(s.name)},"state":"${s.state}"}`);
  return `{"stages":[${stages.join(",")}],"current":${r.current === null ? "null" : jsonQuote(r.current)}}`;
}
