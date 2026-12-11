// Shared by the spec-done-*, spec-drop-*, spec-draft-cmd, spec-json-summary, spec-list-text and spec-start-* tests and by
// spec-json-helpers.ts (moved from v0.51.2 tests/spec.t.sh, task bash-tests-to-ts-4): `jig spec ...` run in-process in a
// real git repository, and the fixtures the bash tests built with `fixture_jig_repo`, `sresume_merged` and
// `spec_drop_fixture`.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { repoRoot } from "./helpers.ts";
import { commitAll, copyProject, prototype } from "./fixture-helpers.ts";
import { git, jig, ok, taskProject, writeFile } from "./task-helpers.ts";
import type { JigOpts, Result, TestCtx } from "./task-helpers.ts";

/** `jig spec <args>`. */
export const spec = (cwd: string, args: readonly string[], o: JigOpts = {}): Promise<Result> => jig(cwd, ["spec", ...args], o);

/**
 * `fixture_jig_repo`: an initialised project on `main`, clean, with the spec templates installed under
 * `.ai/templates/spec` (copied from the framework's own, as `jig init` places them) and untracked, and a README to
 * dirty. Built once per test process; each call is a copy of it.
 */
export function specProject(t: TestCtx, config = "git.base_branch: main\n"): string {
  const proto = prototype(`project:${config}`, (pt) => {
    const dir = taskProject(pt, config);
    fs.cpSync(path.join(repoRoot, "templates", "spec"), path.join(dir, ".ai", "templates", "spec"), { recursive: true });
    fs.writeFileSync(path.join(dir, "README.md"), "# fixture\n");
    git(dir, "add", "README.md");
    git(dir, "commit", "-q", "-m", "readme");
    return dir;
  });
  return copyProject(t, proto);
}

export const append = (dir: string, rel: string, text: string): void => fs.appendFileSync(path.join(dir, rel), text);

/** `git status --porcelain --untracked-files=no`. */
export const tracked = (dir: string): string => git(dir, "status", "--porcelain", "--untracked-files=no").trim();

/** `sresume_merged`: a spec declared, shipped and merged into main, its branch gone, in the project `dir` (a fresh `specProject`). */
export async function mergeSpec(dir: string, id: string): Promise<void> {
  await ok(dir, ["spec", "new", id]);
  commitAll(dir, `add spec ${id}`);
  git(dir, "checkout", "-q", "main");
  git(dir, "merge", "-q", "--ff-only", `spec/${id}`);
  git(dir, "branch", "-D", `spec/${id}`);
}

/** `sresume_merged`, built once per test process: `mergeSpec` run in a `specProject`; each call is a copy of it. */
export async function mergedProject(t: TestCtx, id: string): Promise<string> {
  const proto = prototype(`merged:${id}`, async (pt) => {
    const dir = specProject(pt);
    await mergeSpec(dir, id);
    return dir;
  });
  return copyProject(t, await proto);
}

/** `jig spec ...` run from a copy of the code with no framework checkout above it, as the project's installed `.ai/scripts/jig` runs. */
export async function jigInstalled(cwd: string, argv: readonly string[]): Promise<Result> {
  const holder = fs.mkdtempSync(path.join(os.tmpdir(), "jig-ts-entry-"));
  const entryDir = path.join(holder, "bin");
  fs.mkdirSync(entryDir);
  try {
    return await jig(cwd, argv, { entryDir });
  } finally {
    fs.rmSync(holder, { recursive: true, force: true });
  }
}

/** A task filed in the project with a `Spec:` line appended to its brief. */
export async function fileTask(dir: string, id: string, specLine?: string): Promise<void> {
  await ok(dir, ["task", "new", id]);
  if (specLine !== undefined) fs.appendFileSync(path.join(dir, ".ai", "workspace", "tasks", id, "task.md"), `${specLine}\n`);
}

/** `spec_drop_fixture`: a project with T-1 (Phase 1 of spec alpha) filed, and the alpha spec and roadmap, uncommitted. */
export async function dropProject(t: TestCtx): Promise<string> {
  const dir = specProject(t);
  await fileTask(dir, "T-1", "Spec: .ai/specs/alpha/ — Phase 1");
  writeFile(dir, ".ai/specs/alpha/spec.md", "# Alpha\n");
  writeFile(
    dir,
    ".ai/specs/alpha/roadmap.md",
    [
      "## Phase 1 — First",
      "",
      "- [ ] `T-1` — Sentry reporting (after: `T-0`)",
      "  wired to the error handler",
      "- [ ] `T-2` — other thing",
      "",
      "## Waves",
      "",
      "1. Sentry reporting; T-2",
      "",
    ].join("\n"),
  );
  return dir;
}
