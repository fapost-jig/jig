// Shared by the spec-ship-*, spec-release-line and spec-draft-ship tests (moved from v0.51.2 tests/spec.t.sh, task
// bash-tests-to-ts-4): a project in a real git repository with `jig spec ...` run in-process, a bare local origin, the
// fake forge of task-prdo-helpers.ts (which answers `gh` as the bash tests' `sship_stub_gh` and `mfin_stub_gh` did), and
// the fixtures `sship_declared`, `sship_cut`, `sship_finished`, `sship_closed` and `mfin_finished` built.

import fs from "node:fs";
import path from "node:path";
import type { ExecFn } from "../src/core/exec.ts";
import { addOrigin, commitAll, copyProject, prototype, rev } from "./fixture-helpers.ts";
import { repoRoot } from "./helpers.ts";
import { cutEpic, newSpecOnMain } from "./spec-epic-helpers.ts";
import { Stub } from "./task-prdo-helpers.ts";
import { forge, git, jig, ok, taskProject, writeFile } from "./task-helpers.ts";
import type { Forge, Result, TestCtx } from "./task-helpers.ts";

/** Set `key` in the clone's own settings (`.ai/config.local.yaml`, where agent.git is read from), replacing an earlier line of it. */
export function setLocal(dir: string, key: string, value: string): void {
  const file = path.join(dir, ".ai", "config.local.yaml");
  const lines = fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter((l) => l !== "" && !l.startsWith(`${key}:`)) : [];
  lines.push(`${key}: ${value}`);
  fs.writeFileSync(file, `${lines.join("\n")}\n`);
}

/** Drop `key` from the clone's own settings. */
export function unsetLocal(dir: string, key: string): void {
  const file = path.join(dir, ".ai", "config.local.yaml");
  const lines = fs.readFileSync(file, "utf8").split("\n").filter((l) => l !== "" && !l.startsWith(`${key}:`));
  fs.writeFileSync(file, lines.length > 0 ? `${lines.join("\n")}\n` : "");
}

/** Whether a ref exists in `dir` (a repository or a bare one). */
export function hasRef(dir: string, ref: string): boolean {
  try {
    git(dir, "rev-parse", "--verify", "--quiet", ref);
    return true;
  } catch {
    return false;
  }
}

/** A project on `main` with `forge: github`, its config and ignore rules committed: `epic_setup` (the tree is clean). */
export function shipProject(t: TestCtx, baseVersion?: string, config = ""): string {
  const dir = taskProject(t, `git.base_branch: main\nforge: github\n${config}`);
  if (baseVersion !== undefined) {
    fs.writeFileSync(path.join(dir, "VERSION"), `${baseVersion}\n`);
    commitAll(dir, "declare the version");
  }
  return dir;
}

/** The bare origin as `git -C origin.git` sees it. */
export const originGit = (dir: string, ...args: string[]): string => git(path.join(dir, "origin.git"), ...args);

/** A spec's two files written from the templates the framework ships (what `jig spec new` writes, without its branch). */
export function writeSpecFromTemplates(dir: string, id: string): void {
  for (const f of ["spec.md", "roadmap.md"]) {
    writeFile(dir, `.ai/specs/${id}/${f}`, fs.readFileSync(path.join(repoRoot, "templates", "spec", f), "utf8"));
  }
}

/** A project, the fake forge answering `gh`, and the commands run against both. */
export class SpecShip {
  readonly dir: string;
  readonly stub: Stub;
  readonly forge: Forge;

  constructor(dir: string) {
    this.dir = dir;
    this.stub = new Stub(dir);
    this.forge = forge([{ cmd: "gh", match: /^/, answer: (a) => this.stub.gh(a) }]);
  }

  /** `jig <argv>` in the project, the forge's calls recorded. */
  jig(...argv: string[]): Promise<Result> {
    return jig(this.dir, argv, { forge: this.forge });
  }

