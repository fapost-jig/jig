// Shared by the status-out-*.test.ts files (task bash-tests-to-ts-5, block ST3: the terminal form, the groups, the tracker issue, `status --json`,
// the queue in the report, the queue's advice and an upgrade's pull request of v0.51.2 tests/status.t.sh): the run at a terminal, the run of
// `--json` with its clock and revision set aside, the project whose report has a line of nearly every shape, and the projects with an origin.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { copyProject, prototype } from "./fixture-helpers.ts";
import { fixtureTask, installed, onPath, status, stubGlobal } from "./status-head-helpers.ts";
import { tmpDir } from "./helpers.ts";
import { git, writeFile } from "./task-helpers.ts";
import type { JigOpts, Result, TestCtx } from "./task-helpers.ts";

/** The environment of a run read at a terminal: ASCII, no colour (`LC_ALL=C JIG_TERMINAL=1 NO_COLOR=1`). */
export const TERMINAL: Record<string, string> = { LC_ALL: "C", JIG_TERMINAL: "1", NO_COLOR: "1" };

/** `jig status` at a terminal, in plain ASCII, with `env` added; must succeed: its report. */
export async function terminal(dir: string, env: Record<string, string> = {}, o: JigOpts = {}): Promise<string> {
  const r = await status(dir, [], { ...o, env: { ...TERMINAL, ...o.env, ...env } });
  if (r.code !== 0) throw new Error(`jig status exited ${r.code}: ${r.err}${r.out}`);
  assert.equal(r.err, "", r.err);
  return r.out;
}

/** The ESC byte, which the colours begin with. */
export const ESC = "\x1b";

/** `_status_heading <left> <verdict>`: the heading line as `out_heading` draws it without colour, the verdict on the right edge of 80 columns. */
export const heading = (left: string, verdict: string): string => `${left}${verdict.padStart(80 - left.length)}`;

/** The environment of a run read at a terminal in a UTF-8 locale (the port draws UTF-8 for it without asking the system, so no test skips). */
export const UTF8_LOCALE: Record<string, string> = { LANG: "en_US.UTF-8", JIG_TERMINAL: "1", NO_COLOR: "1" };

// --- `status --json` ------------------------------------------------------------------------------------------------

export interface Json extends Result {
  /** The envelope with `generated_at` replaced by `T` and the revision by `R` (both pinned by json.test.ts, not here). */
  readonly text: string;
}

/**
 * `_st_json`: `jig status --json <args>`, its stdout checked to carry a UTC `generated_at` and an integer revision, then set aside
 * so a whole answer can be compared. `o.env.PATH` says a global jig; none is on the PATH by default.
 */
export async function statusJson(dir: string, args: readonly string[] = [], o: JigOpts = {}): Promise<Json> {
  const r = await status(dir, ["--json", ...args], o);
  const at = /"generated_at":"([^"]*)"/.exec(r.out)?.[1];
  assert.match(at ?? "", /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/, `generated_at is not a UTC timestamp in ${r.out}`);
  assert.match(r.out, /^\{"schema":1,"revision":[0-9]+/, `revision is not an integer in ${r.out}`);
  const text = r.out
    .trimEnd()
    .replace(/"generated_at":"[^"]*"/, '"generated_at":"T"')
    .replace(/"revision":[^,]*,/, '"revision":R,');
  return { ...r, text };
}

/** The saved counts of the page, with nothing to decide (`printf 'at: ...' > .ai/runtime/status-counts`). */
export function savedCounts(dir: string, proposals = 0, sourcesChanged = 0): void {
  writeFile(dir, ".ai/runtime/status-counts", `at: 2026-10-15T08:00:00Z\nproposals: ${proposals}\nsources_changed: ${sourcesChanged}\npending: 0\n`);
}

// --- the project whose report has a line of nearly every shape ------------------------------------------------------

/** A stand-in global jig that is older than any release (0.1.0), built once per process. */
const oldStub = (): string => prototype("status-out-old-stub", (t) => stubGlobal(t, 'JIG_VERSION="0.1.0"').root);

/** The PATH of the run of the form scenario: the stub's `scripts` first, then a PATH with no jig. */
export const formPath = (): Record<string, string> => onPath(path.join(oldStub(), "scripts")).env as Record<string, string>;

const formPrototype = (): Promise<string> =>
  prototype("status-out-form", async (t) => {
    // `_status_form_scenario`: a version mismatch and a newer release, local config in effect and ignored, drift, a task in flight, a
    // paused one and a finished one.
    const dir = await installed(t);
    writeFile(dir, ".ai/runtime/latest-release", "latest=0.2.0\nchecked_at=2026-09-30T00:00:00Z\n");
    writeFile(dir, ".ai/config.local.yaml", "housekeeping.cadence: 3d\ngit.base_branch: other\n");
    fs.appendFileSync(path.join(dir, ".claude", "skills", "jig-task", "SKILL.md"), "edited\n");
    fs.rmSync(path.join(dir, ".codex", "skills", "jig-review", "SKILL.md"));
    fixtureTask(dir, "t-a", "task/t-a", "active", "class:T2");
    fixtureTask(dir, "t-b", "task/t-b", "active", "class:T1", "paused:true", "paused_reason:waiting for a decision");
    fixtureTask(dir, "t-c", "task/t-c", "consolidated", "class:T1");
    writeFile(
      dir,
      ".ai/runtime/housekeeping.log",
      "2026-09-10T00:00:00Z task=t-n status=active remote=merged via=ancestry action=preserve flags=needs-consolidation\n",
    );
    return dir;
  });

