// Shared by the task-abandon, task-archive, task-merge and task-drop-item tests: filing tasks, the revision, the envelope of a
// `--json` command and the spec linked to a task (the bash tests' `_tr_rev`, `_tr_code`, `_tr_data`, `_tw_task`,
// `_tw_no_tmp` and the roadmap lines they write). Moved from tests/task.t.sh (task bash-tests-to-ts-3).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tmpDir } from "./helpers.ts";
import { jig, ok, taskDir, taskProject, writeFile } from "./task-helpers.ts";
import type { Result, TestCtx } from "./task-helpers.ts";

/** The roadmap line that opens an item naming T-1 (the backticks are literal). */
export const ITEM = "- [ ] `T-1` — the thing";

/** A project with the tasks `ids` filed. */
export async function filed(t: TestCtx, ...ids: string[]): Promise<string> {
  const dir = taskProject(t);
  for (const id of ids) await ok(dir, ["task", "new", id]);
  return dir;
}

/** The listing's own row of each task (`task list --json` plus `args`, e.g. `--all`), and the clone revision it read. */
export async function listed(dir: string, ...args: string[]): Promise<{ revision: number; tasks: Record<string, any>[] }> {
  const e = JSON.parse(await ok(dir, ["task", "list", "--json", ...args])) as { revision: number; data: { tasks: Record<string, any>[] } };
  return { revision: e.revision, tasks: e.data.tasks };
}

/** The revision a `task list --json` reads (`_tr_rev`). */
export const revisionOf = async (dir: string): Promise<number> => (await listed(dir)).revision;

/** The `error.code` of the envelope a refused `--json` command printed (`_tr_code`). */
export const codeOf = (r: Result): string | undefined => (JSON.parse(r.out) as { error?: { code: string } }).error?.code;

/** The task object a `jig task list --all --json` prints for `id`, as an object (`_tw_task`). */
export async function taskObject(dir: string, id: string): Promise<unknown> {
  const tasks = (JSON.parse(await ok(dir, ["task", "list", "--all", "--json"])) as { data: { tasks: Array<{ id: string }> } }).data.tasks;
  return tasks.find((x) => x.id === id);
}

/** The data of the one-line envelope a `--json` command printed: stdout is nothing else (`_tw_one_line`, `_tr_data`). */
export function dataOf(r: Result): Record<string, unknown> {
  assert.equal(r.out.trimEnd().split("\n").length, 1, `stdout is more than the envelope: ${r.out}`);
  return (JSON.parse(r.out) as { data: Record<string, unknown> }).data;
}

/** The temporary state files left in the task's workspace. */
export const stateTmp = (dir: string, id = "T-1"): string[] => fs.readdirSync(taskDir(dir, id)).filter((n) => n.startsWith("state.tmp"));

/** No temporary state file is left in the task's workspace (`_tw_no_tmp`). */
export const noTmp = (dir: string, id: string): void => assert.deepEqual(stateTmp(dir, id), []);

/** A spec `alpha` whose roadmap holds `line`, linked to T-1 by its task.md. */
export function linkSpec(dir: string, line = ITEM, link = "Spec: .ai/specs/alpha/ — Phase 1\n", id = "T-1"): void {
  writeFile(dir, ".ai/specs/alpha/roadmap.md", `${line}\n`);
  fs.appendFileSync(path.join(taskDir(dir, id), "task.md"), link);
}

interface ActionRow {
  id: string;
  command: string;
  offered: boolean;
  reason: string | null;
}

/**
 * `_tl_agree <id> <expected-offered>`: list the task as data, check that the actions offered are exactly `want` (in table
 * order), then run every command: an offered one must succeed, and one a guard withheld must refuse with its reason. The
 * table's own withholdings (a finished task, an approved design, a merged pull request) have no command refusal to compare
 * and are skipped. The workspace and the queue are put back after each command; `start`, which moves HEAD, runs last.
 */
export async function agree(t: TestCtx, dir: string, id: string, want: string): Promise<void> {
  const r = await jig(dir, ["task", "list", "--json", "--all"]);
  assert.equal(r.code, 0, r.err);
  const rows = (JSON.parse(r.out) as { data: { tasks: Array<{ id: string; actions: ActionRow[] }> } }).data.tasks.find((x) => x.id === id)?.actions ?? [];
  assert.equal(rows.length, 22, r.out);
  const ws = taskDir(dir, id);
  const saved = tmpDir(t, "jig-tl-agree-");
  try {
    const queue = path.join(dir, ".ai", "runtime", "queue");
    if (fs.existsSync(queue)) fs.copyFileSync(queue, path.join(saved, "queue"));
    const msg = path.join(saved, "msg.txt");
    fs.writeFileSync(msg, "Ship it\n");
    fs.cpSync(ws, path.join(saved, "ws"), { recursive: true });
    const got: string[] = [];
    let start: string[] | undefined;
    for (const a of rows) {
      if (a.offered) got.push(a.id);
      const reason = a.reason ?? "";
      if (!a.offered && (reason.startsWith(`task ${id} is `) || reason.includes("design is approved") || reason.includes("pull request is merged") || reason.includes(`pull request of ${id} is merged (`) || reason.includes(`pull request of ${id} is closed (`))) continue;
      const argv = a.command.replace("<text>", "go").replace("<Tn>", "T4").replace("<file>", msg).replace("<login>", "alice").split(" ").slice(1);
      if (a.id === "start" && a.offered) {
        start = argv;
        continue;
      }
      const c = await jig(dir, argv);
      if (a.offered) assert.equal(c.code, 0, `${a.id} is offered but its command refused: ${c.err}`);
      else {
        assert.notEqual(c.code, 0, `${a.id} is withheld (${reason}) but its command accepted it`);
        assert.ok(c.err.includes(reason), `${a.id}: the command says ${c.err}, the row says ${reason}`);
      }
      fs.rmSync(ws, { recursive: true, force: true });
      fs.cpSync(path.join(saved, "ws"), ws, { recursive: true });
      fs.rmSync(queue, { force: true });
      if (fs.existsSync(path.join(saved, "queue"))) fs.copyFileSync(path.join(saved, "queue"), queue);
    }
    assert.equal(got.join(" "), want);
    if (start !== undefined) {
      const c = await jig(dir, start);
      assert.equal(c.code, 0, `start is offered but its command refused: ${c.err}`);
    }
  } finally {
    fs.rmSync(saved, { recursive: true, force: true });
  }
}
