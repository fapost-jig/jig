// The `route` of each task in `jig task list --json` (core/task/routejson.ts): the stages `jig task route` names, and where
// the task stands on them by what its records say.

import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveContext } from "../src/core/context/resolve.ts";
import type { Selectors } from "../src/core/context/selectors.ts";
import { taskListJson } from "../src/core/task/json.ts";
import { taskRoute } from "../src/core/task/route.ts";
import { tmpDir } from "./helpers.ts";
import { commitAll, coreCtx, git, repoOnce, writeFile } from "./kit.ts";

const quiet = (): void => undefined;

const project = repoOnce("list-route", (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  writeFile(dir, ".gitignore", ".ai/workspace/\n.ai/runtime/\n");
  writeFile(dir, ".ai/config.yaml", "forge: none\n");
  commitAll(dir, "base");
  return dir;
});

function task(dir: string, id: string, keys: Record<string, string>, journal?: string): void {
  const all: Record<string, string> = { task_id: id, status: "active", created_at: "2026-10-01", ...keys };
  writeFile(dir, `.ai/workspace/tasks/${id}/state`, Object.entries(all).map(([k, v]) => `${k}: ${v}\n`).join(""));
  if (journal !== undefined) writeFile(dir, `.ai/workspace/tasks/${id}/autopilot`, journal);
}

interface Row {
  id: string;
  autopilot: { stage: string | null } | null;
  route: { stages: Array<{ name: string; state: string }>; current: string | null } | null;
}

async function list(dir: string): Promise<Map<string, Row>> {
  const data = JSON.parse(await taskListJson(coreCtx(dir), ["--all", "--json"])) as { tasks: Row[] };
  return new Map(data.tasks.map((r) => [r.id, r]));
}

const states = (r: Row | undefined): string => `${r?.route?.stages.map((s) => `${s.name}:${s.state}`).join(" ")} = ${r?.route?.current}`;

const at = (n: number, event: string, text = ""): string => `2026-10-02T09:${String(n).padStart(2, "0")}:00Z\t${event}\t${text}\n`;

test("the stages are those of jig task route for every class and depth, and a task with no class has none", async (t) => {
  const dir = project(t);
  const ids: string[] = [];
  for (const cls of ["T0", "T1", "T2", "T3", "T4"]) {
    for (const depth of ["full", "lean", "hotfix"]) {
      const id = `${cls}-${depth}`;
      ids.push(id);
      task(dir, id, { class: cls, route_depth: depth });
    }
  }
  task(dir, "bare", {});
  const rows = await list(dir);
  for (const id of ids) {
    const said = /^route: (.*)$/m.exec(await taskRoute(coreCtx(dir), [id], quiet))?.[1];
    assert.equal(rows.get(id)?.route?.stages.map((s) => s.name).join(", "), said, id);
  }
  assert.equal(rows.get("bare")?.route, null);
});

test("a run's journal says where the task stands, with the marks made before the run started", async (t) => {
  const dir = project(t);
  task(dir, "run", { class: "T2", branch: "task/run", autopilot: "on" }, at(1, "start", "attended") + at(2, "stage", "plan") + at(3, "stage", "implement"));
  writeFile(dir, ".ai/workspace/tasks/run/stages", at(0, "stage", "analyze"));
  assert.equal(states((await list(dir)).get("run")), "analyze:passed plan:passed implement:current review:ahead verify:ahead consolidate:ahead = implement");
});

test("without autopilot the context a stage resolves says where the task stands", async (t) => {
  const dir = project(t);
  task(dir, "T-1", { class: "T1", branch: "main" });
  const selectors: Selectors = { task: "T-1", taskNamed: true, noTask: false, stage: "implement", files: "x", domains: "", topics: "", ids: "", catalog: false, all: false };
  assert.equal(await resolveContext(coreCtx(dir), selectors, { out: quiet, err: quiet }), 0);
  assert.equal(states((await list(dir)).get("T-1")), "analyze:unknown implement:current verify:ahead consolidate:ahead = implement");
});

test("a journal whose last line is half written, or empty, leaves the list whole", async (t) => {
  const dir = project(t);
  task(dir, "half", { class: "T1", branch: "task/half", autopilot: "on" }, `${at(1, "start", "attended")}${at(2, "stage", "analyze")}2026-10-02T09:03:00Z\tstage\timplement`);
  task(dir, "empty", { class: "T1", branch: "task/empty", autopilot: "on" }, "");
  // A stage line with no name is of a damaged file: it is no stage, and the last named one stays where the task stands.
  task(dir, "unnamed", { class: "T1", branch: "task/unnamed", autopilot: "on" }, `${at(1, "start", "attended")}${at(2, "stage", "analyze")}${at(3, "stage")}`);
  const rows = await list(dir);
  assert.equal(states(rows.get("unnamed")), "analyze:current implement:ahead verify:ahead consolidate:ahead = analyze");
  // The older reader of `autopilot.stage` takes the half line; the trail of the route does not.
  assert.equal(rows.get("half")?.autopilot?.stage, "implement");
  assert.equal(rows.get("half")?.route?.current, "analyze");
  assert.equal(states(rows.get("empty")), "analyze:unknown implement:unknown verify:unknown consolidate:unknown = null");
});
