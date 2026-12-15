// What reading "merged" costs per spec: `jig spec list` asks which tasks merged once for the whole walk, however many
// specs it lists, and reads a housekeeping log written before runs were marked as one run. Moved from v0.51.2
// tests/spec.t.sh (task bash-tests-to-ts-4). Bash counted the greps, awks and tails given the log or a task's state;
// the port reads them in-process, so what is counted here is how often the walk resolves the base ref the merged
// tasks are told against (`git rev-parse refs/remotes/origin/main`), the one cost of it that could grow with the
// number of specs; the roadmap each spec has is a `git show` of its own and is not counted.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { planSpec } from "./spec-plan-helpers.ts";
import { jig, ok, taskProject, writeFile } from "./task-helpers.ts";

/** `jig <argv>` in `dir`, with the number of times it asked git for the base ref. */
async function counted(dir: string, argv: readonly string[]): Promise<{ out: string; gits: number }> {
  let gits = 0;
  const r = await jig(dir, argv, {
    wrapExec: (inner) => (cmd, args, opts) => {
      if (cmd === "git" && args.includes("refs/remotes/origin/main^{commit}")) gits++;
      return inner(cmd, args, opts);
    },
  });
  const out = r.out + r.err;
  assert.equal(r.code, 0, out);
  return { out, gits };
}

const ROADMAP = ["## Phase 1 — First", "", "- [ ] `T-a` — Alpha — goal", "- [ ] `T-b` — Bravo — goal", "- [ ] `T-c` — Charlie — goal", ""].join("\n");

/** `_sm_specs <n>`: n specs, each with an item for T-a, T-b and T-c. */
function specs(dir: string, n: number): void {
  for (let i = 1; i <= n; i++) planSpec(dir, `s${i}`, ROADMAP);
}

/** `_sm_tasks`: T-a merged by the newest housekeeping run only, T-b closed, T-c merged by an older run only. */
async function tasks(dir: string): Promise<void> {
  for (const id of ["T-a", "T-b", "T-c"]) await ok(dir, ["task", "new", id]);
  await jig(dir, ["task", "set", "T-b", "class", "T0"]);
  await jig(dir, ["task", "set", "T-b", "status", "ready"]);
  await ok(dir, ["task", "set", "T-b", "knowledge_consolidated", "true"]);
  await ok(dir, ["task", "set", "T-b", "status", "consolidated"]);
  writeFile(
    dir,
    ".ai/runtime/housekeeping.log",
    [
      "--- run 2026-09-20T10:00:00Z forge=none",
      "2026-09-20T10:00:01Z task=T-c status=active remote=merged via=ancestry action=preserve",
      "--- run 2026-09-21T10:00:00Z forge=none",
      "2026-09-21T10:00:01Z task=T-a status=active remote=merged via=ancestry action=preserve",
      "",
    ].join("\n"),
  );
}

test("spec list reads which tasks merged once, whatever the number of specs", async (t) => {
  const dir = taskProject(t);
  await tasks(dir);
  specs(dir, 1);
  const one = await counted(dir, ["spec", "list", "--json"]);
  specs(dir, 4);
  const many = await counted(dir, ["spec", "list", "--json"]);
  // Zero would mean the probe saw nothing, and the comparison proved nothing.
  assert.ok(one.gits > 0, "the base ref was never resolved");
  assert.equal(many.gits, one.gits, "the walk resolved the base ref more often for four specs than for one");
  // T-a (housekeeping) and T-b (closed) are done in each of the four, T-c (an older run) in none.
  assert.equal(many.out.match(/"progress":\{"done":2,/g)?.length, 4, many.out);

  // The text listing walks every spec too.
  for (const id of ["s2", "s3", "s4"]) fs.rmSync(path.join(dir, ".ai", "specs", id), { recursive: true, force: true });
  const oneText = await counted(dir, ["spec", "list"]);
  specs(dir, 4);
  const manyText = await counted(dir, ["spec", "list"]);
  assert.ok(oneText.gits > 0);
  assert.equal(manyText.gits, oneText.gits);
  assert.ok(manyText.out.includes("s4"), manyText.out);
});

test("a housekeeping log written before runs were marked is one run, read whole", async (t) => {
  const dir = taskProject(t);
  specs(dir, 1);
  await ok(dir, ["task", "new", "T-a"]);
  writeFile(dir, ".ai/runtime/housekeeping.log", "2026-09-20T10:00:01Z task=T-a status=active remote=merged via=ancestry action=preserve\n");
  const out = await ok(dir, ["spec", "list", "--json"]);
  assert.ok(out.includes('"text":"`T-a` — Alpha — goal","checked":false,"done":true'), out);
});
