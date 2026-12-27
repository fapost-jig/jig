// The final pull request of an epic from the branch of the task that finishes it, on the direct flow (convention-test-layers,
// layer 2; `jig spec ship` whole, adr-20261216-an-epic-is-finished-only-over-reviewed-work): over a commit made by hand, with the
// task's review of the whole epic, its `hooks.ship` run and its open P2 deferred and named as `jig task ship` does it. The gates
// that stop it are epic-gaps-staged.test.ts, an epic with no such task epic-gaps-ship.test.ts. Moved from
// epic-review-gaps.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { cutEpics, DIRECT, finding, readyFin, removalStaged, reviewed, specShipRun } from "./epic-kit.ts";
import { Stub } from "./forge-stub.ts";
import { git, readFile, writeFile } from "./kit.ts";
import { has, promoteScene, remoteRef } from "./promote-kit.ts";

const HOOK = ".ai/hooks/ship.sh";
const FINDINGS = ".ai/workspace/tasks/FIN/findings";

/** epic/x with a commit made by hand and a passing ship hook, and task/FIN cut from it. */
const scene = promoteScene("epic-ship-task", () =>
  cutEpics(["x"], `${DIRECT}hooks.ship: [${HOOK}]\n`)
    .commit("epic/x", "Hand-made change", { "hand.txt": "by hand\n", [HOOK]: '#!/usr/bin/env bash\necho ran >> "$JIG_TASK_DIR/hook-ran.log"\n' })
    .branch("task/FIN", "epic/x"),
);

test("a finishing task ships its epic over a gap, its ship hook run and its open P2 deferred and named", async (t) => {
  const dir = await scene(t);
  readyFin(dir, "T2");
  fs.chmodSync(path.join(dir, HOOK), 0o755);
  git(dir, "update-index", "--chmod=+x", HOOK);
  removalStaged(dir);
  writeFile(dir, FINDINGS, finding("F1", "P2", "open", "left open"));
  await reviewed(dir);
  const stub = new Stub(dir);
  const r = await specShipRun(dir, stub);
  assert.equal(r.rc, 0, r.all);
  has(r.out, "mode: final");
  has(r.out, "spec ship: deferred F1 of FIN");
  assert.equal(readFile(dir, FINDINGS).split("\t")[2], "deferred");
  has(git(dir, "log", "-1", "--format=%B", "HEAD"), "Deferred findings:\n- F1 P2 - — left open");
  assert.equal(readFile(dir, ".ai/workspace/tasks/FIN/hook-ran.log"), "ran\n");
  assert.notEqual(remoteRef(dir, "refs/heads/finish/x"), "");
  has(stub.createArgv ?? "", "--base\nmain\n--head\nfinish/x\n");
});
