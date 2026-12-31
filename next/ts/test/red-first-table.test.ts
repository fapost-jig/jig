// The `status ready` warning of adr-20261216-a-risk-test-is-seen-red-before-it-passes (amendment of 2026-12-31): a T2 to T4
// task filed with red_first whose documents hold no "What can break" table Jig can read, or one with no path in backticks,
// is told so; nothing else is, and no task is refused (convention-test-layers, layer 2).

import assert from "node:assert/strict";
import { test } from "node:test";
import { redFirstGate } from "../src/core/task/redfirst.ts";
import { commitAll, coreCtx, git, repoOnce, writeFile } from "./kit.ts";
import type { TestCtx } from "./kit.ts";
import { tmpDir } from "./helpers.ts";

const repo = repoOnce("red-first-table", (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  writeFile(dir, ".gitignore", ".ai/workspace/\n");
  writeFile(dir, "test/guard.test.txt", "guard\n");
  commitAll(dir, "base");
  return dir;
});

/** What the gate says of T-1 with these state lines and this plan.md; it must not refuse. */
async function said(t: TestCtx, state: string, plan?: string): Promise<string> {
  const dir = repo(t);
  writeFile(dir, ".ai/workspace/tasks/T-1/state", `task_id: T-1\nstatus: active\n${state}branch: main\n`);
  if (plan !== undefined) writeFile(dir, ".ai/workspace/tasks/T-1/plan.md", plan);
  let err = "";
  await redFirstGate(coreCtx(dir), "T-1", (s) => void (err += s));
  return err;
}

const T2 = "class: T2\nred_first: required\n";
const table = (header: string, cell: string): string => `| ${header} | Test that shows it |\n|---|---|\n| a risk | ${cell} |\n`;

test("status ready warns a T2 to T4 task with no readable risk table, and says how to write one", async (t) => {
  for (const [state, plan] of [
    [T2, undefined],
    ["class: T4\nred_first: required\nroute_depth: lean\n", table("Что может сломаться", "`test/a.test.txt`")],
  ] as const) {
    const err = await said(t, state, plan);
    assert.match(err, /^jig: warning: task set: red first: T-1 has no "What can break" table/);
    assert.match(err, /task\.md, discovery\.md, plan\.md or design\.md/);
    assert.match(err, /first header cell is What can break, in English/);
    assert.match(err, /path in backticks/);
    assert.match(err, /jig task artifact append T-1 task --from <file>/);
  }
});

test("status ready warns a T2 task whose risk table names no path in backticks", async (t) => {
  // A name in backticks that is no file (a command in the risk's own words) is no path either.
  for (const md of [table("What can break", "test/a.test.txt"), "| What can break | Test |\n|---|---|\n| `status ready` passes | test/a.test.txt |\n"]) {
    const err = await said(t, T2, md);
    assert.match(err, /^jig: warning: task set: red first: the "What can break" table of T-1 names no file in backticks/);
  }
});

test("status ready says nothing of a table to T1, to a task filed before red_first, or over a table of existing guards", async (t) => {
  assert.equal(await said(t, "class: T1\nred_first: required\n"), "");
  assert.equal(await said(t, "class: T2\n"), "");
  assert.equal(await said(t, T2, table("What can break", "`test/guard.test.txt`")), "");
});
