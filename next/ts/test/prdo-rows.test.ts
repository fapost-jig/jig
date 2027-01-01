// The pull request rows of the actions table, `request-review`, `merge` and `pr-status`, on the direct flow
// (convention-test-layers, layer 2): `taskJsonOne` over a shipped project, the clone at `agent.git: none`. The rows are a
// person's: they read no git level, and are withheld with a reason that says why. A pull request with no recorded base on
// the staging flow is prdo-rows-staging.test.ts; the commands behind the rows are prdo-request-review, -merge-pr and
// -pr-status (.test.ts).

import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { taskJsonOne } from "../src/core/task/json.ts";
import { PR, configSet, landBase, localSet, rewriteState, taskFile } from "./land-kit.ts";
import { has } from "./promote-kit.ts";
import { coreCtx, writeFile } from "./kit.ts";

const base = landBase("shipped");

const REQUEST = (offered: string): string => `{"id":"request-review","command":"jig task request-review T-1 --reviewer <login> --by human","offered":${offered}`;
const MERGE = (offered: string): string => `{"id":"merge","command":"jig task merge-pr T-1 --by human","offered":${offered}`;
const STATUS = (offered: string): string => `{"id":"pr-status","command":"jig task pr-status T-1 --json","offered":${offered}`;

/** A person's clone of the shipped project on the direct flow: the pull request goes into main. */
async function direct(t: Parameters<typeof base>[0]): Promise<string> {
  const dir = await base(t);
  configSet(dir, "git.flow", "direct");
  localSet(dir, "agent.git", "none");
  rewriteState(dir, (x) => x.replace("pr_into: staging", "pr_into: main"));
  return dir;
}

const list = (dir: string): Promise<string> => taskJsonOne(coreCtx(dir), "T-1");

/** The forge cache's line for T-1's pull request into main. */
const cache = (dir: string, ci: string, mergeable: string, state = "open"): void =>
  writeFile(dir, ".ai/runtime/forge-cache", `task/T-1\tmain\t${state}\t${ci}\t2026-11-13T10:00:00Z\t-\t-\t${mergeable}\n`);

test("the rows need a pull request; with one they are offered, in their order, and follow the forge cache", async (t) => {
  const dir = await direct(t);
  const state = fs.readFileSync(taskFile(dir, "state"), "utf8");
  rewriteState(dir, (x) => x.replace(/^pr_(url|into):.*\n/gm, ""));
  let out = await list(dir);
  has(out, `${REQUEST("false")},"reason":"task request-review: T-1 has no pull request; run jig task ship T-1 first"}`);
  has(out, `${MERGE("false")},"reason":"task merge-pr: T-1 has no pull request; run jig task ship T-1 first"}`);
  has(out, `${STATUS("false")},"reason":"task pr-status: T-1 has no pull request; run jig task ship T-1 first"}`);

  fs.writeFileSync(taskFile(dir, "state"), state);
  cache(dir, "green", "mergeable");
  out = await list(dir);
  has(out, `${REQUEST("true")},"reason":null}`);
  has(out, `${MERGE("true")},"reason":null}`);
  has(out, `${STATUS("true")},"reason":null}`);
  has(out, '"id":"land","command":"jig task land T-1 --by human"');
  const ids = [...out.matchAll(/"id":"([a-z-]*)","command"/g)].map((m) => m[1] as string);
  assert.equal(ids.slice(ids.indexOf("land"), ids.indexOf("close") + 1).join(" "), "land request-review merge promote pr-status close");

  cache(dir, "red", "mergeable");
  has(await list(dir), `${MERGE("false")},"reason":"task merge-pr: the forge cache says the checks of T-1's pull request are red;`);
  cache(dir, "pending", "mergeable");
  has(await list(dir), "the checks of T-1's pull request are pending;");
  cache(dir, "green", "conflicting");
  has(await list(dir), `${MERGE("false")},"reason":"task merge-pr: the forge cache says T-1's pull request conflicts with its base;`);
});

test("the review and merge rows are withheld for a merged or a closed pull request, and pr-status stays", async (t) => {
  const dir = await direct(t);
  cache(dir, "-", "-", "merged");
  let out = await list(dir);
  has(out, `${REQUEST("false")},"reason":"task request-review: the pull request of T-1 is merged (${PR})`);
  has(out, `${MERGE("false")},"reason":"task merge-pr: the pull request of T-1 is merged (`);
  cache(dir, "-", "-", "closed");
  out = await list(dir);
  has(out, `${REQUEST("false")},"reason":"task request-review: the pull request of T-1 is closed (`);
  has(out, `${MERGE("false")},"reason":"task merge-pr: the pull request of T-1 is closed (`);
  has(out, `${STATUS("true")},"reason":null}`);
});

test("the rows are withheld while the agent is on the task, and the merge while a ship waits for CI to merge", async (t) => {
  const dir = await direct(t);
  const state = fs.readFileSync(taskFile(dir, "state"), "utf8");
  fs.appendFileSync(taskFile(dir, "state"), "autopilot: on\n");
  let out = await list(dir);
  has(out, `${REQUEST("false")},"reason":"task request-review: T-1 runs on autopilot; the agent is on it, wait for it to stop; if no agent`);
  has(out, `${MERGE("false")},"reason":"task merge-pr: T-1 runs on autopilot; the agent is on it, wait for it to stop; if no agent`);

  fs.writeFileSync(taskFile(dir, "state"), state);
  writeFile(dir, ".ai/runtime/shipping/T-1", `pid: ${process.pid}\nsince: 2026-11-13T10:00:00Z\ndeadline: ${Math.floor(Date.now() / 1000) + 3600}\n`);
  out = await list(dir);
  has(out, `${MERGE("false")},"reason":"task merge-pr: a jig task ship of T-1 has been waiting for CI since 2026-11-13T10:00:00Z and merges the pull request itself"`);
  has(out, `${REQUEST("true")},"reason":null}`);
});