  /** `jig <argv>` with the process runner wrapped: `wrap` gets the one that runs git and answers `gh` and may answer a call itself. */
  jigVia(wrap: (inner: ExecFn) => ExecFn, ...argv: string[]): Promise<Result> {
    return jig(this.dir, argv, { forge: this.forge, wrapExec: wrap });
  }

  /** `jig spec ship <id> <rest>`. */
  ship(id: string, ...rest: string[]): Promise<Result> {
    return this.jig("spec", "ship", id, ...rest);
  }

  /** Every `gh` call the commands made, one a line. */
  calls(): string {
    return this.forge.calls.join("\n");
  }
}

/** `sship_declared`: a spec with its Epic: line written, not committed, and staged, on main, as a spec put there directly (never branched). */
async function buildDeclared(t: TestCtx, id: string, baseVersion?: string): Promise<string> {
  const dir = shipProject(t, baseVersion);
  writeSpecFromTemplates(dir, id);
  await ok(dir, ["spec", "epic", id]);
  git(dir, "add", `.ai/specs/${id}`);
  writeFile(dir, "msg.txt", `Declare ${id}\n\nThe spec and its epic.\n`);
  return dir;
}

/** `sship_cut`: the Epic: line on main and on origin, the epic cut here and not pushed yet; checkout on main. */
async function buildCut(t: TestCtx, id: string): Promise<string> {
  const dir = shipProject(t);
  writeSpecFromTemplates(dir, id);
  await ok(dir, ["spec", "epic", id]);
  commitAll(dir, "declare epic");
  addOrigin(dir);
  await jig(dir, ["spec", "epic", id]);
  return dir;
}

/** `epic_ready_to_finish` in a `shipProject`: a spec with an open epic, created and checked out, the Epic: line on main, the branch cut. */
async function buildEpicReady(t: TestCtx, id: string, baseVersion?: string): Promise<string> {
  const dir = shipProject(t, baseVersion);
  await newSpecOnMain(dir, id);
  await cutEpic(dir, id);
  return dir;
}

/** `sship_finished`: on the epic, pushed, with the spec removed by `--finish`, the removal staged. */
async function buildFinished(t: TestCtx, id: string, baseVersion?: string): Promise<string> {
  const dir = await buildEpicReady(t, id, baseVersion);
  addOrigin(dir);
  await jig(dir, ["spec", "epic", id, "--finish", "--leftovers-handled"]);
  git(dir, "add", "-A", `.ai/specs/${id}`);
  writeFile(dir, "msg.txt", `Finish ${id}\n\nThe epic, finished.\n`);
  return dir;
}

/** `sship_closed`: a spec without an epic, closed on main: its directory is gone from disk and the removal is staged. */
export function closed(t: TestCtx, id: string): string {
  const dir = shipProject(t);
  writeSpecFromTemplates(dir, id);
  commitAll(dir, `add spec ${id}`);
  git(dir, "rm", "-rq", `.ai/specs/${id}`);
  writeFile(dir, "msg.txt", `Close ${id}\n\nThe spec, done.\n`);
  return dir;
}

export interface FinishedOpts {
  /** A release epic: the level written after the Epic: line. */
  readonly release?: string;
  /** One more unchecked roadmap item. */
  readonly extra?: string;
  /** A release epic without the notes commit naming main's tip (`MFIN_NO_NOTES`). */
  readonly noNotes?: boolean;
  /** One more commit on main after the notes, merged into the epic (`MFIN_MAIN_AFTER_NOTES`). */
  readonly mainAfterNotes?: boolean;
  /** The lines written after `Destination:` (an `Issue:` line, as the test spells it). */
  readonly head?: readonly string[];
  /** The project's `task.issue_pattern` (a team setting, so it is committed with the project). */
  readonly pattern?: string;
}

/**
 * `mfin_finished`: `finished` with a roadmap whose only work item is checked (and one unchecked fog item), a release
 * epic when `release` is given (it stages the version bump and carries a notes commit naming main's tip), agent.git
 * merge, the unattended opt-in, CI given no time to wait, and the fake forge able to merge.
 */
