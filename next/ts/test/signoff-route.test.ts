// Which record of the route a sign-off still misses (`routeEvidenceMissing` of core/task/signoff.ts,
// adr-20261004-a-route-stage-is-proven-by-its-record), asked of task state files written by hand: no task is filed and no
// gate is run. How a sign-off refuses with it is in signoff-gate.test.ts, a whole T3 route in signoff-whole.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { designHash } from "../src/core/task/show.ts";
import { routeEvidenceMissing } from "../src/core/task/signoff.ts";
import { coreCtx, git, repoOnce, writeFile } from "./kit.ts";
import type { TestCtx } from "./kit.ts";
import { tmpDir } from "./helpers.ts";

const W = ".ai/workspace/tasks/T-1";
const repo = repoOnce("signoff-route", (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  return dir;
});

/** A task of `cls` with more state, and the files of its workspace. */
function task(t: TestCtx, cls: string, state: readonly string[] = [], files: Readonly<Record<string, string>> = {}): string {
  const dir = repo(t);
  writeFile(dir, `${W}/state`, ["task_id: T-1", ...(cls === "" ? [] : [`class: ${cls}`]), "status: active", ...state].map((l) => `${l}\n`).join(""));
  for (const [name, text] of Object.entries(files)) writeFile(dir, `${W}/${name}`, text);
  return dir;
}

const missing = (dir: string, point: "ready" | "consolidate" = "ready"): Promise<string[]> => routeEvidenceMissing(coreCtx(dir), "T-1", point);

/** The design approved as it is now, by `by`. */
async function approve(dir: string, by = "human"): Promise<void> {
  const design = await designHash(coreCtx(dir), "T-1");
  fs.appendFileSync(path.join(dir, W, "state"), `gate: approved\ngate_design: ${design}\ngate_by: ${by}\n`);
}

const REVIEW = "review (no review receipt: jig task receipt T-1 --stage review)";
const ARCH = "architecture review (no architecture-review receipt: jig task receipt T-1 --stage architecture-review)";
const NO_GATE = "human gate (no approval recorded: jig task gate T-1 approved)";
const NO_DESIGN = "design (no design.md: jig task artifact write T-1 design)";
const signed = (stage: string): Record<string, string> => ({ receipt: `stage: ${stage}\n` });

test("a T2 needs a review receipt at ready, full and lean; a hotfix does not", async (t) => {
  for (const depth of [[], ["route_depth: lean"]]) {
    assert.deepEqual(await missing(task(t, "T2", depth)), [REVIEW]);
    assert.deepEqual(await missing(task(t, "T2", depth, signed("review"))), []);
  }
  assert.deepEqual(await missing(task(t, "T2", ["route_depth: hotfix"])), []);
});

test("a T3 with a design nobody approved is missing the human gate, and lean trims no gate", async (t) => {
  const dir = task(t, "T3", ["route_depth: lean"], { "design.md": "design\n", ...signed("architecture-review") });
  assert.deepEqual(await missing(dir), [NO_GATE]);
});

test("a T3 with no design is missing both the design and the gate", async (t) => {
  assert.deepEqual(await missing(task(t, "T3", [], signed("architecture-review"))), [NO_DESIGN, NO_GATE]);
});

test("a T3 needs its architecture review, and a plain review receipt is not one", async (t) => {
  for (const receipt of [{}, signed("review")]) {
    const dir = task(t, "T3", [], { "design.md": "design\n", ...receipt });
    await approve(dir);
    assert.deepEqual(await missing(dir), [ARCH]);
  }
});

test("a design changed after its approval is sent back to the gate", async (t) => {
  const dir = task(t, "T3", [], { "design.md": "design\n", ...signed("architecture-review") });
  await approve(dir);
  writeFile(dir, `${W}/design.md`, "design\nchanged after approval\n");
  assert.deepEqual(await missing(dir), ["human gate (the design changed after its approval: take it back to the gate, then jig task gate T-1 approved)"]);
});

test("a T3 with its design, an approval by the agent and its architecture review misses nothing at ready", async (t) => {
  const dir = task(t, "T3", [], { "design.md": "design\n", ...signed("architecture-review") });
  await approve(dir, "agent");
  assert.deepEqual(await missing(dir), []);
});

test("a receipt counts every stage it remembers, and one written before it remembered counts its own", async (t) => {
  for (const receipt of ["stage: review\nstages: architecture-review,review\n", "stage: architecture-review\n"]) {
    const dir = task(t, "T3", [], { "design.md": "design\n", receipt });
    await approve(dir);
    assert.deepEqual(await missing(dir), [], receipt);
  }
});

test("a T4 names the spec and the alternatives, each of its own file", async (t) => {
  const SPEC = "specify (no spec.md: jig task artifact write T-1 spec)";
  const ALT = "alternatives (no alternatives.md: jig task artifact write T-1 alternatives)";
  const rows: ReadonlyArray<readonly [Record<string, string>, string[]]> = [
    [{}, [SPEC, ALT]],
    [{ "spec.md": "spec\n" }, [ALT]],
    [{ "spec.md": "spec\n", "alternatives.md": "alternatives\n" }, []],
  ];
  for (const [files, expected] of rows) {
    const dir = task(t, "T4", [], { "design.md": "design\n", ...signed("review"), ...files });
    await approve(dir);
    assert.deepEqual(await missing(dir), expected, Object.keys(files).join(","));
  }
});

test("the knowledge decision asks for verify's sign-off, which ready and consolidated give", async (t) => {
  assert.deepEqual(await missing(task(t, "T0"), "consolidate"), ["verify (not signed off: jig verify, then jig task set T-1 status ready)"]);
  assert.deepEqual(await missing(task(t, "T0"), "ready"), []);
  for (const status of ["ready", "consolidated"]) {
    const dir = task(t, "T0");
    writeFile(dir, `${W}/state`, `task_id: T-1\nclass: T0\nstatus: ${status}\n`);
    assert.deepEqual(await missing(dir, "consolidate"), [], status);
  }
});