/** A copy of the form scenario: the project to run under `formPath()`. */
export async function formScenario(t: TestCtx): Promise<string> {
  return copyProject(t, await formPrototype());
}

// --- tasks grouped by epic and spec ---------------------------------------------------------------------------------

const groupsPrototype = (): Promise<string> =>
  prototype("status-out-groups", async (t) => {
    // `_status_groups_fixture`: an epic whose progress is made on its branch, a spec without an epic, tasks of each, a task with no spec
    // and one linked to a spec that is not here.
    const dir = await installed(t);
    writeFile(dir, ".ai/specs/rel/spec.md", "# Release 0.20.0\n");
    writeFile(
      dir,
      ".ai/specs/rel/roadmap.md",
      ["# Roadmap", "", "Epic: epic/rel", "", "## Phase 1 — All", "", "- [ ] one", "- [ ] two", "- [ ] three", "- [ ] four", "- [ ] five", ""].join("\n"),
    );
    writeFile(dir, ".ai/specs/term/spec.md", "# Terminal output people can read\n");
    writeFile(dir, ".ai/specs/term/roadmap.md", ["## Phase 1 — One", "", "- [x] a", "- [ ] b", "- [ ] c", "- [ ] d", "- [ ] e", ""].join("\n"));
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "specs");
    git(dir, "checkout", "-q", "-b", "epic/rel");
    writeFile(
      dir,
      ".ai/specs/rel/roadmap.md",
      ["# Roadmap", "", "Epic: epic/rel", "", "## Phase 1 — All", "", "- [x] one", "- [x] two", "- [x] three", "- [ ] four", "- [ ] five", ""].join("\n"),
    );
    git(dir, "commit", "-q", "-am", "progress on the epic");
    git(dir, "checkout", "-q", "main");
    fixtureTask(dir, "a-loose", "task/a-loose", "active", "class:T2");
    fixtureTask(dir, "b-rel", "task/b-rel", "active", "class:T3");
    fixtureTask(dir, "c-term", "task/c-term", "active", "class:T2");
    fixtureTask(dir, "d-rel", "task/d-rel", "active", "class:T2");
    fixtureTask(dir, "e-gone", "task/e-gone", "active", "class:T0");
    for (const [id, spec] of [
      ["b-rel", ".ai/specs/rel/ — Phase 1"],
      ["c-term", ".ai/specs/term/"],
      ["d-rel", ".ai/specs/rel/ — Phase 1"],
      ["e-gone", ".ai/specs/gone/"],
    ] as const) {
      fs.appendFileSync(path.join(dir, ".ai", "workspace", "tasks", id, "task.md"), `\nSpec: ${spec}\n`);
    }
    return dir;
  });

/** A copy of the groups fixture. */
export async function groupsFixture(t: TestCtx): Promise<string> {
  return copyProject(t, await groupsPrototype());
}

/** `_status_tasks_section`: the Tasks section of a terminal report, its title to the blank line. */
export function tasksSection(out: string): string {
  const lines = out.split("\n");
  const from = lines.findIndex((l) => /^(-- Tasks|── Tasks)/.test(l));
  if (from < 0) return "";
  const to = lines.findIndex((l, i) => i > from && l === "");
  return lines.slice(from, to < 0 ? undefined : to).join("\n");
}

// --- a project with an origin ---------------------------------------------------------------------------------------

/**
 * `_st_origin_repo`: an installed project with a bare `origin.git` holding main, fetched, and a second clone `other/` to move origin from.
 * Both are excluded from git's view. Built once, copied by `originRepo`.
 */
const originPrototype = (): Promise<string> =>
  prototype("status-out-origin", async (t) => {
    const dir = await installed(t);
    fs.appendFileSync(path.join(dir, ".git", "info", "exclude"), "origin.git/\nother/\n");
    git(dir, "clone", "-q", "--bare", ".", "origin.git");
    git(dir, "remote", "add", "origin", path.join(dir, "origin.git"));
    git(dir, "fetch", "-q", "origin");
    git(dir, "clone", "-q", "origin.git", "other");
    savedCounts(dir);
    return dir;
  });

export async function originRepo(t: TestCtx): Promise<string> {
  const dir = copyProject(t, await originPrototype());
  // The copy's `other/` still points at the prototype's origin: point it at this copy's.
  git(path.join(dir, "other"), "remote", "set-url", "origin", path.join(dir, "origin.git"));
  return dir;
}

/** `_st_origin_advance`: origin's main gains a commit. */
export function originAdvance(dir: string): void {
  const other = path.join(dir, "other");
  fs.writeFileSync(path.join(other, "more.txt"), "more\n");
  git(other, "add", "more.txt");
  git(other, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "origin moves");
  git(other, "push", "-q", "origin", "HEAD:main");
}

/** A scratch directory outside any repository. */
export const outsideGit = (t: TestCtx): string => tmpDir(t);
