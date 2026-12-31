// Closing a sweep (convention-test-layers, layer 2): both ways a task is closed, `task set … status consolidated` and
// `task merge-pr`, name the listed findings nobody recorded. Recording them is findings-purged.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { recordLines } from "../src/core/metrics/store.ts";
import { revisionRead } from "../src/core/storage/revision.ts";
import { taskMergePr } from "../src/core/task/prdo.ts";
import { taskSet } from "../src/core/task/set.ts";
import { commitAll, coreCtx, forge, git, readFile, repoOnce, writeFile } from "./kit.ts";
import type { TestCtx } from "./kit.ts";
import { tmpDir } from "./helpers.ts";

const DAY = "2026-11-27";
const PR = "https://github.com/example/example/pull/99";
const ID = "findings-sweep-2026-11-01";
const BRIEF = `# ${ID}\n\nSweep: deferred findings\n\n## Findings\n\n- gone F1 P2 a.ts — s\n- gone F2 P3 a.ts — s\n- live F1 P3 - — s\n- live F2 P2 - — s\n`;
const REMINDER = [
  "findings of this sweep still deferred: 2",
  "  jig task finding set gone F1 closed    or: jig task finding set gone F1 dismissed --reason \"<why>\"",
  "  jig task finding set live F1 closed    or: jig task finding set live F1 dismissed --reason \"<why>\"",
];

const project = repoOnce("findings-sweep-close", (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  writeFile(dir, ".ai/config.yaml", "git.base_branch: main\nforge: github\n");
  writeFile(dir, ".ai/config.local.yaml", "agent.git: merge\n");
  writeFile(dir, ".gitignore", ".ai/workspace/\n.ai/runtime/\n.ai/config.local.yaml\n");
  commitAll(dir, "config");
  git(dir, "branch", "-q", `task/${ID}`);
  git(dir, "remote", "add", "origin", "https://github.com/example/example.git");
  return dir;
});

function workspace(dir: string, id: string, brief: string, extra = ""): void {
  writeFile(dir, `.ai/workspace/tasks/${id}/state`, `task_id: ${id}\nclass: T0\nstatus: ready\nknowledge_consolidated: true\ncreated_at: ${DAY}\nupdated_at: ${DAY}\n${extra}`);
  writeFile(dir, `.ai/workspace/tasks/${id}/task.md`, brief);
}

/** A sweep ready to close, two of its findings still deferred: one of a purged task, one of a task in the workspace. */
function ready(t: TestCtx, brief = BRIEF, extra = ""): string {
  const dir = project(t);
  workspace(dir, ID, brief, extra);
  const row = (finding: string, status: string) => ({ kind: "finding", fields: { task: "gone", finding, severity: "P2", status, where: "a.ts", summary: "s", date: DAY } });
  recordLines(coreCtx(dir), [{ kind: "task", fields: { task: "gone", status: "consolidated" } }, row("F1", "deferred"), row("F2", "closed")]);
  workspace(dir, "live", "# live\n");
  writeFile(dir, ".ai/workspace/tasks/live/findings", `F1\tP3\tdeferred\t-\ts\t${DAY}\t\t\t\nF2\tP2\tdismissed\t-\ts\t${DAY}\twrong\t\t\n`);
  return dir;
}

const status = (dir: string, id = ID): string => /^status: (.*)$/m.exec(readFile(dir, `.ai/workspace/tasks/${id}/state`))?.[1] ?? "";

async function close(dir: string, ...args: string[]): Promise<string> {
  let err = "";
  await taskSet(coreCtx(dir), [ID, "status", "consolidated", ...args], (t) => (err += t));
  return err;
}

const reminded = (err: string): string[] => err.split("\n").filter((l) => /still deferred|finding set/.test(l));

test("task set names the findings of a sweep still deferred, with --revision and without", async (t) => {
  for (const withRevision of [false, true]) {
    const dir = ready(t);
    const err = await close(dir, ...(withRevision ? ["--revision", String(revisionRead(dir))] : []));
    assert.deepEqual(reminded(err), REMINDER, err);
    assert.equal(status(dir), "consolidated");
  }
});

test("merge-pr names them too", async (t) => {
  const dir = ready(t, BRIEF, `branch: task/${ID}\npr_url: ${PR}\n`);
  const f = forge([
    { cmd: "gh", match: /^pr view .*--json state,isDraft/, answer: { stdout: "MERGED|false|main|0123456789012345678901234567890123456789|MERGEABLE|CLEAN\n" } },
    { cmd: "gh", match: /./, answer: {} },
  ]);
  let err = "";
  await taskMergePr(coreCtx(dir, { forge: f }), [ID], false, () => undefined, (l) => (err += l));
  assert.deepEqual(reminded(err), REMINDER, err);
  assert.equal(status(dir), "consolidated");
});

test("an ordinary task and a sweep with nothing left are closed in silence", async (t) => {
  const plain = ready(t, BRIEF.replace("Sweep: deferred findings", "Follows the sweep."));
  assert.deepEqual(reminded(await close(plain)), []);
  const done = ready(t, BRIEF.replace("- gone F1 P2 a.ts — s\n", "").replace("- live F1 P3 - — s\n", ""));
  assert.deepEqual(reminded(await close(done)), []);
  assert.equal(status(done), "consolidated");
  // The sweep itself is what speaks: the same findings under a `Sweep:` line are named.
  assert.deepEqual(reminded(await close(ready(t))), REMINDER);
});
