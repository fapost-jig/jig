// A reviewer's refused calls never stop an autopilot run (adr-20261216-jig-notices-a-run-going-in-circles, amendment of
// 2027-01-01): `finding …` and `receipt … --stage` refused while the run's last stage mark is a review stage get the
// command's form and one `stuck` line, counted apart from the worker's refusals. Everything else still stops the run.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fixedClock, nowUtc } from "../src/core/clock.ts";
import { recordRefusal } from "../src/core/task/stuck.ts";
import { tmpDir } from "./helpers.ts";
import { PINNED_NOW, coreCtx, git, repoOnce, writeFile } from "./kit.ts";
import type { TestCtx } from "./kit.ts";

const WS = ".ai/workspace/tasks/T-1";
const NOW = nowUtc(fixedClock(Number(PINNED_NOW)));

const base = repoOnce("stuck-reviewer", (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  return dir;
});

/** A project whose task T-1 has a run that is on, and the calls a test makes of it. */
function run(t: TestCtx) {
  const dir = base(t);
  writeFile(dir, `${WS}/state`, "task_id: T-1\nclass: T2\nstatus: active\nautopilot: on\n");
  writeFile(dir, `${WS}/autopilot`, `${NOW}\tstart\tattended\n`);
  const read = (name: string): string => fs.readFileSync(path.join(dir, WS, name), "utf8");
  return {
    stage: (name: string): void => fs.appendFileSync(path.join(dir, WS, "autopilot"), `${NOW}\tstage\t${name}\n`),
    /** One refused `jig task <words>`: what it put on stderr besides the refusal itself. */
    async refused(words: string, message: string): Promise<string> {
      let err = "";
      const ctx = coreCtx(dir);
      await recordRefusal(() => Promise.resolve(ctx), words.split(" "), "failed", message, (s) => void (err += s));
      return err;
    },
    on: (): boolean => /^autopilot: on$/m.test(read("state")),
    events: (event: string): string[] => read("autopilot").split("\n").filter((l) => l.split("\t")[1] === event),
  };
}

const ADD = "usage: jig task finding add <id> --severity P0|P1|P2|P3 --where <path[:line]|-> --summary <text>";
const STAGE = "usage: jig task receipt <id> --stage review|architecture-review\n";

test("a reviewer's refusals never stop the run: the command's form from the second one, one stuck line", async (t) => {
  const r = run(t);
  r.stage("review");
  const add = () => r.refused("finding add T-1 --sev P1", "task finding: unknown argument: --sev");
  assert.equal(await add(), "");
  const second = await add();
  const third = await add();
  const fourth = await add();
  assert.ok(r.on(), "the run is still on");
  assert.equal(r.events("stop").length, 0);
  for (const said of [second, third, fourth]) assert.ok(said.includes(ADD) && !said.includes("stops the run"), said);
  assert.equal(r.events("stuck").length, 1);
  // The receipt's signature is the reviewer's too, in an architecture review.
  r.stage("architecture-review");
  const sign = () => r.refused("receipt T-1 --stage review", "review is the author's");
  await sign();
  await sign();
  const again = await sign();
  assert.ok(r.on(), "the run is still on");
  assert.ok(again.includes(STAGE) && !again.includes("--fixes"), again);
});

test("a reviewer's refusals do not add to the worker's after the stage changes", async (t) => {
  const r = run(t);
  r.stage("independent-review");
  const add = () => r.refused("finding add T-1", "task finding: --severity is required");
  await add();
  await add();
  r.stage("implement");
  assert.equal(await add(), "");
  assert.ok(r.on());
  assert.ok((await add()).includes("a third identical refusal stops the run"));
  assert.ok((await add()).includes("going in circles"));
  assert.ok(!r.on(), "the worker's three still stop the run");
});

test("during a review any other command still stops the run: set, and receipt --fixes", async (t) => {
  for (const words of ["set T-1 status bogus", "receipt T-1 --fixes F1 --evidence x", "receipt T-1 --fixes F1 --stage review"]) {
    const r = run(t);
    r.stage("review");
    for (let i = 0; i < 3; i++) await r.refused(words, "refused");
    assert.ok(!r.on(), `${words}: stopped`);
  }
});