async function buildMergeReady(t: TestCtx, id: string, o: FinishedOpts = {}): Promise<string> {
  const dir = shipProject(t, undefined, o.pattern === undefined ? "" : `task.issue_pattern: '${o.pattern}'\n`);
  await ok(dir, ["spec", "new", id]);
  git(dir, "checkout", "-q", "main");
  const lines = [`# Roadmap — ${id}`, "", "Destination: done.", ...(o.head ?? []), "", "## Phase 1 — One", "", "- [x] `t-1` — the one item"];
  if (o.extra !== undefined) lines.push(`- [ ] ${o.extra}`);
  lines.push("- [ ] fog: later — cannot be stated yet", "");
  fs.writeFileSync(path.join(dir, ".ai", "specs", id, "roadmap.md"), lines.join("\n"));
  commitAll(dir, `add spec ${id}`);
  await jig(dir, o.release !== undefined ? ["spec", "epic", id, "--release", o.release] : ["spec", "epic", id]);
  commitAll(dir, "declare epic");
  await jig(dir, ["spec", "epic", id]);
  git(dir, "checkout", "-q", `epic/${id}`);
  if (o.release !== undefined && o.noNotes !== true) {
    git(dir, "commit", "--allow-empty", "-q", "-m", "Release notes", "-m", `Release-Notes-Through: ${rev(dir, "main")}`);
    if (o.mainAfterNotes === true) {
      git(dir, "checkout", "-q", "main");
      writeFile(dir, "later.txt", "later\n");
      git(dir, "add", "later.txt");
      git(dir, "commit", "-q", "-m", "work merged after the notes");
      git(dir, "checkout", "-q", `epic/${id}`);
      git(dir, "merge", "-q", "--no-edit", "main");
    }
  }
  addOrigin(dir);
  await jig(dir, ["spec", "epic", id, "--finish", "--leftovers-handled"]);
  if (o.release !== undefined) {
    fs.writeFileSync(path.join(dir, "VERSION"), "1.1.0\n");
    git(dir, "add", "-A", `.ai/specs/${id}`, "VERSION");
  } else git(dir, "add", "-A", `.ai/specs/${id}`);
  writeFile(dir, "msg.txt", `Release ${id}\n\nThe epic, finished.\n`);
  setLocal(dir, "agent.git", "merge");
  setLocal(dir, "agent.ci_timeout", "0");
  setLocal(dir, "autopilot.unattended", "true");
  return dir;
}

// --- fixtures built once per test process --------------------------------------------------------------------------

/** A copy that goes with the test of the project `build` made once per test process. */
async function copyOf(t: TestCtx, key: string, build: (t: TestCtx) => Promise<string>): Promise<string> {
  return copyProject(t, await prototype(key, build));
}

export const declared = (t: TestCtx, id: string, baseVersion?: string): Promise<string> => copyOf(t, `declared:${id}:${baseVersion}`, (pt) => buildDeclared(pt, id, baseVersion));
export const cut = (t: TestCtx, id: string): Promise<string> => copyOf(t, `cut:${id}`, (pt) => buildCut(pt, id));
export const epicReady = (t: TestCtx, id: string, baseVersion?: string): Promise<string> => copyOf(t, `epicReady:${id}:${baseVersion}`, (pt) => buildEpicReady(pt, id, baseVersion));
export const finished = (t: TestCtx, id: string, baseVersion?: string): Promise<string> => copyOf(t, `finished:${id}:${baseVersion}`, (pt) => buildFinished(pt, id, baseVersion));

/** `mergeReady` built once per option set; each call is a copy of it, with the fake forge on it. */
export async function mergeReady(t: TestCtx, id: string, o: FinishedOpts = {}): Promise<SpecShip> {
  return new SpecShip(await copyOf(t, `mergeReady:${id}:${JSON.stringify(o)}`, (pt) => buildMergeReady(pt, id, o)));
}
