// Shared by the spec-link-, spec-remove-, spec-close-, spec-epic- and spec-counts-*.test.ts files that drive `jig spec`
// in-process (moved from v0.51.2 tests/spec.t.sh, task bash-tests-to-ts-4), and by spec-json-helpers.ts and
// spec-ship-helpers.ts: a spec written straight into a project, the spec an epic is cut for and the workspaces of the
// tests that count tasks.

import fs from "node:fs";
import path from "node:path";
import { PINNED_DAY, commitAll } from "./fixture-helpers.ts";
import { git, ok, taskProject, writeFile } from "./task-helpers.ts";
import type { TestCtx } from "./task-helpers.ts";

/** A spec `id` with the given roadmap (and a one-line spec.md unless `spec` says otherwise). */
export function writeSpec(dir: string, id: string, roadmap: string, spec = "# Alpha\n"): void {
  writeFile(dir, `.ai/specs/${id}/spec.md`, spec);
  writeFile(dir, `.ai/specs/${id}/roadmap.md`, roadmap);
}

/** `spec new <id>` run and its files committed on main (`epic_setup` plus the commit). */
export async function newSpecOnMain(dir: string, id: string): Promise<void> {
  await ok(dir, ["spec", "new", id]);
  git(dir, "checkout", "-q", "main");
  commitAll(dir, `add spec ${id}`);
}

/** A project to cut epics in: committed, with each spec in `ids` made by `newSpecOnMain`. */
export async function epicProject(t: TestCtx, ...ids: string[]): Promise<string> {
  const dir = taskProject(t);
  for (const id of ids) await newSpecOnMain(dir, id);
  return dir;
}

/** What `epic_ready_to_finish` builds on a project with the spec `id` on main: the Epic: line declared and on main, epic/<id> cut and checked out. */
export async function cutEpic(dir: string, id: string): Promise<void> {
  await ok(dir, ["spec", "epic", id]);
  commitAll(dir, "declare epic");
  await ok(dir, ["spec", "epic", id]);
  git(dir, "checkout", "-q", `epic/${id}`);
}

/** `epic_ready_to_finish`: an `epicProject` of the spec `id` with its epic cut and checked out. */
export async function epicReadyToFinish(t: TestCtx, id: string): Promise<string> {
  const dir = await epicProject(t, id);
  await cutEpic(dir, id);
  return dir;
}

/** The roadmap of an epic's spec the way an older jig left a finished one. */
export function legacyFinishLine(dir: string, id: string, branch: string): void {
  const file = path.join(dir, ".ai", "specs", id, "roadmap.md");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(new RegExp(`^Epic: ${branch}$`, "m"), `Epic: ${branch} — finished`));
}

/** A workspace written straight into `.ai/workspace/tasks/<id>` (`fixture_task`): its state lines and a one-line task.md. */
export function fixtureTask(dir: string, id: string, branch: string, status: string, extra: Record<string, string> = {}): void {
  const day = PINNED_DAY;
  const lines: Record<string, string> = {
    task_id: id,
    branch,
    status,
    knowledge_consolidated: status === "consolidated" ? "true" : "false",
    created_at: day,
    updated_at: day,
    ...extra,
  };
  writeFile(dir, `.ai/workspace/tasks/${id}/state`, `${Object.entries(lines).map(([k, v]) => `${k}: ${v}`).join("\n")}\n`);
  writeFile(dir, `.ai/workspace/tasks/${id}/task.md`, `# ${id}\n`);
}

/** Every file under `<dir>/.ai` but the records a jig run leaves (`.ai/runtime/checkout`, `.ai/runtime/working`), with its content. */
export function snapshotAi(dir: string): Map<string, string> {
  const seen = new Map<string, string>();
  const walk = (rel: string): void => {
    for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const r = `${rel}/${e.name}`;
      if (r === ".ai/runtime/checkout" || r === ".ai/runtime/working") continue;
      if (e.isDirectory()) {
        seen.set(r, "<dir>");
        walk(r);
      } else seen.set(r, e.isSymbolicLink() ? `-> ${fs.readlinkSync(path.join(dir, r))}` : fs.readFileSync(path.join(dir, r), "utf8"));
    }
  };
  walk(".ai");
  return seen;
}
