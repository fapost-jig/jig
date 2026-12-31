// What `jig monitor` says of the human gate stage, which nobody enters as a stage (core/monitor/route.ts): pinned before the
// stage states move to the module `jig task list` shares.

import assert from "node:assert/strict";
import { test } from "node:test";
import { stageRows } from "../src/core/monitor/route.ts";
import { routeStages } from "../src/core/task/route.ts";
import { iso } from "./metrics-helpers.ts";

test("an approved gate the task is past is done, and without the approval it is unrecorded", () => {
  const route = routeStages("T3", "full").split(", ");
  const events = [
    { at: iso(0), event: "stage", text: "discover" },
    { at: iso(10), event: "stage", text: "design" },
    { at: iso(20), event: "stage", text: "implement" },
  ];
  const gate = (value: string): string | undefined => stageRows(route, events, iso(30), new Map(), { gate: value }).find((r) => r.name === "human gate")?.state;
  assert.equal(gate("approved"), "done");
  assert.equal(gate(""), "unrecorded");
});
